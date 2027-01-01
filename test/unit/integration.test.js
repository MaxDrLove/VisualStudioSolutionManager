// IDE integration helpers (src/core/Git.ts, src/core/Processes.ts, src/core/BuildSystems.ts, src/core/Cli.ts,
// src/core/HotReload.ts, src/core/DiagnosticTools.ts, src/core/NetTrace.ts, src/core/EventReports.ts, src/core/CSharpSource.ts):
// Git blame and commit output parsing, process lists and code type detection for Attach to Process, devenv.exe arguments,
// the timeout and cancellation of command line tools, the dotnet watch messages followed by Hot Reload, the .NET processes,
// tools, traces and results of Diagnostic Tools, and the
// C# scanning behind the type rename of Rename File and Sync Namespaces, the Git status badges of projects and solutions,
// the query syntax and ranking of All-in-One Search (src/core/SearchQuery.ts) and dump files (src/core/Minidump.ts).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseBlame, blameLabels, parseNameStatus, repositoryPath, uncommitted, gitCategory, gitSummary } = require('../../out/core/Git');
const { parseSearchQuery, symbolCategory, matchRank, rankMatches } = require('../../out/core/SearchQuery');
const { parseCsvLine, parseTasklist, parseTasklistModules, parsePs, codeTypeOf, attachConfiguration } = require('../../out/core/Processes');
const { devenvArguments, opensSlnx } = require('../../out/core/BuildSystems');
const { run, check } = require('../../out/core/Cli');
const { watchArguments, parseWatchLine, WatchTracker } = require('../../out/core/HotReload');
const diagnostics = require('../../out/core/DiagnosticTools');
const { readNetTrace } = require('../../out/core/NetTrace');
const events = require('../../out/core/EventReports');
const csharp = require('../../out/core/CSharpSource');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
let hasGit = true;
try { execFileSync('git', ['--version']); } catch { hasGit = false; }

