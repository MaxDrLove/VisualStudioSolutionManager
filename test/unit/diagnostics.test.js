const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  compareVersions, selectSdk, globalJsonStatus, restoreStatus, loadSuggestions, parseFramework, platformTarget,
  compatibilityFindings, compareFrameworks, binaryLogPath
} = require('../../out/core/Diagnostics');

// Project system diagnostics without VS Code: .NET SDK selection (global.json), Project Load Diagnostics suggestions,
// Project Compatibility Checker findings and "Build with Binary Log" paths.

test('SDK versions follow semantic versioning', () => {
  assert.ok(compareVersions('8.0.100', '8.0.101') < 0);
  assert.ok(compareVersions('10.0.100', '9.0.300') > 0);
  assert.ok(compareVersions('9.0.100-preview.1', '9.0.100') < 0);
  assert.ok(compareVersions('9.0.100-preview.2', '9.0.100-preview.10') < 0);
  assert.equal(compareVersions('8.0.100', '8.0.100'), 0);
});

test('global.json SDK selection applies the rollForward policies', () => {
  const installed = ['8.0.100', '8.0.110', '8.0.204', '8.0.303', '9.0.100', '10.0.100-rc.1.25451.107'];
  assert.equal(selectSdk(null, installed), '10.0.100-rc.1.25451.107');
  assert.equal(selectSdk({ version: '8.0.100', rollForward: null, allowPrerelease: null }, installed), '8.0.110', 'latestPatch by default');
  assert.equal(selectSdk({ version: '8.0.100', rollForward: 'patch', allowPrerelease: null }, installed), '8.0.100');
  assert.equal(selectSdk({ version: '8.0.105', rollForward: 'disable', allowPrerelease: null }, installed), null);
  assert.equal(selectSdk({ version: '8.0.150', rollForward: 'latestPatch', allowPrerelease: null }, installed), null);
  assert.equal(selectSdk({ version: '8.0.150', rollForward: 'feature', allowPrerelease: null }, installed), '8.0.204', 'lowest higher feature band');
  assert.equal(selectSdk({ version: '8.0.100', rollForward: 'latestFeature', allowPrerelease: null }, installed), '8.0.303');
  assert.equal(selectSdk({ version: '8.0.400', rollForward: 'minor', allowPrerelease: null }, installed), null);
  assert.equal(selectSdk({ version: '8.0.400', rollForward: 'major', allowPrerelease: null }, installed), '9.0.100');
  assert.equal(selectSdk({ version: '8.0.100', rollForward: 'latestMajor', allowPrerelease: false }, installed), '9.0.100');
  assert.equal(selectSdk({ version: '8.0.100', rollForward: 'latestMajor', allowPrerelease: true }, installed), '10.0.100-rc.1.25451.107');

  const globalJson = { path: 'C:\\src\\global.json', version: '7.0.100', rollForward: 'latestFeature', allowPrerelease: false, msBuildSdks: {}, error: null };
  const missing = globalJsonStatus(globalJson, installed);
  assert.equal(missing.ok, false);
  assert.match(missing.message, /7\.0\.100.*no installed SDK matches/);
  assert.deepEqual(globalJsonStatus({ ...globalJson, version: '8.0.100' }, installed).selected, '8.0.303');
  assert.equal(globalJsonStatus({ ...globalJson, rollForward: 'newest' }, installed).ok, false);
  assert.equal(globalJsonStatus({ ...globalJson, error: 'Unexpected end' }, installed).ok, false);
  assert.equal(globalJsonStatus(null, installed), undefined);
});

const restore = (overrides = {}) => ({
  style: 'PackageReference', assetsFile: 'C:\\src\\App\\obj\\project.assets.json', assetsExists: true, assetsTime: null,
  assetsProject: 'C:\\src\\App\\App.csproj', frameworks: ['net8.0'], missingFrameworks: [], newerInputs: [], cacheFile: null,
  cacheSuccess: true, expectedPackages: 0, missingPackageCount: 0, missingPackages: [], packagesConfig: null, packagesFolder: null,
  missingConfigPackages: [], messages: [], ...overrides
});

