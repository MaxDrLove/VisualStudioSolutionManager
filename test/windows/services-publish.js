// Publish window on Lib (console project, net<SDK>.0, configurations Debug/Release/Staging, platforms AnyCPU/x64): New
// Profile (Visual Studio's Folder template, in Release), Folder settings with the changes Visual Studio makes along (the
// default location follows the runtime and the configuration, Portable is framework-dependent without single file),
// the property table, Publish (profile's configuration and platform, single file for the current runtime, existing files
// deleted first), a profile of another kind (listed and edited, not published), Rename with the .pubxml.user and Delete.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, vscode, file, read, project, open, click, change, until, check }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const key = `publish:${libFile.toLowerCase()}`;
  const original = read('Lib', 'Lib.csproj');
  const properties = file('Lib', 'Properties');
  const hadProperties = fs.existsSync(properties);
  const hadResult = fs.existsSync(file('Lib', 'result.txt'));
  const framework = /<TargetFramework>(net\d+\.0)</.exec(original)[1];
  const profiles = path.join(properties, 'PublishProfiles');
  const rid = `${{ win32: 'win', darwin: 'osx' }[process.platform] ?? 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
  const trash = vscode.workspace.getConfiguration('files');
  // Actions of dialogs start once the dialog resolved.
  const settled = async (condition, message) => {
    await until(() => window.errors.length || condition(), message);
    await window.idle();
    check(message);
  };
  // Existing files are deleted permanently here (files.enableTrash off in the test profile), never to the user's trash.
  await trash.update('enableTrash', false, vscode.ConfigurationTarget.Global);
  let window;
  try {
    window = await open('publishProfiles', key, await project('Lib'));
    assert.deepEqual(window.state.profiles, []);
    assert.equal(window.state.supported, true);
    assert.equal(window.state.web, false);
    assert.equal(window.state.folder, path.join('Properties', 'PublishProfiles'));
    assert.deepEqual(window.state.configurations, ['Debug', 'Release', 'Staging']);
    assert.deepEqual(window.state.platforms, ['Any CPU', 'x64']);
    assert.ok(window.text.includes('This project has no publish profile.'));

    // New Profile: the name proposed like Visual Studio, the Folder template in Release.
    await click(window, 'create-first');
    await click(window, 'create-ok');
    const pubxml = path.join(profiles, 'FolderProfile.pubxml');
    await settled(() => fs.existsSync(pubxml) && window.state.selected === 'FolderProfile', 'FolderProfile not created');
    let text = fs.readFileSync(pubxml, 'utf8');
    assert.ok(text.startsWith('\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n'));
    for (const line of ['<Configuration>Release</Configuration>', '<Platform>Any CPU</Platform>', `<PublishDir>bin\\Release\\${framework}\\publish\\</PublishDir>`,
      '<PublishProtocol>FileSystem</PublishProtocol>', '<_TargetId>Folder</_TargetId>', `<TargetFramework>${framework}</TargetFramework>`,
      '<SelfContained>false</SelfContained>']) assert.ok(text.includes(`    ${line}\r\n`), line);
    assert.equal(window.state.selected, 'FolderProfile');
    let profile = () => window.state.profiles.find(p => p.name === window.state.selected);
    assert.equal(profile().kind, 'folder');
    assert.equal(profile().publishable, true);
    assert.equal(profile().folder, file('Lib', 'bin', 'Release', framework, 'publish'));
    assert.ok(window.text.includes(`Publishes to ${file('Lib', 'bin', 'Release', framework, 'publish')}`));

    // Settings: the default location follows the runtime and the configuration; the platform and options are written.
    await change(window, 'runtime', rid);
    assert.equal(profile().settings.location, `bin\\Release\\${framework}\\publish\\${rid}\\`);
    await change(window, 'configuration', 'Staging');
    await change(window, 'platform', 'x64');
    await change(window, 'single-file', true);
    await change(window, 'delete-existing', true);
    const location = `bin\\Staging\\${framework}\\publish\\${rid}\\`;
    assert.deepEqual(profile().settings, {
      location, configuration: 'Staging', platform: 'x64', framework, selfContained: false, runtime: rid, singleFile: true, readyToRun: false, trimmed: false,
      deleteExisting: true
    });
    assert.deepEqual(profile().problems, []);
    text = fs.readFileSync(pubxml, 'utf8');
    for (const line of ['<Configuration>Staging</Configuration>', '<Platform>x64</Platform>', `<PublishDir>${location}</PublishDir>`,
      `<RuntimeIdentifier>${rid}</RuntimeIdentifier>`, '<PublishSingleFile>true</PublishSingleFile>', '<DeleteExistingFiles>true</DeleteExistingFiles>'])
      assert.ok(text.includes(`    ${line}\r\n`), line);

    // Property table: add, edit and remove any property of the profile.
    await change(window, 'new-property-name', 'PublishTestMarker');
    await change(window, 'new-property-value', 'one');
    await click(window, 'add-property');
    assert.match(fs.readFileSync(pubxml, 'utf8'), /<PublishTestMarker>one<\/PublishTestMarker>/);
    await change(window, 'property-value-PublishTestMarker', 'two');
    assert.match(fs.readFileSync(pubxml, 'utf8'), /<PublishTestMarker>two<\/PublishTestMarker>/);
    await click(window, 'remove-property-PublishTestMarker');
    assert.doesNotMatch(fs.readFileSync(pubxml, 'utf8'), /PublishTestMarker/);

    // Publish: Staging|x64 (result.txt of the fixture's CheckSelection target), one executable, the stale file deleted first.
    const output = profile().folder;
    assert.equal(output, file('Lib', 'bin', 'Staging', framework, 'publish', rid));
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'stale.txt'), 'stale');
    await window.send({ click: 'publish' });
    await until(() => window.errors.length || window.state.status.running === false && (window.state.status.code !== null || window.state.status.error),
      'publish did not finish', 600000);
    await window.idle(600000);
    check('publish');
    const status = window.state.status;
    assert.equal(status.code, 0, `${status.error}\n${status.log.slice(-30).join('\n')}`);
    assert.equal(status.folder, output);
    assert.ok(status.log.some(line => line.includes(`Deleting the existing files of ${output}`)), 'deletion logged');
    assert.equal(read('Lib', 'result.txt').trim(), `Staging|x64|${framework}`);
    assert.ok(fs.existsSync(path.join(output, process.platform === 'win32' ? 'Lib.exe' : 'Lib')), fs.readdirSync(output).join(', '));
    assert.ok(!fs.existsSync(path.join(output, 'Lib.dll')), 'single file');
    assert.ok(!fs.existsSync(path.join(output, 'stale.txt')), 'existing files deleted');
    assert.ok(window.text.includes(`Published to ${output}`));
    await until(() => window.text.includes('Open Folder'), 'Open Folder not shown');

    // Portable: framework-dependent, without single file, and the default location without the runtime.
    await change(window, 'runtime', '');
    assert.deepEqual([profile().settings.runtime, profile().settings.singleFile, profile().settings.location], ['', false, `bin\\Staging\\${framework}\\publish\\`]);
    text = fs.readFileSync(pubxml, 'utf8');
    assert.doesNotMatch(text, /RuntimeIdentifier/);
    assert.match(text, /<PublishSingleFile>false<\/PublishSingleFile>/);

    // A Web Deploy profile is listed and edited but published from Visual Studio.
    fs.writeFileSync(path.join(profiles, 'IIS.pubxml'), '<Project>\r\n  <PropertyGroup>\r\n    <WebPublishMethod>MSDeploy</WebPublishMethod>\r\n' +
      '    <MSDeployServiceURL>server</MSDeployServiceURL>\r\n  </PropertyGroup>\r\n</Project>\r\n');
    await window.reload();
    await window.idle();
    await change(window, 'profile', 'IIS');
    assert.equal(window.state.selected, 'IIS');
    assert.deepEqual([profile().kind, profile().publishable, profile().settings], ['webDeploy', false, undefined]);
    assert.ok(window.text.includes('publish this Web Server (IIS) with Web Deploy profile from Visual Studio'));
    await change(window, 'property-value-MSDeployServiceURL', 'https://example.test:8172/msdeploy.axd');
    assert.match(fs.readFileSync(path.join(profiles, 'IIS.pubxml'), 'utf8'),
      /\r\n {4}<MSDeployServiceURL>https:\/\/example\.test:8172\/msdeploy\.axd<\/MSDeployServiceURL>\r\n/);

    // Rename with its user file, then Delete (both files).
    await change(window, 'profile', 'FolderProfile');
    fs.writeFileSync(`${pubxml}.user`, '<Project />');
    await window.reload();
    await window.idle();
    assert.equal(profile().user, true);
    assert.ok(window.text.includes('User settings of this profile (.pubxml.user) are applied too.'));
    await click(window, 'rename-profile');
    await change(window, 'rename-name', 'Local');
    await click(window, 'rename-ok');
    const renamed = path.join(profiles, 'Local.pubxml');
    await settled(() => window.state.selected === 'Local' && !fs.existsSync(pubxml), 'FolderProfile not renamed');
    assert.ok(fs.existsSync(renamed) && fs.existsSync(`${renamed}.user`));
    assert.ok(!fs.existsSync(`${pubxml}.user`));
    assert.match(fs.readFileSync(renamed, 'utf8'), /<Configuration>Staging<\/Configuration>/);
    await click(window, 'delete-profile');
    await click(window, 'confirm-ok');
    await settled(() => window.state.profiles.length === 1, 'Local not deleted');
    assert.ok(!fs.existsSync(renamed) && !fs.existsSync(`${renamed}.user`));
    assert.deepEqual(window.state.profiles.map(p => p.name), ['IIS']);
    window.close();
    console.log(`windows: services-publish (Folder profile ${rid}, publish, Web Deploy profile, rename, delete) verified`);
  } finally {
    await trash.update('enableTrash', undefined, vscode.ConfigurationTarget.Global);
    fs.writeFileSync(libFile, original);
    fs.rmSync(file('Lib', 'bin', 'Staging'), { recursive: true, force: true });
    if (hadProperties) fs.rmSync(profiles, { recursive: true, force: true });
    else fs.rmSync(properties, { recursive: true, force: true });
    if (!hadResult) fs.rmSync(file('Lib', 'result.txt'), { force: true });
  }
};
