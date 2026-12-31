// Test Explorer in VS Code (src/testing.ts) on an MSTest project and a CMake project with CTest tests, neither built
// nor configured (suite "testing" of run.js): the Testing view lists both projects and asks for a build or a configure;
// Run All builds them, discovers the .NET tests grouped like Visual Studio and the CTest tests at their add_test line,
// and reports the outcomes, the failure locations (and .NET stack), the test output and the skip reasons; Run Test at
// Cursor runs one test; Debug Test at Cursor attaches the C# debugger to the test host, or starts a CTest program under
// the C/C++ debugger, both stopping on a breakpoint; the exit code of CTest programs gives their outcome;
// drlove.testExplorer "off" removes the controller.
const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];
for (const kind of ['showErrorMessage', 'showWarningMessage'])
  vscode.window[kind] = async message => {
    errors.push(`${kind}: ${message}`);
    return undefined;
  };

// Polls check() until it returns a truthy value; fails fast on any error or warning shown by the extension.
async function until(check, message, timeout = 300000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(200)) {
    if (errors.length) throw new Error(errors.join(' | '));
    const value = await check();
    if (value) return value;
  }
  throw new Error(message);
}

const children = item => {
  const list = [];
  item.children.forEach(child => list.push(child));
  return list;
};
const shape = item => children(item).length ? { [item.label]: children(item).map(shape) } : item.label;
const name = item => {
  const parts = [];
  for (let current = item; current; current = current.parent) parts.unshift(current.label);
  return parts.join('/');
};

exports.run = async () => {
  try {
    await verify();
  } catch (error) {
    console.error('Dr.Love tests: FAILED', error);
    for (const [index, record] of runs.entries()) {
      const messages = Object.fromEntries(Object.entries(record.messages).map(([item, list]) => [item, list.map(m => typeof m.message === 'string' ? m.message : m.message?.value)]));
      console.error(`Dr.Love tests: run ${index + 1}`, JSON.stringify({ ended: record.ended, states: record.states, messages, output: record.output.map(o => o.text).join('') }));
    }
    dump?.();
    throw error;
  }
};

// Test runs of the controller: last state and messages of each test item (by label path), output, end.
const runs = [];
let dump;