test('restore state of a project', () => {
  assert.equal(restoreStatus(undefined), 'none');
  assert.equal(restoreStatus(restore()), 'ok');
  assert.equal(restoreStatus(restore({ assetsExists: false })), 'missing');
  assert.equal(restoreStatus(restore({ cacheSuccess: false })), 'failed');
  assert.equal(restoreStatus(restore({ newerInputs: ['C:\\src\\Directory.Packages.props'] })), 'outdated');
  assert.equal(restoreStatus(restore({ style: 'PackagesConfig', missingConfigPackages: ['Newtonsoft.Json.13.0.1'] })), 'missing');
  assert.equal(restoreStatus(restore({ style: 'None', assetsFile: null })), 'none');
});

test('suggested fixes of a project load, most severe first', () => {
  const result = {
    project: 'C:\\src\\App\\App.csproj', name: 'App', language: 'cs', sdkStyle: true,
    configuration: { configurationName: 'Debug', platform: 'AnyCPU' }, totalMs: 900,
    inspection: {
      project: 'C:\\src\\App\\App.csproj', engine: 'dotnet', msBuild: '17.14', status: 'partial', evaluationMs: 6200,
      messages: [
        { severity: 'error', code: 'MSB4019', message: 'Imported project not found', file: 'C:\\src\\App\\App.csproj', line: 12, column: 3 },
        { severity: 'error', code: 'MSB4019', message: 'Imported project not found', file: 'C:\\src\\App\\App.csproj', line: 12, column: 3 },
        { severity: 'error', code: 'MSB4236', message: 'SDK not found', file: null, line: 0, column: 0 }
      ],
      imports: [], sdks: [], values: {}, globals: {}, log: null, importEvents: true
    },
    globalJson: { path: 'C:\\src\\global.json', version: '6.0.100', rollForward: 'disable', allowPrerelease: null, msBuildSdks: {}, error: null },
    cliSdk: null, cliError: null,
    restore: restore({ newerInputs: ['C:\\src\\App\\App.csproj'] })
  };
  const suggestions = loadSuggestions(result, ['8.0.100']);
  assert.deepEqual(suggestions.map(s => s.severity), ['error', 'error', 'error', 'warning', 'warning', 'info']);
  assert.ok(suggestions.every((s, i) => !i || ['error', 'warning', 'info'].indexOf(suggestions[i - 1].severity) <= ['error', 'warning', 'info'].indexOf(s.severity)));
  const missingImport = suggestions.filter(s => s.detail === 'Imported project not found');
  assert.equal(missingImport.length, 1, 'duplicate messages are reported once');
  assert.deepEqual({ ...missingImport[0].action, label: undefined }, { kind: 'open', label: undefined, file: 'C:\\src\\App\\App.csproj', line: 12, column: 3 });
  assert.equal(suggestions.find(s => s.detail === 'SDK not found').action.kind, 'download');
  assert.equal(suggestions.find(s => s.action?.file === 'C:\\src\\global.json').severity, 'error');
  assert.equal(suggestions.filter(s => s.action?.kind === 'restore').length, 1);
  assert.match(suggestions.at(-1).message, /6\.2 s/);
  assert.deepEqual(loadSuggestions({ ...result, inspection: { ...result.inspection, status: 'loaded', evaluationMs: 100, messages: [] }, globalJson: null, restore: restore() }), []);
});

