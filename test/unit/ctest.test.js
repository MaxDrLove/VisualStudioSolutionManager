// CTest in the Test Explorer (src/core/CTest.ts), from real ctest 4.4 output: the test list of --show-only=json-v1
// (properties, add_test locations, tests without program), progress lines (every status, split result lines),
// test selection with -R, JUnit reports, outcomes under the debugger and the environment of debugged programs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ct = require('../../out/core/CTest');

const root = 'C:/work/probe';
const list = {
  kind: 'ctestInfo', version: { major: 1, minor: 0 },
  backtraceGraph: {
    commands: ['add_test'], files: [`${root}/CMakeLists.txt`, `${root}/sub/CMakeLists.txt`],
    nodes: [{ file: 0 }, { command: 0, file: 0, line: 5, parent: 0 }, { file: 0 }, { command: 0, file: 0, line: 10, parent: 2 }, { file: 0 },
      { command: 0, file: 0, line: 12, parent: 4 }, { file: 1 }, { command: 0, file: 1, line: 2, parent: 6 }, { file: 0 }, { command: 0, file: 0, line: 16, parent: 8 }]
  },
  tests: [
    { backtrace: 1, command: [`${root}/build/Debug/tool.exe`, 'pass'], config: 'Debug', name: 'passes', properties: [{ name: 'WORKING_DIRECTORY', value: `${root}/build` }] },
    { backtrace: 3, command: [`${root}/build/Debug/tool.exe`, 'fail'], config: 'Debug', name: 'inverted',
      properties: [{ name: 'DISABLED', value: true }, { name: 'LABELS', value: ['fast', 'unit'] }, { name: 'WILL_FAIL', value: true }, { name: 'WORKING_DIRECTORY', value: `${root}/build` }] },
    { backtrace: 5, command: [`${root}/build/Debug/tool.exe`, 'skip'], config: 'Debug', name: 'skipped',
      properties: [{ name: 'SKIP_RETURN_CODE', value: 77 }, { name: 'PASS_REGULAR_EXPRESSION', value: ['ok'] }, { name: 'WORKING_DIRECTORY', value: `${root}/build` }] },
    { backtrace: 7, command: ['C:/Program Files/CMake/bin/cmake.exe', '-E', 'echo', 'hi'], config: 'Debug', name: 'with space+x.y (1)',
      properties: [{ name: 'ENVIRONMENT', value: ['A=1', 'OTHER=a=b'] }, { name: 'ENVIRONMENT_MODIFICATION', value: ['PATH=path_list_prepend:C:/bin', 'A=string_append:x'] },
        { name: 'WORKING_DIRECTORY', value: `${root}/build/sub` }] },
    { backtrace: 9, config: 'Debug', name: 'missing', properties: [{ name: 'WORKING_DIRECTORY', value: `${root}/build` }] }
  ]
};

test('Test list: numbers, programs, properties and add_test locations', () => {
  const tests = ct.parseCTestList(JSON.stringify(list));
  assert.deepEqual(tests.map(t => [t.number, t.name, t.file && path.basename(path.dirname(t.file)), t.line]),
    [[1, 'passes', 'probe', 5], [2, 'inverted', 'probe', 10], [3, 'skipped', 'probe', 12], [4, 'with space+x.y (1)', 'sub', 2], [5, 'missing', 'probe', 16]]);
  const [passes, inverted, skipped, spaced, missing] = tests;
  assert.deepEqual(passes.command, [`${root}/build/Debug/tool.exe`, 'pass']);
  assert.equal(passes.workingDirectory, path.normalize(`${root}/build`));
  assert.deepEqual([passes.disabled, passes.willFail, passes.skipReturnCode, passes.checksOutput, passes.labels], [false, false, undefined, false, []]);
  assert.deepEqual([inverted.disabled, inverted.willFail, inverted.labels], [true, true, ['fast', 'unit']]);
  assert.deepEqual([skipped.skipReturnCode, skipped.checksOutput], [77, true]);
  assert.deepEqual(spaced.environment, [{ name: 'A', value: '1' }, { name: 'OTHER', value: 'a=b' }]);
  assert.deepEqual(spaced.environmentModification, ['PATH=path_list_prepend:C:/bin', 'A=string_append:x']);
  assert.equal(spaced.workingDirectory, path.normalize(`${root}/build/sub`));
  assert.deepEqual(missing.command, [], 'no program in this configuration');
  assert.throws(() => ct.parseCTestList('CMake Error: something went wrong\n'), /something went wrong/);
  assert.deepEqual(ct.parseCTestList(JSON.stringify({ kind: 'ctestInfo', version: { major: 1 }, backtraceGraph: { commands: [], files: [], nodes: [] }, tests: [] })), []);
});

