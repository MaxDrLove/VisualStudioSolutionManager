// Build Customizations and Custom Build Tool (C++): on a temporary console project, check masm in the Visual C++
// Build Customization Files window (Apply writes the ExtensionSettings / ExtensionTargets imports), add a customization
// of the project with "Find Existing..." (OK), define the Custom Build Tool of a file (item type, command, outputs,
// per-configuration description), build (MASM source linked, customization target and custom command run), then
// uncheck the customizations. The project is removed at the end.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { Window } = require('../../out/windows/Window');
const { applyEdit } = require('../../out/ui');
const { withCppProject, buildProject, projectText } = require('./cpp/fixture');

const group = (xml, label) => new RegExp(`<ImportGroup Label="${label}">([\\s\\S]*?)</ImportGroup>`).exec(xml)?.[1] ?? '';
const condition = configuration => `Condition="'$(Configuration)|$(Platform)'=='${configuration}'"`;
const customBody = xml => /<CustomBuild Include="data\.txt"\s*(?:\/>|>([\s\S]*?)<\/CustomBuild>)/.exec(xml)?.[1] ?? '';

module.exports = async helpers => {
  const { assert, explorer, solution, open, click, change, until, check, item } = helpers;
  await withCppProject(helpers, 'CppBuildCust', async (project, node) => {
    const directory = path.dirname(project);
    const lower = project.toLowerCase();
    const asm = path.join(directory, 'answer.asm');
    const data = path.join(directory, 'data.txt');
    const tools = path.join(directory, 'build');
    fs.writeFileSync(asm, '; Returns 42.\r\n.code\r\nanswer PROC\r\n    mov eax, 42\r\n    ret\r\nanswer ENDP\r\nEND\r\n');
    fs.writeFileSync(data, 'Data copied by the Custom Build Tool.\r\n');
    fs.writeFileSync(path.join(directory, 'main.cpp'), 'extern "C" int answer();\r\n\r\nint main()\r\n{\r\n    return answer() == 42 ? 0 : 1;\r\n}\r\n');
    fs.mkdirSync(tools);
    fs.writeFileSync(path.join(tools, 'mytool.props'), '<?xml version="1.0" encoding="utf-8"?>\r\n<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\r\n  <PropertyGroup>\r\n    <MyToolOutput>$(MSBuildProjectDirectory)\\mytool.txt</MyToolOutput>\r\n  </PropertyGroup>\r\n</Project>\r\n');
    fs.writeFileSync(path.join(tools, 'mytool.targets'), '<?xml version="1.0" encoding="utf-8"?>\r\n<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\r\n  <Target Name="MyToolRun" AfterTargets="Build">\r\n    <WriteLinesToFile File="$(MyToolOutput)" Lines="$(Configuration)|$(Platform)" Overwrite="true" />\r\n  </Target>\r\n</Project>\r\n');
    await applyEdit(explorer, solution, { action: 'includeFiles', project, files: [asm, data] });
    assert.match(projectText(project), /<MASM Include="answer\.asm" \/>/, 'answer.asm is a MASM item');

    // masm: check, Apply.
    let customizations = await open('cppBuildCustomizations', `cppBuildCustomizations:${lower}`, node);
    check('open build customizations');
    await until(() => customizations.text.includes('Visual C++ Build Customization Files') && customizations.text.includes('masm'), `customizations not listed: ${customizations.text}`);
    const masm = customizations.state.customizations.findIndex(c => c.name.toLowerCase() === 'masm');
    assert.ok(masm >= 0 && customizations.state.customizations[masm].builtIn && !customizations.state.customizations[masm].enabled, 'masm available, not enabled');
    assert.ok(customizations.state.customizations.some(c => c.name.toLowerCase() === 'lc'), 'lc available');
    await change(customizations, `customization-${masm}`, true);
    await click(customizations, 'apply');
    await until(() => group(projectText(project), 'ExtensionSettings').includes('<Import Project="$(VCTargetsPath)\\BuildCustomizations\\masm.props" />') &&
      group(projectText(project), 'ExtensionTargets').includes('<Import Project="$(VCTargetsPath)\\BuildCustomizations\\masm.targets" />'), `masm imports not written:\n${projectText(project)}`);
    await customizations.idle();
    await until(() => customizations.state.customizations[masm].enabled, 'masm not shown as enabled');
    check('enable masm');

    // Find Existing... (the open dialog returns build\mytool.targets), then OK closes the window.
    const showOpenDialog = vscode.window.showOpenDialog;
    vscode.window.showOpenDialog = async () => [vscode.Uri.file(path.join(tools, 'mytool.targets'))];
    try {
      await click(customizations, 'find-existing');
    } finally {
      vscode.window.showOpenDialog = showOpenDialog;
    }
    // The page adds the file when the action result arrives (after the reload): a no-op command refreshes the text.
    await until(async () => {
      await customizations.send({ ping: true });
      return customizations.text.includes('mytool');
    }, `mytool not added: ${customizations.text}`);
    await click(customizations, 'ok');
    await until(() => group(projectText(project), 'ExtensionSettings').includes('<Import Project="build\\mytool.props" />') &&
      group(projectText(project), 'ExtensionTargets').includes('<Import Project="build\\mytool.targets" />'), `mytool imports not written:\n${projectText(project)}`);
    await until(() => !Window.all.has(`cppBuildCustomizations:${lower}`), 'OK did not close the window');
    check('find existing');

    // Custom Build Tool of data.txt, opened from the file node.
    let file;
    await until(async () => {
      try {
        explorer.refresh();
        file = await item('CppBuildCust', 'data.txt');
        return true;
      } catch {
        return false;
      }
    }, 'data.txt not in the tree');
    const custom = await open('cppCustomBuildTool', `cppCustomBuild:${lower}`, file);
    check('open custom build tool');
    await until(() => custom.text.includes('data.txt') && custom.text.includes('Set Item Type to "Custom Build Tool"'), `data.txt not selected: ${custom.text}`);
    await click(custom, 'use-custom-build');
    await until(() => projectText(project).includes('<CustomBuild Include="data.txt"'), 'item type not changed');
    await custom.idle();
    await until(() => custom.text.includes('Command Line') && custom.text.includes('Outputs'), `custom build settings not shown: ${custom.text}`);
    const command = 'copy /Y "%(FullPath)" "$(IntDir)data.copy.txt"';
    await change(custom, 'custom-edit-Command', command);
    await custom.idle();
    await change(custom, 'custom-edit-Outputs', '$(IntDir)data.copy.txt');
    await custom.idle();
    await change(custom, 'custom-edit-Message', 'Copying data.txt');
    await custom.idle();
    await change(custom, 'custom-edit-LinkObjects', 'false');
    await until(() => (customBody(projectText(project)).match(/<LinkObjects [^>]+>false<\/LinkObjects>/g) || []).length === 2, `settings not written:\n${customBody(projectText(project))}`);
    await custom.idle();
    let body = customBody(projectText(project));
    for (const configuration of ['Debug|x64', 'Release|x64']) {
      assert.ok(body.includes(`<Command ${condition(configuration)}>${command}</Command>`), `${configuration} command:\n${body}`);
      assert.ok(body.includes(`<Outputs ${condition(configuration)}>$(IntDir)data.copy.txt</Outputs>`), `${configuration} outputs`);
      assert.ok(body.includes(`<Message ${condition(configuration)}>Copying data.txt</Message>`), `${configuration} message`);
    }
    // Release only.
    await change(custom, 'configuration', 'Release|x64');
    await change(custom, 'custom-edit-Message', 'Copying data.txt (Release)');
    await until(() => customBody(projectText(project)).includes(`<Message ${condition('Release|x64')}>Copying data.txt (Release)</Message>`), 'Release message not written');
    await custom.idle();
    body = customBody(projectText(project));
    assert.ok(body.includes(`<Message ${condition('Debug|x64')}>Copying data.txt</Message>`), 'Debug message unchanged');
    await until(() => custom.state.files.find(f => f.path.toLowerCase() === data.toLowerCase())?.settings?.['Release|x64']?.Message === 'Copying data.txt (Release)', 'settings not reloaded');
    check('custom build tool');

    // Build: answer.asm assembled by masm and linked, mytool target and the custom command run.
    const build = await buildProject(helpers, project);
    assert.equal(build.code, 0, `build failed:\n${build.output}`);
    assert.ok(fs.existsSync(path.join(directory, 'x64', 'Debug', 'data.copy.txt')), 'custom build output');
    assert.ok(fs.existsSync(path.join(directory, 'x64', 'Debug', 'answer.obj')), 'answer.asm assembled');
    assert.equal(fs.readFileSync(path.join(directory, 'mytool.txt'), 'utf8').trim(), 'Debug|x64', 'mytool customization ran');

    // Item type back to Text.
    await change(custom, 'item-type', 'Text');
    await until(() => /<Text Include="data\.txt"/.test(projectText(project)) && !projectText(project).includes('<CustomBuild Include="data.txt"'), 'item type not restored');
    await custom.idle();
    custom.close();
    check('item type');

    // Uncheck masm and mytool: the imports are removed, the labeled import groups stay.
    customizations = await open('cppBuildCustomizations', `cppBuildCustomizations:${lower}`, node);
    await until(() => customizations.state.customizations.some(c => c.name === 'mytool' && c.enabled && !c.builtIn), `mytool not listed as enabled: ${customizations.text}`);
    const mytool = customizations.state.customizations.findIndex(c => c.name === 'mytool');
    await change(customizations, `customization-${masm}`, false);
    await change(customizations, `customization-${mytool}`, false);
    await click(customizations, 'apply');
    await until(() => !/masm|mytool/.test(group(projectText(project), 'ExtensionSettings') + group(projectText(project), 'ExtensionTargets')), 'imports not removed');
    assert.ok(projectText(project).includes('<ImportGroup Label="ExtensionSettings">') && projectText(project).includes('<ImportGroup Label="ExtensionTargets">'), 'import groups kept');
    await customizations.idle();
    customizations.close();
    check('disable customizations');
    console.log('windows: Build Customizations (masm, Find Existing, OK/Apply, removal) and Custom Build Tool (item type, settings per configuration) verified by building');
  });
};