test('target frameworks and processor architectures', () => {
  assert.deepEqual(parseFramework('net8.0'), { identifier: '.NETCoreApp', version: [8, 0], platform: undefined });
  assert.deepEqual(parseFramework('net8.0-windows10.0.19041.0').platform, 'windows');
  assert.deepEqual(parseFramework('net48'), { identifier: '.NETFramework', version: [4, 8, 0] });
  assert.deepEqual(parseFramework('net472').version, [4, 7, 2]);
  assert.equal(parseFramework('netstandard2.0').identifier, '.NETStandard');
  assert.equal(parseFramework('netcoreapp3.1').identifier, '.NETCoreApp');
  assert.equal(parseFramework('uap10.0').identifier, 'other');
  assert.deepEqual(['net10.0', 'net48', 'net8.0', 'netstandard2.0'].sort(compareFrameworks), ['netstandard2.0', 'net48', 'net8.0', 'net10.0']);

  assert.equal(platformTarget({}), 'anycpu');
  assert.equal(platformTarget({ PlatformTarget: 'x64' }), 'x64');
  assert.equal(platformTarget({ PlatformTarget: 'Any CPU' }), 'anycpu');
  assert.equal(platformTarget({ OutputType: 'Exe', Prefer32Bit: 'true', TargetFrameworkIdentifier: '.NETFramework' }), 'x86');
  assert.equal(platformTarget({ OutputType: 'Exe', Prefer32Bit: 'true', TargetFrameworkIdentifier: '.NETCoreApp' }), 'anycpu');
  assert.equal(platformTarget({ OutputType: 'Library', Prefer32Bit: 'true', TargetFrameworkIdentifier: '.NETFramework' }), 'anycpu');
});

const environment = (overrides = {}) => ({
  sdks: [{ version: '8.0.400', path: 'C:\\dotnet\\sdk\\8.0.400' }, { version: '10.0.100', path: 'C:\\dotnet\\sdk\\10.0.100' }],
  cliSdk: '10.0.100', cliError: null, globalJson: null, inProcess: '10.0.100', native: 'C:\\VS\\MSBuild.exe',
  frameworkPacks: ['v4.7.2', 'v4.8'], windowsSdks: ['10.0.22621.0', '10.0.26100.0'], toolsets: ['v142', 'v143'], platforms: ['Win32', 'x64'],
  ...overrides
});
const root = 'C:\\src';
const projectFact = (name, overrides = {}) => ({
  path: path.join(root, name, `${name}.${overrides.language === 'cpp' ? 'vcxproj' : 'csproj'}`), name, language: 'cs', sdkStyle: true,
  kind: 'dotnet', loaded: true, error: null, properties: { OutputType: 'Library', TargetFrameworkIdentifier: '.NETCoreApp' },
  frameworks: ['net8.0'], references: [], restore: [], ...overrides
});
const reference = (target, overrides = {}) => ({
  path: target.path, include: `..\\${target.name}\\${path.basename(target.path)}`, exists: true, inSolution: true, file: null, line: 9, column: 5,
  metadata: {}, nearest: [], ...overrides
});

