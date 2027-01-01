// Test Explorer in VS Code (src/testing.ts) on an MSTest project, a CMake project with CTest tests and, on Windows with
// Visual Studio's C++ tools, a Native Unit Test project (CppUnitTest), none built nor configured (suite "testing" of
// run.js): the Testing view lists the projects and asks for a build or a configure; Run All builds them, discovers the
// .NET and C++ tests grouped like Visual Studio and the CTest tests at their add_test line, and reports the outcomes,
// the failure locations (and .NET stack), the test output and the skip reasons; Run Test at Cursor runs one test; Debug
// Test at Cursor attaches the C# debugger to the .NET test host or the C/C++ debugger to the C++ test host, or starts a
// CTest program under the C/C++ debugger, all stopping on a breakpoint; the exit code of CTest programs gives their
// outcome; Run All Tests with Coverage covers the .NET and C++ tests; a continuous run (Live Unit Testing) reruns the
// tests after changes of the test project or of a project it references, and stops; ms.testExplorer "off" removes the
// controller.
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
    console.error('MS tests: FAILED', error);
    for (const [index, record] of runs.entries()) {
      const messages = Object.fromEntries(Object.entries(record.messages).map(([item, list]) => [item, list.map(m => typeof m.message === 'string' ? m.message : m.message?.value)]));
      console.error(`MS tests: run ${index + 1}`, JSON.stringify({ ended: record.ended, states: record.states, messages, output: record.output.map(o => o.text).join('') }));
    }
    dump?.();
    throw error;
  }
};

// Test runs of the controller: last state and messages of each test item (by label path), output, end.
const runs = [];
let dump;

