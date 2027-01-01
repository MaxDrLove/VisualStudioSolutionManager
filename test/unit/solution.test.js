const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planMove, moveDestination, isLoaded, withLoaded, filterTree, projectsUnder, freeSlot, websiteItemTemplates, defaultFileName } =
  require('../../out/core/SolutionTools');
const { findInFiles, decodeText } = require('../../out/core/ContentSearch');
const { rememberRecent, pinRecent, forgetRecent, orderRecent } = require('../../out/core/RecentSolutions');
const { SharedValue } = require('../../out/core/SharedState');
const { readStartupProfiles, saveStartupProfile, deleteStartupProfile, startupProfileFiles } = require('../../out/core/StartupProfiles');
const { symbolProviders, visibleSymbols, symbolMembers } = require('../../out/core/CodeSymbols');

// Types and members under code files, like Visual Studio: namespaces give way to their types, only types list members
// (not a method's local functions), values of data files and type parameters are left out; .vb files have no provider.
test('Code symbols: types without namespaces, members of types only', () => {
  const method = { name: 'Run', kind: 5, children: [{ name: 'local', kind: 11 }] };
  const type = { name: 'Car', kind: 4, children: [{ name: 'T', kind: 25 }, method, { name: 'Motor', kind: 6 }] };
  const symbols = [{ name: 'Contoso', kind: 2, children: [{ name: 'Lib', kind: 2, children: [type, { name: 'Color', kind: 9 }] }] }, { name: 'value', kind: 14 }];
  assert.deepEqual(visibleSymbols(symbols).map(s => s.name), ['Car', 'Color']);
  assert.deepEqual(symbolMembers(type).map(s => s.name), ['Run', 'Motor']);
  assert.deepEqual(symbolMembers(method), []);
  assert.ok(symbolProviders('C:\\src\\Car.CS').includes('ms-dotnettools.csharp'));
  assert.ok(symbolProviders('include/car.hpp').includes('ms-vscode.cpptools'));
  assert.deepEqual(symbolProviders('Module.vb'), []);
});