// Real git output: two commits (the second renames the file and adds a line) and an uncommitted line.
test('blame of a renamed file with an uncommitted line, and the files of each commit', { skip: !hasGit && 'git is not installed' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-git-'));
  try {
    git(root, 'init', '-q');
    git(root, 'config', 'user.name', 'Ada Lovelace');
    git(root, 'config', 'user.email', 'ada@example.com');
    git(root, 'config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'First commit');
    fs.appendFileSync(path.join(root, 'a.txt'), 'three\n');
    git(root, 'mv', 'a.txt', 'b.txt');
    git(root, 'commit', '-qam', 'Rename and extend');
    fs.appendFileSync(path.join(root, 'b.txt'), 'four\n');
    const [second, first] = git(root, 'log', '--format=%H').trim().split('\n');

    const lines = parseBlame(git(root, 'blame', '--line-porcelain', '--', 'b.txt'));
    assert.deepEqual(lines.map(l => [l.line, l.hash, l.author, l.summary]), [
      [1, first, 'Ada Lovelace', 'First commit'], [2, first, 'Ada Lovelace', 'First commit'],
      [3, second, 'Ada Lovelace', 'Rename and extend'], [4, uncommitted, 'Not Committed Yet', 'Version of b.txt from b.txt']]);
    const date = entry => new Date(entry.time * 1000).toISOString().slice(0, 10);
    assert.deepEqual(blameLabels(lines), [`${first.slice(0, 7)} ${date(lines[0])} Ada Lovelace`, '', `${second.slice(0, 7)} ${date(lines[2])} Ada Lovelace`,
      'Not committed yet']);

    assert.deepEqual(parseNameStatus(git(root, 'diff', '--name-status', '-M', `${second}^`, second, '--', '.')),
      [{ status: 'R', path: 'b.txt', original: 'a.txt' }]);
    assert.deepEqual(parseNameStatus(git(root, 'show', '--name-status', '--format=', first, '--', '.')), [{ status: 'A', path: 'a.txt' }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('blame labels are truncated to the margin width and paths are repository-relative', () => {
  const line = { line: 1, hash: 'a'.repeat(40), author: 'Someone With A Very Long Name', time: 0, summary: '' };
  assert.equal(blameLabels([line], 20)[0], 'aaaaaaa 1970-01-01 …');
  // Lines from the same commit that are not consecutive are labeled again.
  const other = { ...line, hash: 'b'.repeat(40) };
  assert.deepEqual(blameLabels([{ ...line, line: 3 }, { ...other, line: 2 }, line], 7).map(l => l.length > 0), [true, true, true]);
  assert.equal(repositoryPath(path.resolve('/repo'), path.resolve('/repo/src/Lib/Lib.csproj')), 'src/Lib/Lib.csproj');
  assert.equal(repositoryPath(path.resolve('/repo'), path.resolve('/repo')), '.');
});

// tasklist output is localized (session names, memory units): only the name and PID columns are read.
test('Windows process list and modules (tasklist CSV)', () => {
  assert.deepEqual(parseCsvLine('"a","b,c","d ""e"""'), ['a', 'b,c', 'd "e"']);
  assert.deepEqual(parseTasklist('"System Idle Process","0","Services","0","8 Ko"\r\n"dotnet.exe","11704","Console","1","11,592 Ko"\r\n\r\nINFO: x'),
    [{ name: 'System Idle Process', pid: 0 }, { name: 'dotnet.exe', pid: 11704 }]);
  assert.deepEqual(parseTasklistModules('"PING.EXE","37100","ntdll.dll,KERNEL32.DLL,msvcrt.dll"\r\n'), ['ntdll.dll', 'KERNEL32.DLL', 'msvcrt.dll']);
  assert.deepEqual(parseTasklistModules('INFO: No tasks are running which match the specified criteria.\r\n'), []);
});

test('Unix process list and code type detection', () => {
  assert.deepEqual(parsePs('    1 /sbin/init splash\n  420 [kthreadd]\n 9001 /usr/share/dotnet/dotnet /app/Api.dll --urls http://*:5000\n'), [
    { pid: 1, name: 'init', command: '/sbin/init splash' }, { pid: 420, name: '[kthreadd]', command: '[kthreadd]' },
    { pid: 9001, name: 'dotnet', command: '/usr/share/dotnet/dotnet /app/Api.dll --urls http://*:5000' }]);
  assert.equal(codeTypeOf(['ntdll.dll', 'KERNEL32.DLL', 'coreclr.dll']), 'coreclr');
  assert.equal(codeTypeOf(['/usr/share/dotnet/shared/Microsoft.NETCore.App/8.0.0/libcoreclr.so']), 'coreclr');
  assert.equal(codeTypeOf(['/usr/local/share/dotnet/shared/Microsoft.NETCore.App/8.0.0/libcoreclr.dylib']), 'coreclr');
  assert.equal(codeTypeOf(['C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\clr.dll']), 'clr');
  assert.equal(codeTypeOf(['ntdll.dll', 'KERNEL32.DLL', 'ucrtbase.dll']), 'native');
});

test('attach configurations by code type and platform', () => {
  const entry = { pid: 42, name: 'app' };
  assert.deepEqual(attachConfiguration(entry, 'coreclr', 'win32'), { type: 'coreclr', request: 'attach', name: 'MS: Attach to app (42)', processId: 42 });
  assert.equal(attachConfiguration(entry, 'clr', 'win32').type, 'clr');
  assert.deepEqual(attachConfiguration(entry, 'native', 'win32'), { type: 'cppvsdbg', request: 'attach', name: 'MS: Attach to app (42)', processId: 42 });
  assert.deepEqual(attachConfiguration(entry, 'native', 'linux', '/opt/app/app'),
    { type: 'cppdbg', request: 'attach', name: 'MS: Attach to app (42)', processId: '42', program: '/opt/app/app', MIMode: 'gdb' });
  assert.equal(attachConfiguration(entry, 'native', 'darwin').MIMode, 'lldb');
});

test('devenv.exe arguments and .slnx support by Visual Studio version', () => {
  assert.deepEqual(devenvArguments('C:\\s\\App.sln'), ['C:\\s\\App.sln']);
  assert.deepEqual(devenvArguments('C:\\s\\App.slnf'), ['C:\\s\\App.slnf']);
  assert.deepEqual(devenvArguments('C:\\s\\Lib\\Lib.vcxproj'), ['C:\\s\\Lib\\Lib.vcxproj']);
  assert.deepEqual(devenvArguments('C:\\s\\Lib\\Class1.cs'), ['/Edit', 'C:\\s\\Lib\\Class1.cs']);
  assert.deepEqual(devenvArguments(['C:\\s\\a.cs', 'C:\\s\\b.cs']), ['/Edit', 'C:\\s\\a.cs', 'C:\\s\\b.cs']);
  assert.ok(opensSlnx('18.0.11205.157') && opensSlnx('17.13.0') && opensSlnx('17.14.38010.16'));
  assert.ok(!opensSlnx('17.12.4') && !opensSlnx('16.11.37930.10'));
});

// A tool stopped at its timeout (a first vcpkg search downloads the registry) is reported as such, after what it printed;
// a cancelled tool stops at once, without the timeout message.
test('command line tools: timeout and cancellation', async () => {
  const slow = ['-e', 'console.log("Fetching registry information..."); setTimeout(() => {}, 30000)'];
  await assert.rejects(check(process.execPath, slow, os.tmpdir(), 2000),
    error => /: Fetching registry information\.\.\.\nThe command did not finish within 2 seconds and was stopped\.$/.test(error.message));
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  const started = Date.now();
  const cancelled = await run(process.execPath, slow, os.tmpdir(), 30000, undefined, stop.signal);
  assert.ok(Date.now() - started < 15000, 'the cancelled tool kept running');
  assert.notEqual(cancelled.code, 0);
  assert.doesNotMatch(cancelled.stderr, /did not finish/);
});

// dotnet watch 8 has no --configuration option: the configuration goes through --property like the platform, which is
// left out for Any CPU (the default platform of .NET projects).
test('Hot Reload: dotnet watch arguments', () => {
  assert.deepEqual(watchArguments({ project: 'App.csproj', configuration: 'Release', platform: 'x64', framework: 'net8.0', launchProfile: 'https' }), [
    'watch', '--non-interactive', '--project', 'App.csproj', '--framework', 'net8.0', '--launch-profile', 'https',
    '--property:Configuration=Release', '--property:Platform=x64']);
  for (const platform of ['AnyCPU', 'Any CPU'])
    assert.deepEqual(watchArguments({ project: 'App.csproj', configuration: 'Debug', platform }), ['watch', '--non-interactive', '--project', 'App.csproj', '--property:Configuration=Debug']);
});

// Messages printed by dotnet watch 8, 9, 10 and 11 (with and without emojis), and lines of the build and of the app.
test('Hot Reload: dotnet watch messages', () => {
  const directory = path.resolve('app');
  for (const [line, state] of [
    ['dotnet watch 🔥 Hot reload enabled. For a list of supported edits, see https://aka.ms/dotnet/hot-reload.', undefined],
    ['dotnet watch ⌚ Loading projects ...', undefined],
    ['dotnet watch 🔧 Building...', 'building'],
    ['dotnet watch Building C:\\app\\App.csproj ...', 'building'],
    ['dotnet watch 🚀 Started', 'running'],
    ['dotnet watch Build succeeded: C:\\app\\App.csproj', 'running'],
    ['dotnet watch ⌚ Waiting for changes', 'running'],
    ['dotnet watch : Waiting for changes', 'running'],
    ['dotnet watch ⌚ No hot reload changes to apply.', 'running'],
    ['dotnet watch ⌚ No C# changes to apply.', 'running'],
    ['dotnet watch 🔥 Hot reload of changes succeeded.', 'applied'],
    ['dotnet watch 🔥 Hot reload succeeded.', 'applied'],
    ['dotnet watch 🔥 C# and Razor changes applied in 847ms.', 'applied'],
    ['dotnet watch 🔥 Restart is needed to apply the changes.', 'restarting'],
    ['dotnet watch 🔥 [App (net10.0)] Restarting application ...', 'restarting'],
    ['dotnet watch 🔥 Unable to apply changes due to compilation errors.', 'errors'],
    ['dotnet watch ⌚ Fix the error to continue or press Ctrl+C to exit.', 'errors'],
    ['dotnet watch ⏳ Waiting for a file to change before restarting dotnet...', 'waiting'],
    ['dotnet watch ⌚ [App (net8.0)] Exited', 'waiting']
  ]) assert.equal(parseWatchLine(line, directory)?.state, state, line);
  for (const line of ['  App -> C:\\app\\bin\\Debug\\net8.0\\App.dll', 'before', 'C:\\app\\Program.cs(3,9): error CS1525: ; [C:\\app\\App.csproj]'])
    assert.equal(parseWatchLine(line, directory), undefined, line);

  // dotnet watch 8 ends the path of a changed file with a period.
  const file = path.join('.', 'Program.cs');
  assert.deepEqual(parseWatchLine(`dotnet watch ⌚ File changed: ${file}.`, directory),
    { text: `File changed: ${file}.`, state: 'applying', file: path.join(directory, 'Program.cs') });
  assert.equal(parseWatchLine(`dotnet watch ⌚ File updated: ${file}`, directory).file, path.join(directory, 'Program.cs'));
  assert.equal(parseWatchLine('dotnet watch ❌ Exited with error code -532462766', directory).exitCode, -532462766);
  const error = parseWatchLine("dotnet watch ❌ C:\\app\\Program.cs(2,61): error CS1525: Terme d'expression ';' non valide", directory);
  assert.deepEqual([error.text, error.diagnostic], ["C:\\app\\Program.cs(2,61): error CS1525: Terme d'expression ';' non valide", 'error']);
  const optimized = parseWatchLine("dotnet watch ⚠ [App (net8.0)] Project does not support Hot Reload: 'Optimize' property is 'True'. Application will be restarted when updated.", directory);
  assert.deepEqual([optimized.state, optimized.unsupported], [undefined, true]);
});

// Sessions recorded with each SDK: the states reported, in order.
test('Hot Reload: session states of dotnet watch 8, 10 and 11', () => {
  const states = lines => {
    const seen = [];
    const tracker = new WatchTracker(path.resolve('app'), state => seen.push(state));
    for (const line of lines) tracker.push(line);
    tracker.exit();
    tracker.push('dotnet watch 🚀 Started');
    return seen;
  };
  const built = '  App -> C:\\app\\bin\\Debug\\net8.0\\App.dll';
  // dotnet watch 11: a change applied twice, then a change that needs a restart (the exit of the old app is part of it).
  assert.deepEqual(states([
    'dotnet watch 🔥 Hot reload enabled. For a list of supported edits, see https://aka.ms/dotnet/hot-reload.', built,
    'dotnet watch ⌚ Loading projects ...', 'before', 'dotnet watch ⌚ Waiting for changes',
    'dotnet watch ⌚ File updated: Program.cs', 'dotnet watch 🔥 C# and Razor changes applied in 847ms.',
    'dotnet watch ⌚ File updated: Program.cs', 'dotnet watch 🔥 C# and Razor changes applied in 20ms.',
    'dotnet watch ⌚ File updated: Program.cs', 'dotnet watch 🔥 Restart is needed to apply the changes.', 'dotnet watch ⌚ [App (net8.0)] Exited',
    built, 'dotnet watch ⌚ Loading projects ...', 'dotnet watch ⌚ Waiting for changes'
  ]), ['running', 'applying', 'applied', 'applying', 'applied', 'applying', 'restarting', 'running', 'exited']);
  // dotnet watch 10: the first build fails, the fix is built and started without a "File updated" message.
  assert.deepEqual(states([
    "C:\\app\\Program.cs(3,9): error CS1525: Terme d'expression ';' non valide [C:\\app\\App.csproj]",
    'dotnet watch ⌚ Loading projects ...', 'dotnet watch ⌚ Fix the error to continue or press Ctrl+C to exit.',
    built, 'dotnet watch ⌚ Waiting for changes'
  ]), ['errors', 'running', 'exited']);
  // dotnet watch 8: a change that does not compile (no message but the error), then a change applied that makes the app
  // crash; the next change builds and starts it again.
  assert.deepEqual(states([
    'dotnet watch 🔧 Building...', built, 'dotnet watch 🚀 Started',
    'dotnet watch ⌚ File changed: .\\Program.cs.', "dotnet watch ⌚ C:\\app\\Program.cs(2,61): error CS1525: Terme d'expression ';' non valide",
    'dotnet watch ⌚ File changed: .\\Program.cs.', 'dotnet watch 🔥 Hot reload of changes succeeded.',
    'Unhandled exception. System.MissingMethodException: Attempt to call a deleted method implementation.',
    'dotnet watch ⏳ Waiting for a file to change before restarting dotnet...', 'dotnet watch ❌ Exited with error code -532462766',
    'dotnet watch 🔧 Building...', built, 'dotnet watch 🚀 Started'
  ]), ['running', 'applying', 'errors', 'applying', 'applied', 'waiting', 'building', 'running', 'exited']);
});

// dotnet watch 9 announces nothing once the app runs: a successful build counts as running after a delay, unless a
// message follows (here a referenced library builds, then the app fails to build).
test('Hot Reload: a successful build counts as running when dotnet watch says nothing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen = [];
  const tracker = new WatchTracker(path.resolve('app'), state => seen.push(state), 10000);
  tracker.push('dotnet watch 🔥 Hot reload enabled. For a list of supported edits, see https://aka.ms/dotnet/hot-reload.');
  tracker.push('  App -> C:\\app\\bin\\Debug\\net9.0\\App.dll');
  t.mock.timers.tick(9999);
  assert.deepEqual(seen, []);
  t.mock.timers.tick(1);
  assert.deepEqual(seen, ['running']);
  tracker.push('dotnet watch 🔄 Restart requested.');
  tracker.push('  Lib -> C:\\app\\Lib\\bin\\Debug\\net9.0\\Lib.dll');
  tracker.push('dotnet watch ⌚ Fix the error to continue or press Ctrl+C to exit.');
  t.mock.timers.tick(20000);
  assert.deepEqual(seen, ['running', 'restarting', 'errors']);
});

// ===== Diagnostic Tools =====

test('Diagnostic Tools: diagnostic ports, and the name of a process from its command line', () => {
  assert.deepEqual(diagnostics.parseDiagnosticPort('dotnet-diagnostic-1234', 'win32'), { pid: 1234, key: 0 });
  assert.deepEqual(diagnostics.parseDiagnosticPort('dotnet-diagnostic-1234-5678-socket', 'linux'), { pid: 1234, key: 5678 });
  assert.equal(diagnostics.parseDiagnosticPort('dotnet-diagnostic-1234', 'linux'), undefined);
  assert.equal(diagnostics.parseDiagnosticPort('mojo.1234.5678', 'win32'), undefined);
  // Sockets of the temporary folder: the newest one of each process, none for the processes that have exited.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-diag-ports-'));
  try {
    for (const name of [`dotnet-diagnostic-${process.pid}-100-socket`, `dotnet-diagnostic-${process.pid}-250-socket`, 'dotnet-diagnostic-2147483000-300-socket', 'clr-debug-pipe-1-in'])
      fs.writeFileSync(path.join(folder, name), '');
    assert.deepEqual(diagnostics.diagnosticPorts('linux', folder), [{ pid: process.pid, port: path.join(folder, `dotnet-diagnostic-${process.pid}-250-socket`) }]);
    assert.deepEqual(diagnostics.diagnosticPorts('linux', path.join(folder, 'missing')), []);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  // Before .NET 6 the entry assembly is unknown: the program, or the application that dotnet runs.
  assert.equal(diagnostics.processName({ entryAssembly: 'App', commandLine: 'C:\\app\\Other.exe' }), 'App');
  assert.equal(diagnostics.processName({ entryAssembly: '', commandLine: 'C:\\app\\Tool.exe --verbose' }), 'Tool');
  assert.equal(diagnostics.processName({ entryAssembly: '', commandLine: '/usr/bin/dotnet /srv/app/Worker.dll' }), 'Worker');
  assert.equal(diagnostics.processName({
    entryAssembly: '', commandLine: '"C:\\Program Files\\dotnet\\dotnet.exe" exec --runtimeconfig "C:\\my app\\Api.runtimeconfig.json" "C:\\my app\\Api.dll" --urls http://localhost:5000'
  }), 'Api');
  assert.equal(diagnostics.processName({ entryAssembly: '', commandLine: '' }), '');
});

// Diagnostic server stand-in on a named pipe or a Unix socket: records the command set and id of each request and
// answers it with answer(request), or never.
async function diagnosticServer(t, answer) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-diag-ipc-'));
  const port = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(folder)}` : path.join(folder, 's');
  const requests = [];
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', request => {
      requests.push([request[16], request[17]]);
      const response = answer(request);
      if (response) socket.end(response);
    });
  });
  await new Promise(resolve => server.listen(port, resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return { port, requests };
}

test('Diagnostic Tools: process description over the diagnostics IPC protocol (ProcessInfo2, ProcessInfo before .NET 6)', async t => {
  const text = value => {
    const units = Buffer.from(`${value}\0`, 'utf16le');
    const length = Buffer.alloc(4);
    length.writeUInt32LE(units.length / 2);
    return Buffer.concat([length, units]);
  };
  const ok = (pid, ...strings) => {
    const head = Buffer.alloc(24);
    head.writeBigUInt64LE(BigInt(pid));
    return diagnostics.ipcRequest(0xff, 0x00, Buffer.concat([head, ...strings.map(text)]));
  };
  const refused = hresult => {
    const code = Buffer.alloc(4);
    code.writeUInt32LE(hresult);
    return diagnostics.ipcRequest(0xff, 0xff, code);
  };
  // Header: magic, total size, command set Process (4), ProcessInfo2 (4), reserved.
  assert.deepEqual([...diagnostics.ipcRequest(4, 4)], [...Buffer.from('DOTNET_IPC_V1\0'), 20, 0, 4, 4, 0, 0]);

  const commandLine = '"C:\\Program Files\\dotnet\\dotnet.exe" C:\\app\\App.dll';
  const v2 = await diagnosticServer(t, () => ok(4321, commandLine, 'Windows', 'x64', 'App', '8.0.11'));
  assert.deepEqual(await diagnostics.processInfo(v2.port), { pid: 4321, commandLine, os: 'Windows', arch: 'x64', entryAssembly: 'App', runtimeVersion: '8.0.11' });
  assert.deepEqual(v2.requests, [[4, 4]]);
  // .NET 5 refuses ProcessInfo2 (0x80131385: unknown command) and answers ProcessInfo.
  const net5 = await diagnosticServer(t, request => request[17] === 4 ? refused(0x80131385) : ok(77, '/usr/bin/dotnet /srv/api/Api.dll', 'Linux', 'arm64'));
  const info = await diagnostics.processInfo(net5.port);
  assert.deepEqual(info, { pid: 77, commandLine: '/usr/bin/dotnet /srv/api/Api.dll', os: 'Linux', arch: 'arm64', entryAssembly: '', runtimeVersion: '' });
  assert.deepEqual(net5.requests, [[4, 4], [4, 0]]);
  assert.equal(diagnostics.processName(info), 'Api');

  const refusing = await diagnosticServer(t, () => refused(0x80131385));
  await assert.rejects(diagnostics.processInfo(refusing.port), error => error instanceof diagnostics.IpcError && error.code === 0x80131385 && /0x80131385/.test(error.message));
  const silent = await diagnosticServer(t, () => undefined);
  await assert.rejects(diagnostics.processInfo(silent.port, 200), /did not answer/);
  const other = await diagnosticServer(t, () => Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n'));
  await assert.rejects(diagnostics.processInfo(other.port), /Invalid diagnostics response/);
});

test('Diagnostic Tools: tools of the private folder, the global tools or PATH, their environment and arguments', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-diag-tools-'));
  try {
    const exe = name => process.platform === 'win32' ? `${name}.exe` : name;
    const privateFolder = path.join(root, 'private');
    const home = path.join(root, 'home');
    const globalTools = path.join(home, '.dotnet', 'tools');
    const bin = path.join(root, 'bin');
    for (const folder of [privateFolder, globalTools, bin]) fs.mkdirSync(folder, { recursive: true });
    const env = { PATH: bin, DOTNET_CLI_HOME: home };
    assert.equal(diagnostics.findTool('dotnet-trace', privateFolder, env), undefined);
    for (const [folder, found] of [[bin, bin], [globalTools, globalTools], [privateFolder, privateFolder]]) {
      fs.writeFileSync(path.join(folder, exe('dotnet-trace')), '');
      assert.equal(diagnostics.findTool('dotnet-trace', privateFolder, env), path.join(found, exe('dotnet-trace')));
    }
    assert.equal(diagnostics.findTool('dotnet-gcdump', privateFolder, env), undefined);
    assert.equal(diagnostics.toolExecutable('C:\\tools', 'dotnet-trace', 'win32'), 'C:\\tools\\dotnet-trace.exe');
    assert.equal(diagnostics.toolExecutable('/home/me/.dotnet/tools', 'dotnet-trace', 'linux'), '/home/me/.dotnet/tools/dotnet-trace');
    // The tools' apphosts find the runtime through DOTNET_ROOT: the folder of the dotnet on PATH (a link resolved).
    fs.writeFileSync(path.join(bin, exe('dotnet')), '');
    const toolEnv = diagnostics.toolEnvironment(env);
    assert.deepEqual([toolEnv.DOTNET_ROOT, toolEnv.PATH, toolEnv.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT], [fs.realpathSync(bin), bin, '1']);
    assert.equal(diagnostics.toolEnvironment({ ...env, DOTNET_ROOT: '/opt/dotnet' }).DOTNET_ROOT, '/opt/dotnet');
    assert.equal(diagnostics.toolEnvironment({ PATH: privateFolder }).DOTNET_ROOT, undefined);
    if (process.platform !== 'win32') {
      const sdk = path.join(root, 'share', 'dotnet');
      fs.mkdirSync(sdk, { recursive: true });
      fs.writeFileSync(path.join(sdk, 'dotnet'), '');
      const links = path.join(root, 'links');
      fs.mkdirSync(links);
      fs.symlinkSync(path.join(sdk, 'dotnet'), path.join(links, 'dotnet'));
      assert.equal(diagnostics.toolEnvironment({ PATH: links }).DOTNET_ROOT, fs.realpathSync(sdk));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.deepEqual(['5', '3725', '90061', '0'].map(seconds => diagnostics.durationArgument(Number(seconds))), ['00:00:00:05', '00:01:02:05', '01:01:01:01', '00:00:00:01']);
  assert.deepEqual(diagnostics.countersArguments(42, 'c.json', ' System.Runtime , Microsoft.AspNetCore.Hosting,', 2), [
    'collect', '-p', '42', '--format', 'json', '-o', 'c.json', '--refresh-interval', '1', '--duration', '00:00:00:02', '--counters', 'System.Runtime,Microsoft.AspNetCore.Hosting'
  ]);
  assert.deepEqual(diagnostics.countersArguments(42, 'c.json', ' ', 2).slice(-2), ['--duration', '00:00:00:02']);
  assert.deepEqual(diagnostics.traceArguments(42, 'cpu.nettrace', 10), ['collect', '-p', '42', '--duration', '00:00:00:10', '--format', 'speedscope', '-o', 'cpu.nettrace']);
  assert.equal(diagnostics.speedscopeFile(path.join('t', 'cpu-1.nettrace')), path.join('t', 'cpu-1.speedscope.json'));
  assert.deepEqual(diagnostics.installArguments('dotnet-gcdump', 'tools'), ['tool', 'install', 'dotnet-gcdump', '--tool-path', 'tools']);
});

test('Diagnostic Tools: counters of .NET 8 (EventCounters) and of .NET 9+ (System.Runtime meter)', () => {
  const file = events => JSON.stringify({ TargetProcess: 'App', StartTime: '05/14/2025 10:00:00', Events: events });
  const event = (name, value, tags = '', counterType = 'Metric', provider = 'System.Runtime') => ({ timestamp: '2025-05-14 10:00:01Z', provider, name, tags, counterType, value });
  // EventCounters: the last value of each counter.
  const net8 = diagnostics.parseCounters(file([
    event('CPU Usage (%)', 10), event('CPU Usage (%)', 12.5), event('Working Set (MB)', 81.25), event('GC Heap Size (MB)', 20.5),
    event('Allocation Rate (B / 1 sec)', 2500000, '', 'Rate'), event('Gen 0 GC Count (Count / 1 sec)', 3, '', 'Rate'),
    event('Exception Count (Count / 1 sec)', 1, '', 'Rate'), event('ThreadPool Thread Count', 4),
    event('Request Rate (Count / 1 sec)', 7, '', 'Rate', 'Microsoft.AspNetCore.Hosting'), { provider: 'System.Runtime', name: 'No value' }
  ]));
  assert.equal(net8.length, 8);
  assert.deepEqual(net8[0], { provider: 'System.Runtime', name: 'CPU Usage (%)', tags: '', type: 'Metric', value: 12.5 });
  assert.deepEqual(diagnostics.counterSummary(net8), { cpu: 12.5, workingSet: 81.25, gcHeap: 20.5, allocationRate: 2.5, gcCount: 3, exceptions: 1, threadPoolThreads: 4 });
  // Meters: CPU seconds per second of all modes divided by the processors, bytes in MB, the collections and heap sizes of
  // all generations, and no exception yet: none.
  const net9 = diagnostics.parseCounters(file([
    event('dotnet.process.cpu.time (s / 1 sec)', 0.5, 'cpu.mode=user', 'Rate'), event('dotnet.process.cpu.time (s / 1 sec)', 0.25, 'cpu.mode=system', 'Rate'),
    event('dotnet.process.cpu.count ({cpu})', 8), event('dotnet.process.memory.working_set (By)', 95000000),
    event('dotnet.gc.last_collection.heap.size (By)', 1000000, 'gc.heap.generation=gen0'), event('dotnet.gc.last_collection.heap.size (By)', 3000000, 'gc.heap.generation=gen2'),
    event('dotnet.gc.heap.total_allocated (By / 1 sec)', 4000000, '', 'Rate'),
    event('dotnet.gc.collections ({collection} / 1 sec)', 2, 'gc.heap.generation=gen0', 'Rate'), event('dotnet.gc.collections ({collection} / 1 sec)', 1, 'gc.heap.generation=gen1', 'Rate'),
    event('dotnet.thread_pool.thread.count ({thread})', 6)
  ]));
  assert.deepEqual(diagnostics.counterSummary(net9), { cpu: 9.375, workingSet: 95, gcHeap: 4, allocationRate: 4, gcCount: 3, exceptions: 0, threadPoolThreads: 6 });
  assert.deepEqual(diagnostics.parseCounters('{"Events": ['), []);
  assert.deepEqual(diagnostics.counterSummary([]), {});
});

test('Diagnostic Tools: CPU usage by method of a speedscope trace, external code and the source of the methods', () => {
  const frames = ['Thread (1234)', 'App!App.Program.Main(class System.String[])', 'App!App.Program.Fib(int32)', 'CPU_TIME', 'UNMANAGED_CODE_TIME',
    'System.Private.CoreLib!System.Threading.Thread.Sleep(int32)'].map(name => ({ name }));
  const event = (type, frame, at) => ({ type, frame, at });
  // One thread: 30 ms in Fib called recursively, 20 ms in the outer Fib, 40 ms asleep and 10 ms without a sample; another
  // thread without samples.
  const evented = {
    shared: { frames }, profiles: [
      {
        type: 'evented', name: 'Thread (1234)', startValue: 0, endValue: 100, events: [
          event('O', 0, 0), event('O', 1, 0), event('O', 2, 0), event('O', 2, 0), event('O', 3, 0), event('C', 3, 30), event('C', 2, 30),
          event('O', 3, 30), event('C', 3, 50), event('C', 2, 50), event('O', 5, 50), event('O', 4, 50), event('C', 4, 90), event('C', 5, 90),
          event('C', 1, 90), event('C', 0, 100)
        ]
      },
      { type: 'evented', name: 'Thread (5678)', startValue: 10, endValue: 120, events: [event('O', 0, 10), event('C', 0, 120)] }
    ]
  };
  assert.deepEqual(diagnostics.cpuReport(evented), {
    cpuTime: 50, unmanagedTime: 40, threads: 1, duration: 120, functions: [
      { module: 'App', name: 'App.Program.Fib(int32)', self: 50, total: 50 },
      { module: 'App', name: 'App.Program.Main(class System.String[])', self: 0, total: 50 }
    ]
  });
  // Sampled profiles of other exporters, with or without the CPU_TIME marker.
  const sampled = { shared: { frames }, profiles: [{ type: 'sampled', startValue: 0, endValue: 20, samples: [[1, 2], [1, 2, 3], [1, 5, 4], [0]], weights: [5, 5, 7, 3] }] };
  assert.deepEqual(diagnostics.cpuReport(sampled), {
    cpuTime: 10, unmanagedTime: 7, threads: 1, duration: 20, functions: [
      { module: 'App', name: 'App.Program.Fib(int32)', self: 10, total: 10 },
      { module: 'App', name: 'App.Program.Main(class System.String[])', self: 0, total: 10 }
    ]
  });
  assert.deepEqual(diagnostics.cpuReport({ shared: { frames: [] }, profiles: [] }), { cpuTime: 0, unmanagedTime: 0, threads: 0, duration: 0, functions: [] });

  for (const module of ['System.Private.CoreLib', 'System.Linq', 'Microsoft.Extensions.Hosting', 'mscorlib', 'coreclr', 'libclrjit'])
    assert.equal(diagnostics.externalModule(module), true, module);
  for (const module of ['App', 'Contoso.System', 'Systematic', 'MicrosoftTeamsHelper'])
    assert.equal(diagnostics.externalModule(module), false, module);

  const symbol = name => diagnostics.sourceSymbol(name);
  assert.deepEqual(symbol('App.Program.BurnCpu(int32)'), { methods: ['BurnCpu'], type: 'Program' });
  assert.deepEqual(symbol('App.Widget..ctor()'), { methods: ['Widget'], type: 'Widget' });
  assert.deepEqual(symbol('App.Widget..cctor()'), { methods: ['Widget'], type: 'Widget' });
  assert.deepEqual(symbol('System.Collections.Generic.List`1[System.__Canon].Add(!0)'), { methods: ['Add'], type: 'List' });
  assert.deepEqual(symbol('App.Cache`2[System.__Canon,System.Int32].get_Count()'), { methods: ['get_Count', 'Count'], type: 'Cache' });
  // Lambdas, local functions, async methods and iterators: the local function, then the method they are declared in.
  assert.deepEqual(symbol('App.Program+<>c.<Main>b__0_0(class System.Object)'), { methods: ['Main'], type: 'Program' });
  assert.deepEqual(symbol('App.Widget+<>c__DisplayClass2_0.<.ctor>b__0()'), { methods: ['Widget'], type: 'Widget' });
  assert.deepEqual(symbol('App.Program.<Run>g__Square|1_0(int32)'), { methods: ['Square', 'Run'], type: 'Program' });
  assert.deepEqual(symbol('App.Worker+<RunAsync>d__1.MoveNext()'), { methods: ['RunAsync'], type: 'Worker' });
  // Top-level statements (names of a real trace): their local functions, and the class Program for the statements
  // themselves and their lambdas (no Main is declared).
  assert.deepEqual(symbol('Program.<<Main>$>g__BurnCpu|0_0(int32)'), { methods: ['BurnCpu'], type: 'Program' });
  assert.deepEqual(symbol('Program+<>c__DisplayClass0_0+<<<Main>$>g__WorkAsync|1>d.MoveNext()'), { methods: ['WorkAsync'], type: 'Program' });
  assert.deepEqual(symbol('Program+<>c.<<Main>$>b__0_2(int32)'), { methods: ['Program'], type: 'Program' });
  assert.deepEqual(symbol('Program.<Main>$(class System.String[])'), { methods: ['Program'], type: 'Program' });
  assert.deepEqual(symbol('<Program>$.<Main>$(class System.String[])'), { methods: [], type: '' });
});

// .gcdump file as dotnet-gcdump writes it (FastSerialization stream of a MemoryGraph): the graph's type, then its total
// size, root, types (name, size of the first object, module), the blob offset of each node and the blob, whose node at
// offset 0 is the undefined one and where each node is its compressed "type << 1 | size follows", size and child deltas.
function gcdump(types, nodes, totalSize) {
  const int32 = value => {
    const buffer = Buffer.alloc(4);
    buffer.writeInt32LE(value);
    return buffer;
  };
  // FastSerialization strings: UTF-16 code unit count (-1: null), then each unit in 1 to 3 UTF-8 bytes.
  const text = value => {
    if (value === null) return int32(-1);
    const bytes = [];
    for (let i = 0; i < value.length; i++) {
      const unit = value.charCodeAt(i);
      if (unit < 0x80) bytes.push(unit);
      else if (unit < 0x800) bytes.push(0xc0 | unit >> 6, 0x80 | unit & 0x3f);
      else bytes.push(0xe0 | unit >> 12, 0x80 | unit >> 6 & 0x3f, 0x80 | unit & 0x3f);
    }
    return Buffer.concat([int32(value.length), Buffer.from(bytes)]);
  };
  // Graph.WriteCompressedInt: the fewest 7-bit groups that keep the sign, the most significant first.
  const compressed = value => {
    const fits = [25, 18, 11, 4].findIndex(bits => value << bits >> bits === value);
    const bytes = [];
    for (let i = fits < 0 ? 4 : fits; i > 0; i--) bytes.push(value >> 7 * i & 0xff | 0x80);
    return [...bytes, value & 0x7f];
  };
  const blob = [...compressed(0), ...compressed(0)];
  const labels = nodes.map((node, index) => {
    if (!node) return 0;
    const label = blob.length;
    const explicit = node.size !== undefined && node.size !== types[node.type].size;
    blob.push(...compressed(node.type << 1 | (explicit ? 1 : 0)), ...explicit ? compressed(node.size) : []);
    const children = node.children ?? [];
    blob.push(...compressed(children.length), ...children.flatMap(child => compressed(child - index)));
    return label;
  });
  const total = Buffer.alloc(8);
  total.writeBigInt64LE(BigInt(totalSize));
  return Buffer.concat([
    text('!FastSerialization.1'), Buffer.from([4, 4, 1]), int32(10), int32(0), text('Graphs.MemoryGraph'), Buffer.from([6]),
    total, int32(0), int32(types.length), ...types.flatMap(type => [text(type.name), int32(type.size), text(type.module)]),
    int32(nodes.length), ...labels.map(int32), int32(blob.length), Buffer.from(blob), Buffer.from([6])
  ]);
}

test('Diagnostic Tools: objects by type of a .gcdump file and of a dotnet-gcdump report, and the change between snapshots', () => {
  const app = 'C:\\app\\bin\\Debug\\net8.0\\App.dll';
  const coreLib = '/usr/share/dotnet/shared/Microsoft.NETCore.App/8.0.11/System.Private.CoreLib.dll';
  const types = [
    { name: 'UNDEFINED', size: 0, module: null }, { name: '[.NET Roots]', size: 0, module: null },
    { name: 'App.Widget', size: 32, module: app }, { name: 'System.Byte[]', size: 24, module: coreLib },
    { name: 'System.Byte[] (Bytes > 10K)', size: 10264, module: coreLib }, { name: 'App.Café€', size: 40, module: app }
  ];
  // The roots (no size), objects of the size of their type or of their own (1, 2 and 4 byte compressed ints), and a node
  // never defined (the undefined node).
  const nodes = [
    { type: 1, children: [1, 2, 3, 4, 5, 6, 7, 8] }, { type: 2, children: [4] }, { type: 2 }, { type: 2, children: [1] },
    { type: 3 }, { type: 3, size: 1000 }, { type: 4, size: 1234567 }, { type: 4 }, { type: 5, size: 40 }, undefined
  ];
  const dump = gcdump(types, nodes, 1245991);
  assert.deepEqual(diagnostics.readHeapDump(dump), {
    size: 1245991, objects: 8, sizes: true, types: [
      { type: 'System.Byte[]', module: 'System.Private.CoreLib.dll', count: 4, size: 24 + 1000 + 1234567 + 10264 },
      { type: 'App.Widget', module: 'App.dll', count: 3, size: 96 },
      { type: 'App.Café€', module: 'App.dll', count: 1, size: 40 }
    ]
  });
  for (const invalid of [Buffer.from('not a heap snapshot'), dump.subarray(0, dump.length - 20), dump.subarray(0, 120)])
    assert.throws(() => diagnostics.readHeapDump(invalid), /not recognized/);

  // dotnet-gcdump report: the size of one object of each type, so only the counts are kept.
  const report = diagnostics.parseHeapReport([
    '      2,317,962  GC Heap bytes',
    '         38,350  GC Heap objects',
    '',
    '   Object Bytes     Count  Type',
    '        262,168         1  Widget[] (Bytes > 100K)  [App.dll]',
    '         16,845         1  System.Byte[] (Bytes > 10K)  [System.Private.CoreLib.dll]',
    '          3,047         2  System.Byte[] (Bytes > 1K)  [System.Private.CoreLib.dll]',
    '             24       140  System.Byte[]  [System.Private.CoreLib.dll]',
    '             32     5,000  Widget  [App.dll]',
    '            536         2  Slot<System.Object>[]  [System.Private.CoreLib.dll]'
  ].join('\r\n'));
  assert.deepEqual(report, {
    size: 2317962, objects: 38350, sizes: false, types: [
      { type: 'Widget', module: 'App.dll', count: 5000 },
      { type: 'System.Byte[]', module: 'System.Private.CoreLib.dll', count: 143 },
      { type: 'Slot<System.Object>[]', module: 'System.Private.CoreLib.dll', count: 2 },
      { type: 'Widget[]', module: 'App.dll', count: 1 }
    ]
  });

  const before = { size: 144, objects: 5, sizes: true, types: [{ type: 'App.Widget', module: 'App.dll', count: 3, size: 96 }, { type: 'App.Old', module: 'App.dll', count: 2, size: 48 }] };
  const after = { size: 184, objects: 6, sizes: true, types: [{ type: 'App.Widget', module: 'App.dll', count: 5, size: 160 }, { type: 'App.New', module: 'App.dll', count: 1, size: 24 }] };
  assert.deepEqual(diagnostics.heapDiff(after, before), [
    { type: 'App.Widget', module: 'App.dll', count: 5, size: 160, countDiff: 2, sizeDiff: 64 },
    { type: 'App.New', module: 'App.dll', count: 1, size: 24, countDiff: 1, sizeDiff: 24 },
    { type: 'App.Old', module: 'App.dll', count: 0, size: 0, countDiff: -2, sizeDiff: -48 }
  ]);
  assert.deepEqual(diagnostics.heapDiff(after), after.types);
  // Counts only on one side: no size changes.
  const counts = { ...after, sizes: false, types: after.types.map(({ size, ...type }) => type) };
  assert.deepEqual(diagnostics.heapDiff(counts, before).map(row => [row.type, row.countDiff, row.sizeDiff]), [['App.Widget', 2, undefined], ['App.New', 1, undefined], ['App.Old', -2, undefined]]);
});

// EventPipe trace (NetTrace format: Trace object version 4, metadata version 5) as the runtime writes it: metadata records
// (fields of version 1, or of version 2 in a V2Params tag after an OpCode tag), then event blocks with compressed headers,
// where a header only holds what changed since the previous one of its block. Events: { metadata, thread, time (ms after
// the start), payload, stack?, activity? } in the order they are written; `blocks` splits them into event blocks.
const qpcStart = 5000000000n;
const qpcFrequency = 10000000;
function nettrace(metadata, eventList, blocks = [eventList.length]) {
  const i16 = value => { const b = Buffer.alloc(2); b.writeInt16LE(value); return b; };
  const i32 = value => { const b = Buffer.alloc(4); b.writeInt32LE(value); return b; };
  const i64 = value => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(value)); return b; };
  const text = value => Buffer.concat([i32(Buffer.byteLength(value)), Buffer.from(value, 'utf8')]);
  const utf16 = value => Buffer.from(`${value}\0`, 'utf16le');
  const varint = value => {
    let rest = BigInt.asUintN(64, BigInt(value));
    const bytes = [];
    do {
      const byte = Number(rest & 0x7fn);
      rest >>= 7n;
      bytes.push(rest ? byte | 0x80 : byte);
    } while (rest);
    return Buffer.from(bytes);
  };
  const fieldsV1 = fields => Buffer.concat([i32(fields.length), ...fields.map(([name, code, nested]) =>
    Buffer.concat([i32(code), code === 1 ? fieldsV1(nested) : Buffer.alloc(0), utf16(name)]))]);
  const fieldsV2 = fields => Buffer.concat([i32(fields.length), ...fields.map(([name, code, element, nested]) => {
    const body = Buffer.concat([utf16(name), i32(code), code === 19 ? i32(element) : Buffer.alloc(0), (element ?? code) === 1 ? fieldsV2(nested) : Buffer.alloc(0)]);
    return Buffer.concat([i32(body.length + 4), body]);
  })]);
  const tag = (kind, content) => Buffer.concat([i32(content.length), Buffer.from([kind]), content]);
  const record = m => Buffer.concat([i32(m.id), utf16(m.provider), i32(m.eventId), utf16(m.name), i64(0), i32(0), i32(4),
    m.v2 ? i32(0) : fieldsV1(m.fields), tag(1, Buffer.from([1])), ...m.v2 ? [tag(2, fieldsV2(m.fields))] : []]);
  // Compressed headers: flags, then the metadata id (1), sequence number, capture thread and processor (2), thread (4),
  // stack (8), the timestamp delta (always; negative as its 64-bit two's complement), activity ids (16, 32), payload size (128).
  const blob = (previous, event) => {
    const timestamp = qpcStart + BigInt(Math.round(event.time * qpcFrequency / 1000));
    let flags = 128;
    if (event.metadata !== previous.metadata) flags |= 1;
    if (event.thread !== previous.thread) flags |= 2 | 4;
    if (event.stack) flags |= 8;
    if (event.activity) flags |= 16;
    const parts = [Buffer.from([flags])];
    if (flags & 1) parts.push(varint(event.metadata));
    if (flags & 2) parts.push(varint(1), varint(event.thread), varint(0));
    if (flags & 4) parts.push(varint(event.thread));
    if (flags & 8) parts.push(varint(event.stack));
    parts.push(varint(timestamp - previous.timestamp));
    if (flags & 16) parts.push(Buffer.alloc(16, 0xab));
    parts.push(varint(event.payload.length), event.payload);
    Object.assign(previous, { metadata: event.metadata, thread: event.thread, timestamp });
    return Buffer.concat(parts);
  };
  const block = blobs => Buffer.concat([i16(20), i16(1), Buffer.alloc(16), ...blobs]);
  const chunks = [Buffer.from('Nettrace', 'latin1'), text('!FastSerialization.1')];
  let length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const push = chunk => { chunks.push(chunk); length += chunk.length; };
  const object = (name, version, content, isBlock) => {
    push(Buffer.concat([Buffer.from([5, 5, 1]), i32(version), i32(version), text(name), Buffer.from([6])]));
    if (isBlock) {
      push(i32(content.length));
      push(Buffer.alloc((4 - length % 4) % 4));
    }
    push(content);
    push(Buffer.from([6]));
  };
  object('Trace', 4, Buffer.concat([...[2026, 12, 4, 31, 23, 59, 58, 500].map(i16), i64(qpcStart), i64(qpcFrequency), i32(8), i32(4242), i32(8), i32(1000)]));
  const none = { metadata: 0, thread: 0, timestamp: 0n };
  object('MetadataBlock', 2, block(metadata.map(m => blob({ ...none }, { metadata: 0, thread: 0, time: 0, payload: record(m) }))), true);
  let start = 0;
  for (const count of blocks) {
    const previous = { ...none };
    object('EventBlock', 2, block(eventList.slice(start, start += count).map(event => blob(previous, event))), true);
  }
  push(Buffer.from([1]));
  return Buffer.concat(chunks);
}
const payload = {
  string: value => Buffer.from(`${value}\0`, 'utf16le'),
  i32: value => { const b = Buffer.alloc(4); b.writeInt32LE(value); return b; },
  i64: value => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(value)); return b; }
};
// TplEventSource's causality events (manifest-based: version 1 fields) and DiagnosticSource's self-describing Event (its
// Arguments array of Key/Value structures is described by version 2 fields).
const tplMetadata = [
  { id: 1, provider: 'System.Threading.Tasks.TplEventSource', eventId: 14, name: 'TraceOperationBegin', fields: [['TaskID', 9], ['OperationName', 18], ['RelatedContext', 11]] },
  { id: 2, provider: 'System.Threading.Tasks.TplEventSource', eventId: 15, name: 'TraceOperationEnd', fields: [['TaskID', 9], ['Status', 9]] },
  { id: 3, provider: 'Microsoft-Windows-DotNETRuntime', eventId: 80, name: 'ExceptionThrown', fields: [['Data', 11]] }
];
const begin = (time, thread, task, operation) => ({ metadata: 1, thread, time, payload: Buffer.concat([payload.i32(task), payload.string(operation), payload.i64(0)]) });
const end = (time, thread, task, status) => ({ metadata: 2, thread, time, payload: Buffer.concat([payload.i32(task), payload.i32(status)]) });
const sourceMetadata = [
  { id: 7, provider: 'Microsoft-Diagnostics-DiagnosticSource', eventId: 0, name: 'Event', v2: true,
    fields: [['SourceName', 18], ['EventName', 18], ['Arguments', 19, 1, [['Key', 18], ['Value', 18]]]] },
  { id: 8, provider: 'Microsoft-Diagnostics-DiagnosticSource', eventId: 0, name: 'Message', v2: true, fields: [['Message', 18]] }
];
const sourceEvent = (time, thread, source, name, args) => {
  const count = Buffer.alloc(2);
  count.writeUInt16LE(Object.keys(args).length);
  return { metadata: 7, thread, time, payload: Buffer.concat([payload.string(source), payload.string(name), count,
    ...Object.entries(args).flatMap(([key, value]) => [payload.string(key), payload.string(value)])]) };
};