async function verify() {
  const explorer = await vscode.extensions.getExtension('drlove.ms-solution-manager').activate();
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const source = path.join(root, 'Tests', 'MathTests.cs');
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const controller = explorer.testExplorer.controller;
  assert.ok(controller, 'The Test Explorer is off ("auto" without the C# Dev Kit should enable it).');

  // Records each test run of the controller.
  const createTestRun = controller.createTestRun.bind(controller);
  controller.createTestRun = (...args) => {
    const run = createTestRun(...args);
    const record = { states: {}, messages: {}, output: [], ended: false, request: args[0], run, coverage: [] };
    runs.push(record);
    if (run.addCoverage) {
      const addCoverage = run.addCoverage.bind(run);
      run.addCoverage = coverage => {
        record.coverage.push(coverage);
        return addCoverage(coverage);
      };
    }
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
  // The C++ test project exists when run.js could create it (Windows with Visual Studio's C++ tools).
  const cppSource = path.join(root, 'CppTests', 'CppTests.cpp');
  const withCpp = fs.existsSync(cppSource);
  await controller.resolveHandler(undefined);
  const projects = children({ children: controller.items });
  assert.deepEqual(projects.map(item => item.label), withCpp ? ['Tests', 'CppTests', 'Native'] : ['Tests', 'Native']);
  const [project, native] = [projects[0], projects[projects.length - 1]];
  const cppTests = withCpp ? projects[1] : undefined;
  assert.ok(same(project.uri.fsPath, path.join(root, 'Tests', 'Tests.csproj')));
  await controller.resolveHandler(project);
  assert.equal(project.error, 'Build the project to discover its tests.');
  assert.deepEqual(children(project), []);
  if (cppTests) {
    // Two solutions have test projects: each shows its solution.
    assert.deepEqual([project.description, cppTests.description], ['Testing.slnx', 'UnitTests.slnx']);
    assert.ok(same(cppTests.uri.fsPath, path.join(root, 'CppTests', 'CppTests.vcxproj')));
    await controller.resolveHandler(cppTests);
    assert.equal(cppTests.error, 'Build the project to discover its tests.');
  } else console.log('MS tests: no C++ test project (Windows with Visual Studio\'s C++ tools only).');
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
  console.log('MS tests: Run All built the project, discovered and ran its tests.');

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
  console.log('MS tests: Run All configured and built the CMake project, listed and ran its CTest tests.');

  // C++: built by Run All with Visual Studio MSBuild, discovered and run by Visual Studio's test platform (CppUnitTest),
  // grouped by namespace and class, at their TEST_METHOD line; the failure points at the failed assertion.
  const cppPrefix = 'CppTests/Probe/MathTests';
  if (cppTests) {
    assert.equal(cppTests.error, undefined);
    assert.deepEqual(shape(cppTests), { CppTests: [{ Probe: [{ MathTests: ['Adds', 'Fails', 'Ignored', 'Logs'] }] }] });
    const cppItems = Object.fromEntries(children(children(children(cppTests)[0])[0]).map(item => [item.label, item]));
    assert.ok(same(cppItems.Adds.uri.fsPath, cppSource));
    assert.deepEqual(['Adds', 'Fails', 'Ignored', 'Logs'].map(label => cppItems[label].range.start.line), [9, 15, 24, 28]);
    assert.deepEqual(states(all, 'CppTests'), {
      [`${cppPrefix}/Adds`]: 'passed', [`${cppPrefix}/Fails`]: 'failed', [`${cppPrefix}/Ignored`]: 'skipped', [`${cppPrefix}/Logs`]: 'passed'
    });
    const [cppFailure] = all.messages[`${cppPrefix}/Fails`];
    assert.equal(cppFailure.message, 'Assert failed. Expected:<5> Actual:<4> - two and two');
    assert.ok(same(cppFailure.location.uri.fsPath, cppSource));
    assert.equal(cppFailure.location.range.start.line, 17);
    outputOf(all, `${cppPrefix}/Logs`, /log line/);
    console.log('MS tests: Run All built the C++ test project and ran its CppUnitTest tests with Visual Studio\'s test platform.');
  }

  // ===== Run Test at Cursor =====
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(source));
  editor.selection = new vscode.Selection(14, 0, 14, 0);
  await vscode.commands.executeCommand('testing.runAtCursor');
  assert.deepEqual((await ended(1)).states, { [`${prefix}/Fails`]: 'failed' });

  // ===== Debug Test at Cursor: the C# debugger attaches to the test host and stops at the first line of the test =====
  // The debug adapter traffic is printed when the suite fails, line by line: requests, responses and events, with the
  // breakpoints, the first module of each session, the test assembly and the debugger's messages (not the other modules
  // and their load messages, threads or program output).
  const stops = [];
  const traffic = [];
  const start = Date.now();
  vscode.debug.registerDebugAdapterTrackerFactory('*', {
    createDebugAdapterTracker: tracked => {
      const log = (direction, text) => traffic.push(`${Date.now() - start} ${tracked.type} ${direction} ${text}`);
      let modules = 0;
      return {
        onWillReceiveMessage: message => log('>', `${message.command} ${JSON.stringify(message.arguments ?? {}).slice(0, 160)}`),
        onDidSendMessage: message => {
          const { body = {} } = message;
          if (message.event === 'output') {
            const text = String(body.output).trim();
            if (['console', 'important'].includes(body.category) && (!/ Loaded '/.test(text) || /Tests\.dll'/i.test(text))) log('<', `output ${text.slice(0, 300)}`);
          } else if (message.event === 'module') {
            if (!modules++ || /^Tests\.dll$/i.test(body.module?.name ?? ''))
              log('<', `module ${body.reason} ${body.module?.path ?? body.module?.name} ${body.module?.symbolStatus ?? ''}`);
          } else if (message.event !== 'thread') {
            const detail = message.event === 'breakpoint' || message.command === 'setBreakpoints' ? ` ${JSON.stringify(body).slice(0, 300)}` : '';
            log('<', `${message.command ?? message.event}${message.success === false ? ` FAILED ${message.message}` : ''}${detail}`);
          }
          if (message.type === 'event' && message.event === 'stopped') stops.push({ session: tracked, ...message.body });
        },
        onExit: code => log('', `adapter exit ${code}`)
      };
    }
  });
  dump = () => {
    console.error('MS tests: debug adapter traffic');
    for (const line of traffic) console.error(line);
  };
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
  console.log('MS tests: Run and Debug Test at Cursor verified (coreclr attach, breakpoint, call stack).');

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
  console.log('MS tests: Debug Test at Cursor verified for CTest (C/C++ launch, environment, breakpoint, exit codes).');

  // ===== Debug a C++ test: the C/C++ debugger attaches to the test host and stops in the test =====
  if (cppTests) {
    let cppSession;
    let cppEnded = false;
    vscode.debug.onDidStartDebugSession(started => {
      if (started.name === 'Debug Tests — CppTests') cppSession = started;
    });
    vscode.debug.onDidTerminateDebugSession(stopped => {
      if (stopped === cppSession) cppEnded = true;
    });
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(cppSource), new vscode.Position(11, 0)))]);
    (await vscode.window.showTextDocument(vscode.Uri.file(cppSource))).selection = new vscode.Selection(9, 0, 9, 0);
    const index = runs.length;
    const debuggingCpp = vscode.commands.executeCommand('testing.debugAtCursor');
    await until(() => cppSession, 'The C++ debug session did not start.');
    assert.deepEqual([cppSession.type, cppSession.configuration.request, typeof cppSession.configuration.processId], ['cppvsdbg', 'attach', 'number']);
    const hit = await until(() => stops.find(entry => entry.session === cppSession && entry.reason === 'breakpoint'), 'The breakpoint in CppTests.cpp was not hit.');
    const [top] = (await cppSession.customRequest('stackTrace', { threadId: hit.threadId, startFrame: 0, levels: 1 })).stackFrames;
    assert.ok(same(top.source.path, cppSource));
    assert.equal(top.line, 12);
    await cppSession.customRequest('continue', { threadId: hit.threadId });
    await debuggingCpp;
    assert.deepEqual((await ended(index)).states, { [`${cppPrefix}/Adds`]: 'passed' });
    await until(() => cppEnded, 'The C++ debug session did not end.', 60000);
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    console.log('MS tests: Debug Test at Cursor verified for C++ (cppvsdbg attached to the test host, breakpoint, call stack).');
  }

  // ===== Run All Tests with Coverage (VS Code 1.88+): Microsoft Code Coverage for the .NET and C++ tests =====
  if (vscode.FileCoverage) {
    const index = runs.length;
    await vscode.commands.executeCommand('testing.coverageAll');
    const covered = await ended(index);
    assert.deepEqual(states(covered, 'Tests'), states(all, 'Tests'));
    assert.deepEqual(states(covered, 'Native'), states(all, 'Native'));
    assert.deepEqual(states(covered, 'CppTests'), states(all, 'CppTests'));
    assert.ok(covered.output.some(entry => /^Code coverage report: .*\.cobertura\.xml/.test(entry.text)), 'No coverage report.');
    assert.ok(covered.output.some(entry => entry.text.startsWith('Code coverage is not collected for CTest tests: the tests of Native run without it.')));
    // The test assemblies are covered too: the lines of MathTests.cs (and CppTests.cpp); Skipped never ran, the condition
    // of Slow took one branch.
    assert.deepEqual(covered.coverage.map(coverage => path.basename(coverage.uri.fsPath)).sort(), cppTests ? ['CppTests.cpp', 'MathTests.cs'] : ['MathTests.cs']);
    const coverage = covered.coverage.find(entry => same(entry.uri.fsPath, source));
    assert.ok(coverage.statementCoverage.covered > 0 && coverage.statementCoverage.covered < coverage.statementCoverage.total, JSON.stringify(coverage.statementCoverage));
    assert.deepEqual([coverage.branchCoverage.covered, coverage.branchCoverage.total], [1, 2]);
    assert.deepEqual([coverage.declarationCoverage.covered, coverage.declarationCoverage.total], [4, 5]);
    // Details for the editor: whole-line statements with their branches, and the methods.
    const token = new vscode.CancellationTokenSource().token;
    const details = await covered.request.profile.loadDetailedCoverage(covered.run, coverage, token);
    const statement = (list, line) => list.find(detail => detail instanceof vscode.StatementCoverage && detail.location.start.line === line);
    assert.equal(statement(details, 20).executed, 0);
    assert.ok(statement(details, 10).executed > 0);
    assert.deepEqual(statement(details, 30).branches.map(branch => branch.executed), [true, false]);
    assert.deepEqual(details.filter(detail => detail instanceof vscode.DeclarationCoverage).map(detail => [detail.name, detail.executed > 0]), [
      ['MathTests.Adds()', true], ['MathTests.Fails()', true], ['MathTests.Skipped()', false], ['MathTests.Data(int)', true], ['MathTests.Slow()', true]
    ]);
    // C++: the native instrumentation of Visual Studio's collector; the failed assertion ended Fails, Ignored never ran.
    if (cppTests) {
      const cppCoverage = covered.coverage.find(entry => same(entry.uri.fsPath, cppSource));
      assert.deepEqual([cppCoverage.statementCoverage.covered, cppCoverage.statementCoverage.total], [9, 12]);
      assert.deepEqual([cppCoverage.declarationCoverage.covered, cppCoverage.declarationCoverage.total], [3, 4]);
      const cppDetails = await covered.request.profile.loadDetailedCoverage(covered.run, cppCoverage, token);
      assert.ok(statement(cppDetails, 11).executed > 0);
      assert.equal(statement(cppDetails, 18).executed, 0);
      assert.deepEqual(cppDetails.filter(detail => detail instanceof vscode.DeclarationCoverage).map(detail => [detail.name, detail.executed > 0]), [
        ['MathTests.Adds', true], ['MathTests.Fails', true], ['MathTests.Ignored', false], ['MathTests.Logs', true]
      ]);
    }
    console.log('MS tests: Run All Tests with Coverage verified (Microsoft Code Coverage for .NET and C++, file and detailed coverage, CTest without coverage).');
  }

  // ===== Live Unit Testing: a continuous run runs the tests again when a file of the project or of a project it references changes =====
  const profile = explorer.testExplorer.runProfile;
  assert.ok(profile && profile.supportsContinuousRun, 'The Run profile does not support continuous runs.');
  const live = new vscode.CancellationTokenSource();
  const beforeLive = runs.length;
  await profile.runHandler(new vscode.TestRunRequest([project], undefined, profile, true), live.token);
  // Outside the test project and the projects it references (the CMake project): no run.
  const mainText = fs.readFileSync(main, 'utf8');
  fs.writeFileSync(main, `${mainText}\n`);
  await sleep(3000);
  fs.writeFileSync(main, mainText);
  assert.equal(runs.length, beforeLive, 'A change outside the test project ran its tests.');
  // A source file of the test project: built and run again, as a continuous run (VS Code does not open the failure peek).
  const original = fs.readFileSync(source, 'utf8');
  fs.writeFileSync(source, `${original}\r\n// changed by the continuous run test\r\n`);
  const rerun = await ended(beforeLive);
  assert.equal(rerun.request.continuous, true);
  assert.deepEqual(states(rerun, 'Tests'), states(all, 'Tests'));
  // A new ProjectReference (a change of the project file), then a change of the referenced project's code.
  const projectFile = path.join(root, 'Tests', 'Tests.csproj');
  const projectText = fs.readFileSync(projectFile, 'utf8');
  const framework = /<TargetFramework>([^<]+)</.exec(projectText)[1];
  const calc = path.join(root, 'Calc', 'Calc.cs');
  fs.mkdirSync(path.dirname(calc), { recursive: true });
  fs.writeFileSync(path.join(root, 'Calc', 'Calc.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${framework}</TargetFramework><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>\n`);
  fs.writeFileSync(calc, 'namespace Probe;\npublic static class Calc { public static int Two => 2; }\n');
  fs.writeFileSync(projectFile, projectText.replace('</Project>', '  <ItemGroup>\n    <ProjectReference Include="..\\Calc\\Calc.csproj" />\n  </ItemGroup>\n</Project>'));
  assert.deepEqual(states(await ended(beforeLive + 1), 'Tests'), states(all, 'Tests'));
  assert.ok(fs.existsSync(path.join(path.dirname(projectFile), 'bin', 'Debug', framework, 'Calc.dll')), 'The run did not build the referenced project.');
  fs.writeFileSync(calc, 'namespace Probe;\npublic static class Calc { public static int Two => 1 + 1; }\n');
  assert.deepEqual(states(await ended(beforeLive + 2), 'Tests'), states(all, 'Tests'));
  live.cancel();
  fs.writeFileSync(source, original);
  fs.writeFileSync(projectFile, projectText);
  fs.rmSync(path.dirname(calc), { recursive: true, force: true, maxRetries: 5 });
  await sleep(4000);
  assert.equal(runs.length, beforeLive + 3, 'A stopped continuous run ran again.');
  console.log('MS tests: a continuous run (Live Unit Testing) built and ran the tests after changes of the project and of a referenced project, and stopped.');

  // ===== ms.testExplorer =====
  const configuration = vscode.workspace.getConfiguration('ms');
  await configuration.update('testExplorer', 'off', vscode.ConfigurationTarget.Global);
  await until(() => !explorer.testExplorer.controller, 'The Test Explorer is still on.', 10000);
  await configuration.update('testExplorer', undefined, vscode.ConfigurationTarget.Global);
  await until(() => explorer.testExplorer.controller, 'The Test Explorer did not come back.', 10000);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
}
