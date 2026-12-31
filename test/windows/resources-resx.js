// ResX designer (Managed Resources Editor): strings added, edited, renamed and removed in the grid (with duplicate name
// validation), an image added with "Add Existing File..." (copied to Resources\, previewed, then removed), the Access
// Modifier writing the generator metadata and Strings.Designer.cs, regeneration on save, and a build of Lib that uses
// the generated property at run time. Lib is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { emptyResx } = require('../../out/core/Resx');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

module.exports = async ({ assert, vscode, explorer, file, read, designer, click, change, check, until }) => {
  const resx = file('Lib', 'Strings.resx');
  const generated = file('Lib', 'Strings.Designer.cs');
  const csproj = file('Lib', 'Lib.csproj');
  const program = file('Lib', 'Class1.cs');
  const image = file('logo.png');
  const original = { csproj: read('Lib', 'Lib.csproj'), program: read('Lib', 'Class1.cs') };
  const showOpenDialog = vscode.window.showOpenDialog;
  fs.writeFileSync(resx, emptyResx());
  fs.writeFileSync(image, png);
  try {
    explorer.refresh();
    const editor = await designer(resx, 'drlove.resxEditor');
    const document = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === resx.toLowerCase());
    assert.ok(document, 'the .resx document is open');
    assert.equal(editor.state.access, 'none', 'no code generator yet');
    assert.ok(editor.state.generation, 'C# project: code generation available');
    for (const text of ['Strings', 'Images', 'Access Modifier:', 'Add String']) assert.ok(editor.text.includes(text), `"${text}" rendered`);

    // Strings grid: the last row adds a string, then its value and comment are edited in place.
    await change(editor, 'new-name', 'Greeting');
    await until(() => editor.state.entries.some(e => e.name === 'Greeting'), 'Greeting not added');
    await change(editor, 'value-Greeting', 'Hello');
    await change(editor, 'comment-Greeting', 'Shown at startup');
    await change(editor, 'new-name', 'Farewell');
    await change(editor, 'value-Farewell', 'Bye');
    let entries = editor.state.entries;
    assert.deepEqual(entries.map(e => [e.name, e.value, e.comment]), [['Greeting', 'Hello', 'Shown at startup'], ['Farewell', 'Bye', '']]);
    assert.ok(document.isDirty, 'edits go through the document (undo, dirty state)');
    assert.match(document.getText(), /<data name="Greeting" xml:space="preserve">\s*<value>Hello<\/value>\s*<comment>Shown at startup<\/comment>\s*<\/data>/);

    // Duplicate names are refused by the page (case-insensitive, like VS); renames keep the value.
    await change(editor, 'new-name', 'greeting');
    assert.equal(editor.state.entries.length, 2, 'duplicate name refused');
    await change(editor, 'name-Farewell', 'Goodbye');
    assert.deepEqual(editor.state.entries.map(e => e.name), ['Greeting', 'Goodbye']);
    assert.equal(editor.state.entries[1].value, 'Bye');
    await click(editor, 'row-Goodbye');
    await click(editor, 'remove');
    assert.deepEqual(editor.state.entries.map(e => e.name), ['Greeting'], 'Goodbye removed');

    // Add Existing File (Images tab): a file outside the project is copied to Resources\ and referenced (ResXFileRef).
    vscode.window.showOpenDialog = async () => [vscode.Uri.file(image)];
    await click(editor, 'tab-images');
    await click(editor, 'add-file');
    const copy = file('Lib', 'Resources', 'logo.png');
    await until(() => editor.state.entries.some(e => e.name === 'logo'), 'image not added');
    assert.ok(fs.existsSync(copy), 'image copied to Resources');
    const logo = editor.state.entries.find(e => e.name === 'logo');
    assert.equal(logo.category, 'images');
    assert.equal(logo.path, path.join('Resources', 'logo.png'));
    assert.ok(logo.exists && logo.preview?.startsWith('data:image/png;base64,'), 'image previewed');
    assert.equal(logo.dimensions, '1 × 1, 32 bpp');
    assert.match(document.getText(), /<data name="logo" type="System\.Resources\.ResXFileRef, System\.Windows\.Forms">\s*<value>Resources\\logo\.png;System\.Drawing\.Bitmap, System\.Drawing/);
    await editor.idle();
    assert.ok(editor.text.includes('logo'), 'image listed');
    // Removed again: Bitmap resources would need System.Drawing at build time.
    await click(editor, 'item-logo');
    await click(editor, 'remove');
    assert.ok(!editor.state.entries.some(e => e.name === 'logo'), 'image removed');
    await click(editor, 'tab-strings');

    // Access Modifier: Public selects PublicResXFileCodeGenerator and writes the class, Internal ResXFileCodeGenerator.
    await change(editor, 'access', 'public');
    await until(() => /PublicResXFileCodeGenerator/.test(read('Lib', 'Lib.csproj')), 'generator not written');
    assert.match(read('Lib', 'Lib.csproj'), /<EmbeddedResource Update="Strings\.resx">\s*<Generator>PublicResXFileCodeGenerator<\/Generator>\s*<LastGenOutput>Strings\.Designer\.cs<\/LastGenOutput>\s*<\/EmbeddedResource>/);
    assert.match(read('Lib', 'Lib.csproj'), /<Compile Update="Strings\.Designer\.cs">[\s\S]*?<DependentUpon>Strings\.resx<\/DependentUpon>[\s\S]*?<\/Compile>/);
    assert.match(read('Lib', 'Strings.Designer.cs'), /public class Strings \{/);
    assert.match(read('Lib', 'Strings.Designer.cs'), /public static string Greeting \{/);
    await until(() => editor.state.access === 'public', 'access not reloaded');
    await change(editor, 'access', 'internal');
    await until(() => /<Generator>ResXFileCodeGenerator<\/Generator>/.test(read('Lib', 'Lib.csproj')), 'internal generator not written');
    assert.match(read('Lib', 'Strings.Designer.cs'), /internal class Strings \{/);
    assert.match(read('Lib', 'Strings.Designer.cs'), /new global::System\.Resources\.ResourceManager\("Lib\.Strings", typeof\(Strings\)\.Assembly\)/);

    // Saving the .resx regenerates the class (custom tool on save).
    await change(editor, 'value-Greeting', 'Hello from resources');
    await document.save();
    await until(() => read('Lib', 'Strings.Designer.cs').includes('Looks up a localized string similar to Hello from resources.'), 'class not regenerated on save');
    assert.ok(!fs.readFileSync(generated, 'utf8').includes('logo'), 'removed resources are not generated');
    check('save');

    // Lib builds and reads the string through the generated property at run time.
    fs.writeFileSync(program, 'System.Console.WriteLine(Lib.Strings.Greeting);\n');
    execFileSync('dotnet', ['build', csproj, '-nologo', '-v:q', '-c', 'Debug'], { cwd: path.dirname(csproj), stdio: 'pipe', timeout: 600000 });
    const output = fs.readdirSync(file('Lib', 'bin', 'Debug')).map(tfm => file('Lib', 'bin', 'Debug', tfm, 'Lib.dll')).find(f => fs.existsSync(f));
    assert.ok(output, 'Lib.dll built');
    assert.equal(execFileSync('dotnet', [output], { encoding: 'utf8' }).trim(), 'Hello from resources');

    // No code generation: the metadata and the generated file are removed.
    await change(editor, 'access', 'none');
    await until(() => !/ResXFileCodeGenerator/.test(read('Lib', 'Lib.csproj')), 'generator not removed');
    assert.ok(!fs.existsSync(generated), 'Strings.Designer.cs deleted');
    assert.ok(!/Strings\.Designer\.cs/.test(read('Lib', 'Lib.csproj')), 'designer item removed');
    console.log('windows: resources-resx (strings grid, Add Existing File, access modifier, generated class, build) verified');
  } finally {
    vscode.window.showOpenDialog = showOpenDialog;
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.uri.fsPath.toLowerCase() === resx.toLowerCase()) await document.save();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.writeFileSync(csproj, original.csproj);
    fs.writeFileSync(program, original.program);
    for (const leftover of [resx, generated, image, file('Lib', 'Resources')]) fs.rmSync(leftover, { recursive: true, force: true });
    explorer.refresh();
  }
};
