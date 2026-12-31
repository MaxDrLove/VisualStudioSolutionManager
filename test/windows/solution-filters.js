// Solution filters (.slnf): the Edit Solution Filter window (check boxes by solution folder, Select All / None,
// Add Dependencies, Save As... / Save), Load Direct Dependencies / Load Entire Dependency Tree, Hide Unloaded Projects
// and Update Solution Filter. Tool is added for the test: App -> Lib -> Tool.
const fs = require('node:fs');
const path = require('node:path');
const { dialogs, snapshot } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, vscode, explorer, file, read, solution, solutionNode, project, children, labelText, infos, errors, open, click, change, until } = helpers;
  const filter = file('Demo.slnf');
  const restore = snapshot([solution, file('Lib', 'Lib.csproj'), filter], [file('Tool')]);
  const d = dialogs(helpers);
  const projectsOf = () => JSON.parse(read('Demo.slnf')).solution.projects.map(p => p.replace(/\\/g, '/')).sort();
  const inFilter = name => project(name, 'Demo.slnf');
  const id = (window, name) => window.state.projects.find(p => p.name === name).id;
  const selected = (window, count) => assert.ok(window.text.includes(`${count} of 3 projects selected`), `${count} of 3 selected: ${window.text}`);
  try {
    fs.mkdirSync(file('Tool'));
    fs.writeFileSync(file('Tool', 'Tool.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
    fs.writeFileSync(file('Lib', 'Lib.csproj'), read('Lib', 'Lib.csproj')
      .replace(/<\/Project>\s*$/, '  <ItemGroup><ProjectReference Include="../Tool/Tool.csproj" /></ItemGroup>\n</Project>\n'));
    fs.writeFileSync(solution, read('Demo.slnx').replace('</Solution>', '  <Project Path="Tool/Tool.csproj" />\n</Solution>'));
    explorer.refresh();

    // ===== Edit Solution Filter on the solution: every project checked, Save only into an open filter =====
    const edit = await open('editSolutionFilter', `solutionFilter:${solution.toLowerCase()}`, { solution });
    assert.equal(edit.state.filter, null);
    assert.ok(edit.text.includes('not opened through a solution filter'), 'the solution is not filtered');
    selected(edit, 3);
    for (const name of ['Sources', 'Applications', 'App', 'Lib', 'Tool']) assert.ok(edit.text.includes(name), `${name} listed`);
    await click(edit, 'select-none');
    selected(edit, 0);
    // A solution folder checks the projects it contains (App and Lib are in /Sources/Applications/).
    await change(edit, edit.state.tree.find(n => n.name === 'Sources').id, true);
    selected(edit, 2);
    await click(edit, 'select-all');
    selected(edit, 3);
    // Add Dependencies checks the whole dependency tree of the checked projects (Lib directly, Tool through Lib).
    await click(edit, 'select-none');
    await change(edit, id(edit, 'App'), true);
    await click(edit, 'dependencies');
    // The page checks the dependencies when the action result arrives: an empty request returns the page text after it.
    await until(async () => (await edit.send({}), edit.text.includes('2 dependencies added.')), 'dependencies reported')
      .catch(error => { throw new Error(`${error.message}; page: ${edit.text}; errors: ${errors.join(' | ')}`); });
    selected(edit, 3);
    // Save As... writes a new .slnf with the checked projects and opens it.
    await click(edit, 'select-none');
    await change(edit, id(edit, 'App'), true);
    d.save(/^Save Filter$/, filter);
    await click(edit, 'save-as');
    d.settle('Save As solution filter');
    assert.ok(edit.closed, 'Save As closes the window');
    assert.deepEqual(projectsOf(), ['App/App.csproj']);
    assert.equal(path.resolve(path.dirname(filter), JSON.parse(read('Demo.slnf')).solution.path).toLowerCase(), solution.toLowerCase());

    // ===== Projects outside the filter are unloaded =====
    assert.equal((await inFilter('App')).kind, 'project');
    for (const name of ['Lib', 'Tool']) {
      const node = await inFilter(name);
      assert.equal(node.kind, 'unloaded', `${name} unloaded`);
      assert.ok(node.flags.includes('outsideFilter') && node.flags.includes('inFilter'), `${name} flags: ${node.flags}`);
    }

    // ===== Load Direct Dependencies / Load Entire Dependency Tree =====
    assert.equal(await d.run('loadDirectDependencies', await inFilter('App')), 1);
    assert.equal((await inFilter('Lib')).kind, 'project', 'direct dependency loaded');
    assert.equal((await inFilter('Tool')).kind, 'unloaded', 'indirect dependency not loaded');
    await explorer.configure(filter, { ...explorer.settings(filter), loaded: [], unloaded: [] });
    assert.equal(await d.run('loadDependencyTree', await inFilter('App')), 2);
    assert.equal((await inFilter('Lib')).kind, 'project');
    assert.equal((await inFilter('Tool')).kind, 'project', 'whole dependency tree loaded');
    assert.equal(await d.run('loadDirectDependencies', await inFilter('App')), 0);
    assert.ok(infos.some(message => /already loaded/.test(message)), 'nothing left to load is reported');
    // From an unloaded project: the project and its dependencies are loaded.
    await explorer.configure(filter, { ...explorer.settings(filter), loaded: [], unloaded: [] });
    assert.equal(await d.run('loadDirectDependencies', await inFilter('Lib')), 2);
    assert.equal((await inFilter('Tool')).kind, 'project');

    // ===== Hide Unloaded Projects (and the solution folders it leaves empty) =====
    await explorer.configure(filter, { ...explorer.settings(filter), loaded: [], unloaded: [] });
    await d.run('hideUnloadedProjects');
    assert.ok(explorer.hideUnloaded);
    const top = (await children(await solutionNode('Demo.slnf'))).map(labelText);
    assert.ok(!top.includes('Lib') && !top.includes('Tool') && top.includes('Sources'), `hidden: ${top}`);
    assert.equal((await project('Lib')).kind, 'project', 'loaded projects of other solutions stay visible');
    await d.run('showUnloadedProjects');
    assert.ok(!explorer.hideUnloaded);
    assert.equal((await inFilter('Lib')).kind, 'unloaded', 'unloaded projects shown again');

    // ===== Update Solution Filter: the loaded projects become the filter =====
    await d.fails(/not opened through a solution filter/, 'updateSolutionFilter', { solution });
    await d.run('loadDirectDependencies', await inFilter('App'));
    assert.equal((await d.run('updateSolutionFilter', { solution: filter })).toLowerCase(), filter.toLowerCase());
    assert.deepEqual(projectsOf(), ['App/App.csproj', 'Lib/Lib.csproj']);
    assert.deepEqual(explorer.settings(filter).loaded ?? [], [], 'projects loaded on top of the filter are now part of it');
    const lib = await inFilter('Lib');
    assert.ok(lib.kind === 'project' && !lib.flags.includes('outsideFilter'), 'Lib is in the filter');

    // ===== Edit Solution Filter on the open filter: Save writes it =====
    const again = await open('editSolutionFilter', `solutionFilter:${filter.toLowerCase()}`, { solution: filter });
    assert.equal(again.state.filter, 'Demo.slnf');
    assert.ok(again.text.includes('Solution filter: Demo.slnf'));
    selected(again, 2);
    await change(again, id(again, 'Tool'), true);
    await change(again, id(again, 'Lib'), false);
    selected(again, 2);
    await click(again, 'save');
    assert.ok(again.closed, 'Save closes the window');
    assert.deepEqual(projectsOf(), ['App/App.csproj', 'Tool/Tool.csproj']);
    assert.equal((await inFilter('Tool')).kind, 'project');
    assert.equal((await inFilter('Lib')).kind, 'unloaded');
    void vscode;
  } finally {
    d.restore();
    await explorer.setHideUnloaded(false);
    await explorer.configure(filter, {});
    restore();
    explorer.opened.delete(filter);
    explorer.setSolution(vscode.Uri.file(solution));
  }
};
