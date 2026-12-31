// VSTest design-mode protocol client (src/core/VsTest.ts), without the test platform: message framing across chunk
// boundaries, test cases and results of protocol versions 1 (property bags) and 7 (fields), .NET durations and stack
// traces (localized runtimes, paths with spaces), Visual Studio's Test Explorer grouping and run settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { encodeMessage, MessageReader, testCaseOf, testResultOf, parseTimeSpan, stackFrames, testTree, testLocation, testLabel, runSettings, attachmentPath,
  withTestAdaptersPaths, visualStudioTestPlatform, nativeTestFramework, nativeTestArguments, isDisabledGoogleTest } = require('../../out/core/VsTest');
const { coverageRunSettings, mergeCoverage, parseCobertura } = require('../../out/core/Coverage');

const property = (id, value) => ({ Key: { Id: id, Label: id, Category: '', Description: '', Attributes: 0, ValueType: 'System.String' }, Value: value });

test('messages: 7-bit length prefix, any chunk boundaries, long and Unicode messages', () => {
  const messages = [
    { MessageType: 'TestSession.Connected' },
    { MessageType: 'ProtocolVersion', Payload: 7 },
    { Version: 7, MessageType: 'TestSession.Message', Payload: { MessageLevel: 1, Message: `Modèle ${'x'.repeat(20000)} 試験` } }
  ];
  const bytes = Buffer.concat(messages.map(encodeMessage));
  // 20 000+ bytes need a three-byte length.
  const third = encodeMessage(messages[2]);
  assert.equal(third[0] & 0x80, 0x80);
  assert.equal(third[1] & 0x80, 0x80);
  assert.equal(third[2] & 0x80, 0);
  for (const size of [1, 2, 3, 7, 128, bytes.length]) {
    const reader = new MessageReader();
    const received = [];
    for (let offset = 0; offset < bytes.length; offset += size) received.push(...reader.push(bytes.subarray(offset, offset + size)));
    assert.deepEqual(received, messages, `chunks of ${size} bytes`);
  }
});

test('test cases: protocol 7 fields with hierarchy and traits, protocol 1 property bags', () => {
  const v7 = testCaseOf({
    Id: '5b429c2d-7c9d-0118-17c7-098dfe1561ad', FullyQualifiedName: 'Probe.Tests.MathTests.Data', DisplayName: 'Data (1)',
    ExecutorUri: 'executor://MSTestAdapter/v2', Source: 'C:\\out\\Probe.dll', CodeFilePath: 'C:\\src\\MathTests.cs', LineNumber: 24,
    Properties: [
      { Key: { Id: 'TestCase.Hierarchy', ValueType: 'System.String[]' }, Value: [null, 'Probe.Tests', 'MathTests', 'Data(System.Int32)'] },
      { Key: { Id: 'TestObject.Traits' }, Value: [{ Key: 'Priority', Value: '1' }, { Key: 'Category', Value: '' }] }
    ]
  });
  assert.equal(v7.id, '5b429c2d-7c9d-0118-17c7-098dfe1561ad');
  assert.equal(v7.displayName, 'Data (1)');
  assert.equal(v7.lineNumber, 24);
  assert.deepEqual(v7.hierarchy, [null, 'Probe.Tests', 'MathTests', 'Data(System.Int32)']);
  assert.deepEqual(v7.traits, [{ name: 'Priority', value: '1' }, { name: 'Category', value: '' }]);
  assert.deepEqual(testLocation(v7), { namespace: 'Probe.Tests', className: 'MathTests', method: 'Data' });

  // The example of the Editors API specification (no id, no line: the adapter did not report them).
  const v1 = testCaseOf({
    Properties: [
      property('TestCase.FullyQualifiedName', 'UnitTestProject.UnitTest.PassingTest'),
      property('TestCase.ExecutorUri', 'executor://MSTestAdapter/v2'),
      property('TestCase.Source', '.\\bin\\UnitTestProject.dll'),
      property('TestCase.DisplayName', 'PassingTest'),
      property('TestCase.CodeFilePath', 'UnitTestProject\\UnitTest.cs'),
      { Key: { Id: 'TestCase.LineNumber', ValueType: 'System.Int32' }, Value: 16 }
    ]
  });
  assert.equal(v1.id, 'UnitTestProject.UnitTest.PassingTest');
  assert.equal(v1.fullyQualifiedName, 'UnitTestProject.UnitTest.PassingTest');
  assert.equal(v1.source, '.\\bin\\UnitTestProject.dll');
  assert.equal(v1.codeFilePath, 'UnitTestProject\\UnitTest.cs');
  assert.equal(v1.lineNumber, 16);
  assert.equal(v1.hierarchy, undefined);
  assert.deepEqual(testLocation(v1), { namespace: 'UnitTestProject', className: 'UnitTest', method: 'PassingTest' });
});

