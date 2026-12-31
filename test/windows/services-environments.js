// Environment Manager on Lib (console project, DOTNET_ENVIRONMENT): creates Properties/launchSettings.json, switches the
// environment of the profile (listed, then a new one through the prompt), edits other variables, and creates / deletes
// appsettings.{Environment}.json (copied from appsettings.json). JSON edits keep the comments and indentation.
const fs = require('node:fs');

module.exports = async ({ assert, file, read, project, open, click, change, until }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const launch = file('Lib', 'Properties', 'launchSettings.json');
  const base = file('Lib', 'appsettings.json');
  const strip = text => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
  let window;
  // Actions requested after a dialog resolved start later than the click: wait for their effect, then for the window.
  const settled = async (condition, message) => {
    await until(condition, message);
    await window.idle();
  };
  try {
    assert.ok(!fs.existsSync(launch), 'fixture without launchSettings.json');
    fs.writeFileSync(base, '{\n  // shared settings\n  "Logging": { "LogLevel": { "Default": "Information" } }\n}\n');
    window = await open('environments', `environments:${libFile.toLowerCase()}`, await project('Lib'));
    assert.equal(window.state.launchExists, false);
    assert.equal(window.state.web, false);
    await click(window, 'create-launch');
    assert.ok(fs.existsSync(launch), 'launchSettings.json created');
    const profile = window.state.profiles[0];
    assert.ok(profile, 'default profile listed');
    assert.equal(profile.variable, 'DOTNET_ENVIRONMENT');

    // Comments and indentation of launchSettings.json are kept by the edits.
    fs.writeFileSync(launch, read('Lib', 'Properties', 'launchSettings.json').replace('{', '{\n  // team profiles'));
    await click(window, `profile-${profile.name}`);
    await change(window, 'environment', 'Staging');
    let text = read('Lib', 'Properties', 'launchSettings.json');
    assert.ok(text.includes('// team profiles'), 'comment kept');
    assert.equal(strip(text).profiles[profile.name].environmentVariables.DOTNET_ENVIRONMENT, 'Staging');
    assert.equal(window.state.profiles[0].environment, 'Staging');

    // New environment through the prompt.
    await change(window, 'environment', '\u0000custom');
    await change(window, 'new-environment-name', 'QA');
    await click(window, 'new-environment-ok');
    await settled(() => strip(read('Lib', 'Properties', 'launchSettings.json')).profiles[profile.name].environmentVariables.DOTNET_ENVIRONMENT === 'QA',
      'QA environment not set');

    // Other variables: add, edit, remove.
    await click(window, 'add-variable');
    await change(window, 'new-variable-name', 'FEATURE_FLAG');
    await change(window, 'new-variable-value', 'on');
    await click(window, 'new-variable-save');
    assert.equal(strip(read('Lib', 'Properties', 'launchSettings.json')).profiles[profile.name].environmentVariables.FEATURE_FLAG, 'on');
    await change(window, 'variable-value-FEATURE_FLAG', 'off');
    assert.equal(strip(read('Lib', 'Properties', 'launchSettings.json')).profiles[profile.name].environmentVariables.FEATURE_FLAG, 'off');
    await click(window, 'variable-remove-FEATURE_FLAG');
    assert.equal(strip(read('Lib', 'Properties', 'launchSettings.json')).profiles[profile.name].environmentVariables.FEATURE_FLAG, undefined);

    // appsettings.QA.json copied from appsettings.json, used by the profile, then deleted.
    await click(window, 'tab-files');
    await click(window, 'add-settings');
    await change(window, 'new-settings-name', 'QA');
    await change(window, 'new-settings-copy', true);
    await click(window, 'new-settings-create');
    assert.equal(read('Lib', 'appsettings.QA.json'), read('Lib', 'appsettings.json'));
    assert.deepEqual(window.state.files.map(f => [f.environment, f.profiles]), [['QA', [profile.name]]]);
    assert.ok(window.state.environments.includes('QA'));
    await click(window, 'delete-QA');
    await click(window, 'confirm-ok');
    await settled(() => !fs.existsSync(file('Lib', 'appsettings.QA.json')), 'appsettings.QA.json not deleted');
    assert.ok(fs.existsSync(base), 'appsettings.json kept');

    // "(not set)" removes the variable.
    await click(window, 'tab-profiles');
    await change(window, 'environment', '');
    text = read('Lib', 'Properties', 'launchSettings.json');
    assert.equal(strip(text).profiles[profile.name].environmentVariables?.DOTNET_ENVIRONMENT, undefined);
    assert.ok(text.includes('// team profiles'));
    window.close();
    console.log('windows: services-environments (launchSettings, environment switch, variables, appsettings files) verified');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(launch, { force: true });
    if (fs.existsSync(file('Lib', 'Properties')) && !fs.readdirSync(file('Lib', 'Properties')).length) fs.rmdirSync(file('Lib', 'Properties'));
    for (const name of ['appsettings.json', 'appsettings.QA.json']) fs.rmSync(file('Lib', name), { force: true });
  }
};
