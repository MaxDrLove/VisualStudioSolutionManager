// MSBuild Structured Log Viewer and "Build with Binary Log": builds Lib with -bl into Lib/obj, opens the log in the
// designer, expands the tree, searches the Csc task, reveals a result, checks the project evaluation (global
// properties, properties, items) and navigates to the source; the generated log is deleted at the end.
module.exports = async ({ assert, vscode, Window, file, click, change, press, solution, until, check }) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const lib = file('Lib', 'Lib.csproj');
  // Earlier modules may have built Lib already: a newer source makes the build compile again (Csc runs).
  const now = new Date();
  fs.utimesSync(file('Lib', 'Class1.cs'), now, now);
  const log = await vscode.commands.executeCommand('ms.buildWithBinaryLog', { solution, project: lib });
  check('Build with Binary Log');
  try {
    assert.ok(log && fs.existsSync(log), `binary log written: ${log}`);
    assert.equal(path.dirname(log).toLowerCase(), file('Lib', 'obj').toLowerCase());
    assert.match(path.basename(log), /^Lib-\d{8}-\d{6}\.binlog$/);
    // The log opens in the designer once the build is done.
    const key = `editor:ms.binlog:${log.toLowerCase()}`;
    let window;
    await until(() => (window = Window.all.get(key)), `binlog designer not opened; open: ${[...Window.all.keys()].join(', ')}`);
    await until(async () => { await window.idle(); return window.state?.summary; }, 'log summary', 120000);
    const { summary } = window.state;
    assert.equal(summary.succeeded, true, JSON.stringify(summary));
    assert.equal(summary.errors, 0);
    assert.ok(summary.projects >= 1 && summary.targets > 10 && summary.tasks > 5 && summary.evaluations >= 1, JSON.stringify(summary));
    assert.ok(window.text.includes('Lib.csproj'), 'root rows rendered');

    // Lazily loaded tree: expanding the project loads its targets. The log has two Lib.csproj builds: the implicit
    // restore of dotnet build, then the build itself (the one with the most targets).
    const projectRow = window.state.rows.filter(r => r.kind === 'project' && r.text === 'Lib.csproj').sort((a, b) => b.count - a.count)[0];
    assert.ok(projectRow && projectRow.count > 0, JSON.stringify(window.state.rows.slice(0, 10)));
    const before = window.state.rows.length;
    await click(window, `toggle-${projectRow.id}`);
    assert.ok(window.state.rows.length > before, 'children loaded');
    const targets = window.state.rows.filter(r => r.depth === 1 && r.kind === 'target');
    assert.ok(targets.some(t => t.text === 'CoreCompile') && targets.some(t => t.text === 'CheckSelection'), targets.map(t => t.text).join());
    assert.ok(targets.some(t => t.duration > 0), 'durations');
    await click(window, `toggle-${projectRow.id}`);
    assert.equal(window.state.rows.length, before, 'collapsed');

    // Project node: global properties and the evaluation (properties and items) recorded in the log.
    await click(window, `node-${projectRow.id}`);
    const project = window.state.details;
    assert.equal(project.node.id, projectRow.id);
    assert.ok(project.globals?.some(([name]) => name === 'Configuration'), JSON.stringify(project.globals));
    assert.ok(project.properties?.some(([name, value]) => name === 'TargetFramework' && /^net\d+\.0$/.test(value)), 'evaluated properties');
    assert.ok(project.items?.some(group => group.type === 'Compile' && group.items.some(item => /Class1\.cs$/.test(item.include))), 'evaluated items');
    await click(window, 'tab-properties');
    await change(window, 'details-filter', 'TargetFramework');
    assert.ok(window.text.includes('TargetFramework'), 'properties tab');

    // Search: the Csc task, revealed in the tree with its ancestors expanded.
    await change(window, 'search', 'Csc');
    await click(window, 'search-button');
    const search = window.state.search;
    assert.ok(search && search.total > 0, JSON.stringify(search));
    const csc = search.results.findIndex(r => r.kind === 'task' && r.text === 'Csc');
    assert.ok(csc >= 0, search.results.map(r => `${r.kind}:${r.text}`).join());
    // Enter on a search result (keyboard) selects it like a click.
    await press(window, `result-${csc}`, 'Enter');
    const task = window.state.details;
    assert.equal(window.state.selected, search.results[csc].id);
    assert.deepEqual(task.path.map(p => p.kind).slice(-3), ['project', 'target', 'task']);
    assert.ok(window.state.rows.some(r => r.id === task.node.id && r.depth === 2), 'revealed in the tree');
    assert.ok(task.node.file && /\.targets$/i.test(task.node.file), task.node.file);
    // Go to Source opens the .targets file that declares the task.
    await click(window, 'goto-source');
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === task.node.file.toLowerCase(), 'task source opened');
    // Breadcrumbs select the ancestors.
    const target = task.path.at(-2);
    await click(window, `path-${target.id}`);
    assert.equal(window.state.details.node.kind, 'target');
    assert.equal(window.state.details.node.text, 'CoreCompile');

    // "Open Binary Log" with a file reveals the same designer; Reload reads the log again.
    assert.equal(await vscode.commands.executeCommand('ms.openBinaryLog', { solution, file: log }), log);
    check('Open Binary Log');
    await click(window, 'reload');
    assert.ok(window.state.summary && !window.state.search && window.state.selected === null, 'reloaded');
    window.close();
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    if (log) for (let attempt = 0; attempt < 20 && fs.existsSync(log); attempt++) {
      try { fs.rmSync(log); } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
    }
  }
  assert.ok(!fs.existsSync(log), 'generated log deleted');
};
