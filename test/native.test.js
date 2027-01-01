// Real builds of folder projects with the tools installed on this machine (each test is skipped when its tools are
// missing): CMake with its default generator (Visual Studio + MSVC on Windows) and its CTest tests as the Test
// Explorer runs them, CMake + Ninja in the Visual Studio developer environment, a hand-written build.ninja, an NMake
// makefile, compiler errors in the Problems format, cancellation of the whole process tree and tools that cannot be
// started. Only temporary folders are used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const bs = require('../out/core/BuildSystems');
const ct = require('../out/core/CTest');
const { check } = require('../out/core/Cli');
const { parseBuildLine, CMakeMessages } = require('../out/core/BuildOutput');

let discovered;
const tools = async () => discovered ??= await bs.discoverTools();
const vcvars = async () => (await bs.visualStudioInstallations()).find(installation => installation.vcvars)?.vcvars;

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-native-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

// Runs a plan like the extension does, collecting the output lines and the problems it reports.
async function execute(project, action, options = {}) {
  const steps = bs.planFolderAction(project, action, { tools: await tools(), ...options });
  const lines = [];
  const problems = [];
  const cmake = new CMakeMessages(project.directory);
  const code = await bs.runSteps(steps, {
    signal: options.signal,
    onLine: (line, step) => {
      lines.push(line);
      const problem = parseBuildLine(line, path.join(step.cwd, path.basename(project.file))) ?? cmake.push(line);
      if (problem) problems.push(problem);
    }
  });
  const last = cmake.end();
  if (last) problems.push(last);
  return { code, lines, problems, steps, log: lines.slice(-40).join('\n') };
}

const hello = {
  'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.20)\nproject(Hello CXX)\nadd_library(core STATIC core.cpp)\nadd_executable(hello main.cpp)\n' +
    'target_link_libraries(hello PRIVATE core)\nenable_testing()\nadd_test(NAME hello COMMAND hello)\n',
  'core.cpp': 'int answer() { return 42; }\n',
  'main.cpp': '#include <cstdio>\nint answer();\nint main() { std::printf("Hello from MS Solution Manager %d\\n", answer()); return 0; }\n'
};

test('CMake (default generator): configure, File API targets, build, run, CTest, compiler errors, clean', async t => {
  const all = await tools();
  if (!all.cmake) return t.skip('CMake is not installed');
  if (process.platform === 'win32' && !await vcvars()) return t.skip('MSVC is not installed');
  const root = fixture(t, hello);
  const project = bs.folderProject(root);
  assert.deepEqual([project.id, project.buildSystem], ['cmake', 'cmake']);
  assert.equal((await bs.listTargets(project, { tools: all })).configured, false);

  let result = await execute(project, 'build');
  assert.equal(result.code, 0, result.log);
  assert.deepEqual(result.steps.map(s => s.args[0]), ['-S', '--build'], 'configure first, then build');
  const list = await bs.listTargets(project, { tools: all });
  assert.equal(list.configured, true);
  assert.equal(list.problem, undefined);
  assert.deepEqual(list.targets.map(target => [target.name, target.type]).sort(), [['core', 'static-library'], ['hello', 'executable']]);
  const target = list.targets.find(entry => entry.name === 'hello');
  assert.ok(target.sources.some(file => path.basename(file) === 'main.cpp'));
  assert.ok(target.compileGroups.length && target.compileGroups[0].language === 'CXX');
  const program = bs.targetProgram(target);
  assert.ok(program && fs.existsSync(program), `${program} exists`);
  assert.match(execFileSync(program, { encoding: 'utf8' }), /Hello from MS Solution Manager 42/);

  result = await execute(project, 'test');
  assert.equal(result.code, 0, result.log);
  assert.ok(result.lines.some(line => /100% tests passed/.test(line)), result.log);

  // Apple's make (GNU make 3.81) compares whole seconds: the edit must be at least one second newer than the objects.
  await new Promise(resolve => setTimeout(resolve, 1100));
  fs.writeFileSync(path.join(root, 'main.cpp'), '#include <cstdio>\nint main() {\n  return undefined_symbol;\n}\n');
  result = await execute(project, 'build');
  assert.notEqual(result.code, 0);
  const problem = result.problems.find(entry => entry.severity === 'error' && path.basename(entry.file) === 'main.cpp');
  assert.ok(problem, result.log);
  assert.equal(problem.line, 2);

  fs.writeFileSync(path.join(root, 'CMakeLists.txt'), hello['CMakeLists.txt'].replace('add_executable(hello main.cpp)', 'add_executable(hello missing.cpp)'));
  result = await execute(project, 'configure');
  assert.notEqual(result.code, 0);
  const cmakeProblem = result.problems.find(entry => path.basename(entry.file) === 'CMakeLists.txt' && entry.severity === 'error');
  assert.ok(cmakeProblem, result.log);
  assert.equal(cmakeProblem.line, 3, 'add_executable line');
  assert.match(cmakeProblem.message, /missing\.cpp/);

  fs.writeFileSync(path.join(root, 'CMakeLists.txt'), hello['CMakeLists.txt']);
  fs.writeFileSync(path.join(root, 'main.cpp'), hello['main.cpp']);
  assert.equal((await execute(project, 'build')).code, 0);
  result = await execute(project, 'clean');
  assert.equal(result.code, 0, result.log);
  assert.ok(!fs.existsSync(program), 'clean removes the executable');
});