test('test results: outcomes, messages, durations; protocol 1 and 7', () => {
  const testCase = { Id: 'a', FullyQualifiedName: 'N.C.Fails', DisplayName: 'Fails', Properties: [] };
  const v7 = testResultOf({
    TestCase: testCase, Outcome: 2, ErrorMessage: 'Assert.AreEqual failed. Expected:<5>. Actual:<4>. ', ErrorStackTrace: '   at N.C.Fails() in C:\\src\\C.cs:line 15\r\n',
    DisplayName: null, Messages: [{ Category: 'StdOutMsgs', Text: 'output line\r\n' }, { Category: 'StdErrMsgs', Text: '' }], Duration: '00:00:00.0186451'
  });
  assert.equal(v7.outcome, 'failed');
  assert.equal(v7.test.fullyQualifiedName, 'N.C.Fails');
  assert.equal(v7.errorMessage, 'Assert.AreEqual failed. Expected:<5>. Actual:<4>. ');
  assert.equal(v7.displayName, undefined);
  assert.deepEqual(v7.messages, [{ category: 'StdOutMsgs', text: 'output line\r\n' }]);
  assert.ok(Math.abs(v7.duration - 18.6451) < 1e-9);
  assert.equal(testResultOf({ TestCase: testCase, Outcome: 3, ErrorMessage: 'not now', Messages: [] }).outcome, 'skipped');
  assert.equal(testResultOf({ TestCase: testCase, Outcome: 4 }).outcome, 'notFound');
  assert.equal(testResultOf({ TestCase: testCase, Outcome: 9 }).outcome, 'none');

  const v1 = testResultOf({
    TestCase: { Properties: [property('TestCase.FullyQualifiedName', 'N.C.Passes')] }, Attachments: [], Messages: [],
    Properties: [
      { Key: { Id: 'TestResult.Outcome' }, Value: 1 },
      { Key: { Id: 'TestResult.Duration' }, Value: '00:00:10.0941957' },
      { Key: { Id: 'TestResult.DisplayName' }, Value: 'Passes (custom)' }
    ]
  });
  assert.equal(v1.outcome, 'passed');
  assert.equal(v1.test.fullyQualifiedName, 'N.C.Passes');
  assert.equal(v1.displayName, 'Passes (custom)');
  assert.ok(Math.abs(v1.duration - 10094.1957) < 1e-6);
});

test('durations: TimeSpan text with days, without fraction, negative, invalid', () => {
  assert.equal(parseTimeSpan('00:00:01'), 1000);
  assert.equal(parseTimeSpan('1.02:03:04.5'), ((24 + 2) * 60 + 3) * 60000 + 4500);
  assert.equal(parseTimeSpan('-00:00:00.25'), -250);
  assert.equal(parseTimeSpan(null), undefined);
  assert.equal(parseTimeSpan('soon'), undefined);
});

