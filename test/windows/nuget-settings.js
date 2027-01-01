// NuGet Package Manager Settings window: a package source added to the solution's nuget.config with the Add dialog,
// disabled and enabled again with its check box, a Package Source Mapping pattern, the NuGet Audit level and a
// suppressed advisory in Directory.Build.props, removal with confirmation, the Configuration Files tab and the gear
// button of the NuGet Package Manager window. Only workspace files are edited (they are restored at the end): the
// user-level NuGet.Config must stay unchanged.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, explorer, Window, file, solution, solutionNode, open, click, change, until }) => {
  const config = file('nuget.config');
  const props = file('Directory.Build.props');
  const saved = [config, props].map(f => [f, fs.existsSync(f) ? fs.readFileSync(f) : undefined]);
  const key = `nugetSettings:${solution.toLowerCase()}`;
  const text = f => fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  // Parsed through the module: paths are XML-escaped in the file (the test folder name has an ampersand).
  const { readConfig } = require('../../out/core/NuGetConfig');
  const parsed = () => readConfig(text(config) || '<configuration />');
  const name = 'MS Test Feed';
  let user;
  try {
    const window = await open('nugetSettings', key, await solutionNode());
    for (const label of ['NuGet Package Manager Settings', 'Package Sources', 'Package Source Mapping', 'Audit', 'Configuration Files'])
      assert.ok(window.text.includes(label), `"${label}" rendered`);
    user = window.state.files.find(f => f.level === 'user');
    const userBefore = user && fs.readFileSync(user.path);
    assert.ok(window.state.sources.length, 'inherited sources listed');

    // Add dialog: the source goes to the solution's nuget.config (created when missing).
    const feed = path.join(path.dirname(solution), 'packages-feed');
    await click(window, 'add-source');
    await change(window, 'add-source-dialog-name', name);
    await change(window, 'add-source-dialog-value', feed);
    await click(window, 'add-source-dialog-ok');
    await until(() => parsed().sources.some(s => s.name === name && s.value === feed), 'source not added to nuget.config');
    await until(() => window.state.sources.some(s => s.name === name), 'added source not listed');
    let index = window.state.sources.findIndex(s => s.name === name);
    assert.equal(window.state.sources[index].level, 'folder');
    assert.equal(window.state.sources[index].enabled, true);

    // The check box disables the source in the file that defines it, then enables it again.
    await change(window, `enable-${index}`, false);
    await until(() => parsed().disabled.some(d => d.name === name && d.disabled), 'source not disabled');
    await until(() => window.state.sources.find(s => s.name === name).enabled === false, 'disabled state not shown');
    await change(window, `enable-${index}`, true);
    await until(() => !text(config).includes('disabledPackageSources'), 'source not enabled again');
    await until(() => window.state.sources.find(s => s.name === name).enabled, 'enabled state not shown');

    // Package Source Mapping of the solution's file: a pattern mapped to the new source, then removed.
    await click(window, 'tab-mapping');
    assert.ok(window.text.includes('Package Source Mapping is off for this file'), 'no mapping yet');
    await click(window, 'add-pattern');
    await change(window, 'add-pattern-dialog-pattern', 'Ms.Test.*');
    await change(window, `add-pattern-dialog-source${index}`, true);
    await click(window, 'add-pattern-dialog-ok');
    await until(() => /<packageSource key="MS Test Feed">\s*<package pattern="Ms\.Test\.\*" \/>/.test(text(config)), 'pattern not mapped');
    await until(() => window.state.mappings.length === 1, 'mapping not listed');
    assert.deepEqual(window.state.mappings[0], { pattern: 'Ms.Test.*', sources: [name] });
    await click(window, 'unmap-0');
    await until(() => !text(config).includes('packageSourceMapping'), 'mapping not removed');

    // NuGet Audit properties and suppressed advisories in Directory.Build.props.
    await click(window, 'tab-audit');
    assert.ok(window.text.includes('NuGetAuditLevel') && window.text.includes('NuGetAuditSuppress'), 'audit properties rendered');
    await change(window, 'audit-NuGetAuditLevel', 'moderate');
    await until(() => /<NuGetAuditLevel>moderate<\/NuGetAuditLevel>/.test(text(props)), 'audit level not set');
    await until(() => window.state.audit.values.NuGetAuditLevel === 'moderate', 'audit level not shown');
    const advisory = 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc';
    await click(window, 'suppress');
    await change(window, 'suppress-dialog-url', advisory);
    await click(window, 'suppress-dialog-ok');
    await until(() => text(props).includes(`<NuGetAuditSuppress Include="${advisory}" />`), 'advisory not suppressed');
    await until(() => window.state.audit.suppressions.length === 1, 'suppression not listed');
    await click(window, 'unsuppress-0');
    await change(window, 'audit-NuGetAuditLevel', null);
    await until(() => !/NuGetAudit/.test(text(props)), 'audit settings not removed');

    // Remove asks for confirmation; the file keeps no trace of the source.
    await click(window, 'tab-sources');
    index = window.state.sources.findIndex(s => s.name === name);
    await click(window, `remove-${index}`);
    await click(window, 'confirm-ok');
    await until(() => !text(config).includes(name), 'source not removed');
    await until(() => !window.state.sources.some(s => s.name === name), 'removed source still listed');

    await click(window, 'tab-files');
    assert.ok(window.text.includes(config) || window.text.includes(path.join(path.dirname(config), 'NuGet.Config')), 'solution configuration file listed');
    if (user) assert.ok(fs.readFileSync(user.path).equals(userBefore), 'the user-level NuGet.Config was not changed');
    console.log('windows: nuget settings (add, disable, enable, mapping, audit, suppress, remove) verified');

    // The gear button of the NuGet Package Manager window opens the settings.
    window.close();
    await until(() => !Window.all.has(key), 'settings window not closed');
    const packages = await open('manageSolutionNuGet', `nuget:${solution.toLowerCase()}`, await solutionNode());
    await click(packages, 'settings');
    await until(() => Window.all.has(key), 'gear button did not open the settings');
    await Window.all.get(key).idle();
    packages.close();
  } finally {
    for (const [f, content] of saved) {
      if (content) fs.writeFileSync(f, content);
      else fs.rmSync(f, { force: true });
    }
    explorer.refresh();
  }
};
