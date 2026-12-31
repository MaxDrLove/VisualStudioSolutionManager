// IDE integration helpers (src/core/Git.ts, src/core/Processes.ts, src/core/BuildSystems.ts, src/core/Cli.ts): Git blame and
// commit output parsing, process lists and code type detection for Attach to Process, devenv.exe arguments, and the
// timeout and cancellation of command line tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseBlame, blameLabels, parseNameStatus, repositoryPath, uncommitted } = require('../../out/core/Git');
const { parseCsvLine, parseTasklist, parseTasklistModules, parsePs, codeTypeOf, attachConfiguration } = require('../../out/core/Processes');
const { devenvArguments, opensSlnx } = require('../../out/core/BuildSystems');
const { run, check } = require('../../out/core/Cli');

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