test('stack traces: English and localized frames, paths with spaces, frames without location', () => {
  const frames = stackFrames([
    '   at Probe.Tests.MathTests.Fails() in C:\\Users\\MS Solution\\Tests\\MathTests.cs:line 15',
    '   at Probe.Tests.Helpers.Check(String name, Int32 value) in C:\\Users\\MS Solution\\Tests\\Helpers.cs:line 7',
    '   à Probe.Tests.MathTests.Fails() dans C:\\Sources\\Tests\\MathTests.cs:ligne 16',
    '   bei Probe.Tests.MathTests.Fails() in /home/dr/Tests/MathTests.cs:Zeile 17',
    '   場所 Probe.Tests.MathTests.Fails() 場所 C:\\Sources\\Tests\\MathTests.cs:行 18',
    '   at System.RuntimeMethodHandle.InvokeMethod(Object target, Void** arguments, Signature sig, Boolean isConstructor)',
    ''
  ].join('\r\n'));
  assert.deepEqual(frames, [
    { label: 'Probe.Tests.MathTests.Fails()', file: 'C:\\Users\\MS Solution\\Tests\\MathTests.cs', line: 15 },
    { label: 'Probe.Tests.Helpers.Check(String name, Int32 value)', file: 'C:\\Users\\MS Solution\\Tests\\Helpers.cs', line: 7 },
    { label: 'Probe.Tests.MathTests.Fails()', file: 'C:\\Sources\\Tests\\MathTests.cs', line: 16 },
    { label: 'Probe.Tests.MathTests.Fails()', file: '/home/dr/Tests/MathTests.cs', line: 17 },
    { label: 'Probe.Tests.MathTests.Fails()', file: 'C:\\Sources\\Tests\\MathTests.cs', line: 18 },
    { label: 'System.RuntimeMethodHandle.InvokeMethod(Object target, Void** arguments, Signature sig, Boolean isConstructor)' }
  ]);
  assert.deepEqual(stackFrames(undefined), []);
});

test('Test Explorer grouping: namespace, class, method of data rows; xUnit, NUnit and nested names', () => {
  const mstest = (id, method, displayName, hierarchyMethod = method) => testCaseOf({
    Id: id, FullyQualifiedName: `Probe.Tests.MathTests.${method}`, DisplayName: displayName,
    Properties: [{ Key: { Id: 'TestCase.Hierarchy' }, Value: [null, 'Probe.Tests', 'MathTests', hierarchyMethod] }]
  });
  const fqn = (id, fullyQualifiedName, displayName = fullyQualifiedName) => testCaseOf({ Id: id, FullyQualifiedName: fullyQualifiedName, DisplayName: displayName });
  const tree = testTree([
    mstest('1', 'Fails', 'Fails'),
    mstest('2', 'Data', 'Data (2)', 'Data(System.Int32)'),
    mstest('3', 'Adds', 'Adds'),
    mstest('4', 'Data', 'Data (1)', 'Data(System.Int32)'),
    // xUnit: display names repeat the full name; theory cases share the fully qualified name.
    fqn('5', 'Probe.Tests.Other.Works'),
    fqn('6', 'Probe.Tests.Other.Theory', 'Probe.Tests.Other.Theory(value: 10)'),
    fqn('7', 'Probe.Tests.Other.Theory', 'Probe.Tests.Other.Theory(value: 9)'),
    // NUnit test cases: arguments in the fully qualified name; generic and nested classes.
    fqn('8', 'Probe.Generic<System.Int32>.Works(1,"a.b")', 'Works(1,"a.b")'),
    fqn('9', 'Probe.Outer+Inner.Works'),
    // No namespace.
    fqn('10', 'Global.Works')
  ]);
  const shape = nodes => nodes.map(node => node.children.length ? { [`${node.kind} ${node.label} (${node.id})`]: shape(node.children) } : `${node.kind} ${node.label} (${node.id})`);
  assert.deepEqual(shape(tree), [
    { 'class Global (class:Global)': ['test Works (test:10)'] },
    {
      'namespace Probe (ns:Probe)': [
        { 'class Generic<System.Int32> (class:Probe.Generic<System.Int32>)': ['test Works(1,"a.b") (test:8)'] },
        { 'class Outer+Inner (class:Probe.Outer+Inner)': ['test Works (test:9)'] }
      ]
    },
    {
      'namespace Probe.Tests (ns:Probe.Tests)': [
        {
          'class MathTests (class:Probe.Tests.MathTests)': [
            'test Adds (test:3)',
            { 'method Data (method:Probe.Tests.MathTests.Data)': ['test Data (1) (test:4)', 'test Data (2) (test:2)'] },
            'test Fails (test:1)'
          ]
        },
        {
          'class Other (class:Probe.Tests.Other)': [
            { 'method Theory (method:Probe.Tests.Other.Theory)': ['test Theory(value: 9) (test:7)', 'test Theory(value: 10) (test:6)'] },
            'test Works (test:5)'
          ]
        }
      ]
    }
  ]);
});

