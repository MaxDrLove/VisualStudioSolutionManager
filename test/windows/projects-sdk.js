// Project SDK Manager on App: the Sdk attribute is changed and restored byte for byte, then a global.json is created
// next to the solution (version, rollForward, msbuild-sdks), saved and deleted; installed and resolved SDKs are listed.
const fs = require('node:fs');

module.exports = async ({ assert, file, read, project, open, click, change, check, until, solution }) => {
  const original = read('App', 'App.csproj');
  const globalJson = file('global.json');
  assert.ok(!fs.existsSync(globalJson), 'the fixture has no global.json');
  const app = await project('App');
  const window = await open('projectSdk', `projectSdk:${app.project.path.toLowerCase()}`, app);
  const settled = async (condition, message) => {
    await until(condition, message);
    await window.idle();
    check(message);
  };
  try {
    for (const text of ['Project SDKs', 'Microsoft.NET.Sdk', 'global.json', 'Installed .NET SDKs', 'Close'])
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    assert.equal(window.state.form, 'attribute');
    assert.deepEqual(window.state.sdks.map(s => s.name), ['Microsoft.NET.Sdk']);
    assert.equal(window.state.globalJson, null);
    assert.ok(window.state.installed.length > 0, 'installed SDKs listed (dotnet --list-sdks)');
    assert.ok(window.state.resolved, 'SDK resolved for the project folder');
    assert.ok(window.state.installed.some(s => s.version === window.state.resolved), 'resolved SDK is an installed one');
    assert.ok(window.state.resolvedSdks.some(s => s.name === 'Microsoft.NET.Sdk'), 'resolved project SDK path shown');

    // Project SDK: Microsoft.NET.Sdk.Web, then back (only the attribute value changes).
    await change(window, 'sdk-name-0', 'Microsoft.NET.Sdk.Web');
    assert.equal(read('App', 'App.csproj'), original, 'nothing written before Apply');
    await click(window, 'apply-sdks');
    assert.equal(read('App', 'App.csproj'), original.replace('Sdk="Microsoft.NET.Sdk"', 'Sdk="Microsoft.NET.Sdk.Web"'));
    await settled(() => window.state.sdks[0]?.name === 'Microsoft.NET.Sdk.Web', 'SDK list reloaded');
    assert.ok(window.state.resolvedSdks.some(s => s.name === 'Microsoft.NET.Sdk.Web'), 'Web SDK resolved');
    await change(window, 'sdk-name-0', 'Microsoft.NET.Sdk');
    await click(window, 'apply-sdks');
    assert.equal(read('App', 'App.csproj'), original, 'Sdk attribute restored byte for byte');
    await assert.rejects(window.invoke('setSdks', { sdks: [{ name: 'Bad Name', version: null }] }), /not a valid SDK name/);
    window.errors.splice(0);

    // global.json: created next to the solution with the resolved version and rollForward latestFeature.
    assert.ok(window.text.includes('No global.json applies'), 'missing global.json explained');
    await change(window, 'global-location', window.state.defaultGlobalJson);
    await change(window, 'global-rollForward', 'latestFeature');
    await click(window, 'create-global');
    await settled(() => fs.existsSync(globalJson) && window.state.globalJson, 'global.json created');
    let json = JSON.parse(read('global.json'));
    assert.deepEqual(json, { sdk: { version: window.state.resolved, rollForward: 'latestFeature' } });
    assert.equal(window.state.globalJson.rollForward, 'latestFeature');

    // msbuild-sdks entry added through the dialog, then saved with allowPrerelease.
    await click(window, 'add-msbuild-sdk');
    await change(window, 'msbuild-sdk-dialog-name', 'MSTest.Sdk');
    await change(window, 'msbuild-sdk-dialog-version', '3.6.0');
    await click(window, 'msbuild-sdk-dialog-ok');
    await change(window, 'global-allowPrerelease', 'false');
    await click(window, 'save-global');
    await settled(() => JSON.parse(read('global.json'))['msbuild-sdks'], 'msbuild-sdks saved');
    json = JSON.parse(read('global.json'));
    assert.deepEqual(json['msbuild-sdks'], { 'MSTest.Sdk': '3.6.0' });
    assert.equal(json.sdk.allowPrerelease, false);
    assert.deepEqual(window.state.globalJson.msbuildSdks, { 'MSTest.Sdk': '3.6.0' });
    await assert.rejects(window.invoke('saveGlobalJson', { path: globalJson, sdk: { version: 'latest', rollForward: null, allowPrerelease: null }, msbuildSdks: {} }),
      /not a valid (SDK )?version/);
    window.errors.splice(0);

    // Delete (with confirmation).
    await click(window, 'delete-global');
    await click(window, 'confirm-ok');
    await settled(() => !fs.existsSync(globalJson) && window.state.globalJson === null, 'global.json deleted');
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    if (fs.existsSync(globalJson)) fs.rmSync(globalJson);
    if (read('App', 'App.csproj') !== original) fs.writeFileSync(file('App', 'App.csproj'), original);
  }
  void solution;
};