test('Diagnostic Tools: EventPipe traces of chosen providers (compressed headers, events out of time order, arrays of structures)', () => {
  const trace = nettrace([...tplMetadata, ...sourceMetadata], [
    begin(0, 10, 1, 'Async: <LoadAsync>d__0'),
    { ...begin(10, 11, 2, 'Async: <LoadAsync>d__0'), stack: 3, activity: true },
    { metadata: 3, thread: 11, time: 12, payload: Buffer.from('not decoded') },
    end(30, 10, 1, 1),
    // Written after a later event of its block: a negative timestamp delta.
    end(20, 12, 7, 2),
    sourceEvent(25, 11, 'SqlClientDiagnosticListener', 'Microsoft.Data.SqlClient.WriteCommandAfter', { CommandText: 'SELECT 1', Operation: 'ExecuteReader' }),
    end(60, 11, 2, 1)
  ], [5, 2]);
  const read = readNetTrace(trace, ['system.threading.tasks.tplEventSource', 'Microsoft-Diagnostics-DiagnosticSource']);
  assert.deepEqual([read.pid, read.pointerSize, read.start.toISOString(), read.duration, read.truncated, read.incomplete],
    [4242, 8, '2026-12-31T23:59:58.500Z', 60, 0, false]);
  assert.deepEqual(read.events.map(e => [e.time, e.thread, e.name, e.payload]), [
    [0, 10, 'TraceOperationBegin', { TaskID: 1, OperationName: 'Async: <LoadAsync>d__0', RelatedContext: 0 }],
    [10, 11, 'TraceOperationBegin', { TaskID: 2, OperationName: 'Async: <LoadAsync>d__0', RelatedContext: 0 }],
    [20, 12, 'TraceOperationEnd', { TaskID: 7, Status: 2 }],
    [25, 11, 'Event', { SourceName: 'SqlClientDiagnosticListener', EventName: 'Microsoft.Data.SqlClient.WriteCommandAfter',
      Arguments: [{ Key: 'CommandText', Value: 'SELECT 1' }, { Key: 'Operation', Value: 'ExecuteReader' }] }],
    [30, 10, 'TraceOperationEnd', { TaskID: 1, Status: 1 }],
    [60, 11, 'TraceOperationEnd', { TaskID: 2, Status: 1 }]
  ]);
  // Beyond the limit, events are counted but not kept; a trace cut short keeps the events of its complete blocks.
  const limited = readNetTrace(trace, ['System.Threading.Tasks.TplEventSource'], 2);
  assert.deepEqual([limited.events.length, limited.truncated], [2, 3]);
  const cut = readNetTrace(trace.subarray(0, trace.length - 40), ['System.Threading.Tasks.TplEventSource']);
  assert.deepEqual([cut.incomplete, cut.events.map(e => e.time)], [true, [0, 10, 20, 30]]);
  assert.throws(() => readNetTrace(Buffer.from('Microsoft Windows minidump'), []), /not an EventPipe trace/);
  assert.throws(() => readNetTrace(trace.subarray(0, 40), []), /not an EventPipe trace/);
});