test('run settings: defaults with an escaped results folder, or the project .runsettings file', t => {
  const settings = runSettings({ resultsDirectory: 'C:\\MS.Solution & <tests>\\TestResults' });
  assert.equal(settings, '<RunSettings><RunConfiguration><DesignMode>true</DesignMode><CollectSourceInformation>true</CollectSourceInformation>' +
    '<ResultsDirectory>C:\\MS.Solution &amp; &lt;tests&gt;\\TestResults</ResultsDirectory></RunConfiguration></RunSettings>');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-runsettings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'test.runsettings');
  fs.writeFileSync(file, '\uFEFF<RunSettings><RunConfiguration><MaxCpuCount>1</MaxCpuCount></RunConfiguration></RunSettings>');
  assert.equal(runSettings({ file, resultsDirectory: root }), '<RunSettings><RunConfiguration><MaxCpuCount>1</MaxCpuCount></RunConfiguration></RunSettings>');
  assert.match(runSettings({ file: path.join(root, 'missing.runsettings') }), /<DesignMode>true<\/DesignMode>/);
});

test('C++ tests: CppUnitTest, Google Test and Boost.Test names, grouping, frameworks and debug arguments', () => {
  const cpp = (fullyQualifiedName, displayName, executor) => testCaseOf({ Id: fullyQualifiedName, FullyQualifiedName: fullyQualifiedName, DisplayName: displayName, ExecutorUri: executor });
  const cppunit = 'executor://CppUnitTestExecutor/v1';
  const gtest = 'executor://TestAdapterForGoogleTest/v1';
  const boost = 'executor://BoostTestExecutor/v1';
  const tests = [
    cpp('NativeTests::MathTests::Adds', 'Adds', cppunit),
    cpp('Company::Product::Suite::Works', 'Works', cppunit),
    cpp('MathSuite.Adds', 'MathSuite.Adds', gtest),
    cpp('MathSuite.DISABLED_Skipped', 'MathSuite.DISABLED_Skipped', gtest),
    cpp('Values/Param.Checks/0', 'Values/Param.Checks/0 [42]', gtest),
    cpp('MathSuite/Fails', 'Fails', boost),
    cpp('Outer/Inner/Case', 'Case', boost),
    cpp('Typed/check<std::pair<int, int>>', 'check<std::pair<int, int>>', boost)
  ];
  assert.deepEqual(tests.map(testLocation), [
    { namespace: 'NativeTests', className: 'MathTests', method: 'Adds' },
    { namespace: 'Company::Product', className: 'Suite', method: 'Works' },
    { namespace: '', className: 'MathSuite', method: 'Adds' },
    { namespace: '', className: 'MathSuite', method: 'DISABLED_Skipped' },
    { namespace: '', className: 'Values/Param', method: 'Checks/0' },
    { namespace: '', className: 'MathSuite', method: 'Fails' },
    { namespace: 'Outer', className: 'Inner', method: 'Case' },
    { namespace: '', className: 'Typed', method: 'check<std::pair<int, int>>' }
  ]);
  // Google Test display names lose their suite, like xUnit display names lose their class.
  assert.deepEqual(tests.map(testLabel), ['Adds', 'Works', 'Adds', 'DISABLED_Skipped', 'Checks/0 [42]', 'Fails', 'Case', 'check<std::pair<int, int>>']);
  const shape = nodes => nodes.map(node => node.children.length ? { [node.label]: shape(node.children) } : node.label);
  assert.deepEqual(shape(testTree(tests)), [
    { 'Company::Product': [{ Suite: ['Works'] }] },
    { MathSuite: ['Adds', 'DISABLED_Skipped', 'Fails'] },
    { NativeTests: [{ MathTests: ['Adds'] }] },
    { Outer: [{ Inner: ['Case'] }] },
    { Typed: ['check<std::pair<int, int>>'] },
    { 'Values/Param': ['Checks/0 [42]'] }
  ]);
  assert.deepEqual(tests.map(nativeTestFramework), ['cppunittest', 'cppunittest', 'googletest', 'googletest', 'googletest', 'boost', 'boost', 'boost']);
  assert.equal(nativeTestFramework(testCaseOf({ FullyQualifiedName: 'N.C.M', ExecutorUri: 'executor://MSTestAdapter/v2' })), undefined);
  // Google Test and Boost.Test programs run one test with their own filter; CppUnitTest runs in the test host.
  assert.deepEqual(tests.map(nativeTestArguments), [
    undefined, undefined, ['--gtest_filter=MathSuite.Adds'], ['--gtest_filter=MathSuite.DISABLED_Skipped'], ['--gtest_filter=Values/Param.Checks/0'],
    ['--run_test=MathSuite/Fails'], ['--run_test=Outer/Inner/Case'], ['--run_test=Typed/check<std::pair<int, int>>']
  ]);
  assert.deepEqual(tests.map(isDisabledGoogleTest), [false, false, false, true, false, false, false, false]);
  assert.ok(isDisabledGoogleTest(cpp('DISABLED_Suite.Works', 'DISABLED_Suite.Works', gtest)));
});