test('CTest in the Test Explorer: test list, progress lines, -R selection, JUnit report and the environment of debugged programs', async t => {
  const all = await tools();
  if (!all.cmake || !all.ctest) return t.skip('CMake is not installed');
  if (process.platform === 'win32' && !await vcvars()) return t.skip('MSVC is not installed');
  const root = fixture(t, {
    'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.22)\nproject(Checks C)\nenable_testing()\nadd_executable(tool tool.c)\n' +
      'add_test(NAME passes COMMAND tool pass)\nadd_test(NAME fails COMMAND tool fail)\nadd_test(NAME "with space+x.y (1)" COMMAND tool pass)\n' +
      'add_test(NAME disabled COMMAND tool pass)\nset_tests_properties(disabled PROPERTIES DISABLED TRUE)\n' +
      'add_test(NAME inverted COMMAND tool fail)\nset_tests_properties(inverted PROPERTIES WILL_FAIL TRUE LABELS "unit;fast")\n' +
      'add_test(NAME skipped COMMAND tool skip)\nset_tests_properties(skipped PROPERTIES SKIP_RETURN_CODE 77)\n' +
      'add_test(NAME env COMMAND tool env)\nset_tests_properties(env PROPERTIES ENVIRONMENT "PROBE_VALUE=4" ' +
      'ENVIRONMENT_MODIFICATION "PROBE_VALUE=string_append:2;PROBE_LIST=path_list_prepend:first")\n' +
      'add_test(NAME regex COMMAND tool pass)\nset_tests_properties(regex PROPERTIES PASS_REGULAR_EXPRESSION "nope")\n' +
      'add_test(NAME missing COMMAND does_not_exist)\n',
    'tool.c': '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\nint main(int argc, char **argv) {\n' +
      '  const char *mode = argc > 1 ? argv[1] : "pass";\n  printf("mode %s\\n", mode);\n' +
      '  if (!strcmp(mode, "fail")) { fprintf(stderr, "failure <detail> & more\\n"); return 3; }\n  if (!strcmp(mode, "skip")) return 77;\n' +
      '  if (!strcmp(mode, "env")) { const char *v = getenv("PROBE_VALUE"), *l = getenv("PROBE_LIST");\n' +
      '    printf("env %s %s\\n", v ? v : "-", l ? l : "-"); return v && !strcmp(v, "42") ? 0 : 1; }\n  return 0;\n}\n'
  });
  const project = bs.folderProject(root);
  assert.ok(ct.cmakeEnablesTesting(project.file));
  const built = await execute(project, 'build');
  assert.equal(built.code, 0, built.log);
  const options = { tools: all };
  const listing = bs.ctestStep(project, ct.ctestListArguments('Debug'), options);
  const tests = ct.parseCTestList(await check(listing.command, listing.args, listing.cwd));
  assert.deepEqual(tests.map(entry => [entry.number, entry.name]), [[1, 'passes'], [2, 'fails'], [3, 'with space+x.y (1)'], [4, 'disabled'], [5, 'inverted'],
    [6, 'skipped'], [7, 'env'], [8, 'regex'], [9, 'missing']]);
  assert.deepEqual(tests.map(entry => entry.line), [5, 6, 7, 8, 10, 12, 14, 16, 18], 'add_test lines');
  assert.ok(tests.every(entry => path.basename(entry.file) === 'CMakeLists.txt'));
  const env = tests[6];
  assert.deepEqual([tests[3].disabled, tests[4].willFail, tests[4].labels, tests[5].skipReturnCode, tests[7].checksOutput], [true, true, ['fast', 'unit'], 77, true]);
  assert.deepEqual(env.environmentModification, ['PROBE_VALUE=string_append:2', 'PROBE_LIST=path_list_prepend:first']);
  assert.deepEqual(tests[8].command, [], 'no program');

  // Runs ctest like the Test Explorer: outcomes from the progress lines, output from the JUnit report.
  const ctestRun = async (names, junit) => {
    const step = bs.ctestStep(project, ct.ctestRunArguments('Debug', { names, junit }), options);
    const lines = new ct.CTestLines();
    const results = new Map();
    const output = [];
    const code = await bs.runSteps([step], {
      onLine: line => lines.push(line).forEach(complete => {
        output.push(complete);
        const progress = ct.parseCTestLine(complete);
        if (progress?.kind === 'result') results.set(progress.number, progress);
      })
    });
    return { code, results, log: output.join('\n') };
  };
  const junit = path.join(root, 'build', 'Testing', 'Temporary', 'MS.junit.xml');
  let result = await ctestRun(undefined, ct.supportsJUnit(all.ctest.version) ? junit : undefined);
  assert.equal(result.code, 8, result.log);
  assert.deepEqual([...result.results.values()].map(entry => [entry.number, entry.outcome]), [[1, 'passed'], [2, 'failed'], [3, 'passed'], [4, 'skipped'],
    [5, 'passed'], [6, 'skipped'], [7, 'passed'], [8, 'failed'], [9, 'notRun']], result.log);
  assert.equal(result.results.get(8).status, 'Failed  Required regular expression not found. Regex=[nope]');
  if (ct.supportsJUnit(all.ctest.version)) {
    const reports = ct.parseCTestJUnit(fs.readFileSync(junit, 'utf8'));
    assert.deepEqual(reports.map(report => [report.name, report.status]), [['passes', 'run'], ['fails', 'fail'], ['with space+x.y (1)', 'run'], ['disabled', 'disabled'],
      ['inverted', 'run'], ['skipped', 'notrun'], ['env', 'run'], ['regex', 'fail'], ['missing', 'notrun']]);
    assert.match(reports[1].output, /failure <detail> & more/);
    assert.equal(reports[5].message, 'SKIP_RETURN_CODE=77');
    assert.match(reports[6].output, /env 42 first/);
  }
  // Only the selected tests run, names with regular expression characters included.
  result = await ctestRun(ct.nameGroups(['with space+x.y (1)', 'fails'])[0]);
  assert.deepEqual([...result.results.keys()].sort(), [2, 3], result.log);

  // Under the debugger, the program gets the environment that ctest gives it.
  const variables = { ...process.env, ...Object.fromEntries(ct.testEnvironment(env, process.env).map(variable => [variable.name, variable.value])) };
  const [program, ...args] = env.command;
  assert.match(execFileSync(program, args, { cwd: env.workingDirectory, env: variables, encoding: 'utf8' }), /env 42 first/);
  assert.equal(ct.exitOutcome(tests[5], 77), 'skipped');
});

