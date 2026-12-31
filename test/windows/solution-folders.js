// Solution folders: New Solution Folder (root and nested), moving projects, folders (with their subfolders and items)
// and solution items between folders with Move to Solution Folder... / Move Project (several selected nodes), drag
// and drop (onto a folder, the solution or a project; never into itself) and Cut / Paste.
const { dialogs, snapshot, folder, drop } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, explorer, file, solution, solutionNode, project } = helpers;
  const restore = snapshot([solution]);
  const d = dialogs(helpers);
  const info = () => explorer.info(solution);
  const folders = async () => (await info()).folders.map(f => f.path).sort();
  const projectFolder = async name => (await info()).projects.find(p => p.name === name).folder ?? null;
  const items = async path => (await info()).folders.find(f => f.path === path)?.files.map(f => f.split(/[\\/]/).pop()) ?? [];
  try {
    // ===== New Solution Folder, at the root and inside a folder, with a solution item =====
    d.input(/^New Solution Folder$/, 'Tools');
    await d.run('newSolutionFolder', await solutionNode());
    d.input(/^New Solution Folder$/, 'Nested');
    await d.run('newSolutionFolder', await folder(helpers, '/Tools/'));
    d.open(/^Add to Solution$/, [file('Shared.cs')]);
    await d.run('addSolutionItem', await folder(helpers, '/Tools/Nested/'));
    assert.deepEqual(await folders(), ['/Sources/', '/Sources/Applications/', '/Tools/', '/Tools/Nested/']);
    assert.deepEqual(await items('/Tools/Nested/'), ['Shared.cs']);

    // ===== Move to Solution Folder... with a project and a folder: the moved folder and its subfolders are not offered =====
    const lib = await project('Lib');
    const tools = await folder(helpers, '/Tools/');
    d.pick(/^Destination Folder$/, /^\/Sources\/$/, offered => {
      const labels = offered.map(i => i.label);
      assert.ok(labels.includes('Solution root') && labels.includes('/Sources/Applications/'), `offered: ${labels}`);
      assert.ok(!labels.includes('/Tools/') && !labels.includes('/Tools/Nested/'), `no cycle offered: ${labels}`);
    });
    assert.equal(await d.run('moveToSolutionFolder', lib, [lib, tools]), true);
    assert.equal(await projectFolder('Lib'), '/Sources/');
    assert.deepEqual(await folders(), ['/Sources/', '/Sources/Applications/', '/Sources/Tools/', '/Sources/Tools/Nested/']);
    assert.deepEqual(await items('/Sources/Tools/Nested/'), ['Shared.cs'], 'items move with their folder');
    assert.equal((await project('Lib')).parent.folder, '/Sources/', 'the tree follows');

    // ===== Drag and drop =====
    // A folder cannot be dropped into one of its subfolders.
    await drop(explorer, [await folder(helpers, '/Sources/')], await folder(helpers, '/Sources/Tools/Nested/'));
    d.settle('drop a folder into its subfolder', /cannot be moved into itself/);
    assert.deepEqual(await folders(), ['/Sources/', '/Sources/Applications/', '/Sources/Tools/', '/Sources/Tools/Nested/']);
    // Onto the solution: back to the root (a folder and a project together).
    await drop(explorer, [await folder(helpers, '/Sources/Tools/'), await project('Lib')], await solutionNode());
    d.settle('drop onto the solution');
    assert.equal(await projectFolder('Lib'), null);
    assert.deepEqual(await folders(), ['/Sources/', '/Sources/Applications/', '/Tools/', '/Tools/Nested/']);
    // Onto a project: next to it (App joins Lib at the root).
    await drop(explorer, [await project('App')], await project('Lib'));
    d.settle('drop onto a project');
    assert.equal(await projectFolder('App'), null);
    // Onto a nested folder.
    await drop(explorer, [await project('App')], await folder(helpers, '/Tools/Nested/'));
    d.settle('drop onto a nested folder');
    assert.equal(await projectFolder('App'), '/Tools/Nested/');

    // ===== Move Project... with several selected nodes (App moves with its folder) =====
    const lib2 = await project('Lib');
    d.pick(/^Destination Folder$/, /^\/Sources\/Applications\/$/);
    await d.run('moveProject', lib2, [lib2, await folder(helpers, '/Tools/')]);
    assert.equal(await projectFolder('Lib'), '/Sources/Applications/');
    assert.equal(await projectFolder('App'), '/Sources/Applications/Tools/Nested/');
    assert.deepEqual(await folders(), ['/Sources/', '/Sources/Applications/', '/Sources/Applications/Tools/', '/Sources/Applications/Tools/Nested/']);

    // ===== Cut / Paste: a folder back to the root =====
    await d.run('cut', await folder(helpers, '/Sources/Applications/Tools/'));
    await d.run('paste', await solutionNode());
    assert.deepEqual(await folders(), ['/Sources/', '/Sources/Applications/', '/Tools/', '/Tools/Nested/']);
    assert.deepEqual(await items('/Tools/Nested/'), ['Shared.cs']);
    assert.equal(await projectFolder('App'), '/Tools/Nested/');
  } finally {
    d.restore();
    restore();
    explorer.refresh();
  }
};
