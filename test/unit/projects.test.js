// Pure helpers of the "projects" feature area (out/core/ProjectModel.js): target framework monikers, their support by the
// installed SDK, framework-conditioned declarations, MSBuild names and versions, and the build event macro preview.
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../../out/core/ProjectModel');

test('target framework monikers are parsed and composed', () => {
  assert.deepEqual(model.parseFramework('net9.0-windows10.0.19041.0'),
    { moniker: 'net9.0-windows10.0.19041.0', base: 'net9.0', family: 'net', version: '9.0', platform: 'windows', platformVersion: '10.0.19041.0' });
  assert.equal(model.parseFramework('net48').family, 'netframework');
  assert.equal(model.parseFramework('net48').version, '4.8');
  assert.equal(model.parseFramework('net472').version, '4.7.2');
  assert.equal(model.parseFramework('netstandard2.0').family, 'netstandard');
  assert.equal(model.parseFramework('netcoreapp3.1').family, 'netcoreapp');
  assert.equal(model.parseFramework('net8.0-android').platformVersion, undefined);
  assert.equal(model.parseFramework('net48-windows'), undefined, 'only .NET 5+ has OS-specific monikers');
  assert.equal(model.parseFramework('net 8.0'), undefined);
  assert.equal(model.parseFramework(''), undefined);

  assert.equal(model.composeFramework('net9.0', 'Windows', '10.0.19041.0'), 'net9.0-windows10.0.19041.0');
  assert.equal(model.composeFramework('net10.0', 'android'), 'net10.0-android');
  assert.equal(model.composeFramework('net8.0'), 'net8.0');
  assert.throws(() => model.composeFramework('net48', 'windows'), /\.NET 5 or later/);
  assert.throws(() => model.composeFramework('netcoreapp3.1', 'windows'), /\.NET 5 or later/);
  assert.throws(() => model.composeFramework('net9.0', 'windows', '10.x'), /Invalid platform version/);
  assert.throws(() => model.composeFramework('net9.0-windows', 'android'), /not a valid target framework/);
});

test('target framework lists choose TargetFramework or TargetFrameworks and reject invalid entries', () => {
  assert.deepEqual(model.normalizeFrameworks([' net8.0', 'NET8.0', '', 'net10.0 ']), ['net8.0', 'net10.0']);
  assert.equal(model.frameworkProperty(['net8.0']), 'TargetFramework');
  assert.equal(model.frameworkProperty(['net8.0', 'net10.0']), 'TargetFrameworks');
  assert.match(model.frameworksError([]), /at least one/);
  assert.match(model.frameworksError(['net8.0', 'bogus']), /"bogus" is not a valid/);
  assert.match(model.frameworksError(['net8.0', 'NET8.0']), /listed twice/);
  assert.equal(model.frameworksError(['net8.0', 'netstandard2.0', 'net48', 'net9.0-windows']), undefined);
});

test('framework support follows the installed packs, workloads and SDK maximum', () => {
  const facts = {
    maximum: '11.0', minimumSupported: 'net8.0',
    packs: [{ framework: 'net10.0', reference: 'Microsoft.NETCore.App', installed: true }, { framework: 'net8.0', reference: 'Microsoft.NETCore.App', installed: false }],
    platforms: [{ name: 'windows', installed: true }, { name: 'ios', installed: false }],
    referenceAssemblies: ['v4.8']
  };
  assert.equal(model.frameworkSupport('net10.0', facts).support, 'installed');
  assert.equal(model.frameworkSupport('net8.0', facts).support, 'restore');
  assert.equal(model.frameworkSupport('net12.0', facts).support, 'unsupported');
  assert.equal(model.frameworkSupport('net10.0-windows', facts).support, 'installed');
  assert.equal(model.frameworkSupport('net10.0-ios', facts).support, 'workload');
  assert.equal(model.frameworkSupport('net10.0-tizen', facts).support, 'unsupported');
  assert.equal(model.frameworkSupport('net48', facts).support, 'installed');
  assert.equal(model.frameworkSupport('net472', facts).support, 'restore');
  assert.equal(model.frameworkSupport('netstandard2.0', facts).support, 'restore');
  assert.equal(model.isEndOfLife('net6.0', facts), true);
  assert.equal(model.isEndOfLife('netcoreapp3.1', facts), true);
  assert.equal(model.isEndOfLife('net8.0', facts), false);
  assert.equal(model.isEndOfLife('net48', facts), false);
});

test('framework-conditioned declarations that no longer apply are reported', () => {
  assert.deepEqual(model.mentionedFrameworks("'$(TargetFramework)' == 'net8.0' Or '$(TargetFramework)' == 'NET9.0-windows'"), ['net8.0', 'net9.0-windows']);
  assert.deepEqual(model.mentionedFrameworks("$([MSBuild]::IsTargetFrameworkCompatible('$(TargetFramework)', 'netstandard2.0'))"), ['netstandard2.0']);
  assert.deepEqual(model.mentionedFrameworks("'$(Configuration)' == 'Debug'"), []);
  const conditioned = [{ name: 'a', frameworks: ['net8.0'] }, { name: 'b', frameworks: ['net8.0', 'net10.0'] }, { name: 'c', frameworks: [] }];
  assert.deepEqual(model.orphanedConditions(conditioned, ['net10.0']).map(c => c.name), ['a']);
  assert.deepEqual(model.orphanedConditions(conditioned, ['NET8.0']).map(c => c.name), []);
});

