// Configuration Manager window: active configuration, project contexts (mapping, Build), <New...> and <Edit...>.
module.exports = async ({ assert, explorer, read, open, click, change, check, until, solutionNode, solution }) => {
  const NEW = '\u0001new';
  const EDIT = '\u0001edit';
  const original = { slnx: read('Demo.slnx'), settings: explorer.settings(solution) };
  const key = `configurationManager:${solution.toLowerCase()}`;
  const manager = await open('configurationManager', key, await solutionNode());
  for (const text of ['Active solution configuration:', 'Active solution platform:', 'Project contexts', 'Project', 'Configuration', 'Platform',
    'Build', 'Deploy', 'Lib', 'App', 'Close'])
    assert.ok(manager.text.includes(text), `"${text}" rendered`);
  const settled = async (condition, message) => {
    await until(condition, message);
    await manager.idle();
    check(message);
  };

  // Active solution configuration.
  await change(manager, 'active-configuration', 'Release');
  assert.equal(explorer.settings(solution).active.configurationName, 'Release');
  assert.equal(manager.state.active.configurationName, 'Release');
  await change(manager, 'active-configuration', 'Debug');
  assert.equal(explorer.settings(solution).active.configurationName, 'Debug');
  const platform = manager.state.active.platform;

  // Project contexts: map Lib to its Staging configuration and exclude it from the build, then restore.
  const lib = manager.state.projects.findIndex(p => p.name === 'Lib');
  assert.ok(lib >= 0 && manager.state.projects[lib].editable, 'Lib row editable');
  assert.ok(manager.state.projects[lib].choices.some(c => c.configurationName === 'Staging'), 'Lib configurations listed');
  await change(manager, `project-${lib}-configuration`, 'Staging');
  assert.equal(manager.state.projects[lib].row.project.configurationName, 'Staging');
  assert.match(read('Demo.slnx'), /Lib\.csproj[\s\S]*Staging/);
  await change(manager, `project-${lib}-build`, false);
  assert.equal(manager.state.projects[lib].row.build, false);
  assert.match(read('Demo.slnx'), /<Build [^>]*Project="false"/);
  await change(manager, `project-${lib}-build`, true);
  await change(manager, `project-${lib}-configuration`, 'Debug');
  assert.equal(manager.state.projects[lib].row.project.configurationName, 'Debug');
  assert.equal(manager.state.projects[lib].row.build, true);
  assert.doesNotMatch(read('Demo.slnx'), /Staging|Project="false"/);

  // <New...>: a solution configuration copied from Debug, without project configurations.
  await change(manager, 'active-configuration', NEW);
  await change(manager, 'new-configuration-name', 'QA');
  await change(manager, 'new-configuration-source', 'Debug');
  await change(manager, 'new-configuration-create', false);
  await click(manager, 'new-configuration-ok');
  await settled(() => manager.state.buildTypes.includes('QA'), 'QA configuration added');
  assert.match(read('Demo.slnx'), /<BuildType Name="QA"/);
  assert.doesNotMatch(read('Lib', 'Lib.csproj'), /QA/, 'project configurations unchanged');
  await change(manager, 'active-configuration', 'QA');
  assert.equal(explorer.settings(solution).active.configurationName, 'QA');

  // <Edit...>: rename the active configuration (the stored active one follows), then remove it.
  await change(manager, 'active-configuration', EDIT);
  await click(manager, 'edit-item-QA');
  await click(manager, 'edit-rename');
  await change(manager, 'rename-name', 'QA2');
  await click(manager, 'rename-ok');
  await settled(() => manager.state.buildTypes.includes('QA2'), 'QA renamed');
  assert.match(read('Demo.slnx'), /<BuildType Name="QA2"/);
  assert.doesNotMatch(read('Demo.slnx'), /"QA"/);
  assert.equal(explorer.settings(solution).active.configurationName, 'QA2');
  await click(manager, 'edit-item-QA2');
  await click(manager, 'edit-remove');
  await click(manager, 'confirm-ok');
  await settled(() => !manager.state.buildTypes.includes('QA2'), 'QA2 removed');
  assert.doesNotMatch(read('Demo.slnx'), /QA/);
  assert.equal(explorer.settings(solution).active, undefined, 'active configuration reset');
  await click(manager, 'edit-close');

  // Platforms through the actions: add, reject a duplicate, rename, remove.
  const extra = manager.state.known[0];
  await manager.invoke('add', { kind: 'platform', name: extra, source: platform, create: false });
  assert.ok(manager.state.platforms.includes(extra));
  await assert.rejects(manager.invoke('add', { kind: 'platform', name: extra }), /already exists/);
  await manager.invoke('rename', { kind: 'platform', source: extra, name: 'Custom' });
  assert.match(read('Demo.slnx'), /<Platform Name="Custom"/);
  await manager.invoke('remove', { kind: 'platform', name: 'Custom' });
  assert.doesNotMatch(read('Demo.slnx'), /Custom/);
  manager.errors.splice(0);

  // Close, then restore the original state.
  await click(manager, 'close');
  assert.ok(manager.closed, 'Close closes the window');
  await explorer.configure(solution, original.settings);
  assert.equal(read('Demo.slnx').replace(/\s+/g, ''), original.slnx.replace(/\s+/g, ''), 'solution restored');
};
