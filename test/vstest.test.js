// .NET tests through the design-mode protocol of the .NET SDK's test platform (src/core/VsTest.ts), on a temporary
// MSTest project (see writeTestProject; packages from the local NuGet cache): discovery with source locations, runs of
// selected tests and of whole assemblies (outcomes, failure messages, stack locations, output), the cancellation of a
// test that ignores it, the debugging handshake, and the errors of a missing SDK or test platform.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { writeTestProject } = require('./fixture');
const { VsTestSession, runSettings, sdkTestPlatform, stackFrames, testTree } = require('../out/core/VsTest');
const { coverageRunSettings, parseCobertura } = require('../out/core/Coverage');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'MS.Solution vstest-'));
const file = (...parts) => path.join(root, ...parts);
const write = (name, content) => {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), content);
};
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const { project, source } = writeTestProject({ write, file });
const assembly = file('Tests', 'bin', 'Debug', 'net8.0', 'Tests.dll');
const settings = runSettings({ resultsDirectory: file('TestResults') });
let platform;
let byName = {};

test.before(async () => {
  execFileSync('dotnet', ['build', project, '-nologo', '-v:q'], { cwd: root, encoding: 'utf8', windowsHide: true });
  platform = await sdkTestPlatform(root);
});
// vstest.console and its data collector (working folder in `root`) can still be exiting: retried for 10 s.
test.after(async () => {
  for (let attempt = 1; ; attempt++)
    try {
      fs.rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 20) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
});

async function open(t, env) {
  const logs = [];
  const session = await VsTestSession.start({
    console: platform, cwd: root, env: env && { ...process.env, ...env }, log: (message, level) => logs.push(`[${level}] ${message}`)
  });
  t.after(() => session.dispose());
  return { session, logs };
}

const outcomes = results => Object.fromEntries(results.map(result => [result.test.displayName, result.outcome]));