test('frameworks are grouped and sorted like the Target Framework Manager', () => {
  const sorted = ['net48', 'netstandard2.0', 'net8.0', 'netcoreapp3.1', 'net10.0', 'net472'].sort(model.compareFrameworks);
  assert.deepEqual(sorted, ['net10.0', 'net8.0', 'netstandard2.0', 'net48', 'net472', 'netcoreapp3.1']);
  assert.equal(model.frameworkGroup('net9.0-windows'), 'OS-specific');
  assert.equal(model.frameworkGroup('net462'), '.NET Framework');
  assert.equal(model.isCommonFramework('net462'), true);
  assert.equal(model.isCommonFramework('net461'), false);
  assert.equal(model.isCommonFramework('netstandard1.6'), false);
});

test('MSBuild names, SDK names and versions are validated', () => {
  assert.equal(model.msbuildNameError('MyAsset'), undefined);
  assert.equal(model.msbuildNameError('_Private-Item2'), undefined);
  assert.match(model.msbuildNameError(''), /required/);
  assert.match(model.msbuildNameError('2Fast'), /not a valid MSBuild name/);
  assert.match(model.msbuildNameError('My Asset'), /not a valid MSBuild name/);
  assert.match(model.msbuildNameError('content', ['Compile', 'Content']), /already exists/);
  assert.match(model.msbuildNameError('FullPath', [], ['FullPath']), /reserved/);
  assert.equal(model.sdkNameError('Microsoft.NET.Sdk.Web'), undefined);
  assert.match(model.sdkNameError('My Sdk'), /not a valid SDK name/);
  assert.equal(model.versionError(''), undefined);
  assert.equal(model.versionError('11.0.100'), undefined);
  assert.equal(model.versionError('3.6.0-preview.25'), undefined);
  assert.match(model.versionError('latest'), /not a valid version/);
  assert.equal(model.isBundledSdk('Microsoft.NET.Sdk.Worker'), true);
  assert.equal(model.isBundledSdk('MSTest.Sdk'), false);
});

test('build event macros are expanded case-insensitively and unknown macros are kept', () => {
  const macros = [{ name: 'ProjectDir', value: 'C:\\src\\Lib\\' }, { name: 'TargetPath', value: 'C:\\src\\Lib\\bin\\Lib.dll' }];
  assert.equal(model.expandMacros('copy "$(targetpath)" "$(ProjectDir)out" $(Unknown)', macros),
    'copy "C:\\src\\Lib\\bin\\Lib.dll" "C:\\src\\Lib\\out" $(Unknown)');
  const items = [{ type: 'None', logical: 'b.json' }, { type: 'Compile', logical: 'Z.cs' }, { type: 'Compile', logical: 'A.cs' }];
  assert.deepEqual(model.groupByType(items).map(g => [g.type, g.items.map(i => i.logical)]), [['Compile', ['A.cs', 'Z.cs']], ['None', ['b.json']]]);
  assert.deepEqual(model.filterItems(items, 'JSON').map(i => i.logical), ['b.json']);
  assert.equal(model.filterItems(items, 'compile').length, 2);
});

test('Central Package Management previews list the upgraded, overridden and raised versions of each mode', () => {
  const { centralChanges, hasVersionChoice } = require('../../out/core/CentralPackages');
  const used = (id, version, highest, central) => ({ id, version, highest, central, upgraded: version !== highest, overridden: version !== central });
  const analysis = {
    projects: [
      { name: 'A', status: 'migrate', packages: [used('Json', '12.0.1', '13.0.3', '12.0.1'), used('Http', '2.0.0', '2.0.0', '2.0.0')] },
      { name: 'B', status: 'migrate', packages: [used('Json', '13.0.3', '13.0.3', '12.0.1')] },
      { name: 'D', status: 'skip', packages: [{ id: 'Preview', version: '1.*', highest: null, central: null, upgraded: false, overridden: false }] }
    ],
    packages: [
      { id: 'Json', props: 'C:\\repo\\Directory.Packages.props', highest: '13.0.3', central: '12.0.1', existing: '12.0.1', versions: ['12.0.1', '13.0.3'], raised: true },
      { id: 'Http', props: 'C:\\repo\\Directory.Packages.props', highest: '2.0.0', central: '2.0.0', existing: null, versions: ['2.0.0'], raised: false }
    ],
    props: [], modified: [], canOverride: true
  };
  assert.deepEqual(centralChanges(analysis, 'highest').map(c => `${c.target} ${c.id} ${c.from} → ${c.to}`),
    ['A Json 12.0.1 → 13.0.3', 'C:\\repo\\Directory.Packages.props Json 12.0.1 → 13.0.3']);
  assert.deepEqual(centralChanges(analysis, 'override').map(c => `${c.target} ${c.id} ${c.from}${c.override ? ' (VersionOverride)' : ''}`),
    ['B Json 13.0.3 (VersionOverride)']);
  assert.equal(hasVersionChoice(analysis), true);
  const single = { ...analysis, projects: [analysis.projects[0]].map(p => ({ ...p, packages: [p.packages[1]] })), packages: [analysis.packages[1]] };
  assert.equal(hasVersionChoice(single), false);
  assert.deepEqual(centralChanges(single, 'highest'), []);
});