test('CMake + Ninja + MSVC in the Visual Studio developer environment, configuration change', async t => {
  if (process.platform !== 'win32') return t.skip('Windows only');
  const all = await tools();
  const script = await vcvars();
  if (!all.cmake || !all.ninja || !script) return t.skip('CMake, Ninja or MSVC is not installed');
  const environment = await bs.developerEnvironment(script, bs.vcvarsArchitecture());
  const key = name => Object.keys(environment).find(entry => entry.toUpperCase() === name);
  assert.ok(environment[key('VCTOOLSINSTALLDIR')], 'VCToolsInstallDir');
  assert.ok(environment[key('INCLUDE')] && environment[key('LIB')], 'INCLUDE and LIB');
  assert.equal(await bs.developerEnvironment(script, bs.vcvarsArchitecture()), environment, 'computed once');

  const root = fixture(t, hello);
  const project = bs.folderProject(root);
  const settings = { generator: 'Ninja', configuration: 'Release' };
  let result = await execute(project, 'build', { settings });
  assert.equal(result.code, 0, result.log);
  assert.equal(result.steps[0].developer, bs.vcvarsArchitecture());
  assert.equal(bs.readCMakeCache(path.join(root, 'build')).CMAKE_GENERATOR, 'Ninja');
  let list = await bs.listTargets(project, { tools: all, settings });
  assert.equal(list.compilers.CXX.id, 'MSVC');
  assert.equal(list.generator, 'Ninja');
  const program = bs.targetProgram(list.targets.find(entry => entry.name === 'hello'));
  assert.match(execFileSync(program, { encoding: 'utf8' }), /Hello from MS Solution Manager 42/);

  result = await execute(project, 'build', { settings: { ...settings, configuration: 'Debug' } });
  assert.equal(result.code, 0, result.log);
  assert.ok(result.steps[0].args.includes('-DCMAKE_BUILD_TYPE=Debug'), 'configured again for Debug');
  assert.equal(bs.readCMakeCache(path.join(root, 'build')).CMAKE_BUILD_TYPE, 'Debug');
  list = await bs.listTargets(project, { tools: all, settings: { ...settings, configuration: 'Debug' } });
  assert.ok(list.targets.some(entry => entry.name === 'hello'));
});