test('Diagnostic Tools: .NET Async activities by operation and one by one', () => {
  assert.deepEqual(['Async: <LoadAsync>d__0', 'Async: <<Main>$>d__0', 'Async: <<Main>g__Inner|0_0>d', 'Async: <<Run>b__0_0>d',
    'Async: <<<Main>$>b__0_0>d', 'Task.WhenAll'].map(events.asyncMethodName), ['LoadAsync', 'Main', 'Inner', 'Run (lambda)', 'Main (lambda)', 'Task.WhenAll']);
  const trace = readNetTrace(nettrace(tplMetadata, [
    begin(0, 10, 1, 'Async: <LoadAsync>d__0'),
    begin(1, 10, 3, 'Async: <<Main>$>d__0'),
    begin(5, 10, 4, 'Task.Delay'),
    begin(10, 11, 2, 'Async: <LoadAsync>d__0'),
    end(25, 12, 4, 2),
    end(30, 10, 1, 1),
    // An operation started before the trace.
    end(35, 12, 99, 1),
    end(60, 11, 2, 1),
    begin(40, 13, 5, 'Async: <<Main>g__Inner|0_0>d'),
    end(45, 13, 5, 3)
  ]), ['System.Threading.Tasks.TplEventSource']);
  const report = events.asyncReport(trace);
  assert.deepEqual([report.duration, report.count, report.truncated], [60, 5, 0]);
  assert.deepEqual(report.operations, [
    { operation: 'Async: <LoadAsync>d__0', name: 'LoadAsync', count: 2, completed: 2, canceled: 0, faulted: 0, running: 0, total: 80, average: 40, max: 50 },
    { operation: 'Task.Delay', name: 'Task.Delay', count: 1, completed: 0, canceled: 1, faulted: 0, running: 0, total: 20, average: 20, max: 20 },
    { operation: 'Async: <<Main>g__Inner|0_0>d', name: 'Inner', count: 1, completed: 0, canceled: 0, faulted: 1, running: 0, total: 5, average: 5, max: 5 },
    { operation: 'Async: <<Main>$>d__0', name: 'Main', count: 1, completed: 0, canceled: 0, faulted: 0, running: 1, total: 0, average: 0, max: 0 }
  ]);
  // Longest first: the one still running by its time until the end of the trace.
  assert.deepEqual(report.activities.map(a => [a.task, a.name, a.thread, a.start, a.duration, a.status]), [
    [3, 'Main', 10, 1, null, 'running'], [2, 'LoadAsync', 11, 10, 50, 'completed'], [1, 'LoadAsync', 10, 0, 30, 'completed'],
    [4, 'Task.Delay', 10, 5, 20, 'canceled'], [5, 'Inner', 13, 40, 5, 'faulted']
  ]);
  assert.deepEqual(events.asyncReport(trace, 2).activities.map(a => a.task), [3, 2]);
});

