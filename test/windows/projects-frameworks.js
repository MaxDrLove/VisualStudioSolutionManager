// Target Framework Manager on App (one-line PropertyGroup, UTF-8 BOM, CRLF): multi-targeting switches TargetFramework to
// TargetFrameworks and back with the formatting preserved, OS-specific monikers are composed, framework-conditioned
// elements that would no longer apply are reported and the displayed target framework setting follows.
const fs = require('node:fs');

module.exports = async ({ assert, explorer, file, read, project, open, click, change, check, until, evaluate, solution }) => {
  const appFile = file('App', 'App.csproj');
  const original = read('App', 'App.csproj');
  const originalSettings = explorer.settings(solution);
  const app = await project('App');
  try {
    const window = await open('targetFrameworks', `targetFrameworks:${app.project.path.toLowerCase()}`, app);
    for (const text of ['Target Frameworks', 'Selected target frameworks (in order):', 'net8.0', 'net10.0', 'Add an OS-specific target framework', 'Apply'])
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    assert.deepEqual(window.state.current, ['net8.0']);
    assert.equal(window.state.property, 'TargetFramework');
    assert.ok(window.state.sdk.version, 'resolved .NET SDK shown');
    const row = moniker => window.state.rows.find(r => r.moniker === moniker);
    assert.ok(row('net10.0') && row('netstandard2.0') && row('net48'), 'supported frameworks listed');
    assert.ok(['installed', 'restore'].includes(row('net10.0').support), 'net10.0 can be built');
    assert.equal(row('net48').group, '.NET Framework');

    // Checking a second framework previews TargetFrameworks; nothing is written before Apply.
    await change(window, 'framework-net10.0', true);
    assert.ok(window.text.includes('<TargetFrameworks>net8.0;net10.0</TargetFrameworks>'), 'preview shows TargetFrameworks');
    assert.equal(read('App', 'App.csproj'), original, 'nothing written before Apply');
    // OS-specific moniker composed from a .NET version, a platform and a platform version, then removed again.
    await change(window, 'os-base', 'net10.0');
    await change(window, 'os-platform', 'windows');
    const version = window.state.windowsVersions[0]?.version ?? '';
    if (version) await change(window, 'os-version', version);
    await click(window, 'add-os');
    const os = `net10.0-windows${version}`;
    // The page adds the moniker when the action's result arrives (after the reload); an empty command reads the page again.
    await until(async () => {
      await window.send({});
      return window.text.includes(`<TargetFrameworks>net8.0;net10.0;${os}</TargetFrameworks>`);
    }, `${os} not added to the selection`);
    await window.idle();
    assert.ok(window.state.rows.some(r => r.moniker === os), `${os} listed`);
    await click(window, `remove-${os}`);
    await assert.rejects(window.invoke('add', { moniker: 'not a moniker' }), /not a valid target framework moniker/);
    await assert.rejects(window.invoke('add', { base: 'net48', platform: 'windows' }), /\.NET 5 or later/);
    await assert.rejects(window.invoke('apply', { frameworks: [] }), /at least one/);
    window.errors.splice(0);

    await click(window, 'apply');
    const multi = original.replace('<TargetFramework>net8.0</TargetFramework>', '<TargetFrameworks>net8.0;net10.0</TargetFrameworks>');
    assert.equal(read('App', 'App.csproj'), multi, 'TargetFrameworks written in place (BOM, CRLF and comment kept)');
    assert.deepEqual(window.state.current, ['net8.0', 'net10.0']);
    assert.equal(window.state.property, 'TargetFrameworks');
    assert.deepEqual((await evaluate(solution, appFile)).targetFrameworks, ['net8.0', 'net10.0']);

    // Order: move net10.0 first (the first framework is the default one in Visual Studio).
    await click(window, 'up-net10.0');
    assert.ok(window.text.includes('<TargetFrameworks>net10.0;net8.0</TargetFrameworks>'), 'reordered');
    await click(window, 'reset');

    // Elements conditioned on a framework that is unchecked are reported before Apply.
    const conditioned = multi.replace('</Project>',
      `  <PropertyGroup Condition="'$(TargetFramework)' == 'net10.0'"><DefineConstants>$(DefineConstants);MODERN</DefineConstants></PropertyGroup>\r\n</Project>`);
    fs.writeFileSync(appFile, conditioned);
    await window.reload();
    await window.idle();
    assert.equal(window.state.conditioned.length, 1);
    assert.deepEqual(window.state.conditioned[0].frameworks, ['net10.0']);
    await change(window, 'framework-net10.0', false);
    assert.ok(window.text.includes('Applies only to net10.0, which will no longer be targeted.'), 'orphaned condition reported');
    fs.writeFileSync(appFile, multi);
    await window.reload();
    await window.idle();
    check('conditioned elements');

    // Back to one framework: TargetFramework again, byte-identical to the original; the displayed framework
    // (Displayed Target Framework...) is reset when it is no longer targeted.
    await explorer.configure(solution, { ...explorer.settings(solution), frameworks: { ...explorer.settings(solution).frameworks, [app.project.path]: 'net10.0' } });
    await change(window, 'framework-net10.0', false);
    assert.ok(window.text.includes('<TargetFramework>net8.0</TargetFramework>'), 'preview shows TargetFramework');
    await click(window, 'apply');
    await until(() => read('App', 'App.csproj') === original, 'App.csproj not restored byte for byte');
    assert.equal(explorer.settings(solution).frameworks?.[app.project.path], undefined, 'displayed framework reset');
    assert.equal(window.state.property, 'TargetFramework');
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    if (read('App', 'App.csproj') !== original) fs.writeFileSync(appFile, original);
    await explorer.configure(solution, originalSettings);
  }
};
