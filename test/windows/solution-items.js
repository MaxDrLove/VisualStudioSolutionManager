// Solution items: New Item... on the solution and on a solution folder (next to the solution or in a chosen
// directory), existing names refused, Rename (F2), Move to Solution Folder..., drag and drop and Cut/Paste between
// solution folders, Open and Remove (the file stays on disk).
const fs = require('node:fs');
const path = require('node:path');
const { dialogs, snapshot, find, folder, same, drop } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, vscode, explorer, file, read, solution, solutionNode } = helpers;
  const restore = snapshot([solution, file('.editorconfig')], [file('docs')]);
  const d = dialogs(helpers);
  const folderOf = async name => (await explorer.info(solution)).folders.find(f => f.files.some(x => same(path.basename(x), name)))?.path;
  const solutionItem = name => find(helpers, n => n.kind === 'solutionFile' && n.name === name);
  const active = () => vscode.window.activeTextEditor?.document.uri.fsPath;
  try {
    // ===== New Item on the solution: created next to the solution, added to "Solution Items" and opened =====
    d.pick(/^Add New Item$/, /editorconfig/, items => {
      for (const name of ['Directory.Build.props', 'Directory.Packages.props', 'nuget.config', '.json'])
        assert.ok(items.some(i => i.description === name), `${name} template offered`);
    });
    d.input(/^Name$/);
    d.pick(/^Location$/, item => item.description === 'Solution directory');
    assert.ok(same(await d.run('newSolutionItem', await solutionNode()), file('.editorconfig')));
    assert.match(read('.editorconfig'), /^root = true\r?\n/);
    assert.equal(await folderOf('.editorconfig'), '/Solution Items/');
    assert.ok(same(active(), file('.editorconfig')), 'the new item is opened');
    const editorconfig = await solutionItem('.editorconfig');
    assert.ok(editorconfig && editorconfig.parent.name === 'Solution Items', 'shown in Solution Items');

    // ===== New Item on a solution folder, in a browsed directory; the template's extension is added =====
    fs.mkdirSync(file('docs'));
    d.pick(/^Add New Item$/, /^Text File$/);
    d.input(/^Name$/, 'Notes');
    d.pick(/^Location$/, /Browse/);
    d.open(/^Select Folder$/, [file('docs')]);
    assert.ok(same(await d.run('newSolutionItem', await folder(helpers, '/Sources/')), file('docs', 'Notes.txt')));
    assert.ok(fs.existsSync(file('docs', 'Notes.txt')));
    assert.equal(await folderOf('Notes.txt'), '/Sources/');

    // An existing file is not overwritten (Directory.Build.props already exists next to the solution).
    const props = read('Directory.Build.props');
    d.pick(/^Add New Item$/, /Directory\.Build\.props/);
    d.input(/^Name$/);
    d.pick(/^Location$/, item => item.description === 'Solution directory');
    await d.fails(/already exists/, 'newSolutionItem', await solutionNode());
    assert.equal(read('Directory.Build.props'), props);

    // ===== Rename (F2): the file and the solution entry =====
    d.input(/^Rename$/, 'Readme.txt');
    await d.run('rename', await solutionItem('Notes.txt'));
    assert.ok(!fs.existsSync(file('docs', 'Notes.txt')) && fs.existsSync(file('docs', 'Readme.txt')), 'renamed on disk');
    assert.equal(await folderOf('Readme.txt'), '/Sources/');
    assert.equal(await folderOf('Notes.txt'), undefined);
    assert.ok(!/Notes\.txt/.test(read('Demo.slnx')), 'old name removed from the solution');
    fs.writeFileSync(file('docs', 'Taken.txt'), '');
    d.input(/^Rename$/, 'Taken.txt');
    await d.fails(/already exists/, 'renameSolutionItem', await solutionItem('Readme.txt'));
    assert.ok(fs.existsSync(file('docs', 'Readme.txt')));

    // ===== Move to Solution Folder... =====
    d.pick(/^Destination Folder$/, /^\/Sources\/Applications\/$/, items => {
      const labels = items.map(i => i.label);
      for (const label of ['Solution root', '/Sources/', '/Sources/Applications/']) assert.ok(labels.includes(label), `${label} offered`);
    });
    assert.equal(await d.run('moveToSolutionFolder', await solutionItem('Readme.txt')), true);
    assert.equal(await folderOf('Readme.txt'), '/Sources/Applications/');

    // ===== Drag and drop onto the solution: back to "Solution Items" =====
    await drop(explorer, [await solutionItem('Readme.txt')], await solutionNode());
    d.settle('drop onto the solution');
    assert.equal(await folderOf('Readme.txt'), '/Solution Items/');

    // ===== Cut / Paste onto a solution folder =====
    await d.run('cut', await solutionItem('Readme.txt'));
    await d.run('paste', await folder(helpers, '/Sources/'));
    assert.equal(await folderOf('Readme.txt'), '/Sources/');
    assert.equal(await folderOf('.editorconfig'), '/Solution Items/', 'other items stay');

    // ===== Open =====
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const readme = await solutionItem('Readme.txt');
    await vscode.commands.executeCommand(readme.command.command, ...readme.command.arguments);
    assert.ok(same(active(), file('docs', 'Readme.txt')), 'solution item opened');

    // ===== Remove: the file stays on disk =====
    d.confirm(/^Remove 1 item\(s\) from the solution\?$/, 'Remove');
    await d.run('delete', await solutionItem('Readme.txt'));
    assert.equal(await folderOf('Readme.txt'), undefined);
    assert.ok(fs.existsSync(file('docs', 'Readme.txt')), 'the file stays on disk');
    assert.equal(await solutionItem('Readme.txt'), undefined);
  } finally {
    d.restore();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    restore();
    explorer.refresh();
  }
};
