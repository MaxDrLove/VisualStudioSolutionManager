// Project Compatibility Checker on the fixture solution: App (net8.0) references Lib (the installed SDK's framework),
// a real NU1201 with its explanation, navigation, Problems entry and quick fixes; "Add net8.0 to Lib" is verified by
// MSBuild, then the recheck no longer reports it. The original Lib.csproj of the fixture is restored afterwards.
const fs = require('node:fs');

module.exports = async ({ assert, vscode, file, open, click, change, solutionNode, until, solution }) => {
  const app = file('App', 'App.csproj');
  const lib = file('Lib', 'Lib.csproj');
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const original = fs.readFileSync(lib, 'utf8');
  const framework = /<TargetFramework>([^<]+)</.exec(original)[1];
  const key = `compatibility:${solution.toLowerCase()}`;
  const window = await open('compatibilityChecker', key, await solutionNode());
  const checked = async what => until(async () => {
    await window.idle();
    return window.state.checked && !window.state.checking;
  }, what, 120000);
  const incompatible = () => window.state.findings.findIndex(f => f.code === 'NU1201' && same(f.project, app) && same(f.reference, lib));
  try {
    await checked('solution checked');
    assert.equal(window.state.failure, null);
    assert.equal(window.state.projects, 2);
    assert.ok(window.state.environment.sdks.length > 0, 'installed SDKs');
    let index = incompatible();
    assert.ok(index >= 0, JSON.stringify(window.state.findings.map(f => [f.code, f.projectName, f.reference])));
    const finding = window.state.findings[index];
    assert.equal(finding.severity, 'error');
    assert.equal(finding.category, 'framework');
    assert.ok(same(finding.file, app) && finding.line === 5, `${finding.file}(${finding.line})`);
    assert.ok(finding.explanation.length > 20, 'explanation');
    assert.deepEqual(finding.fixes.map(f => [f.kind, f.value]), [['addFramework', 'net8.0'], ['retarget', framework]]);
    assert.ok(window.state.counts.error >= 1);

    // Problems panel: the finding is reported on App.csproj line 5.
    const problems = vscode.languages.getDiagnostics(vscode.Uri.file(app)).filter(d => d.source === 'Dr.Love');
    assert.ok(problems.some(d => d.code === 'NU1201' && d.range.start.line === 4 && d.severity === vscode.DiagnosticSeverity.Error),
      JSON.stringify(problems.map(d => [d.code, d.range.start.line])));

    // The page: severity tabs, grouping, filter, details and navigation.
    await click(window, 'tab-warning');
    await click(window, 'tab-error');
    await change(window, 'group-by', 'project');
    await change(window, 'filter', 'NU1201');
    await click(window, `finding-${index}`);
    assert.ok(window.text.includes(finding.explanation.slice(0, 20)), 'explanation rendered');
    assert.ok(window.text.includes(finding.fixes[0].label), 'fixes rendered');
    await click(window, 'goto');
    await until(() => same(vscode.window.activeTextEditor?.document.uri.fsPath, app) && vscode.window.activeTextEditor.selection.active.line === 4,
      'App.csproj opened at the reference');
    await change(window, 'filter', '');
    await click(window, 'tab-all');
    await change(window, 'group-by', 'category');

    // Quick fix: add net8.0 to Lib, verified by MSBuild; the recheck no longer reports the incompatibility.
    await click(window, `finding-${index}`);
    await click(window, `fix-${index}-0`);
    await checked('solution checked again');
    const updated = fs.readFileSync(lib, 'utf8');
    assert.ok(updated.includes(`<TargetFrameworks>${framework};net8.0</TargetFrameworks>`), updated);
    assert.ok(!/<TargetFramework>/.test(updated), 'single TargetFramework replaced');
    assert.equal(incompatible(), -1, JSON.stringify(window.state.findings.map(f => [f.code, f.projectName, f.reference])));
    assert.ok(!vscode.languages.getDiagnostics(vscode.Uri.file(app)).some(d => d.source === 'Dr.Love' && d.code === 'NU1201'), 'Problems entry removed');

    // Restore the fixture's Lib.csproj; the check reports NU1201 again.
    fs.writeFileSync(lib, original);
    await click(window, 'recheck');
    await checked('solution checked after restoring Lib');
    index = incompatible();
    assert.ok(index >= 0, 'NU1201 reported again');
  } finally {
    if (fs.readFileSync(lib, 'utf8') !== original) fs.writeFileSync(lib, original);
  }
  await click(window, 'close');
  assert.ok(window.closed, 'Close closes the window');
};
