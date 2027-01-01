// Launch Profiles window on Lib (console project): creates Properties/launchSettings.json, adds an Executable profile
// and edits its fields (text, folder, check box), makes it the profile used by Start / Debug, renames it (the choice
// follows), copies and deletes a profile, edits environment variables, and shows a Docker profile as started by Visual
// Studio only. Edits keep the comments of the file.
const fs = require('node:fs');

module.exports = async ({ assert, explorer, file, read, project, open, click, change, until, solution }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const launch = file('Lib', 'Properties', 'launchSettings.json');
  const settings = explorer.settings(solution);
  const strip = text => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
  const profiles = () => strip(read('Lib', 'Properties', 'launchSettings.json')).profiles;
  const chosen = () => explorer.settings(solution).profiles?.[libFile];
  let window;
  const settled = async (condition, message) => {
    await until(condition, message);
    await window.idle();
  };
  try {
    assert.ok(!fs.existsSync(launch), 'fixture without launchSettings.json');
    window = await open('launchProfiles', `launchProfiles:${libFile.toLowerCase()}`, await project('Lib'));
    assert.equal(window.state.exists, false);
    await click(window, 'create-launch');
    assert.deepEqual(window.state.profiles.map(p => [p.name, p.commandName, p.supported]), [['Lib', 'Project', true]]);
    assert.equal(window.state.active, 'Lib');
    fs.writeFileSync(launch, read('Lib', 'Properties', 'launchSettings.json').replace('{', '{\n  // team profiles'));

    // New Executable profile, selected, with its fields edited.
    await change(window, 'new-profile', 'Executable');
    assert.deepEqual(profiles().Executable, { commandName: 'Executable', executablePath: '' });
    await change(window, 'field-executablePath', process.execPath);
    assert.match(window.text, /Launch: Executable/);
    await change(window, 'field-commandLineArgs', '--version');
    await change(window, 'field-workingDirectory', '$(ProjectDir)');
    await change(window, 'field-nativeDebugging', true);
    assert.deepEqual(profiles().Executable, { commandName: 'Executable', executablePath: process.execPath, commandLineArgs: '--version',
      workingDirectory: '$(ProjectDir)', nativeDebugging: true });
    // An emptied field is removed.
    await change(window, 'field-commandLineArgs', '');
    assert.equal(profiles().Executable.commandLineArgs, undefined);

    // Used by Start and Debug, then renamed: the choice follows the new name.
    await click(window, 'set-active');
    assert.equal(chosen(), 'Executable');
    assert.equal(window.state.active, 'Executable');
    await click(window, 'rename-profile');
    await change(window, 'rename-dialog-name', 'Node');
    await click(window, 'rename-dialog-ok');
    await settled(() => profiles().Node && chosen() === 'Node', 'profile not renamed');
    assert.deepEqual(Object.keys(profiles()), ['Lib', 'Node']);
    assert.equal(window.state.active, 'Node');
    // A name already used (case-insensitive) is refused.
    await assert.rejects(window.invoke('rename', { profile: 'Node', name: 'lib' }), /already exists/);
    await window.idle();

    // Copy, then Delete (confirmed).
    await click(window, 'copy-profile');
    assert.deepEqual(profiles()['Node - Copy'], profiles().Node);
    await click(window, 'delete-profile');
    await click(window, 'confirm-ok');
    await settled(() => !profiles()['Node - Copy'], 'copy not deleted');

    // Environment variables of the selected profile.
    await click(window, 'profile-Node');
    await click(window, 'add-variable');
    await change(window, 'new-variable-name', 'MODE');
    await change(window, 'new-variable-value', 'ci');
    await click(window, 'new-variable-save');
    assert.deepEqual(profiles().Node.environmentVariables, { MODE: 'ci' });
    await change(window, 'variable-value-MODE', 'local');
    assert.equal(profiles().Node.environmentVariables.MODE, 'local');
    await click(window, 'variable-remove-MODE');
    assert.deepEqual(profiles().Node.environmentVariables, {});

    // A Docker profile is listed with its own fields but started by Visual Studio.
    await change(window, 'new-profile', 'Docker');
    const docker = window.state.profiles.find(p => p.name === 'Docker');
    assert.equal(docker.supported, false);
    assert.deepEqual(docker.fields.map(f => f.key), ['launchBrowser', 'launchUrl', 'publishAllPorts', 'useSSL', 'DockerfileRunArguments']);
    await change(window, 'field-useSSL', false);
    assert.match(window.text, /Visual Studio starts this kind of profile/);
    assert.equal(profiles().Docker.useSSL, false);
    assert.equal(window.state.active, 'Node');

    const text = read('Lib', 'Properties', 'launchSettings.json');
    assert.ok(text.includes('// team profiles'), 'comment kept');
    window.close();
    console.log('windows: projects-launchprofiles (new, fields, Start/Debug profile, rename, copy, delete, variables) verified');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(launch, { force: true });
    if (fs.existsSync(file('Lib', 'Properties')) && !fs.readdirSync(file('Lib', 'Properties')).length) fs.rmdirSync(file('Lib', 'Properties'));
    await explorer.configure(solution, settings);
  }
};
