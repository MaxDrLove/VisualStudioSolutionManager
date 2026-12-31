// Project Overview and Project Capabilities on Lib (same window, two tabs) and the "Capabilities" category of the
// docked Properties window for a project node.
module.exports = async ({ assert, project, open, click, change, until, check }) => {
  const lib = await project('Lib');
  const key = `projectOverview:${lib.project.path.toLowerCase()}`;

  const window = await open('projectOverview', key, lib);
  for (const text of ['Project Overview', 'Overview', 'Capabilities', 'SDK-style', 'Microsoft.NET.Sdk', 'Compile', 'TargetFramework'])
    assert.ok(window.text.includes(text), `"${text}" rendered`);
  assert.equal(window.state.language, 'cs');
  assert.equal(window.state.sdkStyle, true);
  assert.ok(window.state.counts.some(c => c.type === 'Compile' && c.count >= 1), 'Compile items counted');
  const names = window.state.capabilities.map(c => c.name);
  for (const capability of ['CSharp', 'Managed', 'AssemblyReferences', 'ProjectReferences'])
    assert.ok(names.includes(capability), `${capability} capability evaluated; got ${names.join(', ')}`);
  assert.equal(window.state.capabilities.find(c => c.name === 'CSharp').description, 'C# project.');
  assert.ok(!window.text.includes('C# project.'), 'overview tab shown first');

  // Capabilities tab, filter.
  await click(window, 'tab-capabilities');
  assert.ok(window.text.includes('C# project.') && window.text.includes('AssemblyReferences'), 'capabilities listed with descriptions');
  await change(window, 'filter', 'csharp');
  assert.ok(window.text.includes('1 capabilities') && !window.text.includes('AssemblyReferences'), 'filtered');
  await change(window, 'filter', '');
  await click(window, 'tab-overview');

  // "Project Capabilities..." reveals the same window on its Capabilities tab.
  const same = await open('projectCapabilities', key, lib);
  assert.equal(same, window, 'one window per project');
  await until(() => window.text.includes('C# project.'), 'Capabilities tab selected');
  await click(window, 'refresh');
  await click(window, 'close');
  assert.ok(window.closed, 'Close closes the window');

  // Docked Properties window: a read-only "Capabilities" category for the project (the node is passed, the tree
  // selection is left alone so that later modules are not affected by the Properties window following it).
  const properties = await open('showProperties', 'properties', lib);
  await until(() => properties.state?.kind === 'project' && properties.state.categories?.some(c => c.name === 'Capabilities'),
    'Capabilities category in the Properties window');
  await properties.idle();
  const category = properties.state.categories.find(c => c.name === 'Capabilities');
  assert.ok(category.rows.some(r => r.label === 'CSharp' && r.editor === 'readonly'), 'CSharp capability row');
  assert.ok(properties.text.includes('Capabilities'), 'category rendered');
  check('Properties window capabilities');
};