test('Visual Studio test platform: newest installation with the C++ test adapter, its Google Test and Boost.Test adapters', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-vstest-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extensions = edition => path.join(root, edition, 'Common7', 'IDE', 'Extensions');
  const touch = (...parts) => {
    const file = path.join(...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  };
  // The newest installation has the test platform without the C++ workload; the older one has both adapters and coverage.
  touch(extensions('2026'), 'TestPlatform', 'vstest.console.exe');
  touch(extensions('2022'), 'TestPlatform', 'vstest.console.exe');
  touch(extensions('2022'), 'TestPlatform', 'Extensions', 'Cpp', 'Microsoft.VisualStudio.TestTools.CppUnitTestFramework.CppUnitTestExtension.dll');
  touch(extensions('2022'), 'TestPlatform', 'Extensions', 'Microsoft.VisualStudio.TraceDataCollector.dll');
  touch(extensions('2022'), 'a1b2c3d4.xyz', 'GoogleTestAdapter.TestAdapter.dll');
  touch(extensions('2022'), 'e5f6g7h8.uvw', 'BoostTestAdapter.dll');
  touch(extensions('2022'), 'other.ext', 'Other.dll');
  const newest = { path: path.join(root, '2026'), name: 'Visual Studio 2026' };
  const older = { path: path.join(root, '2022'), name: 'Build Tools 2022' };
  const platform = visualStudioTestPlatform([newest, older]);
  assert.deepEqual({ ...platform, adapters: [...platform.adapters].sort() }, {
    console: path.join(extensions('2022'), 'TestPlatform', 'vstest.console.exe'), name: 'Build Tools 2022',
    adapters: [path.join(extensions('2022'), 'a1b2c3d4.xyz'), path.join(extensions('2022'), 'e5f6g7h8.uvw')], coverage: true
  });
  assert.equal(visualStudioTestPlatform([newest]), undefined);
  assert.equal(visualStudioTestPlatform([]), undefined);
});

