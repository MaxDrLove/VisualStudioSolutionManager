const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns/promises');
const fs = require('node:fs');
const path = require('node:path');
const { searchPackages, packageVersions, addPackage, listPackages, removePackage, compareVersions } = require('../out/core/Packages');
const { listTemplates, createFromTemplate, installedTemplatePackages, installTemplatePackage, uninstallTemplatePackage } = require('../out/core/Templates');
const { check } = require('../out/core/Cli');
const { temporaryFolder } = require('./fixture');

// Tests that need the network or external tools: NuGet (nuget.org), dotnet new templates and vcpkg.
// Network-dependent tests are skipped when offline.
let online = true;
let directory;
test.before(async () => {
  online = await dns.lookup('api.nuget.org').then(() => true, () => false);
  // ASCII root: Node 25's fs.rmSync silently keeps non-ASCII directories on Windows (the projects inside keep accented names).
  directory = temporaryFolder('MS.Solution & network-');
});
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

// Search ranking and download counts, versions sorted newest first, then add, list (plain, outdated, vulnerable
// including transitive) and remove a package with an old, vulnerable version.
test('NuGet: search, versions, add, lists and remove', { timeout: 600000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const results = await searchPackages('Newtonsoft.Json', directory);
  const json = results.find(r => r.id === 'Newtonsoft.Json');
  assert.ok(json, 'Newtonsoft.Json missing from the results');
  assert.match(json.version, /^\d+\.\d+/);
  assert.ok(json.downloads > 1e9);
  const versions = await packageVersions('newtonsoft.json', directory);
  assert.ok(versions.includes('12.0.1') && versions.includes('13.0.1'));
  assert.ok(compareVersions(versions[0], versions.at(-1)) > 0, 'versions not sorted in descending order');

  await check('dotnet', ['new', 'classlib', '-n', 'Lib', '-o', path.join(directory, 'Lib')], directory);
  const project = path.join(directory, 'Lib', 'Lib.csproj');
  await addPackage(project, 'Newtonsoft.Json', '12.0.1');
  assert.match(fs.readFileSync(project, 'utf8'), /Include="Newtonsoft.Json" Version="12.0.1"/);
  const plain = await listPackages(project);
  assert.deepEqual(plain.map(p => [p.id, p.requested, p.resolved, p.transitive]), [['Newtonsoft.Json', '12.0.1', '12.0.1', false]]);
  assert.equal(path.normalize(plain[0].project).toLowerCase(), project.toLowerCase());
  const outdated = await listPackages(project, { outdated: true });
  assert.ok(compareVersions(outdated[0].latest, '12.0.1') > 0, 'newer version not reported');
  const vulnerable = await listPackages(project, { vulnerable: true, transitive: true });
  assert.ok(vulnerable.some(p => p.id === 'Newtonsoft.Json' && p.vulnerable), 'Newtonsoft.Json 12.0.1 should be reported as vulnerable');
  await removePackage(project, 'Newtonsoft.Json');
  assert.doesNotMatch(fs.readFileSync(project, 'utf8'), /Newtonsoft/);
});

// Project templates with their languages, project creation in C# and VB, then item templates.
// "Été App" is deliberately non-ASCII: the project name, folder and derived namespace (Été_App) must survive.
test('dotnet new: lists, project and item creation', { timeout: 600000 }, async () => {
  const projects = await listTemplates('project', directory);
  const console = projects.find(t => t.shortName === 'console');
  assert.ok(console, 'console template missing');
  assert.deepEqual([...console.languages].sort(), ['C#', 'F#', 'VB']);
  assert.equal(console.defaultLanguage, 'C#');
  assert.ok(projects.some(t => t.shortName === 'classlib'));

  const app = path.join(directory, 'Été App');
  await createFromTemplate('console', 'Été App', app, { language: 'cs' });
  assert.ok(fs.existsSync(path.join(app, 'Été App.csproj')));
  await createFromTemplate('classlib', 'VbLib', path.join(directory, 'VbLib'), { language: 'vb' });
  assert.ok(fs.existsSync(path.join(directory, 'VbLib', 'VbLib.vbproj')));

  // Item templates such as "class" are constrained to project directories.
  const items = await listTemplates('item', app);
  for (const name of ['class', 'interface', 'enum']) assert.ok(items.some(t => t.shortName === name), `item template ${name} missing`);
  await createFromTemplate('interface', 'IThing', app, { project: path.join(app, 'Été App.csproj') });
  assert.match(fs.readFileSync(path.join(app, 'IThing.cs'), 'utf8'), /namespace Été_App;[\s\S]*interface IThing/);
});

