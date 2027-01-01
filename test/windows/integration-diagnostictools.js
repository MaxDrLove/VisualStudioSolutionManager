// Diagnostic Tools window on a running .NET program named like the solution's Lib project (built in a temporary folder:
// a loop that burns CPU in BurnCpu and keeps Widgets): the process preselected as a program of the solution, the .NET
// diagnostic tools installed from the window when missing (the module stops there when nuget.org is unreachable), live
// counters, CPU usage (duration, a cancelled collection, Just My Code, filter, Go to Source through the workspace symbols,
// Save Trace), two memory snapshots compared (external types, filter, sorting, selection, Save Snapshot), the window
// opened again by its command on a tab, then the exit of the process, whose results stay shown.
const dns = require('node:dns/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

module.exports = async ({ assert, vscode, read, open, click, change, until, sleep, check }) => {
  const framework = /<TargetFramework>(net\d+\.0)</.exec(read('Lib', 'Lib.csproj'))[1];
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-diag-window-')));
  const source = path.join(folder, 'Lib', 'Program.cs');
  const code = `using System;
using System.Collections.Generic;
using System.Threading;

static class Program
{
    static readonly List<Widget> Kept = new();

    static long BurnCpu(int n)
    {
        long sum = 0;
        for (int i = 2; i < n; i++)
        {
            bool prime = true;
            for (int j = 2; j * j <= i; j++) if (i % j == 0) { prime = false; break; }
            if (prime) sum += i;
        }
        return sum;
    }

    static void Main()
    {
        Console.WriteLine("READY");
        while (true)
        {
            BurnCpu(20000);
            for (int i = 0; i < 1000; i++)
            {
                var widget = new Widget { Data = new byte[64] };
                if (i % 100 == 0 && Kept.Count < 1000000) Kept.Add(widget);
            }
            Thread.Sleep(5);
        }
    }
}

sealed class Widget { public byte[] Data = Array.Empty<byte>(); }
`;
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(path.join(folder, 'Lib', 'Lib.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>${framework}</TargetFramework><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`);
  fs.writeFileSync(source, code);
  execFileSync('dotnet', ['build', path.dirname(source), '-c', 'Debug', '-o', path.join(folder, 'out'), '-nologo'], { stdio: 'ignore', windowsHide: true });
  const child = spawn('dotnet', [path.join(folder, 'out', 'Lib.dll')], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const exited = new Promise(resolve => child.once('exit', resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  const showSaveDialog = vscode.window.showSaveDialog;
  const dialogs = [];
  const saveAs = name => {
    vscode.window.showSaveDialog = async options => {
      dialogs.push(options);
      return vscode.Uri.file(path.join(folder, name));
    };
  };
  let symbols;
  try {
    let output = '';
    child.stdout.on('data', data => { output += data; });
    await until(() => output.includes('READY'), 'the .NET program did not start');

    // A program of the solution's projects is selected without being chosen.
    const window = await open('diagnosticTools', 'diagnosticTools');
    assert.equal(window.state.pid, child.pid);
    const listed = window.state.processes.find(p => p.pid === child.pid);
    assert.deepEqual([listed.name, listed.project, listed.exited], ['Lib', true, false]);
    assert.match(listed.runtime, /^\d+\.\d+\.\d+/);
    assert.equal(window.state.tab, 'counters');
    if (window.state.missing.length) {
      assert.ok(window.text.includes(`Not installed: ${window.state.missing.join(', ')}.`), window.text);
      if (!await dns.lookup('api.nuget.org').then(() => true, () => false)) {
        console.log('windows: Diagnostic Tools collections not verified: the .NET diagnostic tools are missing and nuget.org is unreachable.');
        return;
      }
      await click(window, 'install');
      await until(() => window.state.install.error || !window.state.install.running && !window.state.missing.length, 'the diagnostic tools were not installed', 600000);
      assert.equal(window.state.install.error, '');
      await window.idle();
    }

    // .NET Counters: a sample about every three seconds in the cards (with their graphs) and the table of every counter.
    await change(window, 'providers', 'System.Runtime');
    await click(window, 'start-counters');
    await until(() => window.state.counters.history.cpu.length >= 2 || window.state.counters.error, 'no counter samples', 120000);
    await window.idle();
    assert.equal(window.state.counters.error, '');
    assert.ok(window.state.counters.running && window.state.counters.summary.workingSet > 0, JSON.stringify(window.state.counters.summary));
    for (const text of ['CPU (% of all processors)', 'Working set (MB)', 'Collecting the counters of Lib...', 'System.Runtime'])
      assert.ok(window.text.includes(text), text);
    await click(window, 'stop-counters');
    await until(() => !window.state.counters.running, 'the counters did not stop');

    // CPU Usage: 5 seconds of samples; BurnCpu comes first by self CPU time among the program's functions.
    await click(window, 'tab-cpu');
    assert.equal(window.state.tab, 'cpu');
    await change(window, 'cpu-duration', '5');
    await click(window, 'collect-cpu');
    assert.equal(window.state.cpu.running, true);
    await until(() => window.text.includes('Collecting CPU samples: ') && window.text.includes(' of 5 seconds...'), 'no collection progress');
    await until(() => !window.state.cpu.running, 'the CPU usage was not collected', 180000);
    await window.idle();
    check('CPU usage');
    const report = window.state.cpu.report;
    assert.ok(report, window.state.cpu.error);
    assert.equal(window.state.cpu.seconds, 5);
    const mine = report.functions.filter(f => !f.external).sort((a, b) => b.self - a.self);
    assert.deepEqual([mine[0].module, mine[0].name], ['Lib', 'Program.BurnCpu(int32)'], JSON.stringify(mine.slice(0, 5)));
    assert.ok(window.text.includes('Program.BurnCpu(int32)') && window.text.includes('Program.Main()'), window.text);
    assert.match(window.text, /\d+ threads over \d+(\.\d)? s: [\d,]+ ms of CPU in \.NET code/);
    // A collection cancelled keeps the previous results.
    await change(window, 'cpu-duration', '60');
    await click(window, 'collect-cpu');
    await until(() => window.text.includes(' of 60 seconds...'), 'the second collection did not start');
    await click(window, 'cancel-cpu');
    await until(() => !window.state.cpu.running, 'the collection was not cancelled');
    await window.idle();
    assert.deepEqual([window.state.cpu.error, window.state.cpu.seconds, window.state.cpu.report], ['', 60, report]);
    // Just My Code: the .NET libraries' functions are shown on demand.
    const external = report.functions.find(f => f.external);
    if (external) {
      assert.ok(!window.text.includes(external.name), external.name);
      await change(window, 'show-external', true);
      assert.ok(window.text.includes(external.name), external.name);
      await change(window, 'show-external', false);
    }
    await change(window, 'cpu-filter', 'burn');
    assert.ok(window.text.includes('Program.BurnCpu(int32)') && !window.text.includes('Program.Main()'), window.text);
    await click(window, 'function-0');
    // Go to Source: nothing found without a language extension that knows the code...
    await window.send({ click: 'go-to-source' });
    await window.idle();
    assert.match(window.errors.splice(0).join(' | '), /No source was found for Program\.BurnCpu\(int32\) in the workspace\./);
    // ...the method of the same type among those found with one (here a stand-in for C# Dev Kit).
    const line = code.split('\n').findIndex(text => text.includes('static long BurnCpu'));
    symbols = vscode.languages.registerWorkspaceSymbolProvider({
      provideWorkspaceSymbols: query => query === 'BurnCpu' ? [
        new vscode.SymbolInformation('BurnCpu(int)', vscode.SymbolKind.Method, 'Other', new vscode.Location(vscode.Uri.file(path.join(folder, 'Other.cs')), new vscode.Position(0, 0))),
        new vscode.SymbolInformation('BurnCpu(int)', vscode.SymbolKind.Method, 'Program', new vscode.Location(vscode.Uri.file(source), new vscode.Range(line, 16, line, 23)))
      ] : []
    });
    await click(window, 'go-to-source');
    const editor = vscode.window.activeTextEditor;
    assert.equal(editor?.document.uri.fsPath.toLowerCase(), source.toLowerCase());
    assert.equal(editor.selection.start.line, line);
    window.panel.reveal();
    await window.idle();
    // Save Trace: the .nettrace file and its speedscope conversion.
    saveAs('saved.nettrace');
    await click(window, 'save-trace');
    assert.equal(path.basename(dialogs.pop().defaultUri.fsPath), 'Lib.nettrace');
    assert.ok(fs.statSync(path.join(folder, 'saved.nettrace')).size > 0 && fs.statSync(path.join(folder, 'saved.speedscope.json')).size > 0);

    // Memory Usage, opened by the command with the process and the tab (as a script or a keybinding can).
    await vscode.commands.executeCommand('ms.diagnosticTools', { processId: child.pid, tab: 'memory' });
    await window.idle();
    check('ms.diagnosticTools with arguments');
    assert.deepEqual([window.state.tab, window.state.pid], ['memory', child.pid]);
    assert.ok(window.text.includes('Click Take Snapshot'), window.text);
    for (const count of [1, 2]) {
      if (count === 2) await sleep(1500);
      await click(window, 'take-snapshot');
      await until(() => window.state.memory.error || !window.state.memory.running && window.state.memory.snapshots.length === count, `no snapshot #${count}`, 180000);
      assert.equal(window.state.memory.error, '');
    }
    await window.idle();
    const memory = window.state.memory;
    assert.deepEqual([memory.selected, memory.sizes, memory.snapshots[0].objectsDiff], [2, true, null]);
    assert.equal(typeof memory.snapshots[1].objectsDiff, 'number');
    const widgets = memory.types.find(t => t.type === 'Widget');
    assert.ok(widgets && widgets.module === 'Lib.dll' && !widgets.external && widgets.countDiff > 0 && widgets.sizeDiff > 0, JSON.stringify(widgets));
    assert.ok(window.text.includes('Snapshot #2') && window.text.includes('Widget'), window.text);
    // The .NET libraries' types are hidden until asked for; the filter and the sort apply to the table.
    assert.ok(!window.text.includes('System.Private.CoreLib.dll'));
    await change(window, 'show-external-types', true);
    assert.ok(window.text.includes('System.Private.CoreLib.dll'));
    await change(window, 'heap-filter', 'System.Byte');
    assert.ok(window.text.includes('System.Byte[]') && !window.text.includes('Widget'), window.text);
    await change(window, 'heap-filter', '');
    assert.ok(window.text.includes('Size (Bytes) ▼'));
    await click(window, 'sort-count');
    assert.ok(window.text.includes('Count ▼') && !window.text.includes('Size (Bytes) ▼'));
    await click(window, 'sort-count');
    assert.ok(window.text.includes('Count ▲'));
    await click(window, 'sort-type');
    assert.ok(window.text.includes('Object Type ▲'));
    // The first snapshot, without differences; Save Snapshot copies it.
    await click(window, 'snapshot-1');
    assert.equal(window.state.memory.selected, 1);
    assert.ok(window.state.memory.types.length && window.state.memory.types.every(t => t.countDiff === undefined));
    saveAs('saved.gcdump');
    await click(window, 'save-snapshot');
    assert.equal(path.basename(dialogs.pop().defaultUri.fsPath), 'Lib-1.gcdump');
    assert.ok(fs.statSync(path.join(folder, 'saved.gcdump')).size > 0);

    // The process exits: it stays selected with its results, and nothing more can be collected.
    await stop();
    await click(window, 'refresh');
    await until(() => window.state.exited, 'the exit was not noticed');
    await window.idle();
    assert.equal(window.state.pid, child.pid);
    assert.ok(window.state.processes.find(p => p.pid === child.pid).exited);
    assert.ok(window.text.includes('The process has exited: its results stay shown until another process is selected.'), window.text);
    assert.deepEqual([window.state.memory.snapshots.length, !!window.state.cpu.report], [2, true]);
    await assert.rejects(window.invoke('takeSnapshot'), /has exited/);
  } finally {
    vscode.window.showSaveDialog = showSaveDialog;
    symbols?.dispose();
    await stop();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
};
