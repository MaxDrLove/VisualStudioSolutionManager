// Solution Explorer views: New Solution Explorer View on a project, a solution folder, a project folder and the
// solution opens up to three secondary trees (titled with the node, own Show All Files, Scope to This inside them,
// saved for the workspace); keyboard shortcuts act on the view's selection (ms.inView); Close frees the slot.
const { dialogs, folder, same } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, vscode, explorer, file, solution, project, children, labelText, until } = helpers;
  const d = dialogs(helpers);
  const saved = () => explorer.state.get('ms.views', {});
  const rootOf = async view => (await view.getChildren())[0];
  const names = async (view, node) => (await view.getChildren(node ?? await rootOf(view))).map(labelText);
  try {
    // ===== View 1 on a project, with its own Show All Files =====
    const first = await d.run('newSolutionExplorerView', await project('App'));
    assert.equal(first.slot, 1);
    const app = await rootOf(first);
    assert.ok(app.kind === 'project' && app.name === 'App', 'rooted at App');
    assert.equal((await first.getChildren()).length, 1);
    assert.equal(first.tree.title, 'App');
    assert.equal(first.tree.description, 'Demo.slnx');
    assert.ok(!(await names(first)).includes('Ignored.cs'));
    await vscode.commands.executeCommand('ms.showAllFilesView1');
    assert.ok(first.showAll);
    assert.ok((await names(first)).includes('Ignored.cs'), 'Show All Files in view 1');
    assert.ok(!explorer.showAll && !(await children(await project('App'))).map(labelText).includes('Ignored.cs'), 'main tree unchanged');

    // ===== View 2 on a solution folder; Scope to This rescopes that view only =====
    const second = await d.run('newSolutionExplorerView', await folder(helpers, '/Sources/'));
    assert.equal(second.slot, 2);
    assert.equal((await rootOf(second)).folder, '/Sources/');
    assert.equal(second.tree.title, 'Sources');
    assert.ok(!second.showAll, 'opened from the main tree: its Show All Files state');
    const applications = (await second.getChildren(await rootOf(second))).find(n => n.name === 'Applications');
    assert.equal(await d.run('scopeViewToThis', applications), second);
    assert.equal(second.tree.title, 'Applications');
    assert.equal((await rootOf(second)).folder, '/Sources/Applications/');
    assert.deepEqual(await names(second), ['App', 'Lib']);
    assert.equal(explorer.scope, undefined, 'the main tree is not scoped');
    // Scope to This only applies to nodes of a secondary view.
    await d.fails(/Select the solution, a solution folder/, 'scopeViewToThis', await project('Lib'));

    // ===== View 3 on a project folder, opened from view 1: it inherits Show All Files =====
    const src = (await first.getChildren(app)).find(n => n.name === 'src');
    const third = await d.run('newSolutionExplorerView', src);
    assert.equal(third.slot, 3);
    const root3 = await rootOf(third);
    assert.ok(root3.kind === 'folder' && root3.name === 'src', 'rooted at the folder');
    assert.ok(third.showAll);
    assert.deepEqual(await names(third), ['modèle']);

    // Saved for the workspace (reopened at startup).
    const state = saved();
    assert.equal(state[1].kind, 'project');
    assert.ok(same(state[1].project, file('App', 'App.csproj')) && state[1].showAll);
    assert.deepEqual([state[2].kind, state[2].folder], ['solutionFolder', '/Sources/Applications/']);
    assert.deepEqual([state[3].kind, state[3].logical], ['folder', 'src']);

    // No fourth view.
    await d.fails(/All the Solution Explorer views are in use/, 'newSolutionExplorerView', await project('Lib'));

    // ===== Keyboard shortcuts act on the view's selection =====
    // Lib selected in the main tree, then App in view 2 (focused). A reveal racing with a refresh of the tree can be
    // dropped by VS Code: reveal again until it is selected.
    const select = async (tree, find, name, focus) => {
      let attempts = 0;
      let selected;
      await until(async () => {
        if (tree.selection.length === 1 && tree.selection[0].name === name) return (selected = tree.selection[0]);
        if (attempts++ % 20 === 0) await tree.reveal(await find(), { select: true, focus });
        return false;
      }, `${name} selected`);
      return selected;
    };
    const lib = await select(explorer.view, () => project('Lib'), 'Lib', false);
    await select(second.tree, async () => (await second.getChildren(await rootOf(second))).find(n => n.name === 'App'), 'App', true);
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('ms.inView', { view: 2, command: 'copyPath' });
    d.settle('copyPath in view 2');
    assert.ok(same(await vscode.env.clipboard.readText(), file('App', 'App.csproj')), 'copied from the view selection');
    // Also while a refresh of the main tree empties its TreeView.selection for a moment (the selection last reported).
    assert.deepEqual(explorer.selection.map(n => n.id), [lib.id], 'the main tree selection is used again afterwards');

    // The views follow changes of the solution (shared model).
    await vscode.commands.executeCommand('ms.hideAllFilesView1');
    assert.ok(!first.showAll && !(await names(first)).includes('Ignored.cs'));

    // ===== Close =====
    for (const slot of [1, 2, 3]) await vscode.commands.executeCommand(`ms.closeView${slot}`);
    assert.deepEqual(saved(), {});
    assert.deepEqual(await first.getChildren(), []);
    assert.equal(first.tree.title, 'Solution Explorer');
    // A closed slot is reused; a view of the whole solution.
    const again = await d.run('newSolutionExplorerView', { solution });
    assert.equal(again.slot, 1);
    const top = await rootOf(again);
    assert.ok(top.kind === 'solution' && same(top.solution, solution), 'rooted at the solution');
    assert.ok((await names(again)).includes('Sources'));
  } finally {
    d.restore();
    for (const slot of [1, 2, 3]) await vscode.commands.executeCommand(`ms.closeView${slot}`);
  }
};