test('compatibility of project references: frameworks, architectures and native projects', () => {
  const lib = projectFact('Lib', { frameworks: ['net10.0'] });
  const lib64 = projectFact('Lib64', { properties: { OutputType: 'Library', PlatformTarget: 'x64' } });
  const native = projectFact('Native', { language: 'cpp', kind: 'native', sdkStyle: false, frameworks: [], properties: { PlatformToolset: 'v143', WindowsTargetPlatformVersion: '10.0' } });
  const app = projectFact('App', {
    properties: { OutputType: 'Exe', PlatformTarget: 'x86', TargetFrameworkIdentifier: '.NETCoreApp' },
    references: [
      reference(lib, { file: path.join(root, 'App', 'App.csproj'), nearest: [{ framework: 'net8.0', nearest: null }] }),
      reference(lib64, { nearest: [{ framework: 'net8.0', nearest: 'net8.0' }] }),
      reference(native),
      reference({ path: path.join(root, 'Gone', 'Gone.csproj'), name: 'Gone' }, { exists: false })
    ]
  });
  // The same reference kept for the build order only is not a compatibility problem.
  const tool = projectFact('Tool', { references: [reference(lib, { metadata: { ReferenceOutputAssembly: 'false' }, nearest: [{ framework: 'net8.0', nearest: null }] })] });
  const findings = compatibilityFindings({ projects: [app, lib, lib64, native, tool], outside: [], rulesError: null, environment: environment() });
  assert.deepEqual(findings.map(f => f.code).sort(), ['DLC0009', 'DLC0010', 'MSB3270', 'NU1201']);
  assert.ok(findings.every(f => f.projectName === 'App' && f.severity === 'error'));

  const nu1201 = findings.find(f => f.code === 'NU1201');
  assert.equal(nu1201.file, path.join(root, 'App', 'App.csproj'));
  assert.equal(nu1201.line, 9);
  assert.deepEqual(nu1201.fixes.map(({ kind, project, value }) => ({ kind, project, value })), [
    { kind: 'addFramework', project: lib.path, value: 'net8.0' },
    { kind: 'retarget', project: app.path, value: 'net10.0' }
  ]);

  const mismatch = findings.find(f => f.code === 'MSB3270');
  assert.equal(mismatch.reference, lib64.path);
  assert.deepEqual(mismatch.fixes.map(({ project, name, value, previous }) => ({ project, name, value, previous })), [
    { project: lib64.path, name: 'PlatformTarget', value: 'AnyCPU', previous: 'x64' },
    { project: app.path, name: 'PlatformTarget', value: 'x64', previous: 'x86' }
  ]);
  assert.deepEqual(findings.find(f => f.code === 'DLC0010').fixes.map(f => [f.kind, f.reference]), [['referenceOutputAssembly', native.path]]);

  // An AnyCPU library referencing an x64 library only gets a warning; a referenced project outside the solution
  // folder is never changed by a fix; SkipGetTargetFrameworkProperties opts out of the framework check.
  const anyLibrary = projectFact('Any', { references: [reference(lib64), reference(lib, { metadata: { SkipGetTargetFrameworkProperties: 'true' }, nearest: [{ framework: 'net8.0', nearest: null }] })] });
  const [warning] = compatibilityFindings({ projects: [anyLibrary, lib, lib64], outside: [lib64.path], rulesError: null, environment: environment() });
  assert.equal(warning.severity, 'warning');
  assert.deepEqual(warning.fixes, []);
});

test('compatibility with the installed SDKs, targeting packs, toolsets and Windows SDKs', () => {
  const classic = projectFact('Classic', { sdkStyle: false, frameworks: ['net45'], properties: { TargetFrameworkIdentifier: '.NETFramework', TargetFrameworkVersion: 'v4.5' } });
  const future = projectFact('Future', { frameworks: ['net12.0'] });
  const cpp = projectFact('Engine', { language: 'cpp', kind: 'native', sdkStyle: false, frameworks: [],
    properties: { PlatformToolset: 'v140', WindowsTargetPlatformVersion: '10.0.17763.0' } });
  const packages = projectFact('Packages', {
    restore: [
      { severity: 'error', code: 'NU1202', message: 'Package X 1.0.0 is not compatible with net8.0', file: null, line: 0, column: 0 },
      { severity: 'warning', code: 'NU1603', message: 'Not a compatibility message', file: null, line: 0, column: 0 }
    ]
  });
  const globalJson = { path: path.join(root, 'global.json'), version: '9.0.100', rollForward: 'latestFeature', allowPrerelease: false, msBuildSdks: {}, error: null };
  const findings = compatibilityFindings({ projects: [classic, future, cpp, packages], outside: [], rulesError: null, environment: environment({ globalJson }) });
  const byCode = Object.fromEntries(findings.map(f => [f.code, f]));
  assert.deepEqual(Object.keys(byCode).sort(), ['DLC0001', 'DLC0004', 'DLC0005', 'DLC0007', 'DLC0008', 'NU1202']);
  assert.equal(byCode.DLC0001.file, globalJson.path);
  assert.deepEqual(byCode.DLC0004.fixes.map(f => [f.kind, f.value]), [['retarget', 'net10.0']]);
  assert.equal(byCode.DLC0005.projectName, 'Classic');
  assert.deepEqual(byCode.DLC0007.fixes.map(f => [f.name, f.value, f.previous]), [['PlatformToolset', 'v143', 'v140']]);
  assert.deepEqual(byCode.DLC0008.fixes.map(f => [f.name, f.value]), [['WindowsTargetPlatformVersion', '10.0.26100.0']]);
  assert.equal(byCode.NU1202.category, 'package');

  // Installed: no finding. Without any C++ build tools, C++ projects get one error.
  const fine = compatibilityFindings({
    projects: [projectFact('Classic', { ...classic, properties: { ...classic.properties, TargetFrameworkVersion: 'v4.8' } }),
      projectFact('Engine', { ...cpp, properties: { PlatformToolset: 'v143', WindowsTargetPlatformVersion: '10.0' } })],
    outside: [], rulesError: null, environment: environment()
  });
  assert.deepEqual(fine, []);
  const noTools = compatibilityFindings({ projects: [cpp], outside: [], rulesError: null, environment: environment({ toolsets: [], native: null, windowsSdks: [] }) });
  assert.deepEqual(noTools.map(f => f.code), ['DLC0006', 'DLC0008']);
});