async function verify() {
  const explorer = await vscode.extensions.getExtension('drlove.drlove-solution-manager').activate();
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const source = path.join(root, 'Tests', 'MathTests.cs');
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const controller = explorer.testExplorer.controller;
  assert.ok(controller, 'The Test Explorer is off ("auto" without the C# Dev Kit should enable it).');

  // Records each test run of the controller.
  const createTestRun = controller.createTestRun.bind(controller);
  controller.createTestRun = (...args) => {
    const run = createTestRun(...args);
    const record = { states: {}, messages: {}, output: [], ended: false };
    runs.push(record);
    for (const state of ['enqueued', 'started', 'passed', 'failed', 'skipped', 'errored']) {
      const original = run[state].bind(run);
      run[state] = (item, ...rest) => {
        record.states[name(item)] = state;
        if (state === 'failed' || state === 'errored') record.messages[name(item)] = [rest[0]].flat();
        return original(item, ...rest);
      };
    }
    const appendOutput = run.appendOutput.bind(run);
    run.appendOutput = (text, location, item) => {
      record.output.push({ text, item: item && name(item) });
      return appendOutput(text, location, item);
    };
    const end = run.end.bind(run);
    run.end = () => {
      record.ended = true;
      return end();
    };
    return run;
  };
  const ended = index => until(() => runs[index]?.ended && runs[index], `Test run ${index + 1} did not end.`);

  // ===== The test projects are listed; their tests need a build, or a configure =====
  await controller.resolveHandler(undefined);
  const projects = children({ children: controller.items });
  assert.deepEqual(projects.map(item => item.label), ['Tests', 'Native']);
  const [project, native] = projects;
  assert.ok(same(project.uri.fsPath, path.join(root, 'Tests', 'Tests.csproj')));
  await controller.resolveHandler(project);
  assert.equal(project.error, 'Build the project to discover its tests.');
  assert.deepEqual(children(project), []);
  const lists = path.join(root, 'Native', 'CMakeLists.txt');
  const main = path.join(root, 'Native', 'main.c');
  assert.ok(same(native.uri.fsPath, lists));
  assert.equal(native.description, 'Debug');
  await controller.resolveHandler(native);
  assert.equal(native.error, 'Configure the project to discover its tests.');
  assert.deepEqual(children(native), []);

  // ===== Run All: builds, discovery grouped like Visual Studio, results =====
  await vscode.commands.executeCommand('testing.runAll');
  const all = await ended(0);
  const states = (record, prefix) => Object.fromEntries(Object.entries(record.states).filter(([key]) => key.startsWith(`${prefix}/`)));
  assert.equal(project.error, undefined);
  assert.deepEqual(shape(project), { Tests: [{ 'Probe.Tests': [{ MathTests: ['Adds', { Data: ['Data (1)', 'Data (2)'] }, 'Fails', 'Skipped', 'Slow'] }] }] });
  const prefix = 'Tests/Probe.Tests/MathTests';
  assert.deepEqual(states(all, 'Tests'), {
    [`${prefix}/Adds`]: 'passed', [`${prefix}/Data/Data (1)`]: 'passed', [`${prefix}/Data/Data (2)`]: 'passed',
    [`${prefix}/Fails`]: 'failed', [`${prefix}/Skipped`]: 'skipped', [`${prefix}/Slow`]: 'passed'
  });
  const tests = Object.fromEntries(children(children(children(project)[0])[0]).map(item => [item.label, item]));
  assert.ok(same(tests.Adds.uri.fsPath, source));
  assert.equal(tests.Adds.range.start.line, 10);
  assert.equal(tests.Data.range.start.line, 25);
  const [failure] = all.messages[`${prefix}/Fails`];
  assert.match(failure.message, /Assert\.AreEqual.*5.*4/s);
  assert.ok(same(failure.location.uri.fsPath, source));
  assert.equal(failure.location.range.start.line, 16);
  if (vscode.TestMessageStackFrame)
    assert.ok(failure.stackTrace.some(frame => frame.label === 'Probe.Tests.MathTests.Fails()' && same(frame.uri.fsPath, source) && frame.position.line === 16),
      JSON.stringify(failure.stackTrace));
  assert.ok(all.output.some(entry => entry.item === `${prefix}/Fails` && /output line/.test(entry.text)), 'Test output missing.');
  assert.ok(all.output.some(entry => entry.item === `${prefix}/Skipped` && /^Skipped: not now/.test(entry.text)), 'Skip reason missing.');
  console.log('Dr.Love tests: Run All built the project, discovered and ran its tests.');

  // CTest: configured and built by Run All, tests at their add_test line, outcomes from ctest, output from its report.
  assert.equal(native.error, undefined);
  assert.deepEqual(shape(native), { Native: ['passes', 'fails', 'skipped', 'disabled', 'env'] });
  const ctests = Object.fromEntries(children(native).map(item => [item.label, item]));
  assert.ok(same(ctests.env.uri.fsPath, lists));
  assert.deepEqual(['passes', 'fails', 'skipped', 'disabled', 'env'].map(label => ctests[label].range.start.line), [4, 5, 6, 8, 10]);
  assert.deepEqual([ctests.disabled.description, ctests.env.tags.map(tag => tag.id)], ['Disabled', ['unit']]);
  assert.deepEqual(states(all, 'Native'), {
    'Native/passes': 'passed', 'Native/fails': 'failed', 'Native/skipped': 'skipped', 'Native/disabled': 'skipped', 'Native/env': 'passed'
  });
  const [ctestFailure] = all.messages['Native/fails'];
  assert.match(ctestFailure.message, /^Failed\n\n[\s\S]*failure detail/);
  assert.ok(same(ctestFailure.location.uri.fsPath, lists));
  assert.equal(ctestFailure.location.range.start.line, 5);
  const outputOf = (record, item, pattern) => assert.ok(record.output.some(entry => entry.item === item && pattern.test(entry.text)),
    `${item}: no output matches ${pattern}`);
  outputOf(all, 'Native/passes', /mode pass/);
  outputOf(all, 'Native/env', /env 42/);
  outputOf(all, 'Native/skipped', /^Skipped: SKIP_RETURN_CODE=77/);
  outputOf(all, 'Native/disabled', /^Skipped: Not Run \(Disabled\)/);
  console.log('Dr.Love tests: Run All configured and built the CMake project, listed and ran its CTest tests.');

  // ===== Run Test at Cursor =====
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(source));
  editor.selection = new vscode.Selection(14, 0, 14, 0);
  await vscode.commands.executeCommand('testing.runAtCursor');
  assert.deepEqual((await ended(1)).states, { [`${prefix}/Fails`]: 'failed' });

  // ===== Debug Test at Cursor: the C# debugger attaches to the test host and stops at the first line of the test =====
  // The debug adapter traffic (without module, thread and output events) is printed when the suite fails.
  const stops = [];
  const traffic = [];
  const start = Date.now();
  vscode.debug.registerDebugAdapterTrackerFactory('*', {
    createDebugAdapterTracker: tracked => ({
      onWillReceiveMessage: message => traffic.push(`${Date.now() - start} > ${message.command} ${JSON.stringify(message.arguments ?? {}).slice(0, 160)}`),
      onDidSendMessage: message => {
        if (!['module', 'thread', 'output'].includes(message.event))
          traffic.push(`${Date.now() - start} < ${message.command ?? message.event}${message.success === false ? ` FAILED ${message.message}` : ''}`);
        if (message.type === 'event' && message.event === 'stopped') stops.push({ session: tracked, ...message.body });
      },
      onExit: code => traffic.push(`${Date.now() - start} adapter exit ${code}`)
    })
  });
  dump = () => console.error(`Dr.Love tests: debug adapter traffic\n${traffic.join('\n')}`);
  let session;
  let terminated = false;
  vscode.debug.onDidStartDebugSession(started => {
    if (started.name === 'Debug Tests — Tests') session = started;
  });
  vscode.debug.onDidTerminateDebugSession(stopped => {
    if (stopped === session) terminated = true;
  });
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(source), new vscode.Position(10, 0)))]);
  editor.selection = new vscode.Selection(10, 0, 10, 0);
  // The command ends with the test run, which waits for the test paused on the breakpoint.
  const debugging = vscode.commands.executeCommand('testing.debugAtCursor');
  await until(() => session, 'The debug session did not start.');
  assert.deepEqual([session.type, session.configuration.request, typeof session.configuration.processId], ['coreclr', 'attach', 'number']);
  const stop = await until(() => stops.find(entry => entry.session === session && entry.reason === 'breakpoint'), 'The breakpoint was not hit.');
  const { stackFrames } = await session.customRequest('stackTrace', { threadId: stop.threadId, startFrame: 0, levels: 1 });
  assert.ok(same(stackFrames[0].source.path, source));
  assert.equal(stackFrames[0].line, 11);
  await session.customRequest('continue', { threadId: stop.threadId });
  await debugging;
  assert.deepEqual((await ended(2)).states, { [`${prefix}/Adds`]: 'passed' });
  await until(() => terminated, 'The debug session did not end.', 60000);
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  console.log('Dr.Love tests: Run and Debug Test at Cursor verified (coreclr attach, breakpoint, call stack).');

  // ===== Debug a CTest test: its program starts under the C/C++ debugger with the test's arguments and environment =====
  let program;
  let programEnded = false;
  vscode.debug.onDidStartDebugSession(started => {
    if (/^Debug Tests — (env|fails)$/.test(started.name)) program = started;
  });
  vscode.debug.onDidTerminateDebugSession(stopped => {
    if (stopped === program) programEnded = true;
  });
  vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(main), new vscode.Position(5, 0)))]);
  const cmakeEditor = await vscode.window.showTextDocument(vscode.Uri.file(lists));
  cmakeEditor.selection = new vscode.Selection(10, 0, 10, 0);
  const debuggingProgram = vscode.commands.executeCommand('testing.debugAtCursor');
  await until(() => program, 'The C/C++ debug session did not start.');
  const expected = process.platform === 'win32' ? 'cppvsdbg' : 'cppdbg';
  assert.deepEqual([program.name, program.type, program.configuration.request, program.configuration.args], ['Debug Tests — env', expected, 'launch', ['env']]);
  assert.ok(program.configuration.environment.some(variable => variable.name === 'PROBE_VALUE' && variable.value === '42'), JSON.stringify(program.configuration.environment));
  const paused = await until(() => stops.find(entry => entry.session === program && entry.reason === 'breakpoint'), 'The breakpoint in main.c was not hit.');
  const frames = (await program.customRequest('stackTrace', { threadId: paused.threadId, startFrame: 0, levels: 1 })).stackFrames;
  assert.ok(same(frames[0].source.path, main));
  assert.equal(frames[0].line, 6);
  await program.customRequest('continue', { threadId: paused.threadId });
  await debuggingProgram;
  const debugged = await ended(3);
  assert.deepEqual(debugged.states, { 'Native/env': 'passed' }, JSON.stringify(debugged.messages));
  outputOf(debugged, 'Native/env', /env 42/);
  await until(() => programEnded, 'The C/C++ debug session did not end.', 60000);
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);

  // Without breakpoints, the exit code of the program decides: 3 fails the test, at its add_test line. (The breakpoint
  // brought main.c to the front.)
  program = undefined;
  programEnded = false;
  (await vscode.window.showTextDocument(vscode.Uri.file(lists))).selection = new vscode.Selection(5, 0, 5, 0);
  await vscode.commands.executeCommand('testing.debugAtCursor');
  const failed = await ended(4);
  assert.deepEqual(failed.states, { 'Native/fails': 'failed' });
  const [exitFailure] = failed.messages['Native/fails'];
  assert.equal(exitFailure.message, 'The test program exited with code 3.');
  assert.equal(exitFailure.location.range.start.line, 5);
  outputOf(failed, 'Native/fails', /failure detail/);
  await until(() => programEnded, 'The C/C++ debug session did not end.', 60000);
  console.log('Dr.Love tests: Debug Test at Cursor verified for CTest (C/C++ launch, environment, breakpoint, exit codes).');

  // ===== drlove.testExplorer =====
  const configuration = vscode.workspace.getConfiguration('drlove');
  await configuration.update('testExplorer', 'off', vscode.ConfigurationTarget.Global);
  await until(() => !explorer.testExplorer.controller, 'The Test Explorer is still on.', 10000);
  await configuration.update('testExplorer', undefined, vscode.ConfigurationTarget.Global);
  await until(() => explorer.testExplorer.controller, 'The Test Explorer did not come back.', 10000);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
}