test('Diagnostic Tools: database commands of Entity Framework Core and SqlClient, each reported once', () => {
  const connection = { Database: 'Shop', DataSource: '(localdb)\\MSSQLLocalDB' };
  const ef = 'Microsoft.EntityFrameworkCore';
  const sql = (library, kind, id, args = {}) => [`${library}.WriteCommand${kind}`, { OperationId: id, ...args }];
  const at = (time, thread, source, [name, args]) => sourceEvent(time, thread, source, name, args);
  const trace = readNetTrace(nettrace(sourceMetadata, [
    // Entity Framework Core on Microsoft.Data.SqlClient: the SqlClient command inside it is not reported again.
    at(86, 5, 'SqlClientDiagnosticListener', sql('Microsoft.Data.SqlClient', 'Before', 'g1')),
    at(99, 5, 'SqlClientDiagnosticListener', sql('Microsoft.Data.SqlClient', 'After', 'g1', { CommandText: 'SELECT * FROM Orders', ...connection })),
    at(100, 5, ef, [`${ef}.Database.Command.CommandExecuted`, { CommandText: 'SELECT * FROM Orders', DurationTicks: '150000', ...connection }]),
    at(200, 6, 'SqlClientDiagnosticListener', sql('Microsoft.Data.SqlClient', 'Before', 'g2')),
    at(212, 6, 'SqlClientDiagnosticListener', sql('Microsoft.Data.SqlClient', 'After', 'g2', { CommandText: 'UPDATE Orders SET Total = @p0', ...connection })),
    at(300, 7, 'SqlClientDiagnosticListener', sql('System.Data.SqlClient', 'Before', 'g3')),
    at(305, 7, 'SqlClientDiagnosticListener', sql('System.Data.SqlClient', 'Error', 'g3', { CommandText: 'DELETE FROM Missing', ...connection, Error: "Invalid object name 'Missing'." })),
    at(400, 5, ef, [`${ef}.Database.Command.CommandError`, { CommandText: 'SELECT * FROM Orders', DurationTicks: '20000', ...connection, Error: 'Timeout expired.' }]),
    // The Before event was written before the trace started.
    at(500, 8, 'SqlClientDiagnosticListener', sql('Microsoft.Data.SqlClient', 'After', 'g4', { CommandText: 'SELECT 1', ...connection })),
    at(510, 8, 'Microsoft.AspNetCore', ['Microsoft.AspNetCore.Hosting.HttpRequestIn.Start', {}]),
    { metadata: 8, thread: 1, time: 520, payload: payload.string('Problem with the specification') }
  ]), ['Microsoft-Diagnostics-DiagnosticSource']);
  const report = events.databaseReport(trace);
  const common = { database: 'Shop', server: '(localdb)\\MSSQLLocalDB' };
  assert.deepEqual(report.commands, [
    { text: 'SELECT * FROM Orders', source: 'Entity Framework Core', ...common, thread: 5, start: 85, duration: 15, error: null },
    { text: 'UPDATE Orders SET Total = @p0', source: 'Microsoft.Data.SqlClient', ...common, thread: 6, start: 200, duration: 12, error: null },
    { text: 'DELETE FROM Missing', source: 'System.Data.SqlClient', ...common, thread: 7, start: 300, duration: 5, error: "Invalid object name 'Missing'." },
    { text: 'SELECT * FROM Orders', source: 'Entity Framework Core', ...common, thread: 5, start: 398, duration: 2, error: 'Timeout expired.' },
    { text: 'SELECT 1', source: 'Microsoft.Data.SqlClient', ...common, thread: 8, start: 500, duration: null, error: null }
  ]);
  assert.deepEqual(report.queries, [
    { text: 'SELECT * FROM Orders', count: 2, errors: 1, total: 17, average: 8.5, max: 15 },
    { text: 'UPDATE Orders SET Total = @p0', count: 1, errors: 0, total: 12, average: 12, max: 12 },
    { text: 'DELETE FROM Missing', count: 1, errors: 1, total: 5, average: 5, max: 5 },
    { text: 'SELECT 1', count: 1, errors: 0, total: 0, average: 0, max: 0 }
  ]);
  assert.deepEqual([report.count, report.duration, events.databaseReport(trace, 2).commands.length], [5, 520, 2]);
  // dotnet-trace splits its provider list at commas: the specifications are separated with new lines.
  assert.ok(events.databaseProviders.startsWith('Microsoft-Diagnostics-DiagnosticSource:0x3:5:FilterAndPayloadSpecs="') && !events.databaseProviders.includes(','));
  assert.equal(events.databaseSpecs.length, 8);
  assert.equal(events.asyncProviders, 'System.Threading.Tasks.TplEventSource:0x8:4');
});