test('run settings: test adapter folders, once each, in any RunSettings form', () => {
  const base = runSettings({ resultsDirectory: 'C:\\R' });
  const added = withTestAdaptersPaths(base, ['C:\\VS\\Ext\\gta', 'C:\\VS\\Ext\\boost']);
  assert.equal(added, base.replace('<RunConfiguration>', '<RunConfiguration><TestAdaptersPaths>C:\\VS\\Ext\\gta;C:\\VS\\Ext\\boost</TestAdaptersPaths>'));
  assert.equal(withTestAdaptersPaths(added, ['c:\\vs\\ext\\GTA']), added);
  assert.equal(withTestAdaptersPaths('<RunSettings><RunConfiguration><TestAdaptersPaths>A&amp;B</TestAdaptersPaths></RunConfiguration></RunSettings>', ['A&B', 'C$1']),
    '<RunSettings><RunConfiguration><TestAdaptersPaths>A&amp;B;C$1</TestAdaptersPaths></RunConfiguration></RunSettings>');
  assert.equal(withTestAdaptersPaths('<RunSettings><RunConfiguration /></RunSettings>', ['X']), '<RunSettings><RunConfiguration><TestAdaptersPaths>X</TestAdaptersPaths></RunConfiguration></RunSettings>');
  assert.equal(withTestAdaptersPaths('<RunSettings/>', ['X']), '<RunSettings><RunConfiguration><TestAdaptersPaths>X</TestAdaptersPaths></RunConfiguration></RunSettings>');
  assert.equal(withTestAdaptersPaths(base, []), base);
});

