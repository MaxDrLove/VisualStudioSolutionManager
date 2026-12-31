// Project Property Pages window and the docked Properties window (file properties applied immediately).
// Lib.csproj is restored at the end so that the following modules start from the fixture.
const fs = require('node:fs');

module.exports = async ({ assert, vscode, explorer, Window, file, read, project, item, open, click, change, check, until, evaluate, solution }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const initial = read('Lib', 'Lib.csproj');
  try {
    await verify({ assert, vscode, explorer, Window, file, read, project, item, open, click, change, check, until, evaluate, solution });
  } finally {
    for (const window of [...Window.all.values()]) if (window.panel) window.close();
    fs.writeFileSync(libFile, initial);
    explorer.refresh();
  }
};

async function verify({ assert, vscode, explorer, Window, file, read, project, item, open, click, change, check, until, evaluate, solution }) {
  const lib = await project('Lib');
  const libFile = file('Lib', 'Lib.csproj');

  // ===== Project Property Pages (.NET) =====
  // Opens on "All Configurations" with the Application page, like Visual Studio.
  const pages = await open('projectProperties', `propertyPages:${libFile.toLowerCase()}`, lib);
  assert.equal(pages.state.scope, null);
  assert.ok(pages.state.configurations.includes('Staging'), 'project configurations listed');
  for (const text of ['Configuration:', 'Platform:', 'Application', 'Assembly name', 'Target framework', 'OK', 'Cancel', 'Apply'])
    assert.ok(pages.text.includes(text), `"${text}" rendered`);
  const before = read('Lib', 'Lib.csproj');

  // Edits stay pending (nothing written) until Apply.
  await change(pages, 'properties-edit-AssemblyName', 'Renamed');
  assert.equal(read('Lib', 'Lib.csproj'), before, 'nothing written before Apply');
  assert.ok(pages.text.includes('Unsaved changes: 1'), 'pending change shown');
  await click(pages, 'apply');
  assert.match(read('Lib', 'Lib.csproj'), /<AssemblyName>Renamed<\/AssemblyName>/);
  assert.equal(pages.state.pages[0].properties.find(p => p.key === 'AssemblyName').value, 'Renamed', 'state reloaded after Apply');

  // Configuration selector: Release, then a boolean property on the Build page, then OK (applies and closes).
  await change(pages, 'configuration', 'Release');
  assert.deepEqual(pages.state.scope, { configurationName: 'Release', platform: pages.state.choices.find(c => c.configurationName === 'Release').platform });
  assert.match(pages.state.evaluated, /^Release \| /);
  await click(pages, 'page-Build');
  assert.ok(pages.text.includes('Optimize code'), 'Build page shown');
  await change(pages, 'properties-edit-AllowUnsafeBlocks', 'true');
  await click(pages, 'ok');
  assert.ok(pages.closed, 'OK closes the window');
  const written = read('Lib', 'Lib.csproj');
  assert.match(written, /Condition="'\$\(Configuration\)\|\$\(Platform\)'\s*==\s*'Release\|[^']+'"[^>]*>\s*<AllowUnsafeBlocks>true<\/AllowUnsafeBlocks>/);
  // Global properties are written without a condition even when a configuration is selected.
  assert.doesNotMatch(written, /Condition="[^"]*Release[^"]*"[^>]*>\s*<AssemblyName>/);

  // Add Property (custom MSBuild property) through the action, then remove it again with <inherit>.
  const again = await open('projectProperties', `propertyPages:${libFile.toLowerCase()}`, lib);
  assert.equal(await again.invoke('addProperty', { name: 'MyCustomFlag' }), 'MyCustomFlag');
  assert.ok(again.state.pages.some(p => p.properties.some(property => property.key === 'MyCustomFlag')), 'custom property listed');
  await again.invoke('apply', { changes: [{ scope: null, key: 'MyCustomFlag', value: 'yes' }] });
  assert.match(read('Lib', 'Lib.csproj'), /<MyCustomFlag>yes<\/MyCustomFlag>/);
  await again.invoke('apply', { changes: [{ scope: null, key: 'MyCustomFlag', value: null }] });
  assert.doesNotMatch(read('Lib', 'Lib.csproj'), /MyCustomFlag/);
  await assert.rejects(again.invoke('addProperty', { name: '1 bad' }), /Invalid property name/);
  // Cancel without pending changes closes immediately.
  await click(again, 'cancel');
  assert.ok(again.closed, 'Cancel closes the window');

  // The quick pick versions stay available with drlove.dialogStyle = "quickPick".
  await vscode.workspace.getConfiguration('drlove').update('dialogStyle', 'quickPick', vscode.ConfigurationTarget.Global);
  try {
    const shown = vscode.window.showQuickPick;
    let title;
    vscode.window.showQuickPick = async (items, options) => { title = options?.title; return undefined; };
    try {
      await vscode.commands.executeCommand('drlove.projectProperties', await project('Lib'));
    } finally {
      vscode.window.showQuickPick = shown;
    }
    assert.equal(title, 'Properties — Lib');
    assert.ok(!Window.all.has(`propertyPages:${libFile.toLowerCase()}`), 'no window in quick pick mode');
  } finally {
    await vscode.workspace.getConfiguration('drlove').update('dialogStyle', undefined, vscode.ConfigurationTarget.Global);
  }
  check('quick pick fallback');

  // ===== Properties window (docked view) =====
  const data = await item('Lib', 'data.json');
  const properties = await open('fileProperties', 'properties', data);
  await until(() => properties.state?.name === 'data.json', 'Properties window shows data.json');
  await properties.idle();
  for (const text of ['data.json', 'File Properties', 'Build Action', 'Copy to Output Directory', 'Full Path'])
    assert.ok(properties.text.includes(text), `"${text}" rendered in the Properties window`);
  // Values are applied immediately, like Visual Studio.
  await change(properties, 'properties-edit-CopyToOutputDirectory', 'PreserveNewest');
  assert.match(read('Lib', 'Lib.csproj'), /<None Update="data\.json">\s*<CopyToOutputDirectory>PreserveNewest<\/CopyToOutputDirectory>/);
  await change(properties, 'properties-edit-type', 'Content');
  await until(async () => (await evaluate(solution, libFile)).files.some(f => f.path.endsWith('data.json') && f.kind === 'Content'), 'data.json became Content');

  // Following the Solution Explorer selection: the project shows its project properties.
  await explorer.view.reveal(await project('Lib'), { select: true, focus: true });
  await until(() => properties.state?.kind === 'project', 'Properties window follows the selection');
  await properties.idle();
  assert.ok(properties.text.includes('Project File') && properties.text.includes('Lib.csproj'), 'project properties rendered');
  // The Property Pages button opens the project's Property Pages.
  await click(properties, 'property-pages');
  await until(() => Window.all.has(`propertyPages:${libFile.toLowerCase()}`), 'Property Pages opened from the Properties window');
  await Window.all.get(`propertyPages:${libFile.toLowerCase()}`).idle();
  check('property pages from the Properties window');
  void explorer;
}
