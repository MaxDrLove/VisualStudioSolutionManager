// VSTest design-mode protocol client (src/core/VsTest.ts), without the test platform: message framing across chunk
// boundaries, test cases and results of protocol versions 1 (property bags) and 7 (fields), .NET durations and stack
// traces (localized runtimes, paths with spaces), Visual Studio's Test Explorer grouping and run settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { encodeMessage, MessageReader, testCaseOf, testResultOf, parseTimeSpan, stackFrames, testTree, testLocation, runSettings } = require('../../out/core/VsTest');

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
    '   at Probe.Tests.MathTests.Fails() in C:\\Users\\Dr Love\\Tests\\MathTests.cs:line 15',
    '   at Probe.Tests.Helpers.Check(String name, Int32 value) in C:\\Users\\Dr Love\\Tests\\Helpers.cs:line 7',
    '   à Probe.Tests.MathTests.Fails() dans C:\\Sources\\Tests\\MathTests.cs:ligne 16',
    '   bei Probe.Tests.MathTests.Fails() in /home/dr/Tests/MathTests.cs:Zeile 17',
    '   場所 Probe.Tests.MathTests.Fails() 場所 C:\\Sources\\Tests\\MathTests.cs:行 18',
    '   at System.RuntimeMethodHandle.InvokeMethod(Object target, Void** arguments, Signature sig, Boolean isConstructor)',
    ''
  ].join('\r\n'));
  assert.deepEqual(frames, [
    { label: 'Probe.Tests.MathTests.Fails()', file: 'C:\\Users\\Dr Love\\Tests\\MathTests.cs', line: 15 },
    { label: 'Probe.Tests.Helpers.Check(String name, Int32 value)', file: 'C:\\Users\\Dr Love\\Tests\\Helpers.cs', line: 7 },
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
  const settings = runSettings({ resultsDirectory: 'C:\\Dr.Love & <tests>\\TestResults' });
  assert.equal(settings, '<RunSettings><RunConfiguration><DesignMode>true</DesignMode><CollectSourceInformation>true</CollectSourceInformation>' +
    '<ResultsDirectory>C:\\Dr.Love &amp; &lt;tests&gt;\\TestResults</ResultsDirectory></RunConfiguration></RunSettings>');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-runsettings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'test.runsettings');
  fs.writeFileSync(file, '\uFEFF<RunSettings><RunConfiguration><MaxCpuCount>1</MaxCpuCount></RunConfiguration></RunSettings>');
  assert.equal(runSettings({ file, resultsDirectory: root }), '<RunSettings><RunConfiguration><MaxCpuCount>1</MaxCpuCount></RunConfiguration></RunSettings>');
  assert.match(runSettings({ file: path.join(root, 'missing.runsettings') }), /<DesignMode>true<\/DesignMode>/);
});
