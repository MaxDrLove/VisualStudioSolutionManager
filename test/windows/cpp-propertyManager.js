// Property Manager (C++): on a temporary console project, Add New Property Sheet for both configurations (the .props
// skeleton is created), Add Existing Property Sheet for Debug only, Move Down / Move Up (precedence = import order),
// Open, and Remove from both configurations (the file stays). The project is removed at the end.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { withCppProject, projectText } = require('./cpp/fixture');

// Imports of the PropertySheets group of a configuration, in file order.
function sheets(text, configuration) {
  const group = new RegExp(`<ImportGroup Label="PropertySheets" Condition="'\\$\\(Configuration\\)\\|\\$\\(Platform\\)'=='${configuration.replace('|', '\\|')}'">([\\s\\S]*?)</ImportGroup>`).exec(text);
  return group ? [...group[1].matchAll(/<Import Project="([^"]+)"/g)].map(m => path.basename(m[1])) : [];
}

module.exports = async helpers => {
  const { assert, open, click, change, until, check } = helpers;
  await withCppProject(helpers, 'CppSheets', async (project, node) => {
    const directory = path.dirname(project);
    const key = `cppPropertyManager:${project.toLowerCase()}`;
    const manager = await open('cppPropertyManager', key, node);
    for (const text of ['Property Manager - CppSheets', 'Debug | x64', 'Release | x64', 'Add New Property Sheet...', 'Microsoft.Cpp.x64.user'])
      assert.ok(manager.text.includes(text), `"${text}" rendered`);
    assert.deepEqual(manager.state.configurations.map(c => c.name), ['Debug|x64', 'Release|x64']);
    assert.ok(manager.state.configurations.every(c => c.sheets.length === 1 && c.sheets[0].user), 'user sheet listed');

    // Add New Property Sheet to both checked configurations.
    await change(manager, 'config-check-0', true);
    await change(manager, 'config-check-1', true);
    assert.ok(manager.text.includes('Debug|x64, Release|x64'), 'targets shown');
    await click(manager, 'add-new');
    await change(manager, 'new-sheet-name', 'bad name');
    await click(manager, 'new-sheet-ok');
    assert.ok(!fs.existsSync(path.join(directory, 'bad name')), 'invalid name rejected');
    await change(manager, 'new-sheet-name', 'Common.props');
    await click(manager, 'new-sheet-ok');
    const common = path.join(directory, 'Common.props');
    await until(() => fs.existsSync(common), 'Common.props not created');
    await until(() => manager.state.configurations.every(c => c.sheets.some(s => s.project === 'Common.props')), 'Common.props not listed');
    await manager.idle();
    check('add new sheet');
    const skeleton = fs.readFileSync(common, 'utf8');
    for (const part of ['<ImportGroup Label="PropertySheets" />', '<PropertyGroup Label="UserMacros" />', '<ItemDefinitionGroup />'])
      assert.ok(skeleton.includes(part), `skeleton contains ${part}`);
    let text = projectText(project);
    assert.deepEqual(sheets(text, 'Debug|x64'), ['Microsoft.Cpp.$(Platform).user.props', 'Common.props']);
    assert.deepEqual(sheets(text, 'Release|x64'), ['Microsoft.Cpp.$(Platform).user.props', 'Common.props']);

    // Add Existing Property Sheet (the file dialog is bypassed with the action's file argument) to Debug only.
    const extra = path.join(directory, 'Extra.props');
    fs.writeFileSync(extra, skeleton.replace('<PropertyGroup />', '<PropertyGroup>\r\n    <ContosoSheet>extra</ContosoSheet>\r\n  </PropertyGroup>'));
    await manager.invoke('addExisting', { file: extra, configurations: ['Debug|x64'] });
    await manager.idle();
    text = projectText(project);
    assert.deepEqual(sheets(text, 'Debug|x64'), ['Microsoft.Cpp.$(Platform).user.props', 'Common.props', 'Extra.props']);
    assert.deepEqual(sheets(text, 'Release|x64'), ['Microsoft.Cpp.$(Platform).user.props', 'Common.props']);
    await assert.rejects(manager.invoke('addExisting', { file: extra, configurations: ['Debug|x64'] }), /already imported/);

    // Highest precedence first in the tree: Extra, Common, user sheet. Move Down lowers Extra below Common.
    await click(manager, 'sheet-0-0');
    assert.equal(manager.text.includes('Extra.props'), true);
    await click(manager, 'move-down');
    await until(() => sheets(projectText(project), 'Debug|x64').join() === 'Microsoft.Cpp.$(Platform).user.props,Extra.props,Common.props', 'Extra.props not moved down');
    await manager.idle();
    await click(manager, 'sheet-0-1');
    await click(manager, 'move-up');
    await until(() => sheets(projectText(project), 'Debug|x64').join() === 'Microsoft.Cpp.$(Platform).user.props,Common.props,Extra.props', 'Extra.props not moved up');
    await manager.idle();

    // Open the selected sheet.
    await click(manager, 'sheet-0-0');
    await click(manager, 'open');
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === extra.toLowerCase(), 'Extra.props not opened');

    // Remove Common.props from both configurations (confirmation); the file is kept.
    await click(manager, 'sheet-1-0');
    await click(manager, 'remove');
    await click(manager, 'confirm-ok');
    await until(() => !projectText(project).includes('Common.props'), 'Common.props not removed');
    await manager.idle();
    check('remove sheet');
    assert.ok(fs.existsSync(common), 'Common.props file kept');
    assert.deepEqual(sheets(projectText(project), 'Debug|x64'), ['Microsoft.Cpp.$(Platform).user.props', 'Extra.props']);
    manager.close();
    console.log('windows: Property Manager (add new/existing, move, open, remove on several configurations) verified');
  });
};
