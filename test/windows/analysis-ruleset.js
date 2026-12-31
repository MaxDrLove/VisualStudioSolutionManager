// Rule set designer: name and description, rule actions grouped by analyzer with the catalog of Lib, IncludeAll and
// Include elements (comments kept), the projects tab (Use writes CodeAnalysisRuleSet; the build of Lib honors the rule
// set) and Migrate to .globalconfig from the designer (the build result is unchanged, the project no longer uses the
// rule set) and from the drlove.migrateRuleSet command (default destination <name>.globalconfig when .globalconfig exists).
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const build = project => new Promise(resolve => execFile('dotnet', ['build', project, '-nologo', '-v:q', '-clp:NoSummary'],
  { cwd: path.dirname(project), maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: `${stdout}${stderr}` })));

module.exports = async ({ assert, vscode, explorer, Window, file, read, infos, until, click, change, designer, solution, check }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const calc = file('Lib', 'RuleSetCalc.cs');
  const ruleSet = file('Lib', 'Analysis.ruleset');
  const base = file('Lib', 'Base.ruleset');
  const global = file('Lib', '.globalconfig');
  const second = file('Lib', 'Analysis.globalconfig');
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const documentOf = name => vscode.workspace.textDocuments.find(d => same(d.uri.fsPath, name));
  const text = () => documentOf(ruleSet).getText();
  // Prompt buttons: the page runs the action once the dialog promise resolves, after the click is acknowledged.
  const submit = async (window, id, done) => {
    await click(window, id);
    await until(done, `#${id} in ${window.key} not applied`);
    await window.idle();
    check(`#${id}`);
  };
  // Dialogs shown after an action (the migration preview): retries the input until the dialog is there.
  const whenShown = async (window, message) => {
    await until(async () => {
      await window.send(message);
      const missing = window.errors.filter(e => /No element #/.test(e));
      if (!missing.length) return true;
      window.errors.splice(0, window.errors.length, ...window.errors.filter(e => !/No element #/.test(e)));
      return false;
    }, `dialog for ${JSON.stringify(message)}`);
    check(JSON.stringify(message));
  };

  fs.writeFileSync(calc, 'namespace Lib;\r\ninternal class RuleSetCalc\r\n{\r\n    public int Twice(int x) => x * 2;\r\n}\r\n');
  fs.writeFileSync(ruleSet, [
    '<?xml version="1.0" encoding="utf-8"?>', '<!-- Team rules -->', '<RuleSet Name="Analysis" Description="Test rules" ToolsVersion="17.0">',
    '  <Rules AnalyzerId="Microsoft.CodeAnalysis.NetAnalyzers" RuleNamespace="Microsoft.CodeAnalysis.NetAnalyzers">', '    <!-- performance -->',
    '    <Rule Id="CA1822" Action="Warning" />', '  </Rules>', '</RuleSet>', ''
  ].join('\r\n'));
  fs.writeFileSync(base, [
    '<?xml version="1.0" encoding="utf-8"?>', '<RuleSet Name="Base" ToolsVersion="17.0">',
    '  <Rules AnalyzerId="Microsoft.CodeAnalysis.NetAnalyzers" RuleNamespace="Microsoft.CodeAnalysis.NetAnalyzers">',
    '    <Rule Id="CA1050" Action="Info" />', '  </Rules>', '</RuleSet>', ''
  ].join('\r\n'));
  try {
    const window = await designer(ruleSet, 'drlove.ruleSet');
    assert.equal(window.state.invalid, null);
    assert.deepEqual([window.state.ruleSetName, window.state.description], ['Analysis', 'Test rules']);
    assert.equal(window.state.groups[0].analyzerId, 'Microsoft.CodeAnalysis.NetAnalyzers');
    await until(() => window.state.rulesLoaded || window.state.rulesError, 'analyzer rules loaded', 240000);
    await window.idle();
    check('load rules');
    assert.equal(window.state.rulesError, null);
    assert.ok(same(window.state.project, libFile));
    const rules = window.state.groups.flatMap(g => g.rules);
    const ca1822 = rules.find(r => r.id === 'CA1822');
    assert.ok(ca1822 && ca1822.action === 'Warning' && ca1822.category === 'Performance' && ca1822.title, 'CA1822 with the catalog title');
    assert.ok(rules.length > 100 && window.state.groups.length > 1, 'rules of the catalog grouped by analyzer');
    assert.equal(rules.filter(r => r.id === 'CA1822').length, 1, 'each rule once');

    // ===== Rules =====
    await change(window, 'search', 'CA18');
    await change(window, 'action-CA1822', 'Error');
    const ca1805 = window.state.groups.find(g => g.rules.some(r => r.id === 'CA1805'));
    await change(window, 'action-CA1805', 'Hidden');
    assert.match(text(), /<!-- performance -->\r\n    <Rule Id="CA1822" Action="Error" \/>/);
    assert.match(text(), new RegExp(`<Rules AnalyzerId="${ca1805.analyzerId.replace(/\./g, '\\.')}"[^>]*>[\\s\\S]*<Rule Id="CA1805" Action="Hidden" \\/>`));
    assert.equal(window.state.groups.flatMap(g => g.rules).find(r => r.id === 'CA1805').action, 'Hidden');
    await change(window, 'action-CA1805', null);
    assert.doesNotMatch(text(), /CA1805/);
    await change(window, 'ruleset-name', 'Analysis rules');
    await change(window, 'ruleset-description', 'Rules of the team');
    assert.match(text(), /^<\?xml[^\r\n]*\r\n<!-- Team rules -->\r\n<RuleSet Name="Analysis rules" Description="Rules of the team" ToolsVersion="17.0">/);

    // ===== Includes =====
    await click(window, 'tab-includes');
    await change(window, 'include-all', 'Info');
    await click(window, 'add-include');
    await change(window, 'include-path', 'Base.ruleset');
    await change(window, 'include-action', 'Warning');
    await submit(window, 'include-ok', () => window.state.includes.length === 1);
    assert.deepEqual(window.state.includes.map(i => [i.path, i.action, i.exists]), [['Base.ruleset', 'Warning', true]]);
    await change(window, 'include-0-action', 'Error');
    assert.match(text(), /<IncludeAll Action="Info" \/>/);
    assert.match(text(), /<Include Path="Base\.ruleset" Action="Error" \/>/);
    await click(window, 'include-0-open');
    await until(() => Window.all.get(`editor:drlove.ruleSet:${base.toLowerCase()}`), 'included rule set opened with the designer');
    assert.ok(await documentOf(ruleSet).save());

    // ===== Projects: Use writes CodeAnalysisRuleSet; the build honors the rule set =====
    await click(window, 'tab-projects');
    await until(() => window.state.usageLoaded || window.state.usageError, 'rule set usage evaluated', 240000);
    await window.idle();
    check('usage');
    assert.equal(window.state.usageError, null);
    assert.ok(window.state.usage.some(p => p.name === 'Lib' && !p.matches));
    await click(window, 'use-Lib');
    assert.match(read('Lib', 'Lib.csproj'), /<CodeAnalysisRuleSet>Analysis\.ruleset<\/CodeAnalysisRuleSet>/);
    assert.ok(window.state.usage.find(p => p.name === 'Lib').matches, 'Lib uses the rule set');
    let result = await build(libFile);
    assert.notEqual(result.code, 0, `CA1822 as error through the rule set:\n${result.output}`);
    assert.match(result.output, /error CA1822/);

    // ===== Migrate to .globalconfig (designer) =====
    await click(window, 'migrate');
    await whenShown(window, { change: 'migration-target', value: '.globalconfig' });
    await submit(window, 'migration-ok', () => infos.some(m => m.includes('Analysis.ruleset') && m.includes('Lib')));
    const migrated = fs.readFileSync(global, 'utf8').split(/\r?\n/);
    for (const line of ['# Converted from Analysis.ruleset', 'is_global = true', 'dotnet_analyzer_diagnostic.severity = suggestion',
      'dotnet_diagnostic.CA1050.severity = error', 'dotnet_diagnostic.CA1822.severity = error'])
      assert.ok(migrated.includes(line), `${line} in:\n${migrated.join('\n')}`);
    assert.doesNotMatch(read('Lib', 'Lib.csproj'), /CodeAnalysisRuleSet|GlobalAnalyzerConfigFiles/, 'the project uses the discovered .globalconfig');
    assert.ok(!window.state.usage.find(p => p.name === 'Lib').matches);
    await until(() => vscode.window.activeTextEditor && same(vscode.window.activeTextEditor.document.uri.fsPath, global), '.globalconfig opened');
    result = await build(libFile);
    assert.notEqual(result.code, 0, `CA1822 as error through the .globalconfig:\n${result.output}`);
    assert.match(result.output, /error CA1822/);

    // ===== Migrate to .globalconfig (command): .globalconfig exists, so <name>.globalconfig =====
    infos.splice(0);
    await vscode.commands.executeCommand('drlove.migrateRuleSet', { solution, file: ruleSet });
    check('drlove.migrateRuleSet');
    await whenShown(window, { click: 'migration-ok' });
    await until(() => infos.some(m => m.includes('Analysis.globalconfig')), 'migrated to Analysis.globalconfig');
    await window.idle();
    assert.ok(fs.readFileSync(second, 'utf8').includes('dotnet_diagnostic.CA1822.severity = error'));
  } finally {
    for (const window of [...Window.all.values()]) if (window.panel) window.close();
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.uri.scheme === 'file') await document.save();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const entry of [calc, ruleSet, base, global, second]) fs.rmSync(entry, { force: true });
    if (read('Lib', 'Lib.csproj') !== original) fs.writeFileSync(libFile, original);
    explorer.refresh();
  }
};