// Parsing of "vcpkg search" output, a manifest created without vcpkg (offline), then, when vcpkg is found
// and online, a manifest with a registry baseline, a port search with untruncated descriptions and features.
// On a new machine (CI runners), the first search downloads the vcpkg registry: about 5 minutes.
test('vcpkg: detection, manifest and port search', { timeout: 2400000 }, async t => {
  const { findVcpkg, searchPorts, parsePortSearch, createManifest, addPort, readManifest } = require('../out/core/Packages');
  assert.deepEqual(parsePortSearch([
    'Fetching registry information from https://github.com/microsoft/vcpkg (HEAD)...',
    'fmt                  12.2.1#1         {fmt} is an open-source formatting library.',
    'log4cxx[fmt]                          Include the log4cxx::FMTLayout class',
    'The result may be outdated. Run `git pull` to get the latest results.'
  ].join('\r\n')), [
    { name: 'fmt', version: '12.2.1#1', description: '{fmt} is an open-source formatting library.' },
    { name: 'log4cxx[fmt]', version: '', description: 'Include the log4cxx::FMTLayout class' }
  ]);
  assert.equal(findVcpkg({ PATH: '' }, 'linux'), undefined);
  const offline = path.join(directory, 'no-vcpkg');
  fs.mkdirSync(offline);
  addPort(await createManifest(undefined, offline, 'My Project'), 'fmt', 'My Project');
  assert.deepEqual(readManifest(path.join(offline, 'vcpkg.json')), { name: 'my-project', 'version-string': '0.1.0', dependencies: ['fmt'] });
  const tool = findVcpkg();
  if (!tool || !online) return t.skip('vcpkg not found (VCPKG_ROOT, PATH, Visual Studio) or offline');
  // The copy bundled with Visual Studio only works inside a manifest with a registry baseline.
  const project = path.join(directory, 'vcpkg-project');
  fs.mkdirSync(project);
  const manifest = await createManifest(tool, project, 'Project');
  assert.match(fs.readFileSync(path.join(project, 'vcpkg-configuration.json'), 'utf8'), /"baseline"/);
  const ports = await searchPorts(tool, 'fmt', project);
  const fmt = ports.find(p => p.name === 'fmt');
  assert.ok(fmt, JSON.stringify(ports));
  assert.match(fmt.version, /^\d+\.\d+/);
  assert.ok(!fmt.description.endsWith('...'), 'truncated description');
  assert.ok(ports.some(p => /\[fmt\]$/.test(p.name) && p.version === ''));
  addPort(manifest, 'fmt', 'Project');
  assert.deepEqual(readManifest(manifest).dependencies, ['fmt']);
});

// Installs then uninstalls a template package; skipped when the user already has it installed.
test('dotnet new: install and uninstall a template package', { timeout: 600000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const id = 'NUnit3.DotNetNew.Template';
  const before = await installedTemplatePackages(directory);
  if (before.includes(id)) return t.skip(`${id} already installed by the user`);
  await installTemplatePackage(id, directory);
  try {
    assert.ok((await installedTemplatePackages(directory)).includes(id));
  } finally {
    await uninstallTemplatePackage(id, directory);
  }
  assert.deepEqual(await installedTemplatePackages(directory), before);
});