// Multi-project launch profiles: the .slnLaunch file written by Visual Studio is read (paths relative to the solution,
// "None" projects not listed), saving keeps the other profiles and the unknown fields, a profile moves between the shared
// and user files when its sharing changes, and the last profile deleted removes the file.
test('Multi-project launch profiles: .slnLaunch and .slnLaunch.user', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-launch-'));
  try {
    const solution = path.join(root, 'Shop.slnx');
    const files = startupProfileFiles(solution);
    assert.deepEqual(files, { shared: path.join(root, 'Shop.slnLaunch'), user: path.join(root, 'Shop.slnLaunch.user') });
    fs.writeFileSync(files.shared, '\uFEFF' + JSON.stringify([
      { Name: 'Feature Profile', Projects: [
        { Path: 'src\\Web\\Web.csproj', Action: 'Start', DebugTarget: 'https' },
        { Path: 'src\\Api\\Api.csproj', Action: 'StartWithoutDebugging' },
        { Path: 'src\\Worker\\Worker.csproj', Action: 'None' }] },
      { Name: 'Kept', Projects: [{ Path: 'src\\Api\\Api.csproj', Action: 'Start' }], Extra: 1 }
    ], null, 2).replace(/\n/g, '\r\n'));
    const web = path.join(root, 'src', 'Web', 'Web.csproj');
    const api = path.join(root, 'src', 'Api', 'Api.csproj');
    assert.deepEqual(readStartupProfiles(solution), [
      { name: 'Feature Profile', shared: true, entries: [{ project: web, action: 'start' }, { project: api, action: 'run' }], targets: { [web]: 'https' } },
      { name: 'Kept', shared: true, entries: [{ project: api, action: 'start' }], targets: {} }]);

    // Saved for this user only: Feature Profile moves to .slnLaunch.user; Kept stays shared with its unknown field.
    const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    saveStartupProfile(solution, { name: 'Feature Profile', shared: false, entries: [{ project: api, action: 'start' }, { project: web, action: 'run' }], targets: {} });
    assert.deepEqual(json(files.shared), [{ Name: 'Kept', Projects: [{ Path: 'src\\Api\\Api.csproj', Action: 'Start' }], Extra: 1 }]);
    assert.match(fs.readFileSync(files.shared, 'utf8'), /^\uFEFF\[\r\n/, 'byte order mark and line endings of the file kept');
    assert.deepEqual(json(files.user), [{ Name: 'Feature Profile', Projects: [
      { Path: 'src\\Api\\Api.csproj', Action: 'Start' }, { Path: 'src\\Web\\Web.csproj', Action: 'StartWithoutDebugging' }] }]);
    assert.deepEqual(readStartupProfiles(solution).map(p => [p.name, p.shared]), [['Kept', true], ['Feature Profile', false]]);

    // Replacing a profile keeps its unknown fields and adds the launch profile of a project.
    saveStartupProfile(solution, { name: 'Kept', shared: true, entries: [{ project: web, action: 'start' }], targets: { [web]: 'http' } });
    assert.deepEqual(json(files.shared), [{ Name: 'Kept', Projects: [{ Path: 'src\\Web\\Web.csproj', Action: 'Start', DebugTarget: 'http' }], Extra: 1 }]);

    deleteStartupProfile(solution, 'Feature Profile', false);
    assert.ok(!fs.existsSync(files.user), 'empty .slnLaunch.user deleted');
    fs.writeFileSync(files.user, '{ "Name": "not a list" }');
    assert.throws(() => readStartupProfiles(solution), /Shop\.slnLaunch\.user: a JSON array of launch profiles is expected/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Recent Solutions: the solution opened goes to the top (keeping its pin), pinned solutions survive the limit and are
// listed first, and entries can be removed.
test('Recent Solutions: most recent first, pinned entries kept and listed first', () => {
  let list = [];
  for (const name of ['A', 'B', 'C']) list = rememberRecent(list, `/s/${name}.sln`, 2);
  assert.deepEqual(list, [{ path: '/s/C.sln' }, { path: '/s/B.sln' }]);
  list = pinRecent(list, '/s/B.sln', true);
  for (const name of ['D', 'E']) list = rememberRecent(list, `/s/${name}.slnx`, 2);
  assert.deepEqual(list, [{ path: '/s/E.slnx' }, { path: '/s/D.slnx' }, { path: '/s/B.sln', pinned: true }]);
  list = rememberRecent(list, '/s/B.sln', 2);
  assert.deepEqual(list[0], { path: '/s/B.sln', pinned: true });
  assert.deepEqual(orderRecent(rememberRecent(list, '/s/F.sln', 2)).map(e => e.path), ['/s/B.sln', '/s/F.sln', '/s/E.slnx']);
  assert.deepEqual(forgetRecent(pinRecent(list, '/s/B.sln', false), '/s/E.slnx'), [{ path: '/s/B.sln' }, { path: '/s/D.slnx' }]);
});

// Global state read back as written: after two quick writes, VS Code's global state briefly returns a value this window
// replaced (sent back by the main process); the last write is read instead, unlike a value written by another window
// or a replaced value read once `settle` ms have passed.
test('SharedValue: the last write is read while the global state returns a replaced value', async () => {
  const values = new Map([['list', ['V0']]]);
  const store = { get: key => values.get(key), update: async (key, value) => { values.set(key, JSON.parse(JSON.stringify(value))); } };
  const shared = new SharedValue(store, 'list', []);
  await shared.set(['A']);
  await shared.set(['A', 'pinned']);
  for (const stale of [['A'], ['V0']]) {
    values.set('list', stale);
    assert.deepEqual(shared.get(), ['A', 'pinned']);
  }
  values.set('list', ['W']);
  assert.deepEqual(shared.get(), ['W'], 'written by another window');
  // Back to a value replaced before (unpinned): it is the current value, and the one it replaces is stale.
  await shared.set(['A']);
  assert.deepEqual(shared.get(), ['A']);
  values.set('list', ['A', 'pinned']);
  assert.deepEqual(shared.get(), ['A']);

  const settled = new SharedValue(store, 'list', [], 0);
  await settled.set(['B']);
  values.set('list', ['A', 'pinned']);
  assert.deepEqual(settled.get(), ['A', 'pinned']);
});

// Search Within File Contents: UTF-8 (with BOM) and UTF-16 files are searched; binary, oversized and missing files are skipped.
test('findInFiles: case-insensitive line matches, encodings, limits and cancellation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-search-'));
  try {
    const write = (name, data) => {
      fs.writeFileSync(path.join(root, name), data);
      return path.join(root, name);
    };
    const cs = write('Program.cs', '\uFEFFclass Program\r\n{\r\n  // TODO: Connect\r\n  void connect() {}\r\n}\r\n');
    const rc = write('App.rc', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('STRINGTABLE\r\nIDS_CONNECT "Connect"\r\n', 'utf16le')]));
    const dll = write('App.dll', Buffer.concat([Buffer.from([0x4d, 0x5a, 0, 0]), Buffer.from('connect')]));
    const big = write('big.txt', `connect\n${'x'.repeat(2048)}`);
    const results = await findInFiles([cs, rc, dll, big, path.join(root, 'missing.cs')], 'CONNECT', { maxSize: 1024 });
    assert.deepEqual(results.map(r => [path.basename(r.file), r.line, r.column, r.text]), [
      ['Program.cs', 3, 11, '  // TODO: Connect'], ['Program.cs', 4, 7, '  void connect() {}'], ['App.rc', 2, 4, 'IDS_CONNECT "Connect"']]);
    assert.equal((await findInFiles([cs, rc], 'connect', { maxResults: 2 })).length, 2);
    assert.deepEqual(await findInFiles([cs], 'connect', { cancelled: () => true }), []);
    assert.equal(decodeText(Buffer.from([0xfe, 0xff, 0x00, 0x41, 0x00, 0x42])), 'AB');
    // Match Case, Match Whole Word ("Connect" but not "connection" or "IDS_CONNECT"), regular expressions with the length
    // of each match, and invalid expressions.
    const vb = write('Module.vb', 'Sub Connect()\r\n  connection.Open()\r\nEnd Sub\r\n');
    const found = async (text, options) => (await findInFiles([cs, rc, vb], text, options)).map(r => `${path.basename(r.file)}:${r.line}:${r.column}:${r.length}`);
    assert.deepEqual(await found('Connect', { matchCase: true }), ['Program.cs:3:11:7', 'App.rc:2:13:7', 'Module.vb:1:4:7']);
    assert.deepEqual(await found('connect', { wholeWord: true }), ['Program.cs:3:11:7', 'Program.cs:4:7:7', 'App.rc:2:13:7', 'Module.vb:1:4:7']);
    assert.deepEqual(await found('connect', { wholeWord: true, matchCase: true }), ['Program.cs:4:7:7']);
    assert.deepEqual(await found('conn\\w+\\.open', { regex: true }), ['Module.vb:2:2:15']);
    assert.deepEqual(await found('IDS\\_CONNECT', { regex: true }), ['App.rc:2:0:11']);
    await assert.rejects(findInFiles([cs], 'connect(', { regex: true }), SyntaxError);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Moves between solution folders: nodes inside a moved folder follow it, cycles are refused.
test('planMove keeps the topmost folders and refuses cycles', () => {
  const plan = planMove([
    { kind: 'solutionFolder', folder: '/A/' },
    { kind: 'solutionFolder', folder: '/A/B/' },
    { kind: 'project', project: 'C:\\s\\P1\\P1.csproj', parent: '/A/B/' },
    { kind: 'project', project: 'C:\\s\\P2\\P2.csproj', parent: '/C/' },
    { kind: 'unloaded', project: 'c:\\s\\p2\\p2.csproj', parent: '/C/' },
    { kind: 'solutionFile', folder: '/A/', file: 'C:\\s\\a.txt' },
    { kind: 'solutionFile', folder: '/D/', file: 'C:\\s\\d.txt' }
  ], '/E/');
  assert.deepEqual(plan, { projects: ['C:\\s\\P2\\P2.csproj'], folders: ['/A/'], items: [{ folder: '/D/', file: 'C:\\s\\d.txt' }], destination: '/E/' });
  assert.throws(() => planMove([{ kind: 'solutionFolder', folder: '/A/' }], '/A/B/'), /cannot be moved into itself/);
  assert.throws(() => planMove([{ kind: 'solutionFolder', folder: '/A/' }], '/A/'), /cannot be moved into itself/);
  assert.deepEqual(planMove([{ kind: 'solutionFolder', folder: '/A/B/' }], null).folders, ['/A/B/']);
  assert.throws(() => planMove([{ kind: 'file', file: 'x' }], null), /Nothing to move/);
});

test('moveDestination: drop targets of solution-level nodes', () => {
  assert.equal(moveDestination({ kind: 'solution' }), null);
  assert.equal(moveDestination({ kind: 'solutionFolder', folder: '/A/' }), '/A/');
  assert.equal(moveDestination({ kind: 'project', parent: '/B/' }), '/B/');
  assert.equal(moveDestination({ kind: 'unloaded', parent: null }), null);
  assert.equal(moveDestination({ kind: 'solutionFile', folder: '/Solution Items/' }), '/Solution Items/');
  assert.equal(moveDestination({ kind: 'folder' }), undefined);
});

// Solution filters: projects outside the filter are loaded on top of it, unloaded projects are reloaded.
test('withLoaded and isLoaded follow the solution filter', () => {
  const all = [{ path: 'C:\\s\\A.csproj', filtered: true }, { path: 'C:\\s\\B.csproj', filtered: false }, { path: 'C:\\s\\C.csproj', filtered: false }];
  const settings = { unloaded: ['c:\\s\\a.csproj'], loaded: [], startup: [] };
  assert.equal(isLoaded(settings, all[0]), false);
  assert.equal(isLoaded(settings, all[1]), false);
  const next = withLoaded(settings, all, ['C:\\s\\A.csproj', 'c:\\s\\b.csproj', 'C:\\s\\Unknown.csproj']);
  assert.deepEqual(next, { unloaded: [], loaded: ['C:\\s\\B.csproj'], startup: [] });
  assert.ok(all.slice(0, 2).every(p => isLoaded(next, p)));
  assert.equal(isLoaded(next, all[2]), false);
});

test('filterTree groups projects by solution folder and prunes empty folders', () => {
  const tree = filterTree([
    { name: 'Src', path: '/Src/', parent: null },
    { name: 'Apps', path: '/Src/Apps/', parent: '/Src/' },
    { name: 'Empty', path: '/Empty/', parent: null }
  ], [
    { name: 'Lib', path: path.join(path.resolve('/s'), 'Lib', 'Lib.csproj'), folder: null },
    { name: 'App10', path: path.join(path.resolve('/s'), 'App10', 'App10.csproj'), folder: '/Src/Apps/' },
    { name: 'App9', path: path.join(path.resolve('/s'), 'App9', 'App9.csproj'), folder: '/Src/Apps/' }
  ], path.resolve('/s'));
  assert.deepEqual(tree.map(n => n.name), ['Src', 'Lib']);
  assert.deepEqual(tree[0].children[0].children.map(n => n.name), ['App9', 'App10']);
  assert.equal(tree[1].description, path.join('Lib', 'Lib.csproj'));
  assert.deepEqual(projectsUnder(tree[0]), [path.join(path.resolve('/s'), 'App9', 'App9.csproj'), path.join(path.resolve('/s'), 'App10', 'App10.csproj')]);
});

test('web site templates and view slots', () => {
  const form = websiteItemTemplates().find(t => t.extension === '.aspx');
  assert.equal(defaultFileName(form), 'WebForm1.aspx');
  assert.match(form.content('My Page'), /CodeFile="My Page\.aspx\.cs" Inherits="My_Page"/);
  assert.match(form.companion.content('1st'), /public partial class _1st : Page/);
  assert.equal(websiteItemTemplates().find(t => t.extension === '.cs').folder, 'App_Code');
  assert.equal(freeSlot([]), 1);
  assert.equal(freeSlot([1, 3]), 2);
  assert.equal(freeSlot([1, 2, 3]), undefined);
});

// New Sample Solution: the sample is copied byte for byte without the build outputs of a sample built in place, with the
// .NET of the installed SDK; the .sln is opened on Windows, the .slnf filter elsewhere; a folder that is not empty is refused.
test('Sample solutions: copy without build outputs, .NET of the SDK and the solution to open', () => {
  const { createSample, sdkFramework } = require('../../out/core/Samples');
  assert.equal(sdkFramework('11.0.101\n'), 'net11.0');
  assert.equal(sdkFramework('10.0.100-rc.2.25502.107'), 'net10.0');
  assert.equal(sdkFramework('3.1.426'), undefined);
  assert.equal(sdkFramework(''), undefined);
  const source = path.join(__dirname, '..', '..', 'samples', 'Showcase');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-sample-'));
  try {
    const built = path.join(root, 'built');
    fs.cpSync(source, built, { recursive: true });
    for (const output of [['src', 'Core', 'obj'], ['src', 'App', 'bin', 'Debug'], ['x64', 'Debug'], ['native', 'Engine', 'x64'], ['.vs']]) {
      fs.mkdirSync(path.join(built, ...output), { recursive: true });
      fs.writeFileSync(path.join(built, ...output, 'output.txt'), '');
    }
    const windows = path.join(root, 'windows');
    assert.equal(createSample(built, windows, { framework: 'net11.0', windows: true }), path.join(windows, 'Showcase.sln'));
    for (const output of [['src', 'Core', 'obj'], ['src', 'App', 'bin'], ['x64'], ['native', 'Engine', 'x64'], ['.vs']])
      assert.ok(!fs.existsSync(path.join(windows, ...output)), output.join('/'));
    assert.match(fs.readFileSync(path.join(windows, 'Directory.Build.props'), 'utf8'), /<ShowcaseFramework>net11\.0<\/ShowcaseFramework>/);
    assert.deepEqual(fs.readFileSync(path.join(windows, 'Showcase.sln')), fs.readFileSync(path.join(source, 'Showcase.sln')));
    assert.ok(fs.existsSync(path.join(windows, 'src', 'Core', 'Données', 'Modèle.cs')));
    const other = path.join(root, 'other');
    assert.equal(createSample(source, other), path.join(other, 'Showcase.slnf'));
    assert.equal(fs.readFileSync(path.join(other, 'Directory.Build.props'), 'utf8'), fs.readFileSync(path.join(source, 'Directory.Build.props'), 'utf8'));
    assert.throws(() => createSample(source, other), /This folder already exists and is not empty\./);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// NuGet settings (Options > NuGet Package Manager): effective sources follow NuGet's rules (closest file first, a
// closer definition wins, <clear /> stops at its file, a source disabled by any file stays disabled), and every edit
// keeps the comments, line endings and formatting of nuget.config and Directory.Build.props.
test('NuGet settings: effective sources, source edits, Package Source Mapping and audit properties', () => {
  const n = require('../../out/core/NuGetConfig');
  const config = lines => [...lines, ''].join('\r\n');
  const solution = config(['<?xml version="1.0" encoding="utf-8"?>', '<configuration>', '  <!-- team feeds -->', '  <packageSources>',
    '    <add key="Contoso" value="https://pkgs.dev.azure.com/contoso/_packaging/feed/nuget/v3/index.json" />',
    '    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />', '  </packageSources>', '</configuration>']);
  const user = config(['<configuration>', '  <packageSources>', '    <add key="nuget.org" value="https://example.org/old.json" />',
    '    <add key="Local" value="C:\\packages" />', '  </packageSources>', '  <disabledPackageSources>', '    <add key="Contoso" value="true" />',
    '  </disabledPackageSources>', '  <packageSourceCredentials>', '    <Local_x0020_Feed>', '      <add key="Username" value="me" />', '    </Local_x0020_Feed>',
    '  </packageSourceCredentials>', '</configuration>']);
  const machine = config(['<configuration>', '  <packageSources>', '    <add key="Offline" value="C:\\offline" />', '  </packageSources>', '</configuration>']);
  const chain = (texts) => texts.map(([file, level, text]) => ({ path: file, level, readOnly: level === 'machine', content: n.readConfig(text) }));
  let effective = n.effectiveSources(chain([['s', 'folder', solution], ['u', 'user', user], ['m', 'machine', machine]]));
  assert.deepEqual(effective.sources.map(s => [s.name, s.file, s.enabled]),
    [['Contoso', 's', false], ['nuget.org', 's', true], ['Local', 'u', true], ['Offline', 'm', true]]);
  assert.equal(effective.sources[1].value, 'https://api.nuget.org/v3/index.json');
  // A closer value="false" does not enable a source again (checked against dotnet nuget list source).
  const enabling = n.setSourceDisabled(solution, 'Contoso', true).replace('value="true"', 'value="false"');
  assert.equal(n.effectiveSources(chain([['s', 'folder', enabling], ['u', 'user', user]])).sources[0].enabled, false);
  // <clear /> keeps the sources of its own file only; a <clear /> of disabled sources drops the farther entries.
  const cleared = n.setClear(n.setClear(solution, 'packageSources', true), 'packageSources', true);
  assert.equal((cleared.match(/<clear \/>/g) ?? []).length, 1);
  assert.ok(cleared.includes('  <packageSources>\r\n    <clear />\r\n    <add key="Contoso"'));
  effective = n.effectiveSources(chain([['s', 'folder', cleared], ['u', 'user', user], ['m', 'machine', machine]]));
  assert.deepEqual(effective.sources.map(s => s.name), ['Contoso', 'nuget.org']);
  assert.equal(n.setClear(cleared, 'packageSources', false), solution);

  // Add, rename (with its disabled, credentials and mapping entries), move, disable and remove keep the rest as is.
  let text = n.addSource(user, { name: 'Local Feed', value: ' C:\\feed ' });
  assert.ok(text.includes('    <add key="Local" value="C:\\packages" />\r\n    <add key="Local Feed" value="C:\\feed" />\r\n  </packageSources>'));
  assert.throws(() => n.addSource(text, { name: 'local feed', value: 'C:\\x' }), /already exists/);
  assert.throws(() => n.addSource(text, { name: 'Ftp', value: 'ftp://example.org/' }), /http\(s\) URL or a folder/);
  text = n.setPatternSources(text, 'Contoso.*', ['Local Feed']);
  text = n.setSourceDisabled(text, 'Local Feed', true);
  text = n.updateSource(text, 'Local Feed', { name: 'Team Feed', value: 'D:\\feed' });
  assert.ok(text.includes('<add key="Team Feed" value="D:\\feed" />'));
  assert.ok(text.includes('    <Team_x0020_Feed>\r\n      <add key="Username" value="me" />\r\n    </Team_x0020_Feed>'));
  assert.ok(text.includes('<packageSource key="Team Feed">') && text.includes('<add key="Team Feed" value="true" />'));
  assert.ok(!text.includes('Local Feed') && !text.includes('Local_x0020_Feed'));
  text = n.moveSource(text, 'Team Feed', -1);
  assert.deepEqual(n.readConfig(text).sources.map(s => s.name), ['nuget.org', 'Team Feed', 'Local']);
  assert.equal(n.moveSource(text, 'nuget.org', -1), text);
  text = n.setSourceDisabled(text, 'Team Feed', false);
  assert.ok(!text.includes('<add key="Team Feed" value="true" />') && text.includes('<add key="Contoso" value="true" />'));
  const removed = n.removeSource(text, 'Team Feed');
  assert.ok(!/Team|packageSourceMapping|packageSourceCredentials/.test(removed));
  assert.equal(n.setSourceDisabled(n.removeSource(n.addSource(user, { name: 'X', value: 'C:\\x' }), 'X'), 'Contoso', false).includes('disabledPackageSources'), false);

  // Package Source Mapping: a pattern maps to exactly the given sources; empty sections are removed.
  text = n.setPatternSources(solution, 'Contoso.*', ['Contoso']);
  text = n.setPatternSources(text, '*', ['nuget.org', 'Contoso']);
  assert.deepEqual(n.patternSources(n.readConfig(text)), [{ pattern: 'Contoso.*', sources: ['Contoso'] }, { pattern: '*', sources: ['Contoso', 'nuget.org'] }]);
  text = n.setPatternSources(text, '*', ['nuget.org']);
  assert.deepEqual(n.patternSources(n.readConfig(text)), [{ pattern: 'Contoso.*', sources: ['Contoso'] }, { pattern: '*', sources: ['nuget.org'] }]);
  assert.ok(text.includes('  <packageSourceMapping>\r\n    <packageSource key="Contoso">\r\n      <package pattern="Contoso.*" />\r\n    </packageSource>'));
  assert.equal(n.setPatternSources(n.setPatternSources(text, 'Contoso.*', []), '*', []), solution);
  assert.throws(() => n.setPatternSources(text, 'Bad pattern', ['Contoso']), /Invalid package pattern/);
  assert.ok(n.validPattern('*') && n.validPattern('Newtonsoft.Json') && !n.validPattern('*.Json'));

  // Audit sources and credentials (entries as NuGet writes them).
  text = n.addAuditSource(solution, { name: 'nuget.org', value: 'https://api.nuget.org/v3/index.json' });
  assert.deepEqual(n.effectiveSources(chain([['s', 'folder', text]])).auditSources.map(s => s.name), ['nuget.org']);
  assert.throws(() => n.addAuditSource(solution, { name: 'Local', value: 'C:\\feed' }), /http\(s\) URL/);
  assert.equal(n.removeAuditSource(text, 'nuget.org'), solution);
  text = n.setCredentials(solution, 'Contoso', [{ key: 'Username', value: 'me' }, { key: 'ClearTextPassword', value: '%CONTOSO_PAT%' }]);
  assert.deepEqual(n.readConfig(text).credentials, ['Contoso']);
  assert.equal(n.setCredentials(text, 'Contoso', undefined), solution);
  assert.equal(n.decodeName(n.encodeName('My Feed 2')), 'My Feed 2');
  assert.equal(n.encodeName('1_x0041_'), '_x0031__x005F_x0041_');
  assert.ok(n.isAzureArtifacts('https://pkgs.dev.azure.com/contoso/_packaging/feed/nuget/v3/index.json') && !n.isAzureArtifacts('https://api.nuget.org/v3/index.json'));
  assert.throws(() => n.readConfig('<Project />'), /<configuration>/);

  // NuGet Audit properties of Directory.Build.props: unconditioned values, set, removed with their empty group.
  const props = '<Project>\r\n  <PropertyGroup Condition="\'$(Configuration)\' == \'Debug\'">\r\n    <NuGetAuditLevel>critical</NuGetAuditLevel>\r\n  </PropertyGroup>\r\n</Project>\r\n';
  assert.deepEqual(n.readAudit(props), { suppressions: [] });
  let audit = n.setAuditProperty(props, 'NuGetAuditLevel', 'moderate');
  audit = n.setAuditProperty(audit, 'NuGetAuditMode', 'all');
  audit = n.setAuditSuppression(audit, 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', true);
  assert.equal(n.setAuditSuppression(audit, 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', true), audit);
  assert.deepEqual(n.readAudit(audit), { NuGetAuditLevel: 'moderate', NuGetAuditMode: 'all', suppressions: ['https://github.com/advisories/GHSA-aaaa-bbbb-cccc'] });
  assert.ok(audit.includes('  <PropertyGroup>\r\n    <NuGetAuditLevel>moderate</NuGetAuditLevel>\r\n    <NuGetAuditMode>all</NuGetAuditMode>\r\n  </PropertyGroup>'));
  audit = n.setAuditSuppression(n.setAuditProperty(n.setAuditProperty(audit, 'NuGetAuditLevel', null), 'NuGetAuditMode', null), 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', false);
  assert.equal(audit, props);
  assert.throws(() => n.setAuditProperty(props, 'NuGetAuditMode', 'some'), /Invalid value/);
  assert.throws(() => n.setAuditSuppression(props, 'GHSA-aaaa', true), /must be a URL/);
  assert.ok(n.newBuildProps(true).includes("GetPathOfFileAbove('Directory.Build.props'"));

  // Configuration files of a folder and its parents, closest first (fallback of `dotnet nuget config paths`).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-nugetconfig-'));
  try {
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nuget.config'), machine);
    fs.writeFileSync(path.join(root, 'a', 'b', 'NuGet.Config'), machine);
    const found = n.folderConfigFiles(path.join(root, 'a', 'b'));
    assert.deepEqual(found.slice(0, 2), [path.join(root, 'a', 'b', 'NuGet.Config'), path.join(root, 'nuget.config')]);
    assert.equal(n.closestBuildProps(path.join(root, 'a', 'b')), undefined);
    fs.writeFileSync(path.join(root, 'a', 'Directory.Build.props'), '<Project />');
    assert.equal(n.closestBuildProps(path.join(root, 'a', 'b')), path.join(root, 'a', 'Directory.Build.props'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Dependency Graph: one node per project (references outside the solution become external nodes), a project reference
// also stored as a build dependency is drawn once as a reference, packages only when requested; dependencies sit in
// later layers than the projects using them, boxes of a layer never overlap, and the edge closing a cycle is marked.
test('Dependency graph: nodes, edges, layers, cycles and DGML', () => {
  const { buildGraph, layoutGraph, toDgml } = require('../../out/core/DependencyGraph');
  const project = (name, extra = {}) => ({
    name, path: `C:\\src\\${name}\\${name}.csproj`, type: 'cs', exists: true, dependencies: [], references: [], packages: [], error: null, ...extra
  });
  const file = name => `C:\\src\\${name}\\${name}.csproj`;
  const projects = [
    project('App', { references: [file('Lib'), file('Core'), 'C:\\other\\Tools\\Tools.vbproj'], dependencies: [file('Lib'), file('Gone')],
      packages: [{ name: 'Newtonsoft.Json', version: '13.0.3' }] }),
    project('Lib', { references: [file('Core')], packages: [{ name: 'Newtonsoft.Json', version: '13.0.3' }] }),
    project('Core', { exists: false }),
    project('Web', { dependencies: [file('Core')] })
  ];
  const plain = buildGraph(projects, { packages: false });
  assert.deepEqual(plain.nodes.map(n => [n.label, n.kind]),
    [['App', 'project'], ['Lib', 'project'], ['Core', 'project'], ['Web', 'project'], ['Tools', 'external']]);
  assert.equal(plain.nodes.find(n => n.label === 'Core').missing, true);
  assert.equal(plain.nodes.find(n => n.label === 'Tools').detail, 'vbproj');
  // Node ids are lowercase on Windows only (file names are case-sensitive elsewhere).
  const last = id => id.split('\\').pop().toLowerCase();
  const kinds = Object.fromEntries(plain.edges.map(e => [`${last(e.from)}>${last(e.to)}`, e.kind]));
  assert.deepEqual(kinds, {
    'app.csproj>lib.csproj': 'reference', 'app.csproj>core.csproj': 'reference', 'app.csproj>tools.vbproj': 'reference',
    'lib.csproj>core.csproj': 'reference', 'web.csproj>core.csproj': 'build'
  });
  const withPackages = buildGraph(projects, { packages: true });
  assert.deepEqual(withPackages.nodes.filter(n => n.kind === 'package').map(n => [n.label, n.detail]), [['Newtonsoft.Json', '13.0.3']]);
  assert.equal(withPackages.edges.filter(e => e.kind === 'package').length, 2);

  for (const direction of ['TB', 'LR']) {
    const layout = layoutGraph(buildGraph(projects, { packages: true }), direction);
    const at = label => layout.nodes.find(n => n.label === label);
    assert.deepEqual(layout.cycles, []);
    for (const e of layout.edges) {
      const from = layout.nodes.find(n => n.id === e.from);
      const to = layout.nodes.find(n => n.id === e.to);
      assert.ok(to.layer > from.layer, `${from.label} before ${to.label}`);
    }
    assert.deepEqual([at('App').layer, at('Lib').layer, at('Core').layer, at('Web').layer], [0, 1, 2, 0]);
    for (const a of layout.nodes) for (const b of layout.nodes) {
      if (a === b || a.layer !== b.layer) continue;
      const apart = direction === 'TB' ? a.x + a.width <= b.x || b.x + b.width <= a.x : a.y + a.height <= b.y || b.y + b.height <= a.y;
      assert.ok(apart, `${a.label} and ${b.label} overlap`);
    }
    for (const n of layout.nodes) assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.width <= layout.width && n.y + n.height <= layout.height, n.label);
  }

  const cyclic = [project('A', { references: [file('B')] }), project('B', { references: [file('C')] }), project('C', { references: [file('A')] })];
  const layout = layoutGraph(buildGraph(cyclic, { packages: false }), 'TB');
  assert.deepEqual(layout.cycles, [['A', 'B', 'C']]);
  assert.deepEqual(layout.edges.filter(e => e.cycle).map(e => [last(e.from), last(e.to)]), [['c.csproj', 'a.csproj']]);
  assert.deepEqual(layout.nodes.map(n => n.layer), [0, 1, 2]);

  const dgml = toDgml(layout, 'Shop & <Co>', 'LR');
  assert.match(dgml, /^<\?xml version="1\.0" encoding="utf-8"\?>\r\n<DirectedGraph Title="Shop &amp; &lt;Co&gt;" GraphDirection="LeftToRight"/);
  assert.equal((dgml.match(/<Node /g) || []).length, 3);
  assert.match(dgml, /<Link Source="p:c:\\src\\c\\c\.csproj" Target="p:c:\\src\\a\\a\.csproj" Category="ProjectReference" Cycle="True" \/>/i);
  assert.match(dgml, /<Node Id="p:c:\\src\\a\\a\.csproj" Label="A" Category="Project" FilePath="C:\\src\\A\\A\.csproj" \/>/i);
  assert.match(dgml, /<Property Id="FilePath" Label="File Path" DataType="System.String" IsReference="True" \/>/);
});
