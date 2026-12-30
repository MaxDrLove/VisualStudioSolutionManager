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
    const name = `Dr.Love: ${path.parse(project).name}`;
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
  console.log('Dr.Love debugging: F5 .NET (coreclr), breakpoint, call stack, continue and end of session verified.');

  // C++: a generated console project added to the solution, debugged with cppvsdbg (Windows only).
  if (process.platform === 'win32') {
    const native = file('Native', 'Native.vcxproj');
    await createCppProject(solution, native, 'console', ['x64']);
    await editSolution(solution, { action: 'addProjects', files: [native] });
    const main = file('Native', 'main.cpp');
    fs.writeFileSync(main, '#include <cstdio>\n\nint main()\n{\n    int value = 42;\n    std::printf("%d\\n", value);\n    return 0;\n}\n');
    explorer.refresh();
    await debug(native, main, 6, 'cppvsdbg');
    console.log('Dr.Love debugging: F5 C++ (cppvsdbg), breakpoint, call stack, continue and end of session verified.');
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
};
