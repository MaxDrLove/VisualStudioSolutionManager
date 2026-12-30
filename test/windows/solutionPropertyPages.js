// Solution Property Pages window: Startup Project (single / multiple), Project Dependencies, Build Order and Configuration.
module.exports = async ({ assert, vscode, explorer, Window, file, read, project, solutionNode, open, click, change, check, until, evaluate, solution }) => {
  const key = `solutionPropertyPages:${solution.toLowerCase()}`;
  const lib = file('Lib', 'Lib.csproj');
  const app = file('App', 'App.csproj');
  const original = explorer.settings(solution).startup;
  assert.equal((await evaluate(solution, app)).executable, false, 'App is a library');
  assert.equal((await evaluate(solution, lib)).executable, true, 'Lib is a console app');

  // ===== Startup Project =====
  let pages = await open('setStartupProjects', key, await solutionNode());
  assert.equal(pages.panel.title, "Solution 'Demo' Property Pages");
  for (const text of ['Common Properties', 'Startup Project', 'Project Dependencies', 'Build Order', 'Configuration Properties',
    'Single startup project', 'Multiple startup projects', 'Move Up', 'Move Down', 'OK', 'Cancel', 'Apply'])
    assert.ok(pages.text.includes(text), `"${text}" rendered`);
  assert.ok(pages.text.includes('App (does not produce an executable)'), 'library marked');
  await change(pages, 'startup-project', lib);
  assert.ok(pages.text.includes('Unsaved changes: 1'), 'pending change shown');
  assert.deepEqual(explorer.settings(solution).startup, original, 'nothing saved before Apply');
  await click(pages, 'apply');
  assert.deepEqual(explorer.settings(solution).startup, [{ project: lib, action: 'start' }]);

  // Multiple startup projects: Lib = Start without debugging, App = None; OK applies and closes.
  await click(pages, 'startup-multiple');
  await change(pages, 'action-Lib', 'run');
  await click(pages, 'row-App');
  await click(pages, 'move-up');
  assert.ok(pages.text.indexOf('App (does not') < pages.text.lastIndexOf('Lib'), 'App moved before Lib');
  await click(pages, 'ok');
  assert.ok(pages.closed, 'OK closes the window');
  assert.deepEqual(explorer.settings(solution).startup, [{ project: lib, action: 'run' }]);

  // App does not produce an executable: Apply reports the error and keeps the pending change.
  pages = await open('propertyPages', key, await solutionNode());
  assert.ok(pages.text.includes('Start without debugging'), 'multiple startup projects shown');
  await change(pages, 'startup-single', true);
  await change(pages, 'startup-project', app);
  await pages.send({ click: 'apply' });
  await pages.idle();
  assert.ok(pages.errors.some(e => e.includes('App does not produce an executable.')), pages.errors.join(' | '));
  pages.errors.splice(0);
  assert.deepEqual(explorer.settings(solution).startup, [{ project: lib, action: 'run' }]);
  await assert.rejects(pages.invoke('apply', { startup: [{ project: app, action: 'start' }] }), /App does not produce an executable\./);
  await change(pages, 'startup-project', lib);
  await click(pages, 'apply');
  assert.deepEqual(explorer.settings(solution).startup, [{ project: lib, action: 'run' }], 'single project keeps its action');

  // ===== Project Dependencies =====
  // An open window switches to the requested page and project.
  pages = await open('projectDependencies', key, await project('App'));
  assert.ok(pages.text.includes('Depends on:'), 'dependencies page shown');
  assert.ok(pages.text.includes('project reference (always built first)'), 'project reference shown');
  assert.equal(pages.state.projects.find(p => p.name === 'App').references.length, 1);
  // Lib depending on App would create a cycle with App's project reference.
  await change(pages, 'dependency-project', lib);
  await change(pages, 'depends-App', true);
  await pages.send({ click: 'apply' });
  await pages.idle();
  assert.ok(pages.errors.some(e => /Circular dependency/.test(e)), pages.errors.join(' | '));
  pages.errors.splice(0);
  await change(pages, 'depends-App', false);
  assert.ok(!pages.text.includes('Unsaved changes'), 'unchecking restores the original state');
  assert.doesNotMatch(read('Demo.slnx'), /BuildDependency/);
  // An explicit solution dependency in the direction of the reference (the checkbox is disabled in the page).
  await pages.invoke('apply', { dependencies: [{ project: app, projects: [lib] }] });
  assert.match(read('Demo.slnx'), /<BuildDependency Project="Lib\/Lib\.csproj"/);
  assert.ok(pages.state.projects.find(p => p.name === 'App').dependencies.length === 1, 'state reloaded');
  await pages.invoke('apply', { dependencies: [{ project: app, projects: [] }] });
  assert.doesNotMatch(read('Demo.slnx'), /BuildDependency/);
  check('dependencies');

  // ===== Build Order =====
  pages = await open('buildOrder', key, await solutionNode());
  assert.ok(pages.text.includes('Projects build in this order:'), 'build order page shown');
  assert.deepEqual(pages.state.order.map(e => e.name), ['Lib', 'App']);
  assert.ok(pages.text.includes('after Lib'), 'dependencies listed');

  // ===== Configuration =====
  await click(pages, 'page-configuration');
  assert.ok(pages.text.includes('Configuration Manager...'), 'Configuration page shown');
  assert.deepEqual(pages.state.configurations.map(r => r.name).sort(), ['App', 'Lib']);
  assert.ok(pages.text.includes(pages.state.active), 'active configuration shown');

  // Cancel without pending changes closes; opening on a fresh window lands on the requested page.
  await click(pages, 'cancel');
  assert.ok(pages.closed, 'Cancel closes the window');
  pages = await open('buildOrder', key, await solutionNode());
  assert.ok(pages.text.includes('Projects build in this order:'), 'new window opens on Build Order');
  pages.close();

  await explorer.configure(solution, { ...explorer.settings(solution), startup: original });
  await until(() => !Window.all.has(key), 'window closed');
  void vscode;
};
