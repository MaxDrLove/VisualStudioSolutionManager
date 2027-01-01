// Dump files: Create Dump File writes a heap dump of a running .NET process through its runtime (diagnostics IPC) and
// opens it in the Dump Summary (process, runtime, modules with a filter, threads, Copy All, the .NET tab); on Windows a
// native process is dumped with MiniDumpWriteDump (.NET helper); a file that is not a dump shows the reason. The
// processes are children of the test and the dumps are written to a temporary folder.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

module.exports = async ({ assert, vscode, Window, click, change, until, errors, check }) => {
  const { diagnosticPorts } = require('../../out/core/DiagnosticTools');
  const { readDumpFile } = require('../../out/core/Minidump');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-dumps-'));
  const children = [];
  const key = file => `editor:ms.dumpSummary:${file.toLowerCase()}`;
  const opened = async file => {
    let window;
    await until(() => (window = Window.all.get(key(file))), `Dump Summary not opened for ${file}; open: ${[...Window.all.keys()].join(', ')}`);
    await window.idle();
    return window;
  };
  try {
    // A .NET process that waits for requests on its standard input: MS Solution Manager's own helper.
    const helper = path.join(__dirname, '..', '..', 'out', 'core', 'host', 'SolutionManager.dll');
    const managed = spawn('dotnet', [helper], { stdio: ['pipe', 'ignore', 'ignore'] });
    children.push(managed);
    await until(() => diagnosticPorts().some(p => p.pid === managed.pid), 'diagnostic port of the .NET process', 30000);

    const heapFile = path.join(folder, 'managed.dmp');
    const written = await vscode.commands.executeCommand('ms.createDump', { processId: managed.pid, type: 'heap', file: heapFile });
    check('Create Dump File (.NET)');
    assert.equal(written, heapFile);
    const window = await opened(heapFile);
    const { summary, rows } = window.state;
    assert.deepEqual([summary.format, summary.kind, summary.heap, summary.processId, summary.processName.toLowerCase()],
      ['minidump', 'heap', true, managed.pid, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet']);
    assert.equal(summary.runtimes[0]?.name, '.NET', JSON.stringify(summary.runtimes));
    assert.ok(summary.modules.some(m => /^coreclr\.dll$/i.test(m.name)), 'coreclr.dll listed');
    assert.ok(summary.threads.length >= 3, `threads: ${summary.threads.length}`);
    assert.ok(rows.some(r => r.key === 'clr' && /^\.NET \d+\.\d+/.test(r.value)), JSON.stringify(rows));
    assert.equal(window.state.native, process.platform === 'win32');

    // Modules filtered by name; threads; Copy All.
    await click(window, 'tab-modules');
    await change(window, 'module-filter', 'coreclr');
    assert.match(window.text, /coreclr\.dll/i);
    assert.doesNotMatch(window.text, /kernel32\.dll/i);
    await click(window, 'tab-threads');
    assert.ok(summary.threads.every(t => window.text.includes(String(t.id))), 'thread IDs shown');
    const text = await window.invoke('copy');
    assert.equal(await vscode.env.clipboard.readText(), text);
    assert.match(text, new RegExp(`^Dump File: managed\\.dmp : [\\s\\S]*Process ID: ${managed.pid}\\r?\\n[\\s\\S]*Modules \\(${summary.modules.length}\\)`));

    // The .NET tab: the dotnet-dump analyses when the tool is installed, else its installation.
    await click(window, 'tab-managed');
    if (window.state.dotnetDump) {
      await click(window, 'analyze-threads');
      await until(() => !window.state.analysis.running && window.state.analysis.output, 'clrthreads output', 120000);
      assert.match(window.state.analysis.output, /ThreadCount:/);
    } else {
      assert.match(window.text, /Install dotnet-dump/);
    }
    window.close();

    // Native process (Windows): VS Code's own executable running as Node.js, dumped by the .NET helper.
    if (process.platform === 'win32') {
      const native = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
      children.push(native);
      await until(() => native.pid, 'native process');
      const miniFile = path.join(folder, 'native.dmp');
      assert.equal(await vscode.commands.executeCommand('ms.createDump', { processId: native.pid, type: 'mini', file: miniFile, open: false }), miniFile);
      check('Create Dump File (native)');
      const mini = readDumpFile(miniFile);
      assert.deepEqual([mini.kind, mini.heap, mini.processId, mini.runtimes.length], ['mini', false, native.pid, 0]);
      assert.equal(mini.processPath.toLowerCase(), process.execPath.toLowerCase());
      assert.ok(mini.modules.some(m => m.name.toLowerCase() === 'ntdll.dll'), 'ntdll.dll listed');
    }

    // Errors: a process that does not exist, a file that is not a dump.
    assert.equal(await vscode.commands.executeCommand('ms.createDump', { processId: 2 ** 31 - 2, type: 'mini', file: path.join(folder, 'none.dmp') }), undefined);
    assert.match(errors.splice(0).join('\n'), /is not running/);
    const garbage = path.join(folder, 'garbage.dmp');
    fs.writeFileSync(garbage, 'not a dump');
    await vscode.commands.executeCommand('ms.openDump', vscode.Uri.file(garbage));
    const broken = await opened(garbage);
    assert.match(broken.state.failure, /not a minidump or a core dump/);
    assert.match(broken.text, /The dump cannot be read/);
    broken.close();
    console.log('windows: integration-dumps (.NET heap dump through the runtime, native minidump, Dump Summary, Copy All) verified');
  } finally {
    for (const child of children) child.kill();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await new Promise(resolve => setTimeout(resolve, 500));
    fs.rmSync(folder, { recursive: true, force: true });
  }
};