test('coverage run settings: Microsoft Code Coverage added with its folder, or coverlet; configured collectors kept in Cobertura', () => {
  const folder = 'C:\\nuget\\microsoft.codecoverage\\17.11.1\\build\\netstandard2.0\\';
  const base = runSettings({ resultsDirectory: 'C:\\R & D\\TestResults' });
  assert.equal(coverageRunSettings(base, { microsoft: folder, coverlet: true }),
    '<RunSettings><RunConfiguration><TestAdaptersPaths>C:\\nuget\\microsoft.codecoverage\\17.11.1\\build\\netstandard2.0\\</TestAdaptersPaths>' +
    '<DesignMode>true</DesignMode><CollectSourceInformation>true</CollectSourceInformation><ResultsDirectory>C:\\R &amp; D\\TestResults</ResultsDirectory>' +
    '</RunConfiguration><DataCollectionRunSettings><DataCollectors><DataCollector friendlyName="Code Coverage"><Configuration><Format>Cobertura</Format>' +
    '</Configuration></DataCollector></DataCollectors></DataCollectionRunSettings></RunSettings>');
  assert.equal(coverageRunSettings('<RunSettings />', { coverlet: true }), '<RunSettings ><DataCollectionRunSettings><DataCollectors>' +
    '<DataCollector friendlyName="XPlat Code Coverage"><Configuration><Format>cobertura</Format></Configuration></DataCollector></DataCollectors></DataCollectionRunSettings></RunSettings>');
  assert.equal(coverageRunSettings(base, {}), undefined);
  // A .runsettings file that configures Microsoft Code Coverage keeps its options; the format becomes Cobertura and the
  // folder joins its adapter paths ($ and & stay as they are).
  const own = '<RunSettings><RunConfiguration><TestAdaptersPaths>C:\\$adapters</TestAdaptersPaths></RunConfiguration><DataCollectionRunSettings><DataCollectors>' +
    '<DataCollector friendlyName="Code Coverage" uri="datacollector://Microsoft/CodeCoverage/2.0"><Configuration><Format>Coverage</Format>' +
    '<CodeCoverage><ModulePaths><Exclude><ModulePath>.*Tests.dll</ModulePath></Exclude></ModulePaths></CodeCoverage></Configuration></DataCollector>' +
    '<DataCollector friendlyName="blame" enabled="True" /></DataCollectors></DataCollectionRunSettings></RunSettings>';
  assert.equal(coverageRunSettings(own, { microsoft: 'D:\\R&D' }), own.replace('<Format>Coverage</Format>', '<Format>Cobertura</Format>')
    .replace('C:\\$adapters<', 'C:\\$adapters;D:\\R&amp;D<'));
  assert.match(coverageRunSettings('<RunSettings><DataCollectionRunSettings><DataCollectors><DataCollector uri="datacollector://microsoft/CodeCoverage/2.0" />' +
    '</DataCollectors></DataCollectionRunSettings></RunSettings>', {}), /<DataCollector uri="datacollector:\/\/microsoft\/CodeCoverage\/2.0" ><Configuration><Format>Cobertura<\/Format><\/Configuration><\/DataCollector>/);
  // coverlet configured: no second collector, cobertura added to its formats.
  const xplat = '<RunSettings><DataCollectionRunSettings><DataCollectors><DataCollector friendlyName="XPlat code coverage"><Configuration>' +
    '<Format>json,opencover</Format></Configuration></DataCollector></DataCollectors></DataCollectionRunSettings></RunSettings>';
  assert.equal(coverageRunSettings(xplat, { microsoft: folder }), xplat.replace('json,opencover', 'json,opencover,cobertura'));
  assert.equal(coverageRunSettings('<RunSettings><DataCollectionRunSettings></DataCollectionRunSettings></RunSettings>', { coverlet: true }),
    '<RunSettings><DataCollectionRunSettings><DataCollectors><DataCollector friendlyName="XPlat Code Coverage"><Configuration><Format>cobertura</Format>' +
    '</Configuration></DataCollector></DataCollectors></DataCollectionRunSettings></RunSettings>');

  // C++ tests: Visual Studio's collector (no folder) instruments native code, unless the settings choose otherwise.
  const flags = '<EnableStaticNativeInstrumentation>True</EnableStaticNativeInstrumentation><EnableDynamicNativeInstrumentation>True</EnableDynamicNativeInstrumentation>';
  assert.equal(coverageRunSettings(base, { microsoft: true, native: true }), base.replace('</RunSettings>', '<DataCollectionRunSettings><DataCollectors>' +
    `<DataCollector friendlyName="Code Coverage"><Configuration><Format>Cobertura</Format><CodeCoverage>${flags}</CodeCoverage></Configuration></DataCollector>` +
    '</DataCollectors></DataCollectionRunSettings></RunSettings>'));
  const chosen = '<RunSettings><DataCollectionRunSettings><DataCollectors><DataCollector friendlyName="Code Coverage"><Configuration><CodeCoverage>' +
    '<EnableDynamicNativeInstrumentation>False</EnableDynamicNativeInstrumentation><ModulePaths /></CodeCoverage></Configuration></DataCollector></DataCollectors></DataCollectionRunSettings></RunSettings>';
  assert.equal(coverageRunSettings(chosen, { microsoft: true, native: true }), chosen.replace('<Configuration><CodeCoverage>',
    '<Configuration><Format>Cobertura</Format><CodeCoverage><EnableStaticNativeInstrumentation>True</EnableStaticNativeInstrumentation>'));
  const without = '<RunSettings><DataCollectionRunSettings><DataCollectors><DataCollector friendlyName="Code Coverage"><Configuration><Format>Xml</Format>' +
    '</Configuration></DataCollector></DataCollectors></DataCollectionRunSettings></RunSettings>';
  assert.equal(coverageRunSettings(without, { microsoft: true, native: true }), without.replace('<Format>Xml</Format>', `<Format>Cobertura</Format><CodeCoverage>${flags}</CodeCoverage>`));
  assert.ok(!coverageRunSettings(base, { microsoft: folder }).includes('NativeInstrumentation'));
});

