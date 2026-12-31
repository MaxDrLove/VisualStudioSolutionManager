// Analyzers manager: rule catalog read through Roslyn from the SDK analyzers, a severity written to Lib\.globalconfig
// changes the build result of Lib (CA1822 as error fails the build, back to not set passes), project switches per
// configuration, and an explicit Analyzer item added (drlove.addAnalyzer) then removed from the window.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const build = project => new Promise(resolve => execFile('dotnet', ['build', project, '-nologo', '-v:q', '-clp:NoSummary'],
  { cwd: path.dirname(project), maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: `${stdout}${stderr}` })));

module.exports = async ({ assert, vscode, explorer, file, read, project, open, click, change, until, solution }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const calc = file('Lib', 'AnalysisCalc.cs');
  const global = file('Lib', '.globalconfig');
  const tools = file('analysis-tools');
  fs.writeFileSync(calc, 'namespace Lib;\r\ninternal class AnalysisCalc\r\n{\r\n    public int Twice(int x) => x * 2;\r\n}\r\n');
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  try {
    const window = await open('manageAnalyzers', `analyzers:${libFile.toLowerCase()}`, await project('Lib'));
    const rule = id => window.state.rules.find(r => r.id === id);

    // ===== Rules: catalog of the SDK analyzers =====
    assert.equal(window.state.language, 'cs');
    const netAnalyzers = window.state.assemblies.find(a => a.name === 'Microsoft.CodeAnalysis.NetAnalyzers');
    assert.ok(netAnalyzers && netAnalyzers.origin === 'SDK' && netAnalyzers.rules > 100, 'SDK .NET analyzers with their rules');
    assert.ok(!window.state.assemblies.some(a => a.name === 'Microsoft.CodeAnalysis.CSharp.CodeStyle'), 'no code style analyzers without EnforceCodeStyleInBuild');
    const ca1822 = rule('CA1822');
    assert.ok(ca1822, 'CA1822 in the catalog');
    assert.equal(ca1822.category, 'Performance');
    assert.match(ca1822.helpLink, /ca1822/i);
    assert.equal(ca1822.configured, null);
    assert.notEqual(ca1822.effective, 'error');

    // ===== Severity written to a new Lib\.globalconfig fails the build =====
    const target = window.state.targets.find(t => same(t.path, global));
    assert.ok(target && !target.exists && target.global, '.globalconfig proposed as a new target');
    await change(window, 'search', 'CA1822');
    await change(window, 'target', target.path);
    assert.ok(same(window.state.target, global));
    await change(window, 'severity-CA1822', 'error');
    assert.match(fs.readFileSync(global, 'utf8'), /^is_global = true\r?\n[\s\S]*^dotnet_diagnostic\.CA1822\.severity = error$/m);
    assert.equal(rule('CA1822').configured, 'error');
    assert.equal(rule('CA1822').effective, 'error', 'effective severity follows the global config');
    let result = await build(libFile);
    assert.notEqual(result.code, 0, `build fails with CA1822 as error:\n${result.output}`);
    assert.match(result.output, /error CA1822/);

    // Not set: the key is removed and the build passes again.
    await change(window, 'severity-CA1822', null);
    assert.doesNotMatch(fs.readFileSync(global, 'utf8'), /CA1822/);
    assert.equal(rule('CA1822').configured, null);
    result = await build(libFile);
    assert.equal(result.code, 0, `build passes once CA1822 is not set:\n${result.output}`);

    // ===== Settings: project switches, for all configurations or one =====
    await click(window, 'tab-settings');
    await change(window, 'settings-edit-EnforceCodeStyleInBuild', 'true');
    assert.match(read('Lib', 'Lib.csproj'), /<EnforceCodeStyleInBuild>true<\/EnforceCodeStyleInBuild>/);
    assert.equal(window.state.settings.find(s => s.name === 'EnforceCodeStyleInBuild').value, 'true');
    const codeStyle = window.state.assemblies.find(a => a.name === 'Microsoft.CodeAnalysis.CSharp.CodeStyle');
    assert.ok(codeStyle && codeStyle.origin === 'SDK', 'code style analyzers added by EnforceCodeStyleInBuild');
    assert.ok(window.state.rules.some(r => r.id === 'IDE0005'), 'IDE rules in the catalog');
    const release = window.state.choices.find(c => c.configuration.configurationName === 'Release');
    await change(window, 'scope', release.value);
    await change(window, 'settings-edit-AnalysisLevel', 'latest-recommended');
    assert.match(read('Lib', 'Lib.csproj'), /Condition="[^"]*Release[^"]*"[^>]*>\s*<AnalysisLevel>latest-recommended<\/AnalysisLevel>/);
    await change(window, 'settings-edit-AnalysisLevel', null);
    assert.doesNotMatch(read('Lib', 'Lib.csproj'), /AnalysisLevel/);
    await change(window, 'scope', '');
    await change(window, 'settings-edit-EnforceCodeStyleInBuild', null);
    assert.doesNotMatch(read('Lib', 'Lib.csproj'), /EnforceCodeStyleInBuild/);

    // ===== Analyzer assemblies: Add Analyzer (command) and Remove (window) =====
    // A copy of a framework analyzer would lose the SDK conflict resolution against the same file name: use the
    // Blazor analyzers of the ASP.NET Core targeting pack, which this plain SDK project does not reference.
    const regex = window.state.assemblies.find(a => a.name === 'System.Text.RegularExpressions.Generator');
    assert.ok(regex && regex.origin === 'Framework' && regex.generators > 0, 'framework generator listed');
    const packs = path.resolve(path.dirname(regex.path), '..', '..', '..', '..', '..');
    const aspNet = path.join(packs, 'Microsoft.AspNetCore.App.Ref');
    const source = fs.readdirSync(aspNet).sort().reverse()
      .map(version => path.join(aspNet, version, 'analyzers', 'dotnet', 'cs', 'Microsoft.AspNetCore.Components.Analyzers.dll'))
      .find(candidate => fs.existsSync(candidate));
    assert.ok(source, `Blazor analyzers in ${aspNet}`);
    fs.mkdirSync(tools, { recursive: true });
    const copy = path.join(tools, path.basename(source));
    fs.copyFileSync(source, copy);
    await vscode.commands.executeCommand('drlove.addAnalyzer', { solution, project: libFile, file: copy });
    assert.match(read('Lib', 'Lib.csproj'), /<Analyzer Include="[^"]*analysis-tools[\\/]Microsoft\.AspNetCore\.Components\.Analyzers\.dll"\s*\/>/);
    await click(window, 'tab-assemblies');
    await click(window, 'refresh');
    const index = window.state.assemblies.findIndex(a => a.origin === 'Project' && same(a.path, copy));
    assert.ok(index >= 0, `Analyzer item listed: ${window.state.assemblies.map(a => `${a.name} ${a.origin}`).join(', ')}`);
    assert.ok(window.state.assemblies[index].explicit && window.state.assemblies[index].rules > 0, 'rules of the added analyzer');
    assert.ok(window.state.rules.some(r => r.id === 'BL0005' && r.assembly === index), 'BL rules in the catalog');
    await click(window, `assembly-${index}`);
    await click(window, 'remove');
    await click(window, 'confirm-ok');
    await until(() => !/<Analyzer /.test(read('Lib', 'Lib.csproj')), 'Analyzer item removed');
    await window.idle();
    assert.ok(!window.state.assemblies.some(a => a.origin === 'Project'), 'Analyzer item no longer listed');
    assert.equal(read('Lib', 'Lib.csproj').replace(/\s+/g, ''), original.replace(/\s+/g, ''), 'project file back to its original content');

    await click(window, 'close');
    assert.ok(window.closed);
  } finally {
    for (const entry of [calc, global, tools]) fs.rmSync(entry, { recursive: true, force: true });
    if (read('Lib', 'Lib.csproj') !== original) fs.writeFileSync(libFile, original);
    explorer.refresh();
  }
};
