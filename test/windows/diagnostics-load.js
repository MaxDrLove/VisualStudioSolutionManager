// Project Load Diagnostics: opened on App (only App is analyzed), then on the solution (every project is analyzed),
// with the SDK resolution, the import chain (Directory.Build.props, Shared.targets, SDK imports), the restore state
// with its suggested fix, the environment tab and navigation to the project file.
module.exports = async ({ assert, vscode, explorer, file, open, click, change, project, solutionNode, solution, until }) => {
  const key = `loadDiagnostics:${solution.toLowerCase()}`;
  const app = file('App', 'App.csproj');
  const lib = file('Lib', 'Lib.csproj');
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const row = (window, name) => window.state.projects.find(r => r.name === name);
  const settled = async (window, what, check) => until(async () => {
    await window.idle();
    return check();
  }, what, 180000);

  const window = await open('projectLoadDiagnostics', key, await project('App'));
  await settled(window, 'App analyzed', () => same(window.state.details?.project, app) && !window.state.analyzing);
  const { details, suggestions } = window.state;
  assert.equal(row(window, 'Lib').status, 'notAnalyzed', 'opened on a project: only that project is analyzed');
  assert.ok(['loaded', 'partial'].includes(row(window, 'App').status), row(window, 'App').status);
  assert.ok(row(window, 'App').evaluationMs > 0);
  assert.equal(details.sdkStyle, true);
  assert.ok(details.inspection.sdks.some(sdk => sdk.name === 'Microsoft.NET.Sdk' && sdk.version), JSON.stringify(details.inspection.sdks));
  assert.ok(details.inspection.values.NETCoreSdkVersion, 'SDK version used by MSBuild');
  assert.equal(details.inspection.values.TargetFramework, 'net8.0');
  // Import chain: Directory.Build.props (imported by the SDK props), Shared.targets (imported by App.csproj line 9).
  const imports = details.inspection.imports;
  const directoryBuild = imports.find(i => same(i.file, file('Directory.Build.props')));
  const shared = imports.find(i => same(i.file, file('Shared.targets')));
  assert.ok(directoryBuild && directoryBuild.status === 'imported', 'Directory.Build.props imported');
  assert.ok(shared && shared.status === 'imported' && same(shared.importer, app) && shared.line === 9, JSON.stringify(shared));
  assert.ok(imports.some(i => i.sdk === 'Microsoft.NET.Sdk' && i.status === 'imported'), 'SDK props/targets');
  assert.ok(imports.some(i => i.status === 'condition' && i.condition), 'imports skipped by their condition, with the condition');
  // App's "Example" package cannot be restored: the restore state is reported with a "Restore NuGet Packages" fix.
  assert.ok(['missing', 'failed', 'outdated'].includes(window.state.restoreStatus), window.state.restoreStatus);
  assert.ok(suggestions.some(s => s.action?.kind === 'restore'), JSON.stringify(suggestions));
  for (const text of ['App', 'Lib', 'Microsoft.NET.Sdk', 'net8.0']) assert.ok(window.text.includes(text), `"${text}" rendered`);

  // Imports tab: the chain is rendered; the filter and "show skipped" checkbox narrow it.
  await click(window, 'tab-imports');
  assert.ok(window.text.includes('Directory.Build.props') && window.text.includes('Shared.targets'), window.text.slice(0, 2000));
  await change(window, 'imports-filter', 'Shared.targets');
  assert.ok(window.text.includes(file('Shared.targets')) && !window.text.includes(file('Directory.Build.props')), window.text.slice(0, 3000));
  await change(window, 'imports-filter', '');
  await click(window, 'tab-environment');
  await settled(window, 'environment', () => window.state.environment);
  const environment = window.state.environment;
  assert.ok(environment.sdks.length && environment.inProcess, JSON.stringify(environment).slice(0, 500));
  assert.ok(window.text.includes(environment.sdks[0].version), 'installed SDKs rendered');
  await click(window, 'tab-messages');
  await click(window, 'tab-overview');

  // Navigation: the project file opens in an editor.
  await click(window, 'project-file');
  await until(() => same(vscode.window.activeTextEditor?.document.uri.fsPath, app), 'App.csproj opened');

  // Selecting Lib in the list analyzes it.
  const libIndex = window.state.projects.findIndex(r => r.name === 'Lib');
  await click(window, `project-${libIndex}`);
  await settled(window, 'Lib analyzed', () => same(window.state.details?.project, lib));
  assert.ok(['loaded', 'partial'].includes(row(window, 'Lib').status), row(window, 'Lib').status);
  assert.match(window.state.details.inspection.values.TargetFramework, /^net\d+\.0$/);

  // Opened again on the solution: the same window analyzes every project.
  const again = await open('projectLoadDiagnostics', key, await solutionNode());
  assert.equal(again, window, 'the window is reused');
  await settled(window, 'all projects analyzed', () => !window.state.analyzing && window.state.projects.every(r => !r.loadable || ['loaded', 'partial'].includes(r.status)));
  assert.equal(window.state.projects.filter(r => r.loadable).length, 2);
  await click(window, 'analyze-all');
  assert.ok(window.state.projects.every(r => !r.loadable || r.evaluationMs > 0));

  await click(window, 'close');
  assert.ok(window.closed, 'Close closes the window');
};