// The CMake Project template (New CMake Project) as generated: configured with its preset (Ninja and MSVC in the
// developer environment on Windows), built, its CTest test passing and its program printing the greeting.
test('CMake Project template: preset configure, build, CTest and run', async t => {
  const all = await tools();
  const windows = process.platform === 'win32';
  if (!all.cmake || !all.ninja || windows && !await vcvars()) return t.skip('CMake, Ninja or MSVC is not installed');
  const { cmakeProject } = require('../out/core/Templates');
  const root = fixture(t, cmakeProject('Gauge'));
  const project = bs.folderProject(root);
  const presets = bs.readCMakePresets(root);
  const settings = { preset: windows ? 'x64-debug' : process.platform === 'darwin' ? 'macos-debug' : 'linux-debug' };
  const result = await execute(project, 'test', { settings, presets });
  assert.equal(result.code, 0, result.log);
  assert.ok(result.lines.some(line => /100% tests passed/.test(line)), result.log);
  assert.equal(bs.readCMakeCache(path.join(root, 'out', 'build', settings.preset)).CMAKE_GENERATOR, 'Ninja');
  const list = await bs.listTargets(project, { tools: all, settings, presets });
  assert.deepEqual(list.targets.filter(entry => entry.type === 'executable').map(entry => entry.name).sort(), ['Gauge', 'Gauge_tests']);
  if (windows) assert.equal(list.compilers.CXX.id, 'MSVC');
  const program = bs.targetProgram(list.targets.find(entry => entry.name === 'Gauge'));
  assert.equal(execFileSync(program, ['VS Code'], { encoding: 'utf8' }).trim(), 'Hello, VS Code!');
});