test('Progress lines: start, every status, durations and result lines split by required expressions', () => {
  assert.deepEqual(ct.parseCTestLine('    Start 3: with space+x.y (1)'), { kind: 'start', number: 3, name: 'with space+x.y (1)' });
  const result = line => {
    const parsed = ct.parseCTestLine(line);
    return parsed && [parsed.number, parsed.name, parsed.outcome, parsed.status, parsed.duration];
  };
  assert.deepEqual(result('1/8 Test #1: passes ...........................   Passed    0.02 sec'), [1, 'passes', 'passed', 'Passed', 20]);
  assert.deepEqual(result('2/8 Test #2: fails ............................***Failed    0.01 sec'), [2, 'fails', 'failed', 'Failed', 10]);
  assert.deepEqual(result('3/8 Test #3: with space+x.y (1) ...............   Passed    0.01 sec'), [3, 'with space+x.y (1)', 'passed', 'Passed', 10]);
  assert.deepEqual(result('4/8 Test #4: disabled .........................***Not Run (Disabled)   0.00 sec'), [4, 'disabled', 'skipped', 'Not Run (Disabled)', 0]);
  assert.deepEqual(result('6/8 Test #6: skipped ..........................***Skipped   0.01 sec'), [6, 'skipped', 'skipped', 'Skipped', 10]);
  assert.deepEqual(result('8/8 Test #8: missing ..........................***Not Run   0.00 sec'), [8, 'missing', 'notRun', 'Not Run', 0]);
  assert.deepEqual(result('1/3 Test #3: slow .............................***Timeout   1.02 sec'), [3, 'slow', 'failed', 'Timeout', 1020]);
  assert.deepEqual(result('2/3 Test #5: crash ............................***Exception: SegFault  0.05 sec'), [5, 'crash', 'failed', 'Exception: SegFault', 50]);
  assert.deepEqual(result('3/3 Test #5: failregex ........................***Failed  Error regular expression found in output. Regex=[bad]  0.03 sec'),
    [5, 'failregex', 'failed', 'Failed  Error regular expression found in output. Regex=[bad]', 30]);
  // Names as long as the padding, and names that contain a status word.
  assert.deepEqual(result('2/3 Test #2: abcdefghijabcdefghijabcdefghijabcdefghij_long_name_beyond ...***Failed    0.03 sec').slice(0, 3),
    [2, 'abcdefghijabcdefghijabcdefghijabcdefghij_long_name_beyond', 'failed']);
  assert.deepEqual(result('3/3 Test #3: x Passed y ..................................................***Failed    0.03 sec').slice(0, 3), [3, 'x Passed y', 'failed']);
  for (const line of ['Test project C:/work/probe/build', '71% tests passed, 2 tests failed out of 7', '\t  2 - fails (Failed)', 'failure detail', ''])
    assert.equal(ct.parseCTestLine(line), undefined, line);

  // Required regular expressions end with line breaks: ctest splits the result line.
  const lines = new ct.CTestLines();
  const out = ['    Start 4: badregex', '2/3 Test #4: badregex .........................***Failed  Required regular expression not found. Regex=[nope', ']  0.03 sec',
    'ok', '    Start 6: two', '3/3 Test #6: two ...***Failed  Required regular expression not found. Regex=[a', 'b', ']  0.01 sec', 'done'].flatMap(line => lines.push(line));
  assert.deepEqual([...out, ...lines.flush()].map(line => ct.parseCTestLine(line)?.status ?? line), ['    Start 4: badregex',
    'Failed  Required regular expression not found. Regex=[nope]', 'ok', '    Start 6: two', 'Failed  Required regular expression not found. Regex=[a; b]', 'done']);
  assert.deepEqual([ct.parseCTestLine(out[1]).number, ct.parseCTestLine(out[1]).duration, ct.parseCTestLine(out[4]).number], [4, 30, 6]);
  // A line that only looks like the start of a result is given back at the end.
  const broken = new ct.CTestLines();
  assert.deepEqual(broken.push('1/1 Test #1: cut ...***Failed  Regex=[x'), []);
  assert.deepEqual(broken.flush(), ['1/1 Test #1: cut ...***Failed  Regex=[x']);
});

