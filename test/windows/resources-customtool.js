// Run Custom Tool and Transform All T4 Templates (commands without window): a T4 template of Lib transformed by
// TextTransform.exe (Visual Studio) or dotnet-t4 with its output nested under it (LastGenOutput, DependentUpon), a
// failing template reported in the Problems panel with the previous output kept, the transformation on save, an
// output extension change, a runtime template preprocessed by dotnet-t4 (when installed), a .resx Designer class, an
// MSBuild:Target generator and a custom tool that only Visual Studio has. Lib is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { addEntry, emptyResx } = require('../../out/core/Resx');
const { visualStudioInstallations } = require('../../out/core/BuildSystems');
const { findTemplateTool } = require('../../out/core/TextTemplating');

module.exports = async ({ assert, vscode, explorer, file, read, item, until, errors, solution }) => {
  const csproj = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const folder = file('Lib', 'Templates');
  const template = file('Lib', 'Templates', 'Gen.tt');
  const output = file('Lib', 'Templates', 'Gen.cs');
  const page = file('Lib', 'Templates', 'Page.tt');
  const resx = file('Lib', 'Texts.resx');
  const designer = file('Lib', 'Texts.Designer.cs');
  const xsd = file('Lib', 'Legacy.xsd');
  const data = file('Lib', 'data.json');
  const touched = file('Lib', 'touched.txt');
  const tool = findTemplateTool((await visualStudioInstallations()).map(v => v.path));
  const preprocessor = findTemplateTool([], { preprocess: true });
  const body = (count, extension = '.cs') =>
    `<#@ template language="C#" #>\r\n<#@ output extension="${extension}" #>\r\nnamespace Lib.Templates { public static class Gen { public const int Count = <#= ${count} #>; } }\r\n`;
  const run = target => vscode.commands.executeCommand('ms.runCustomTool', { solution, project: csproj, file: target });
  const problems = () => vscode.languages.getDiagnostics(vscode.Uri.file(template)).filter(d => d.source === 'MS');

  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(template, body('6 * 7'));
  fs.writeFileSync(page, '<#@ template language="C#" #>\r\nHello <#= Name #>!\r\n<#+ public string Name { get; set; } #>\r\n');
  fs.writeFileSync(resx, addEntry(emptyResx(), { name: 'Hello', value: 'Hi' }));
  fs.writeFileSync(xsd, '<?xml version="1.0" encoding="utf-8"?>\r\n<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" />\r\n');
  fs.writeFileSync(csproj, original.replace('</Project>', `  <ItemGroup>
      <None Update="Templates\\Gen.tt"><Generator>TextTemplatingFileGenerator</Generator></None>
      ${preprocessor ? '<None Update="Templates\\Page.tt"><Generator>TextTemplatingFilePreprocessor</Generator></None>' : ''}
      <EmbeddedResource Update="Texts.resx"><Generator>ResXFileCodeGenerator</Generator><LastGenOutput>Texts.Designer.cs</LastGenOutput></EmbeddedResource>
      <None Update="data.json"><Generator>MSBuild:Touch</Generator></None>
      <None Update="Legacy.xsd"><Generator>MSDataSetGenerator</Generator></None>
    </ItemGroup>
    <Target Name="Touch">
      <WriteLinesToFile File="$(ProjectDir)touched.txt" Lines="touched" Overwrite="true" />
    </Target>
  </Project>`));
  try {
    explorer.refresh();
    // The tree flags the items that have a custom tool (context menu entry).
    const node = await item('Lib', 'Templates', 'Gen.tt');
    assert.match(node.contextValue, /\bcustomTool\b/);
    assert.doesNotMatch((await item('Lib', 'Class1.cs')).contextValue, /\bcustomTool\b/);

    if (!tool) console.log('windows: no T4 tool (TextTransform.exe or dotnet-t4): the template steps are skipped');
    else {
      // From the tree: the output is written next to the template, nested under it like Visual Studio.
      let results = await vscode.commands.executeCommand('ms.runCustomTool', node);
      assert.deepEqual(results.map(r => [r.output, r.changed, r.error]), [[output, true, undefined]]);
      assert.match(fs.readFileSync(output, 'utf8'), /public const int Count = 42;/);
      let project = read('Lib', 'Lib.csproj');
      assert.match(project, /<None Update="Templates\\Gen\.tt">\s*<Generator>TextTemplatingFileGenerator<\/Generator>\s*<LastGenOutput>Gen\.cs<\/LastGenOutput>/);
      assert.match(project, /<Compile Update="Templates\\Gen\.cs">[\s\S]*?<DependentUpon>Gen\.tt<\/DependentUpon>[\s\S]*?<\/Compile>/);
      assert.match(project, /<Compile Update="Templates\\Gen\.cs">[\s\S]*?<AutoGen>True<\/AutoGen>[\s\S]*?<\/Compile>/);
      await item('Lib', 'Templates', 'Gen.tt', 'Gen.cs');
      // Same output again: nothing is written.
      results = await run(template);
      assert.deepEqual(results.map(r => [r.changed, r.error]), [[false, undefined]]);

      // A failing template: its errors in the Problems panel, the previous output kept.
      fs.writeFileSync(template, body('undefinedThing'));
      results = await run(template);
      assert.match(results[0].error ?? '', /Gen\.tt\(\d+\)/);
      assert.match(errors.splice(0).join('\n'), /Gen\.tt/, 'the failure is shown');
      assert.ok(problems().some(d => d.severity === vscode.DiagnosticSeverity.Error), 'error in the Problems panel');
      assert.match(fs.readFileSync(output, 'utf8'), /Count = 42;/, 'previous output kept');

      // Saving the template transforms it (trusted workspace), and the problems go away.
      const document = await vscode.workspace.openTextDocument(template);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), body('43'));
      await vscode.workspace.applyEdit(edit);
      await document.save();
      await until(() => /Count = 43;/.test(fs.readFileSync(output, 'utf8')), 'template not transformed on save');
      await until(() => problems().length === 0, 'problems not cleared');

      // Another output extension: the new output replaces the old one in the project, the old file is deleted.
      fs.writeFileSync(template, body('44', '.txt'));
      results = await run(template);
      const text = file('Lib', 'Templates', 'Gen.txt');
      assert.deepEqual(results.map(r => [r.output, r.changed, r.error]), [[text, true, undefined]]);
      assert.match(fs.readFileSync(text, 'utf8'), /Count = 44;/);
      await until(() => !fs.existsSync(output), 'old output not deleted');
      project = read('Lib', 'Lib.csproj');
      assert.match(project, /<LastGenOutput>Gen\.txt<\/LastGenOutput>/);
      assert.match(project, /<None Update="Templates\\Gen\.txt">[\s\S]*?<DependentUpon>Gen\.tt<\/DependentUpon>/);
      assert.doesNotMatch(project, /Gen\.cs/);

      // Build > Transform All T4 Templates: every template of the solution.
      results = await vscode.commands.executeCommand('ms.transformAllTemplates', { solution });
      assert.deepEqual(results.map(r => [path.basename(r.file), r.error]).sort(),
        [['Gen.tt', undefined], ...preprocessor ? [['Page.tt', undefined]] : []]);
      if (preprocessor) {
        // Runtime template: a partial class named after the file, in the namespace of its folder.
        const generated = fs.readFileSync(file('Lib', 'Templates', 'Page.cs'), 'utf8');
        assert.match(generated, /namespace Lib\.Templates/);
        assert.match(generated, /partial class Page\b/);
      } else console.log('windows: dotnet-t4 is not installed: the runtime template step is skipped');
    }

    // ResXFileCodeGenerator: the Designer class of the .resx.
    let results = await run(resx);
    assert.deepEqual(results.map(r => [r.changed, r.error]), [[true, undefined]]);
    assert.match(fs.readFileSync(designer, 'utf8'), /internal static string Hello/);

    // MSBuild:<Target>: the target runs on the project.
    results = await run(data);
    assert.deepEqual(results.map(r => [r.output, r.error]), [['Touch', undefined]]);
    assert.equal(fs.readFileSync(touched, 'utf8').trim(), 'touched');

    // A custom tool of Visual Studio only.
    results = await run(xsd);
    assert.match(results[0].error ?? '', /MSDataSetGenerator/);
    assert.match(errors.splice(0).join('\n'), /MSDataSetGenerator/);
  } finally {
    fs.writeFileSync(csproj, original);
    fs.rmSync(folder, { recursive: true, force: true });
    for (const name of [resx, designer, xsd, touched]) fs.rmSync(name, { force: true });
    explorer.refresh();
  }
};
