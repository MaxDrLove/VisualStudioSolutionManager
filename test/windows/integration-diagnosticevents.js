// .NET Async and Database tools of the Diagnostic Tools window on a running .NET program named like the solution's Lib
// project (built in a temporary folder): async methods that complete, fail or are canceled, and database commands
// reported like Entity Framework Core and SqlClient report theirs (DiagnosticListener events, without a database server).
// Checks the operations and the activities (filter, Go to Source, Save Trace), a cancelled collection keeping the results,
// then the queries and the commands (each command once, errors, Open Query, Save Trace). The window is opened on its tab
// by the command, as a script or a keybinding can.
const dns = require('node:dns/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

module.exports = async ({ assert, vscode, read, open, click, change, until, check }) => {
  const framework = /<TargetFramework>(net\d+\.0)</.exec(read('Lib', 'Lib.csproj'))[1];
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-diag-events-')));
  const source = path.join(folder, 'Lib', 'Program.cs');
  const code = `using System;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;

static class Program
{
    static readonly DiagnosticListener EntityFramework = new("Microsoft.EntityFrameworkCore");
    static readonly DiagnosticListener SqlClient = new("SqlClientDiagnosticListener");
    static readonly Connection Shop = new();

    static async Task<int> LoadAsync(int id)
    {
        await Task.Delay(30);
        return id * 2;
    }

    static async Task FailAsync()
    {
        await Task.Yield();
        throw new InvalidOperationException("Order not found.");
    }

    // Canceled while it waits: an async method that ends without waiting is not traced by the runtime.
    static async Task CancelAsync()
    {
        using var source = new CancellationTokenSource(10);
        await Task.Delay(1000, source.Token);
    }

    // What SqlClient writes around a command: Before, then After or Error.
    static void Run(string text, int milliseconds, string? error = null)
    {
        const string prefix = "Microsoft.Data.SqlClient.WriteCommand";
        var command = new Command { CommandText = text, Connection = Shop };
        var id = Guid.NewGuid();
        if (SqlClient.IsEnabled(prefix + "Before")) SqlClient.Write(prefix + "Before", new { OperationId = id, Operation = "ExecuteReader", Command = command });
        Thread.Sleep(milliseconds);
        if (error == null && SqlClient.IsEnabled(prefix + "After"))
            SqlClient.Write(prefix + "After", new { OperationId = id, Operation = "ExecuteReader", Command = command });
        else if (error != null && SqlClient.IsEnabled(prefix + "Error"))
            SqlClient.Write(prefix + "Error", new { OperationId = id, Operation = "ExecuteReader", Command = command, Exception = new InvalidOperationException(error) });
    }

    static async Task Main()
    {
        static async Task Inner() => await Task.Delay(10);
        Console.WriteLine("READY");
        while (true)
        {
            await Task.WhenAll(LoadAsync(1), LoadAsync(2));
            try { await FailAsync(); } catch (InvalidOperationException) { }
            try { await CancelAsync(); } catch (OperationCanceledException) { }
            await Inner();

            // Entity Framework Core runs its command with SqlClient, then reports it with its duration.
            const string executed = "Microsoft.EntityFrameworkCore.Database.Command.CommandExecuted";
            var watch = Stopwatch.StartNew();
            Run("SELECT * FROM Orders WHERE Id = @id", 5);
            if (EntityFramework.IsEnabled(executed))
                EntityFramework.Write(executed, new { Command = new Command { CommandText = "SELECT * FROM Orders WHERE Id = @id", Connection = Shop }, Duration = watch.Elapsed });
            Run("UPDATE Orders SET Total = @total", 3);
            Run("DELETE FROM Missing", 1, "Invalid object name 'Missing'.");
            await Task.Delay(150);
        }
    }
}

sealed class Connection
{
    public string Database => "Shop";
    public string DataSource => @"(localdb)\\MSSQLLocalDB";
}

sealed class Command
{
    public string CommandText { get; set; } = "";
    public Connection Connection { get; set; } = new();
}
`;
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(path.join(folder, 'Lib', 'Lib.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>${framework}</TargetFramework><Nullable>enable</Nullable><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`);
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

    const window = await open('diagnosticTools', 'diagnosticTools', { processId: child.pid, tab: 'async' });
    assert.deepEqual([window.state.tab, window.state.pid], ['async', child.pid]);
    if (window.state.missing.length) {
      if (!await dns.lookup('api.nuget.org').then(() => true, () => false)) {
        console.log('windows: .NET Async and Database tools not verified: the .NET diagnostic tools are missing and nuget.org is unreachable.');
        return;
      }
      await click(window, 'install');
      await until(() => window.state.install.error || !window.state.install.running && !window.state.missing.length, 'the diagnostic tools were not installed', 600000);
      assert.equal(window.state.install.error, '');
      await window.idle();
    }
    assert.ok(window.text.includes('Click Collect to trace the asynchronous activities of the process'), window.text);

    // ===== .NET Async: 5 seconds of asynchronous activities =====
    await change(window, 'async-duration', '5');
    await click(window, 'collect-async');
    assert.equal(window.state.async.running, true);
    await until(() => window.text.includes('Collecting the asynchronous activities: ') && window.text.includes(' of 5 seconds...'), 'no collection progress');
    await until(() => !window.state.async.running, 'the asynchronous activities were not collected', 180000);
    await window.idle();
    check('.NET Async');
    const report = window.state.async.report;
    assert.ok(report, window.state.async.error);
    const operations = JSON.stringify(report.operations.slice(0, 10));
    const operation = name => report.operations.find(o => o.name === name) ?? {};
    const load = operation('LoadAsync');
    assert.ok(load.completed > 0 && load.faulted === 0 && load.average >= 25, operations);
    assert.ok(operation('FailAsync').faulted > 0 && !operation('FailAsync').completed, operations);
    assert.ok(operation('CancelAsync').canceled > 0 && !operation('CancelAsync').completed, operations);
    assert.ok(operation('Inner').completed > 0, operations);
    assert.ok(report.totals.completed > 0 && report.totals.faulted > 0 && report.totals.canceled > 0, JSON.stringify(report.totals));
    assert.match(window.text, /[\d,]+ asynchronous activities started over \d+(\.\d)? s: [\d,]+ completed, [\d,]+ canceled, [\d,]+ faulted, [\d,]+ still running\./);
    for (const text of ['LoadAsync', 'FailAsync', 'CancelAsync', 'Total (ms)', 'Average (ms)']) assert.ok(window.text.includes(text), text);
    // The filter applies to the names and the operations.
    await change(window, 'async-filter', 'fail');
    assert.ok(window.text.includes('FailAsync') && !window.text.includes('LoadAsync'), window.text);
    await change(window, 'async-filter', '');
    // Activities one by one, with their outcome.
    await change(window, 'async-view', 'activities');
    assert.ok(report.activities.some(a => a.name === 'FailAsync' && a.status === 'faulted' && a.duration !== null), JSON.stringify(report.activities.slice(0, 5)));
    for (const text of ['Start (ms)', 'Duration (ms)', 'Faulted', 'Canceled', 'Completed']) assert.ok(window.text.includes(text), `${text}\n${window.text.slice(0, 3000)}`);
    await change(window, 'async-view', 'operations');
    // Go to Source: nothing found without a language extension that knows the code, the method with one.
    await click(window, `operation-${report.operations.indexOf(report.operations.find(o => o.name === 'LoadAsync'))}`);
    await window.send({ click: 'go-to-async-source' });
    await window.idle();
    assert.match(window.errors.splice(0).join(' | '), /No source was found for LoadAsync in the workspace\./);
    const line = code.split('\n').findIndex(text => text.includes('static async Task<int> LoadAsync'));
    symbols = vscode.languages.registerWorkspaceSymbolProvider({
      provideWorkspaceSymbols: query => query === 'LoadAsync'
        ? [new vscode.SymbolInformation('LoadAsync(int)', vscode.SymbolKind.Method, 'Program', new vscode.Location(vscode.Uri.file(source), new vscode.Range(line, 28, line, 37)))] : []
    });
    await click(window, 'go-to-async-source');
    assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase(), source.toLowerCase());
    assert.equal(vscode.window.activeTextEditor.selection.start.line, line);
    window.panel.reveal();
    await window.idle();
    saveAs('async.nettrace');
    await click(window, 'save-async');
    assert.equal(path.basename(dialogs.pop().defaultUri.fsPath), 'Lib-async.nettrace');
    assert.equal(fs.readFileSync(path.join(folder, 'async.nettrace')).toString('latin1', 0, 8), 'Nettrace');
    // A collection cancelled keeps the previous results.
    await change(window, 'async-duration', '60');
    await click(window, 'collect-async');
    await until(() => window.text.includes('Collecting the asynchronous activities: ') && window.text.includes(' of 60 seconds...'), 'the second collection did not start');
    await click(window, 'cancel-async');
    await until(() => !window.state.async.running, 'the collection was not cancelled');
    await window.idle();
    assert.deepEqual([window.state.async.error, window.state.async.seconds, window.state.async.report], ['', 60, report]);

    // ===== Database: each command once (Entity Framework Core's, not the SqlClient command inside it) =====
    await click(window, 'tab-database');
    assert.equal(window.state.tab, 'database');
    assert.ok(window.text.includes('Click Collect to trace the database commands'), window.text);
    await change(window, 'database-duration', '5');
    await click(window, 'collect-database');
    await until(() => window.text.includes('Collecting the database commands: ') && window.text.includes(' of 5 seconds...'), 'no database collection progress');
    await until(() => !window.state.database.running, 'the database commands were not collected', 180000);
    await window.idle();
    check('Database');
    const database = window.state.database.report;
    assert.ok(database, window.state.database.error);
    const queries = JSON.stringify(database.queries);
    const query = text => database.queries.find(q => q.text === text) ?? {};
    const select = 'SELECT * FROM Orders WHERE Id = @id';
    const update = 'UPDATE Orders SET Total = @total';
    assert.ok(query(select).count > 0 && query(select).errors === 0 && query(select).average >= 4, queries);
    assert.ok(query(update).count > 0 && query(update).errors === 0, queries);
    assert.ok(query('DELETE FROM Missing').count > 0 && query('DELETE FROM Missing').errors === query('DELETE FROM Missing').count, queries);
    const commands = database.commands;
    assert.deepEqual([...new Set(commands.filter(c => c.text === select).map(c => c.source))], ['Entity Framework Core']);
    assert.deepEqual([...new Set(commands.filter(c => c.text === update).map(c => c.source))], ['Microsoft.Data.SqlClient']);
    assert.ok(commands.every(c => c.database === 'Shop' && c.server === '(localdb)\\MSSQLLocalDB'), JSON.stringify(commands.slice(0, 3)));
    assert.ok(commands.filter(c => c.text === 'DELETE FROM Missing').every(c => c.error === "Invalid object name 'Missing'."));
    assert.match(window.text, /[\d,]+ database commands over \d+(\.\d)? s: [\d,]+ ms in total, [\d,]+ failed\./);
    await change(window, 'database-view', 'commands');
    assert.ok(window.text.includes("Invalid object name 'Missing'.") && window.text.includes('Entity Framework Core') && window.text.includes('Shop'), window.text);
    await change(window, 'database-filter', 'update');
    assert.ok(window.text.includes(update) && !window.text.includes(select), window.text);
    await change(window, 'database-filter', '');
    // Open Query: the text of the command in a SQL editor.
    await change(window, 'database-view', 'queries');
    await click(window, `query-${database.queries.indexOf(database.queries.find(q => q.text === update))}`);
    await click(window, 'open-query');
    const editor = vscode.window.activeTextEditor;
    assert.deepEqual([editor?.document.languageId, editor?.document.isUntitled, editor?.document.getText()], ['sql', true, update]);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    window.panel.reveal();
    await window.idle();
    saveAs('database.nettrace');
    await click(window, 'save-database');
    assert.equal(path.basename(dialogs.pop().defaultUri.fsPath), 'Lib-database.nettrace');
    assert.ok(fs.statSync(path.join(folder, 'database.nettrace')).size > 0);
  } finally {
    vscode.window.showSaveDialog = showSaveDialog;
    symbols?.dispose();
    await stop();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  }
};