test('MFC and ATL libraries missing from the C++ toolset', () => {
  const properties = { PlatformToolset: 'v143', WindowsTargetPlatformVersion: '10.0', Platform: 'Win32', PlatformShortName: 'x86' };
  const cpp = (name, overrides) => projectFact(name, { language: 'cpp', kind: 'native', sdkStyle: false, frameworks: [], properties, ...overrides });
  const mfc = cpp('Mfc', { missingLibraries: ['MFC', 'ATL'] });
  const spectre = cpp('Spectre', { properties: { ...properties, SpectreMitigation: 'Spectre' }, missingLibraries: ['MFC'] });
  const findings = compatibilityFindings({ projects: [mfc, spectre, cpp('Plain', {})], outside: [], rulesError: null, environment: environment() });
  // Sorted by severity, project and title.
  assert.deepEqual(findings.map(f => [f.code, f.projectName, f.title]), [
    ['DLC0012', 'Mfc', 'The ATL libraries of the C++ toolset are not installed'],
    ['DLC0012', 'Mfc', 'The MFC libraries of the C++ toolset are not installed'],
    ['DLC0012', 'Spectre', 'The MFC libraries of the C++ toolset are not installed']
  ]);
  assert.equal(findings[1].message, 'Mfc uses MFC, but the MFC libraries are not installed for the v143 toolset and x86 (MSB8041).');
  assert.equal(findings[2].message, 'Spectre uses MFC with Spectre mitigation, but the Spectre-mitigated MFC libraries are not installed for the v143 toolset and x86 (MSB8042).');
  assert.ok(findings.every(f => f.severity === 'error' && f.category === 'toolset' && !f.fixes.length));
  // SpectreMitigation=false disables the mitigation (Microsoft.CppBuild.targets).
  const [disabled] = compatibilityFindings({ projects: [cpp('Off', { properties: { ...properties, SpectreMitigation: 'false' }, missingLibraries: ['ATL'] })],
    outside: [], rulesError: null, environment: environment() });
  assert.match(disabled.message, /\(MSB8041\)\.$/);
  // A missing toolset is reported alone (MSB8020 stops the build before the MFC/ATL check).
  const legacy = compatibilityFindings({ projects: [cpp('Legacy', { properties: { ...properties, PlatformToolset: 'v100' }, missingLibraries: ['MFC'] })],
    outside: [], rulesError: null, environment: environment() });
  assert.deepEqual(legacy.map(f => f.code), ['DLC0007']);
});

test('binary logs of Build with Binary Log', () => {
  const date = new Date(2025, 0, 2, 3, 4, 5);
  const src = path.resolve('/src');
  assert.equal(binaryLogPath(path.join(src, 'Lib', 'Lib.csproj'), 'project', date), path.join(src, 'Lib', 'obj', 'Lib-20250102-030405.binlog'));
  assert.equal(binaryLogPath(path.join(src, 'Demo.slnx'), 'solution', date), path.join(src, '.vs', 'Demo', 'BinLogs', 'Demo-20250102-030405.binlog'));
});