test('Cobertura reports: class lines, branches, methods, relative files, several classes per file, merged reports', () => {
  // coverlet style: files relative to <source>, a nested class sharing a line, a method name with "<" and ">".
  const report = `<?xml version="1.0" encoding="utf-8"?>
<coverage line-rate="0.5" version="1.9">
  <sources><source>/repo/src/</source><source>/other/</source></sources>
  <packages><package name="Lib"><classes>
    <class name="Lib.Calc" filename="Lib/Calc.cs" line-rate="0.5">
      <methods>
        <method name="Sign" signature="(System.Int32)" line-rate="0.66"><lines>
          <line number="8" hits="3" branch="False" />
          <line number="9" hits="3" branch="True" condition-coverage="50% (1/2)"><conditions><condition number="0" type="jump" coverage="50%" /></conditions></line>
          <line number="10" hits="0" branch="False" />
        </lines></method>
        <method name="Unused" signature="()"><lines><line number="14" hits="0" branch="False" /></lines></method>
      </methods>
      <lines>
        <line number="8" hits="3" branch="False" />
        <line number="9" hits="3" branch="True" condition-coverage="50% (1/2)"><conditions><condition number="0" type="jump" coverage="50%" /></conditions></line>
        <line number="10" hits="0" branch="False" />
        <line number="14" hits="0" branch="False" />
      </lines>
    </class>
    <class name="Lib.Calc/&lt;&gt;c" filename="Lib/Calc.cs">
      <methods><method name="<Sign>b__0_0" signature="(System.Int32)"><lines><line number="9" hits="2" branch="False" /></lines></method></methods>
    </class>
    <class name="Lib.Other" filename="Other.cs" />
  </classes></package></packages>
</coverage>`;
  const exists = file => file.replace(/\\/g, '/') === '/other/Other.cs';
  const [calc, other] = parseCobertura(report, exists);
  assert.equal(calc.file.replace(/\\/g, '/'), '/repo/src/Lib/Calc.cs');
  assert.deepEqual(calc.lines, [
    { line: 8, hits: 3 }, { line: 9, hits: 5, branches: { covered: 1, total: 2 } }, { line: 10, hits: 0 }, { line: 14, hits: 0 }
  ]);
  assert.deepEqual(calc.methods, [
    { name: 'Calc.Sign(System.Int32)', start: 8, end: 10, hits: 3 },
    { name: 'Calc/<>c.<Sign>b__0_0(System.Int32)', start: 9, end: 9, hits: 2 },
    { name: 'Calc.Unused()', start: 14, end: 14, hits: 0 }
  ]);
  assert.deepEqual(other && { file: other.file.replace(/\\/g, '/'), lines: other.lines }, { file: '/other/Other.cs', lines: [] });
  // Two test projects covering the same file: hits add up, the most complete conditions win, methods are merged.
  const merged = mergeCoverage([[calc], [{ file: calc.file, lines: [{ line: 9, hits: 1, branches: { covered: 2, total: 2 } }, { line: 20, hits: 1 }],
    methods: [{ name: 'Calc.Sign(System.Int32)', start: 8, end: 10, hits: 1 }] }]]);
  assert.deepEqual(merged.map(file => [file.lines.map(line => [line.line, line.hits, line.branches?.covered]), file.methods.map(method => method.hits)]), [
    [[[8, 3, undefined], [9, 6, 2], [10, 0, undefined], [14, 0, undefined], [20, 1, undefined]], [4, 2, 0]]
  ]);
});

test('attachment files of the test platform: unescaped Windows URIs, URL-escaped URIs, Unix paths, UNC paths', () => {
  assert.equal(attachmentPath('file://C:/Users/me/R & D/TestResults/a b.cobertura.xml'), 'C:\\Users\\me\\R & D\\TestResults\\a b.cobertura.xml');
  assert.equal(attachmentPath('file:///C:/Missing%20Folder/r.xml'), 'C:\\Missing Folder\\r.xml');
  assert.equal(attachmentPath('file:///home/me/TestResults/r.xml'), '/home/me/TestResults/r.xml');
  assert.equal(attachmentPath('file://server/share/r.xml'), '\\\\server\\share\\r.xml');
  assert.equal(attachmentPath('C:\\TestResults\\r.xml'), 'C:\\TestResults\\r.xml');
});