test('test platform of the selected .NET SDK', () => {
  assert.equal(path.basename(platform), 'vstest.console.dll');
  const version = execFileSync('dotnet', ['--version'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(path.basename(path.dirname(platform)), version);
});

test('discovery: test cases with their source location, grouped like Visual Studio', async t => {
  const { session } = await open(t);
  const found = [];
  const summary = await session.discover([assembly], settings, tests => found.push(...tests));
  assert.deepEqual(summary, { total: 6, aborted: false, notDiscovered: [] });
  byName = Object.fromEntries(found.map(testCase => [testCase.displayName, testCase]));
  assert.deepEqual(Object.keys(byName).sort(), ['Adds', 'Data (1)', 'Data (2)', 'Fails', 'Skipped', 'Slow']);
  assert.equal(new Set(found.map(testCase => testCase.id)).size, 6);
  for (const testCase of found) {
    assert.ok(same(testCase.source, assembly), testCase.source);
    assert.ok(same(testCase.codeFilePath, source), testCase.codeFilePath);
  }
  assert.equal(byName['Data (1)'].fullyQualifiedName, 'Probe.Tests.MathTests.Data');
  assert.deepEqual(Object.fromEntries(found.map(testCase => [testCase.displayName, testCase.lineNumber])),
    { Adds: 11, Fails: 15, Skipped: 21, 'Data (1)': 26, 'Data (2)': 26, Slow: 30 });
  const shape = nodes => nodes.map(node => node.children.length ? { [node.label]: shape(node.children) } : node.label);
  assert.deepEqual(shape(testTree(found)), [{ 'Probe.Tests': [{ MathTests: ['Adds', { Data: ['Data (1)', 'Data (2)'] }, 'Fails', 'Skipped', 'Slow'] }] }]);
});

test('run selected tests: outcomes, durations, failure message with its stack location, output, skip reason', async t => {
  const { session } = await open(t);
  const results = [];
  const summary = await session.run({
    tests: ['Adds', 'Fails', 'Skipped', 'Data (2)'].map(name => byName[name]), runSettings: settings, onResults: list => results.push(...list)
  });
  assert.deepEqual(summary, { canceled: false, aborted: false, executed: 4, error: undefined });
  assert.deepEqual(outcomes(results), { Adds: 'passed', Fails: 'failed', Skipped: 'skipped', 'Data (2)': 'passed' });
  for (const result of results) assert.equal(result.test.id, byName[result.test.displayName].id);
  const result = name => results.find(entry => entry.test.displayName === name);
  assert.equal(typeof result('Adds').duration, 'number');
  // The assertion message is in the language of the runtime; the values are not.
  const failure = result('Fails');
  assert.match(failure.errorMessage, /Assert\.AreEqual.*5.*4/s);
  const frame = stackFrames(failure.errorStackTrace).find(entry => entry.file && same(entry.file, source));
  assert.deepEqual(frame && { label: frame.label, line: frame.line }, { label: 'Probe.Tests.MathTests.Fails()', line: 17 });
  assert.deepEqual(failure.messages.filter(message => message.category === 'StdOutMsgs').map(message => message.text.trim()), ['output line']);
  assert.match(result('Skipped').errorMessage, /not now/);
});

test('run whole assemblies', async t => {
  const { session } = await open(t);
  const results = [];
  const summary = await session.run({ sources: [assembly], runSettings: settings, onResults: list => results.push(...list) });
  assert.deepEqual(summary, { canceled: false, aborted: false, executed: 6, error: undefined });
  assert.deepEqual(outcomes(results), { Adds: 'passed', Fails: 'failed', Skipped: 'skipped', 'Data (1)': 'passed', 'Data (2)': 'passed', Slow: 'passed' });
});

test('code coverage: Microsoft Code Coverage (from Microsoft.NET.Test.Sdk) reports the lines, branches and methods that ran', async t => {
  const folder = execFileSync('dotnet', ['msbuild', project, '-getProperty:TraceDataCollectorDirectoryPath', '-nologo'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  assert.ok(fs.existsSync(path.join(folder, 'Microsoft.VisualStudio.TraceDataCollector.dll')), folder);
  const { session } = await open(t);
  const summary = await session.run({ sources: [assembly], runSettings: coverageRunSettings(settings, { microsoft: folder }) });
  assert.equal(summary.executed, 6);
  assert.equal(summary.attachments?.length, 1, JSON.stringify(summary));
  assert.match(summary.attachments[0], /\.cobertura\.xml$/);
  assert.ok(same(path.dirname(path.dirname(summary.attachments[0])), file('TestResults')), summary.attachments[0]);
  const files = parseCobertura(fs.readFileSync(summary.attachments[0], 'utf8'));
  assert.deepEqual(files.map(entry => path.basename(entry.file)), ['MathTests.cs']);
  const [math] = files;
  assert.ok(same(math.file, source), math.file);
  const line = number => math.lines.find(entry => entry.line === number);
  // Adds ran, Skipped never did, Fails stopped at its failed assertion, Data ran (Microsoft Code Coverage counts 1 for
  // any number of runs); in Slow, DRLOVE_SLOW is not set: one of the two branches of its condition ran.
  assert.ok(line(11).hits > 0);
  assert.deepEqual([line(17).hits > 0, line(18).hits], [true, 0]);
  assert.equal(line(21).hits, 0);
  assert.equal(line(26).hits, 1);
  assert.deepEqual(line(31).branches, { covered: 1, total: 2 });
  assert.deepEqual(math.methods.map(method => [method.name, method.hits > 0]), [
    ['MathTests.Adds()', true], ['MathTests.Fails()', true], ['MathTests.Skipped()', false], ['MathTests.Data(int)', true], ['MathTests.Slow()', true]
  ]);
});

test('cancellation: a test that ignores it is aborted, and the session runs tests again', async t => {
  // Slow sleeps for a minute in this session (DRLOVE_SLOW reaches the test host through vstest.console).
  const { session } = await open(t, { DRLOVE_SLOW: '1' });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 4000);
  t.after(() => clearTimeout(timer));
  const results = [];
  const start = Date.now();
  const summary = await session.run({
    tests: [byName.Slow], runSettings: settings, signal: abort.signal, onResults: list => results.push(...list),
    onStarted: tests => tests.some(testCase => testCase.displayName === 'Slow') && abort.abort()
  });
  assert.equal(summary.canceled, true);
  assert.ok(Date.now() - start < 40000, `${Date.now() - start} ms`);
  assert.equal(results.some(result => result.outcome === 'passed'), false);
  const again = [];
  assert.equal((await session.run({ tests: [byName.Adds], runSettings: settings, onResults: list => again.push(...list) })).canceled, false);
  assert.deepEqual(outcomes(again), { Adds: 'passed' });
});

test('debugging: the test host waits for the debugger, then runs the tests', async t => {
  const { session } = await open(t);
  const attached = [];
  const results = [];
  const summary = await session.run({
    tests: [byName.Adds, byName.Fails], runSettings: settings, onResults: list => results.push(...list),
    attach: async (processId, framework) => {
      let alive = true;
      try { process.kill(processId, 0); } catch { alive = false; }
      attached.push({ processId, framework, alive });
      return true;
    }
  });
  assert.equal(attached.length, 1);
  assert.ok(Number.isInteger(attached[0].processId) && attached[0].processId > 0 && attached[0].processId !== process.pid);
  assert.equal(attached[0].alive, true);
  assert.match(attached[0].framework, /^\.NET 8\./);
  assert.equal(summary.canceled, false);
  assert.deepEqual(outcomes(results), { Adds: 'passed', Fails: 'failed' });
});

test('debugging: a debugger that cannot attach aborts the run with its error', async t => {
  const { session } = await open(t);
  const results = [];
  const summary = await session.run({
    tests: [byName.Adds], runSettings: settings, onResults: list => results.push(...list),
    attach: async () => { throw new Error('No debugger here.'); }
  });
  assert.deepEqual(results, []);
  assert.equal(summary.aborted, true);
  assert.equal(summary.error, 'No debugger here.');
  const refused = await session.run({ tests: [byName.Adds], runSettings: settings, onResults: list => results.push(...list), attach: async () => false });
  assert.deepEqual([results, refused.aborted, refused.error], [[], true, 'The debugger could not attach to the test host.']);
});

test('missing SDK or test platform: clear errors', async t => {
  const pinned = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-sdk-'));
  t.after(() => fs.rmSync(pinned, { recursive: true, force: true }));
  fs.writeFileSync(path.join(pinned, 'global.json'), JSON.stringify({ sdk: { version: '1.0.100', rollForward: 'disable' } }));
  await assert.rejects(sdkTestPlatform(pinned));
  await assert.rejects(VsTestSession.start({ console: path.join(pinned, 'vstest.console.dll'), cwd: root, timeout: 30000 }),
    /The test platform stopped \(exit code \d+\)\./);
});