test('Selection: exact -R expressions, groups for long command lines, run arguments and JUnit support', () => {
  const names = ['with space+x.y (1)', 'a|b', 'c[0]', 'd^$', 'plain'];
  const regex = ct.ctestRegex(names);
  assert.equal(ct.ctestRegex(['with space+x.y (1)', 'fails']), '^(with space\\+x\\.y \\(1\\)|fails)$');
  const expression = new RegExp(regex);
  for (const name of names) assert.ok(expression.test(name), name);
  for (const name of ['with space+x.y (1)x', 'a', 'b', 'c0', 'xplain']) assert.ok(!expression.test(name), name);
  const many = Array.from({ length: 500 }, (_, i) => `suite.test_${i}`);
  const groups = ct.nameGroups(many, 1000);
  assert.ok(groups.length > 1);
  assert.deepEqual(groups.flat(), many);
  for (const group of groups) assert.ok(ct.ctestRegex(group).length <= 1000 + 4, 'escaped expression within the limit');
  assert.deepEqual(ct.nameGroups([]), []);
  assert.deepEqual(ct.ctestRunArguments('Release'), ['-C', 'Release', '--output-on-failure']);
  assert.deepEqual(ct.ctestRunArguments('Debug', { names: ['a.b'], junit: 'C:/b/j.xml' }), ['-C', 'Debug', '--output-on-failure', '-R', '^(a\\.b)$', '--output-junit', 'C:/b/j.xml']);
  assert.deepEqual(ct.ctestListArguments('Debug'), ['-C', 'Debug', '--show-only=json-v1']);
  assert.deepEqual(['3.20.6', '3.21.0', '4.4.4', '10.0', '', undefined].map(ct.supportsJUnit), [false, true, true, true, false, false]);
});