test('Diagnostic Tools: collecting a trace of some providers, without rundown when dotnet-trace has the option', async t => {
  assert.deepEqual(diagnostics.eventTraceArguments(42, 'a.nettrace', 10, 'P:0x8:4'),
    ['collect', '-p', '42', '--providers', 'P:0x8:4', '--duration', '00:00:00:10', '--rundown', 'false', '-o', 'a.nettrace']);
  assert.deepEqual(diagnostics.eventTraceArguments(42, 'a.nettrace', 10, 'P:0x8:4', true),
    ['collect', '-p', '42', '--providers', 'P:0x8:4', '--duration', '00:00:00:10', '-o', 'a.nettrace']);
  // Stand-in for dotnet-trace: Node runs the script named "collect" of the trace's folder with the other arguments. Like
  // versions before --rundown, it rejects the option; it fails for an unknown provider, else writes the trace.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-event-trace-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const sample = path.join(folder, 'sample.nettrace');
  fs.writeFileSync(sample, nettrace(tplMetadata, [begin(0, 10, 1, 'Async: <LoadAsync>d__0'), end(30, 10, 1, 1)]));
  fs.writeFileSync(path.join(folder, 'collect'), `
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(path.join(folder, 'calls.txt'))}, JSON.stringify(args) + '\\n');
if (args.includes('--rundown')) { console.error("Unrecognized command or argument '--rundown'."); process.exit(1); }
if (args[args.indexOf('--providers') + 1] !== 'System.Threading.Tasks.TplEventSource:0x8:4') { console.error('Unknown provider.'); process.exit(3); }
require('node:fs').copyFileSync(${JSON.stringify(sample)}, args[args.indexOf('-o') + 1]);
`);
  const output = path.join(folder, 'async.nettrace');
  const trace = await diagnostics.collectEventTrace(process.execPath, process.pid, output, 5, events.asyncProviders, [events.tplProvider], {});
  assert.deepEqual(events.asyncReport(trace).operations.map(o => [o.name, o.count, o.total]), [['LoadAsync', 1, 30]]);
  const calls = fs.readFileSync(path.join(folder, 'calls.txt'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls.map(args => args.includes('--rundown')), [true, false]);
  await assert.rejects(diagnostics.collectEventTrace(process.execPath, process.pid, output, 5, 'Other:0x1:4', ['Other'], {}), /^Error: node: Unknown provider\.$/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(diagnostics.collectEventTrace(process.execPath, process.pid, output, 5, events.asyncProviders, [events.tplProvider], {}, controller.signal),
    /was cancelled/);
});

// Rename File offers to rename the type a .cs file is named after: its declaration is found outside comments, literals
// and preprocessor lines (which are blanked with their length kept, so offsets stay valid).
test('C# scanning: literals and comments blanked, type and namespace declarations', () => {
  const source = [
    '#region class Fake',
    'var a = "class Fake { \\" }"; var b = @"C:\\dir\\"" class Fake"""; char c = \'"\'; var d = $"{x} class Fake";',
    'var e = """',
    '  class Fake { }',
    '  """; /* class',
    'Fake */ // class Fake',
    'class Real { }'
  ].join('\r\n');
  const code = csharp.codeOnly(source);
  assert.equal(code.length, source.length);
  assert.ok([...source].every((c, i) => (c === '\r' || c === '\n') === (code[i] === '\r' || code[i] === '\n')), 'line breaks kept in place');
  assert.equal(code.replace(/\s+/g, ' ').trim(), 'var a = ; var b = ; char c = ; var d = ; var e = ; class Real { }');
  assert.equal(csharp.typeDeclaration(source, 'Fake'), -1);
  assert.equal(csharp.typeDeclaration(source, 'Real'), source.lastIndexOf('Real'));

  const at = (text, name) => [csharp.typeDeclaration(text, name), text.lastIndexOf(name)];
  assert.deepEqual(...at('// class Engine is old\npublic sealed class Engine : IDisposable { }', 'Engine'));
  assert.deepEqual(...at('public readonly record struct Engine(int Power);', 'Engine'));
  assert.deepEqual(...at('internal class Engine<T> where T : new() { }', 'Engine'));
  assert.deepEqual(...at('public delegate void Engine(int power);', 'Engine'));
  assert.deepEqual(...at('enum Engine { V6, V8 }', 'Engine'));
  assert.deepEqual(...at('class @Engine { }', 'Engine'));
  assert.equal(csharp.typeDeclaration('class EngineBase { } class MyEngine { } var e = new Engine();', 'Engine'), -1);

  const text = [
    '// namespace Fake;',
    'using System;',
    'namespace Contoso . Lib',
    '{',
    '  namespace Inner { class A { string s = "namespace Nope;"; } }',
    '}',
    'namespace Second.Part { }'
  ].join('\n');
  assert.deepEqual(csharp.namespaceDeclarations(text), [
    { name: 'Contoso.Lib', start: text.indexOf('Contoso . Lib'), end: text.indexOf('Contoso . Lib') + 13, fileScoped: false, depth: 0 },
    { name: 'Inner', start: text.indexOf('Inner'), end: text.indexOf('Inner') + 5, fileScoped: false, depth: 1 },
    { name: 'Second.Part', start: text.indexOf('Second.Part'), end: text.indexOf('Second.Part') + 11, fileScoped: false, depth: 0 }
  ]);
  assert.deepEqual(csharp.namespaceDeclarations('namespace Contoso.Lib.Services;\npublic class Client { }'),
    [{ name: 'Contoso.Lib.Services', start: 10, end: 30, fileScoped: true, depth: 0 }]);
  assert.deepEqual(csharp.namespaceDeclarations('Console.WriteLine("top-level statements");'), []);
});

// Sync Namespaces: the namespace a folder gives its files (rule IDE0130), the files it leaves alone, and the simulation
// of a refactoring edit used to pick the "Change namespace" code action.
test('Sync Namespaces: folder namespaces, identifiers, generated code, partial types and text edits', () => {
  assert.equal(csharp.folderNamespace('Contoso.Lib', ['Services', 'Data']), 'Contoso.Lib.Services.Data');
  assert.equal(csharp.folderNamespace('Contoso.Lib', []), 'Contoso.Lib');
  assert.equal(csharp.folderNamespace('', ['Services']), 'Services');
  assert.equal(csharp.folderNamespace(' ', []), undefined);
  assert.equal(csharp.folderNamespace('App', ['My.Folder', 'Größe']), 'App.My.Folder.Größe');
  assert.equal(csharp.folderNamespace('App', ['class', 'Models']), 'App.@class.Models');
  for (const invalid of ['My Folder', '2D', 'My-Folder', 'a..b']) assert.equal(csharp.folderNamespace('App', [invalid]), undefined, invalid);

  for (const name of ['Engine', '_cache', 'Größe', 'Engine2']) assert.ok(csharp.isIdentifier(name), name);
  for (const name of ['class', 'namespace', '2D', 'My-Type', '', 'Engine.cs']) assert.ok(!csharp.isIdentifier(name), name);

  for (const name of ['Form1.Designer.cs', 'Proxy.g.cs', 'View.g.i.cs', 'Model.generated.cs', 'TemporaryGeneratedFile_036C0B5B.cs'])
    assert.ok(csharp.isGeneratedCode(path.join('src', name), 'namespace A;'), name);
  assert.ok(csharp.isGeneratedCode('Client.cs', '\uFEFF// <auto-generated>\n//   Tool\n// </auto-generated>\nnamespace A;'));
  assert.ok(csharp.isGeneratedCode('Client.cs', '/* <autogenerated /> */\nnamespace A;'));
  assert.ok(!csharp.isGeneratedCode('Client.cs', 'namespace A;\n// <auto-generated> by hand'));
  assert.ok(!csharp.isGeneratedCode('Engine.cs', '// Engine of the car\nnamespace A;'));

  assert.ok(csharp.declaresPartialType('public partial class Form1 : Form { }'));
  assert.ok(csharp.declaresPartialType('internal partial record struct Point;'));
  assert.ok(!csharp.declaresPartialType('// partial class Form1\nclass Partial { string s = "partial class"; }'));

  assert.equal(csharp.applyTextEdits('namespace Contoso.Lib;', [{ start: 21, end: 21, newText: '.Services' }]), 'namespace Contoso.Lib.Services;');
  assert.equal(csharp.applyTextEdits('namespace A.B { }', [{ start: 10, end: 11, newText: 'X' }, { start: 12, end: 13, newText: 'Y.Z' }]), 'namespace X.Y.Z { }');
  assert.equal(csharp.applyTextEdits('abc', []), 'abc');
});

// Git badges of projects and solutions: the statuses of the Git extension API grouped like its own letters, the most
// important category giving the letter and color, every category counted in the tooltip.
test('Git status summary of the files of a project', () => {
  assert.deepEqual([0, 5, 11, 2, 6, 3, 10, 1, 4, 9, 7, 8, 12, 18].map(gitCategory),
    ['modified', 'modified', 'modified', 'deleted', 'deleted', 'renamed', 'renamed', 'added', 'added', 'added', 'untracked', undefined, 'conflict', 'conflict']);
  assert.equal(gitSummary({}), undefined);
  assert.deepEqual(gitSummary({ untracked: 2, modified: 1 }),
    { letter: 'M', color: 'gitDecoration.modifiedResourceForeground', text: 'Pending changes: 1 modified, 2 untracked' });
  assert.deepEqual(gitSummary({ added: 1, conflict: 1, deleted: 3 }),
    { letter: '!', color: 'gitDecoration.conflictingResourceForeground', text: 'Pending changes: 1 with conflicts, 3 deleted, 1 added' });
  assert.equal(gitSummary({ untracked: 4 }).letter, 'U');
});

// All-in-One Search: Visual Studio's filter prefixes, symbol kinds split into types and members, and ranking (exact name,
// then prefix, then substring, then all the words; ties keep their order).
test('All-in-One Search query syntax and ranking', () => {
  assert.deepEqual(parseSearchQuery('  Engine '), { scope: 'all', text: 'Engine' });
  assert.deepEqual(parseSearchQuery('f:program.cs'), { scope: 'files', text: 'program.cs' });
  assert.deepEqual(parseSearchQuery('T: Car'), { scope: 'types', text: 'Car' });
  assert.deepEqual(parseSearchQuery('m:Start'), { scope: 'members', text: 'Start' });
  assert.deepEqual(parseSearchQuery('> build'), { scope: 'features', text: 'build' });
  assert.deepEqual(parseSearchQuery('/clean'), { scope: 'features', text: 'clean' });
  assert.deepEqual(parseSearchQuery('a f:b'), { scope: 'all', text: 'a f:b' });
  assert.deepEqual([4, 22, 10, 9, 1, 5, 6, 7, 8, 21, 2, 0, 14].map(symbolCategory),
    ['types', 'types', 'types', 'types', 'types', 'members', 'members', 'members', 'members', 'members', undefined, undefined, undefined]);
  assert.equal(matchRank('Engine', 'engine'), 0);
  assert.equal(matchRank('EngineTests', 'engine'), 1);
  assert.equal(matchRank('CarEngine', 'engine'), 2);
  assert.equal(matchRank('Build Solution', 'solution build'), 3);
  assert.equal(matchRank('Program.cs', 'engine'), undefined);
  assert.equal(matchRank('Program.cs', ''), 3);
  const names = ['CarEngine.cs', 'Engine.cs', 'Program.cs', 'EngineTests.cs', 'engine.cs'];
  assert.deepEqual(rankMatches(names, 'engine.cs', n => n, 10), ['Engine.cs', 'engine.cs', 'CarEngine.cs']);
  assert.deepEqual(rankMatches(names, 'engine', n => n, 2), ['Engine.cs', 'EngineTests.cs']);
  assert.deepEqual(rankMatches(names, '', n => n, 3), ['CarEngine.cs', 'Engine.cs', 'Program.cs']);
});

// Synthetic dumps: a Windows x64 minidump with a C++ exception whose throw information is in the dump's memory, and a
// Linux core dump killed by SIGSEGV. Real dumps are covered by test/windows/integration-dumps.js.
test('dumps: minidump streams, C++ exception type, ELF core notes, debug configuration and the runtime dump request', () => {
  const dump = require('../../out/core/Minidump');
  const chunks = [];
  let size = 0;
  const append = buffer => { const at = size; chunks.push(buffer); size += buffer.length; return at; };
  const u32 = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b; };
  const u64 = (...values) => { const b = Buffer.alloc(values.length * 8); values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), i * 8)); return b; };
  const mdString = text => { const data = Buffer.from(text, 'utf16le'); return Buffer.concat([u32(data.length), data, Buffer.alloc(2)]); };
  const streams = [];
  const header = Buffer.alloc(32);
  append(header);
  const directory = append(Buffer.alloc(9 * 12));
  const stream = (type, data) => streams.push({ type, size: data.length, rva: append(data) });

  const csd = append(mdString(''));
  const system = Buffer.alloc(56);
  system.writeUInt16LE(9, 0);
  system.writeUInt8(8, 6);
  system.writeUInt8(1, 7);
  u32(10, 0, 22631, 2, csd).copy(system, 8);
  stream(7, system);
  stream(15, u32(24, 0x3, 4242, 1700000000, 1, 2));
  const appName = append(mdString('C:\\app\\app.exe'));
  const clrName = append(mdString('C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App\\8.0.11\\coreclr.dll'));
  const cv = append(Buffer.concat([u32(0x53445352), Buffer.from('00112233445566778899aabbccddeeff', 'hex'), u32(2), Buffer.from('app.pdb\0')]));
  const module = (base, length, name, version, cvRva, cvSize) => {
    const record = Buffer.alloc(108);
    record.writeBigUInt64LE(BigInt(base), 0);
    record.writeUInt32LE(length, 8);
    record.writeUInt32LE(name, 20);
    if (version) u32(0xfeef04bd, 0x10000, (version[0] << 16) | version[1], (version[2] << 16) | version[3]).copy(record, 24);
    record.writeUInt32LE(cvSize, 76);
    record.writeUInt32LE(cvRva, 80);
    return record;
  };
  stream(4, Buffer.concat([u32(2), module(0x140000000, 0x10000, appName, [1, 2, 3, 4], cv, 32), module(0x7ff800000000, 0x500000, clrName, [8, 0, 1125, 51716], 0, 0)]));
  const thread = id => { const b = Buffer.alloc(48); b.writeUInt32LE(id, 0); b.writeInt32LE(2, 12); return b; };
  stream(3, Buffer.concat([u32(2), thread(100), thread(200)]));
  const worker = append(mdString('Worker'));
  stream(24, Buffer.concat([u32(1, 200), u64(worker)]));
  const exception = Buffer.alloc(168);
  exception.writeUInt32LE(200, 0);
  exception.writeUInt32LE(0xe06d7363, 8);
  exception.writeBigUInt64LE(0x140001234n, 24);
  exception.writeUInt32LE(4, 32);
  u64(0x19930520, 0x2000, 0x140005000, 0x140000000).copy(exception, 40);
  stream(6, exception);
  // Image memory of app.exe: ThrowInfo (+0), CatchableTypeArray (+0x10), CatchableType (+0x20), TypeDescriptor (+0x40).
  const memory = Buffer.alloc(0x80);
  u32(0, 0, 0, 0x5010).copy(memory, 0);
  u32(1, 0x5020).copy(memory, 0x10);
  u32(0, 0x5040).copy(memory, 0x20);
  Buffer.from('.?AVruntime_error@std@@\0', 'latin1').copy(memory, 0x50);
  const data = append(memory);
  stream(9, Buffer.concat([u64(1, data), u64(0x140005000, memory.length)]));
  stream(11, Buffer.from('Test dump\0', 'utf16le'));
  header.write('MDMP', 0, 'latin1');
  u32(0xa793, streams.length, directory, 0, 1700000100).copy(header, 4);
  header.writeBigUInt64LE(0x6n, 24);
  const file = Buffer.concat(chunks);
  streams.forEach((s, i) => u32(s.type, s.size, s.rva).copy(file, directory + i * 12));

  const summary = dump.readDump(dump.bufferSource(file));
  assert.deepEqual([summary.format, summary.kind, summary.heap, summary.architecture, summary.processors, summary.osName, summary.os],
    ['minidump', 'full', true, 'x64', 8, 'Windows 11', '10.0.22631']);
  assert.deepEqual(summary.flags, ['WithFullMemory', 'WithHandleData']);
  assert.equal(summary.time, new Date(1700000100 * 1000).toISOString());
  assert.deepEqual([summary.processId, summary.processName, summary.processPath], [4242, 'app.exe', 'C:\\app\\app.exe']);
  assert.deepEqual(summary.modules[0], { path: 'C:\\app\\app.exe', name: 'app.exe', base: '0x0000000140000000', size: 0x10000, version: '1.2.3.4',
    pdb: 'app.pdb', symbolKey: '33221100554477668899AABBCCDDEEFF2' });
  assert.deepEqual(summary.runtimes, [{ name: '.NET', version: '8.0.11', path: 'C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App\\8.0.11\\coreclr.dll' }]);
  assert.deepEqual(summary.threads, [{ id: 100, name: '', priority: 2, suspendCount: 0 }, { id: 200, name: 'Worker', priority: 2, suspendCount: 0 }]);
  assert.deepEqual(summary.exception, { thread: 200, code: '0xE06D7363', name: 'C++ exception', address: '0x0000000140001234', location: 'app.exe+0x1234',
    description: 'Microsoft C++ exception: std::runtime_error at memory location 0x0000000000002000.' });
  assert.equal(summary.comment, 'Test dump');
  const rows = Object.fromEntries(dump.summaryRows('C:\\dumps\\app.dmp', summary).map(r => [r.key, r.value]));
  assert.equal(rows.process, 'app.exe : C:\\app\\app.exe');
  assert.equal(rows.heap, 'Present');
  assert.equal(rows.clr, '.NET 8.0.11');
  assert.match(dump.dumpReport('C:\\dumps\\app.dmp', summary), /^Dump File: app\.dmp : C:\\dumps\\app\.dmp[\s\S]*Modules \(2\)\r?\napp\.exe\t1\.2\.3\.4\tC:\\app\\app\.exe/);

  // Access violations name the operation and the address; unknown codes keep their number.
  exception.writeUInt32LE(0xc0000005, 8);
  exception.writeUInt32LE(2, 32);
  u64(1, 0x10).copy(exception, 40);
  const at = streams.find(s => s.type === 6).rva;
  const violation = dump.readDump(dump.bufferSource(Buffer.concat([file.subarray(0, at), exception, file.subarray(at + 168)]))).exception;
  assert.equal(violation.description, 'Access violation writing location 0x0000000000000010.');
  assert.equal(dump.exceptionName(0x12345678), '');
  assert.equal(dump.windowsName(10, 0, 20348, 3), 'Windows Server 2022');
  assert.equal(dump.windowsName(6, 1, 7601, 1), 'Windows 7');
  assert.equal(dump.undecorateType('.?AUpoint@@'), 'point');
  assert.equal(dump.undecorateType('.?AV?$vector@H@std@@'), '.?AV?$vector@H@std@@');
  assert.throws(() => dump.readDump(dump.bufferSource(Buffer.from('not a dump'))), /not a minidump or a core dump/);

  // Debugging: the C/C++ debugger opens minidumps on Windows (program when it exists), Linux cores with gdb.
  const windows = dump.dumpDebugConfiguration('C:\\dumps\\app.dmp', summary, 'win32', () => false);
  assert.deepEqual([windows.type, windows.request, windows.program, windows.dumpPath], ['cppvsdbg', 'launch', 'C:\\dumps\\app.dmp', 'C:\\dumps\\app.dmp']);
  assert.equal(dump.dumpDebugConfiguration('C:\\dumps\\app.dmp', summary, 'win32', () => true).program, 'C:\\app\\app.exe');
  assert.equal(dump.dumpDebugConfiguration('/tmp/app.dmp', summary, 'linux'), undefined);
  assert.deepEqual(dump.analyzeArguments('d.dmp', 'heap'), ['analyze', 'd.dmp', '--command', 'dumpheap -stat', '--command', 'exit']);
  assert.equal(dump.nativeDumpFlags.full & 0x2, 0x2);
  assert.equal(dump.nativeDumpFlags.mini & 0x202, 0);

  // Linux core: NT_PRPSINFO, two NT_PRSTATUS (the first got SIGSEGV), NT_SIGINFO and NT_FILE.
  const note = (type, name, desc) => {
    const pad = b => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4)]);
    return Buffer.concat([u32(name.length + 1, desc.length, type), pad(Buffer.from(`${name}\0`)), pad(desc)]);
  };
  const psinfo = Buffer.alloc(136);
  psinfo.writeInt32LE(77, 24);
  psinfo.write('myapp', 40);
  psinfo.write('myapp --run', 56);
  const prstatus = (signal, id) => { const b = Buffer.alloc(112); b.writeInt32LE(signal, 0); b.writeInt32LE(id, 32); return b; };
  const siginfo = Buffer.alloc(128);
  siginfo.writeInt32LE(11, 0);
  siginfo.writeBigUInt64LE(0xdeadn, 16);
  const coreclr = '/usr/share/dotnet/shared/Microsoft.NETCore.App/8.0.11/libcoreclr.so';
  const files = Buffer.concat([u64(2, 4096, 0x400000, 0x401000, 0, 0x7f0000000000, 0x7f0000100000, 0), Buffer.from(`/usr/bin/myapp\0${coreclr}\0`)]);
  const notes = Buffer.concat([note(3, 'CORE', psinfo), note(1, 'CORE', prstatus(11, 77)), note(1, 'CORE', prstatus(0, 78)),
    note(0x53494749, 'CORE', siginfo), note(0x46494c45, 'CORE', files)]);
  const elf = Buffer.alloc(64 + 56);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(elf, 0);
  elf.writeUInt16LE(4, 16);
  elf.writeUInt16LE(0x3e, 18);
  elf.writeBigUInt64LE(64n, 32);
  elf.writeUInt16LE(56, 54);
  elf.writeUInt16LE(1, 56);
  elf.writeUInt32LE(4, 64);
  elf.writeBigUInt64LE(120n, 64 + 8);
  elf.writeBigUInt64LE(BigInt(notes.length), 64 + 32);
  const core = dump.readDump(dump.bufferSource(Buffer.concat([elf, notes])));
  assert.deepEqual([core.format, core.platform, core.architecture, core.processId, core.processName, core.commandLine, core.processPath],
    ['elf', 'Linux', 'x64', 77, 'myapp', 'myapp --run', '/usr/bin/myapp']);
  assert.deepEqual(core.threads.map(t => t.id), [77, 78]);
  assert.deepEqual(core.exception, { thread: 77, code: 'SIGSEGV', name: 'Segmentation fault', description: '', address: '0x000000000000DEAD', location: '' });
  assert.deepEqual(core.modules.map(m => [m.path, m.base]), [['/usr/bin/myapp', '0x0000000000400000'], [coreclr, '0x00007F0000000000']]);
  assert.deepEqual(core.runtimes.map(r => r.version), ['8.0.11']);
  assert.equal(dump.dumpDebugConfiguration('/tmp/core', core, 'linux').coreDumpPath, '/tmp/core');

  // Runtime dump request (GenerateCoreDump3): path as a UTF-16 string with its terminator, dump type, flags.
  const request = diagnostics.dumpRequest('C:\\d.dmp', diagnostics.dotnetDumpTypes.heap);
  assert.deepEqual([request.readUInt16LE(14), request[16], request[17]], [request.length, 0x01, 0x03]);
  assert.equal(request.readUInt32LE(20), 9);
  assert.equal(request.subarray(24, 24 + 18).toString('utf16le'), 'C:\\d.dmp\0');
  assert.deepEqual([request.readUInt32LE(42), request.readUInt32LE(46)], [2, 0]);
  const response = (set, id, payload) => Buffer.concat([diagnostics.ipcRequest(set, id).subarray(0, 14), u32(0).subarray(0, 2), Buffer.from([set, id, 0, 0]), payload]);
  assert.deepEqual(diagnostics.parseDumpResponse(response(0xff, 0x00, u32(0))), { code: 0, message: '' });
  const message = Buffer.from('Access denied\0', 'utf16le');
  assert.deepEqual(diagnostics.parseDumpResponse(response(0xff, 0xff, Buffer.concat([u32(0x80070005, 14), message]))), { code: 0x80070005, message: 'Access denied' });
});
