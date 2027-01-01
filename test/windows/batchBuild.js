// Batch Build window: configuration list, Select All / Deselect All, a failing batch (App's unrestorable package) and a
// real Build of Debug | Any CPU once App is excluded from that configuration.
module.exports = async ({ assert, explorer, file, read, open, click, check, solutionNode, solution }) => {
  const fs = require('node:fs');
  const original = { slnx: read('Demo.slnx'), settings: explorer.settings(solution) };
  const batch = await open('batchBuild', `batchBuild:${solution.toLowerCase()}`, await solutionNode());
  const rows = batch.state.rows;
  const total = rows.length;
  for (const text of ['Check the configurations to build:', 'Solution Configuration', 'Platform', 'Projects', 'Debug', 'Release',
    'Build', 'Rebuild', 'Clean', 'Select All', 'Deselect All', 'Close'])
    assert.ok(batch.text.includes(text), `"${text}" rendered`);
  // Only the active configuration is checked by default.
  assert.ok(batch.text.includes(`1 of ${total} configurations selected`), batch.text);
  const debug = rows.findIndex(r => r.configurationName === 'Debug' && r.platform === 'Any CPU');
  assert.ok(debug >= 0, rows.map(r => r.key).join());
  assert.equal(rows[debug].projects, 2, 'Lib and App build in Debug | Any CPU');

  await click(batch, 'select-all');
  assert.ok(batch.text.includes(`${total} of ${total} configurations selected`), batch.text);
  await click(batch, 'deselect-all');
  assert.ok(batch.text.includes(`0 of ${total} configurations selected`), batch.text);
  await click(batch, `row-${debug}`);
  assert.ok(batch.text.includes(`1 of ${total} configurations selected`), batch.text);

  // App cannot restore its "Example" package: the error names the failing configuration and the window stays open.
  const debugAnyCpu = { configurationName: 'Debug', platform: 'Any CPU' };
  await assert.rejects(batch.invoke('build', { configurations: [debugAnyCpu], target: 'Build' }), /Batch Build failed for Debug \| Any CPU/);
  assert.ok(!batch.closed, 'the window stays open after a build');
  await assert.rejects(batch.invoke('build', { configurations: [], target: 'Build' }), /at least one configuration/);

  // Without App in Debug | Any CPU, the Build button builds Lib in that configuration.
  const app = file('App', 'App.csproj');
  const { applyEdit } = require('../../out/ui');
  await applyEdit(explorer, solution, { action: 'setProjectConfiguration', project: app, scope: debugAnyCpu, flag: false });
  await batch.reload();
  await batch.idle();
  assert.equal(batch.state.rows[debug].projects, 1, 'App excluded');
  const result = file('Lib', 'result.txt');
  if (fs.existsSync(result)) fs.rmSync(result);
  // Lib may already be up to date in Debug | Any CPU: without the fast up-to-date check, MSBuild builds it and runs its target.
  const vscode = require('vscode');
  const settings = vscode.workspace.getConfiguration('ms');
  await settings.update('fastUpToDateCheck', false, vscode.ConfigurationTarget.Global);
  try {
    await click(batch, 'build');
  } finally {
    await settings.update('fastUpToDateCheck', undefined, vscode.ConfigurationTarget.Global);
  }
  check('batch build');
  assert.match(fs.readFileSync(result, 'utf8'), /^Debug\|AnyCPU\|/);
  assert.ok(batch.text.includes(`1 of ${total} configurations selected`), 'checks kept after the build');

  // Restore App and close.
  await applyEdit(explorer, solution, { action: 'setProjectConfiguration', project: app, scope: debugAnyCpu, flag: true });
  await explorer.configure(solution, original.settings);
  assert.equal(read('Demo.slnx').replace(/\s+/g, ''), original.slnx.replace(/\s+/g, ''), 'solution restored');
  await click(batch, 'close');
  assert.ok(batch.closed, 'Close closes the window');
};
