// F5 with real debuggers (C# and C/C++ extensions): breakpoint hit, stack frame, continue and end of session.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { createCppProject, editSolution } = require('../out/core/SolutionParser');

const errors = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Polls check() until it returns a truthy value; fails fast on any error or warning shown by the extension.
async function until(check, message, timeout) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(200)) {
    if (errors.length) throw new Error(errors.join(' | '));
    const value = await check();
    if (value) return value;
  }
  throw new Error(message);
}

exports.run = async () => {
  const explorer = await vscode.extensions.getExtension('drlove.drlove-solution-manager').activate();
  const root = vscode.Uri.file(process.env.DRLOVE_TEST_ROOT).fsPath;
  const file = (...parts) => path.join(root, ...parts);
  const solution = file('Debug.slnx');
  // Any error or warning notification (e.g. a missing debugger extension) fails the suite.
  for (const kind of ['showErrorMessage', 'showWarningMessage'])
    vscode.window[kind] = async message => {
      errors.push(`${kind}: ${message}`);
      return undefined;
    };
  const stops = [];
  // Records the "stopped" events sent by every debug adapter, to detect the breakpoint hit.
  vscode.debug.registerDebugAdapterTrackerFactory('*', {
    createDebugAdapterTracker: session => ({
      onDidSendMessage: message => {
        if (message.type === 'event' && message.event === 'stopped') stops.push({ session: session.id, ...message.body });
      }
    })
  });
  explorer.setSolution(vscode.Uri.file(solution));

  // Makes the project the single startup project, presses F5 (drlove.debugStartup) and checks that the session
  // has the expected debugger type, stops on the breakpoint at source:line, then runs to completion.
  async function debug(project, source, line, type) {
    const name = `MS: ${path.parse(project).name}`;
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(source), new vscode.Position(line - 1, 0)))]);
    let session;
    let ended = false;
    const subscriptions = [
      vscode.debug.onDidStartDebugSession(s => { if (s.name === name) session = s; }),
      vscode.debug.onDidTerminateDebugSession(s => { if (s.name === name) ended = true; })
    ];
    try {
      await explorer.configure(solution, {
        ...explorer.settings(solution), active: { configurationName: 'Debug', platform: 'x64' }, startup: [{ project, action: 'start' }]
      });
      await vscode.commands.executeCommand('drlove.debugStartup');
      await until(() => session, `${name}: debug session not started`, 300000);
      assert.equal(session.type, type);
      const stop = await until(() => stops.find(s => s.session === session.id && s.reason === 'breakpoint'), `${name}: breakpoint not hit`, 300000);
      const { stackFrames } = await session.customRequest('stackTrace', { threadId: stop.threadId, startFrame: 0, levels: 1 });
      assert.equal(path.resolve(stackFrames[0].source.path).toLowerCase(), source.toLowerCase());
      assert.equal(stackFrames[0].line, line);
      await session.customRequest('continue', { threadId: stop.threadId });
      await until(() => ended, `${name}: end of session not received`, 120000);
    } finally {
      subscriptions.forEach(s => s.dispose());
    }
  }

  // .NET: the startup class library from the fixture, debugged with coreclr.
  await debug(file('Lib', 'Lib.csproj'), file('Lib', 'Class1.cs'), 2, 'coreclr');
  console.log('MS debugging: F5 .NET (coreclr), breakpoint, call stack, continue and end of session verified.');

  // C++: a generated console project added to the solution, debugged with cppvsdbg (Windows only).
  if (process.platform === 'win32') {
    const native = file('Native', 'Native.vcxproj');
    await createCppProject(solution, native, 'console', ['x64']);
    await editSolution(solution, { action: 'addProjects', files: [native] });
    const main = file('Native', 'main.cpp');
    fs.writeFileSync(main, '#include <cstdio>\n\nint main()\n{\n    int value = 42;\n    std::printf("%d\\n", value);\n    return 0;\n}\n');
    explorer.refresh();
    await debug(native, main, 6, 'cppvsdbg');
    console.log('MS debugging: F5 C++ (cppvsdbg), breakpoint, call stack, continue and end of session verified.');
  }

  // Attach to Process: the process is chosen in the (scripted) process list, its code type is detected from its modules
  // and the matching debugger attaches to its PID; stopping the session detaches. Reattach to Process finds the process by
  // the name of the last one (its list only appears when several processes have that name).
  async function attach(child, type, command = 'drlove.attachToProcess', title = 'Attach to Process') {
    let session;
    const started = vscode.debug.onDidStartDebugSession(s => { if (s.configuration.processId === child.pid) session = s; });
    const showQuickPick = vscode.window.showQuickPick;
    vscode.window.showQuickPick = async (items, options) => {
      assert.equal(options.title, title);
      const item = (await items).find(i => i.entry?.pid === child.pid);
      assert.ok(item, `PID ${child.pid} is not listed`);
      return item;
    };
    try {
      await vscode.commands.executeCommand(command);
      await until(() => session, `no debug session attached to ${child.pid}`, 120000);
      assert.deepEqual([session.type, session.configuration.request], [type, 'attach']);
      await vscode.debug.stopDebugging(session);
    } finally {
      vscode.window.showQuickPick = showQuickPick;
      started.dispose();
    }
  }
  // A .NET program that reports when it runs (so that coreclr.dll is loaded), then waits.
  const { execFileSync, spawn } = require('node:child_process');
  fs.mkdirSync(file('Waiter'), { recursive: true });
  fs.writeFileSync(file('Waiter', 'Waiter.csproj'), fs.readFileSync(file('Lib', 'Lib.csproj'), 'utf8'));
  fs.writeFileSync(file('Waiter', 'Program.cs'), 'System.Console.WriteLine("ready");\nSystem.Threading.Thread.Sleep(600000);\n');
  execFileSync('dotnet', ['build', file('Waiter', 'Waiter.csproj'), '-c', 'Debug', '-o', file('Waiter', 'out'), '-nologo'], { stdio: 'ignore' });
  const children = [];
  try {
    const managed = spawn('dotnet', [file('Waiter', 'out', 'Waiter.dll')], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(managed);
    let output = '';
    managed.stdout.on('data', data => { output += data; });
    await until(() => output.includes('ready'), 'the .NET program did not start', 60000);
    await attach(managed, 'coreclr');
    console.log('MS debugging: Attach to Process on a .NET program (coreclr) verified.');
    if (process.platform === 'win32') {
      const ping = spawn('ping', ['-n', '600', '127.0.0.1'], { stdio: 'ignore' });
      children.push(ping);
      await sleep(1000);
      await attach(ping, 'cppvsdbg');
      console.log('MS debugging: Attach to Process on a native program (cppvsdbg) verified.');
      // A new instance of the same program: Reattach to Process attaches to it with the same code type.
      if (ping.exitCode === null && ping.signalCode === null) await new Promise(resolve => { ping.once('exit', resolve); ping.kill(); });
      const again = spawn('ping', ['-n', '600', '127.0.0.1'], { stdio: 'ignore' });
      children.push(again);
      await sleep(1000);
      await attach(again, 'cppvsdbg', 'drlove.reattachToProcess', 'Reattach to Process');
      console.log('MS debugging: Reattach to Process on a new instance of the native program verified.');
    }
  } finally {
    for (const child of children) child.kill();
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
};