test('JUnit reports: statuses, failure and skip messages, output with entities and CDATA', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="(empty)" tests="5" failures="1" disabled="1" skipped="2" hostname="" time="0" timestamp="2026-12-30T20:00:36">
	<testcase name="passes" classname="passes" time="0.0158024" status="run">
		<properties/>
		<system-out>mode pass
</system-out>
	</testcase>
	<testcase name="fails" classname="fails" time="0.0117659" status="fail">
		<failure message="Failed"/>
		<properties/>
		<system-out>&lt;bad &amp; worse&gt; &#233;&#x4e2d;&#xFFFFFFF;
</system-out>
	</testcase>
	<testcase name="with space+x.y (1)" classname="with space+x.y (1)" time="0" status="disabled">
		<properties/>
		<system-out>Disabled</system-out>
	</testcase>
	<testcase name="skipped" classname="skipped" time="0.0117838" status="notrun">
		<skipped message="SKIP_RETURN_CODE=77"/>
		<properties/>
		<system-out><![CDATA[raw <xml> &amp; text]]></system-out>
	</testcase>
	<testcase name="q&quot;uote" classname="q" time="0" status="notrun">
		<skipped message="Unable to find executable"/>
		<properties/>
		<system-out>Unable to find executable: does_not_exist</system-out>
	</testcase>
</testsuite>`;
  assert.deepEqual(ct.parseCTestJUnit(xml), [
    { name: 'passes', status: 'run', message: undefined, output: 'mode pass\n' },
    { name: 'fails', status: 'fail', message: 'Failed', output: '<bad & worse> é中&#xFFFFFFF;\n' },
    { name: 'with space+x.y (1)', status: 'disabled', message: undefined, output: 'Disabled' },
    { name: 'skipped', status: 'notrun', message: 'SKIP_RETURN_CODE=77', output: 'raw <xml> &amp; text' },
    { name: 'q"uote', status: 'notrun', message: 'Unable to find executable', output: 'Unable to find executable: does_not_exist' }
  ]);
  assert.deepEqual(ct.parseCTestJUnit('<testsuite/>'), []);
});

test('Outcome under the debugger: exit code, SKIP_RETURN_CODE and WILL_FAIL', () => {
  const plain = { skipReturnCode: undefined, willFail: false };
  assert.deepEqual([0, 1, 3, -1073741819].map(code => ct.exitOutcome(plain, code)), ['passed', 'failed', 'failed', 'failed']);
  const skipping = { skipReturnCode: 77, willFail: false };
  assert.deepEqual([0, 77, 1].map(code => ct.exitOutcome(skipping, code)), ['passed', 'skipped', 'failed']);
  const inverted = { skipReturnCode: 77, willFail: true };
  assert.deepEqual([0, 3, 77].map(code => ct.exitOutcome(inverted, code)), ['failed', 'passed', 'skipped']);
});

test('Environment of debugged programs: ENVIRONMENT, then ENVIRONMENT_MODIFICATION, as ctest applies them', () => {
  const of = (environment, environmentModification) => ({ environment, environmentModification });
  const current = { Path: 'C:\\Windows', KEEP: 'same', GONE: 'x' };
  // Windows names are case-insensitive: Path is PATH; only differences from the current environment are listed.
  assert.deepEqual(ct.testEnvironment(of([{ name: 'A', value: '1' }], ['PATH=path_list_prepend:C:/bin', 'A=string_append:x', 'GONE=unset:', 'NEW=cmake_list_append:v']),
    { ...current, VSLANG: '1033' }, current, 'win32'), [
    { name: 'Path', value: 'C:/bin;C:\\Windows' }, { name: 'VSLANG', value: '1033' }, { name: 'A', value: '1x' }, { name: 'NEW', value: 'v' }, { name: 'GONE', value: '' }
  ]);
  // reset goes back to the value after ENVIRONMENT; after unset, an operation starts again from that value.
  const linux = ct.testEnvironment(of([{ name: 'V', value: 'base' }], ['V=set:one', 'V=reset:', 'V=string_prepend:pre-', 'L=unset:', 'L=path_list_append:/x',
    'C=cmake_list_prepend:a', 'C=cmake_list_prepend:b', 'S=set:a=b', 'bad entry', 'Z=unknown_op:1']), { L: '/usr/lib', path: 'p' }, { L: '/usr/lib', path: 'p' }, 'linux');
  assert.deepEqual(linux, [{ name: 'L', value: '/usr/lib:/x' }, { name: 'V', value: 'pre-base' }, { name: 'C', value: 'b;a' }, { name: 'S', value: 'a=b' }]);
  assert.deepEqual(ct.testEnvironment(of([], []), { A: '1' }, { A: '1' }, 'linux'), []);
});

test('CMake projects with tests: enable_testing() or include(CTest) at the top level', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-ctest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  };
  assert.ok(ct.cmakeEnablesTesting(write('a.txt', 'project(A)\nenable_testing()\n')));
  assert.ok(ct.cmakeEnablesTesting(write('b.txt', 'project(B)\n  include( CTest )\n')));
  assert.ok(ct.cmakeEnablesTesting(write('c.txt', 'project(C)\nENABLE_TESTING ()\n')));
  assert.ok(!ct.cmakeEnablesTesting(write('d.txt', 'project(D)\n# enable_testing()\nmessage("include(CTest)")\n')));
  assert.ok(!ct.cmakeEnablesTesting(write('e.txt', 'project(E)\nadd_executable(e main.c)\n')));
  assert.ok(!ct.cmakeEnablesTesting(path.join(dir, 'missing.txt')));
});