test('Ninja: a hand-written build.ninja compiled by MSVC, its targets and clean', async t => {
  if (process.platform !== 'win32') return t.skip('Windows only');
  const all = await tools();
  if (!all.ninja || !await vcvars()) return t.skip('Ninja or MSVC is not installed');
  const root = fixture(t, {
    'build.ninja': 'rule cc\n  command = cl /nologo /EHsc $in /Fe$out\n  description = CC $out\nbuild hello.exe: cc hello.cpp\ndefault hello.exe\n',
    'hello.cpp': '#include <cstdio>\nint main() { std::puts("ninja ok"); }\n'
  });
  const project = bs.folderProject(root);
  assert.equal(project.id, 'ninja');
  let result = await execute(project, 'build');
  assert.equal(result.code, 0, result.log);
  assert.match(execFileSync(path.join(root, 'hello.exe'), { encoding: 'utf8' }), /ninja ok/);
  const list = await bs.listTargets(project, { tools: all });
  assert.deepEqual(list.targets.map(target => [target.name, target.type]), [['hello.exe', 'executable']]);
  result = await execute(project, 'clean');
  assert.equal(result.code, 0, result.log);
  assert.ok(!fs.existsSync(path.join(root, 'hello.exe')));
});

test('NMake: a Windows makefile built by nmake in the developer environment, errors and clean', async t => {
  if (process.platform !== 'win32') return t.skip('Windows only');
  if (!await vcvars()) return t.skip('MSVC is not installed');
  const root = fixture(t, {
    Makefile: '!IFNDEF CFG\nCFG=Release\n!ENDIF\n\nall: hello.exe\n\nhello.exe: hello.c\n\tcl /nologo hello.c /Fehello.exe\n\nclean:\n\t-del /q hello.exe hello.obj 2>nul\n',
    'hello.c': '#include <stdio.h>\nint main(void) { puts("nmake ok"); return 0; }\n'
  });
  const project = bs.folderProject(root);
  assert.equal(project.id, 'make');
  let result = await execute(project, 'build');
  assert.equal(result.code, 0, result.log);
  assert.deepEqual(result.steps.map(step => step.tool), ['nmake']);
  assert.match(execFileSync(path.join(root, 'hello.exe'), { encoding: 'utf8' }), /nmake ok/);
  result = await execute(project, 'clean');
  assert.equal(result.code, 0, result.log);
  assert.ok(!fs.existsSync(path.join(root, 'hello.exe')));
  fs.writeFileSync(path.join(root, 'hello.c'), 'int main(void) {\n  return missing;\n}\n');
  result = await execute(project, 'build');
  assert.notEqual(result.code, 0);
  const problem = result.problems.find(entry => path.basename(entry.file) === 'hello.c' && entry.code === 'C2065');
  assert.ok(problem, result.log);
  assert.equal(problem.line, 1);
});

test('Cancelling stops the whole process tree; tools that cannot start are reported as missing', async t => {
  const root = fixture(t, {});
  const pidFile = path.join(root, 'grandchild.pid');
  const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); console.log('started'); setInterval(() => {}, 1000);`;
  const controller = new AbortController();
  const lines = [];
  const started = Date.now();
  const code = await bs.runSteps([
    { tool: 'make', command: process.execPath, args: ['-e', script], cwd: root },
    { tool: 'make', command: process.execPath, args: ['-e', 'console.log("second step")'], cwd: root }
  ], { signal: controller.signal, onLine: line => {
    lines.push(line);
    if (line === 'started') setTimeout(() => controller.abort(), 300);
  } });
  assert.equal(code, -1);
  assert.ok(Date.now() - started < 30000);
  assert.deepEqual(lines, ['started'], 'the next step does not run');
  const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try { process.kill(grandchild, 0); await new Promise(resolve => setTimeout(resolve, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the grandchild process was stopped');

  await assert.rejects(bs.runSteps([{ tool: 'make', command: path.join(root, 'no-such-make.exe'), args: [], cwd: root }], { onLine() {} }),
    error => error instanceof bs.MissingToolError && error.tool === 'make');
  const all = await tools();
  if (!all.make) {
    fs.writeFileSync(path.join(root, 'Makefile'), 'all:\n\techo ok\n');
    assert.throws(() => bs.planFolderAction(bs.folderProject(root), 'build', { tools: all }), error => error instanceof bs.MissingToolError);
  }
});
