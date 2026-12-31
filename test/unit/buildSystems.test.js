// Native build systems (src/core/BuildSystems.ts) and build output parsing (src/core/BuildOutput.ts): tool discovery,
// missing-tool guidance, CMake presets / cache / File API, command plans of CMake, Meson, Ninja, GNU Make and NMake
// projects, makefile and ninja targets, GCC/Clang and CMake diagnostics. Fake tools and temporary folders only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bs = require('../../out/core/BuildSystems');
const { parseBuildLine, CMakeMessages, trackMakeDirectory, createdPackage } = require('../../out/core/BuildOutput');

const temp = t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};
const write = (root, relative, content = '') => {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};
const fake = tool => ({ tool, path: `/tools/${tool}`, source: 'path' });
const tools = { cmake: fake('cmake'), ctest: fake('ctest'), ninja: fake('ninja'), make: fake('make'), meson: fake('meson') };

test('Tool discovery: settings, PATH, tools bundled with Visual Studio, standard folders', () => {
  const vs = 'C:\\VS\\18\\Common7\\IDE\\CommonExtensions\\Microsoft\\CMake';
  const files = new Set(['C:\\bin\\cmake.exe', 'C:\\msys64\\usr\\bin\\make.exe', `${vs}\\Ninja\\ninja.exe`, `${vs}\\CMake\\bin\\ctest.exe`,
    'C:\\Program Files\\Meson\\meson.exe', 'D:\\custom\\cmake.exe', 'D:\\custom\\ctest.exe']);
  const windows = { platform: 'win32', env: { Path: 'C:\\Windows;"C:\\bin"', ProgramFiles: 'C:\\Program Files' }, visualStudio: ['C:\\VS\\18'], exists: f => files.has(f) };
  assert.deepEqual(bs.findTool('cmake', windows), { tool: 'cmake', path: 'C:\\bin\\cmake.exe', source: 'path' });
  assert.deepEqual(bs.findTool('ninja', windows), { tool: 'ninja', path: `${vs}\\Ninja\\ninja.exe`, source: 'visual-studio' });
  assert.equal(bs.findTool('ctest', windows).path, `${vs}\\CMake\\bin\\ctest.exe`);
  assert.deepEqual(bs.findTool('make', windows), { tool: 'make', path: 'C:\\msys64\\usr\\bin\\make.exe', source: 'standard' });
  assert.equal(bs.findTool('meson', windows).path, 'C:\\Program Files\\Meson\\meson.exe');
  // A drlove.<tool>Path setting wins, and is never replaced by another copy when its file is missing.
  const custom = { ...windows, overrides: { cmake: 'D:\\custom\\cmake.exe' } };
  assert.deepEqual(bs.findTool('cmake', custom), { tool: 'cmake', path: 'D:\\custom\\cmake.exe', source: 'setting' });
  assert.equal(bs.findTool('ctest', custom).path, 'D:\\custom\\ctest.exe', 'ctest comes with the configured cmake');
  assert.equal(bs.findTool('cmake', { ...windows, overrides: { cmake: 'D:\\missing\\cmake.exe' } }), undefined);
  // Elsewhere: no .exe, alternative names (gmake), folders that desktop sessions miss in PATH.
  const linux = { platform: 'linux', env: { PATH: '/usr/bin:/opt/bin' }, exists: f => f === '/opt/bin/gmake' || f === '/usr/local/bin/cmake' };
  assert.equal(bs.findTool('make', linux).path, '/opt/bin/gmake');
  assert.deepEqual(bs.findTool('cmake', linux), { tool: 'cmake', path: '/usr/local/bin/cmake', source: 'standard' });
  assert.equal(bs.findTool('ninja', linux), undefined);
  assert.equal(bs.toolSetting('ctest'), 'drlove.cmakePath');
});

test('Missing tools: install guidance per platform and the setting to use', t => {
  assert.match(bs.missingToolMessage('cmake', 'win32'), /winget install Kitware\.CMake.*C\+\+ CMake tools for Windows.*drlove\.cmakePath/);
  assert.match(bs.missingToolMessage('ninja', 'win32'), /Ninja-build\.Ninja.*drlove\.ninjaPath/);
  assert.match(bs.missingToolMessage('make', 'linux'), /build-essential.*drlove\.makePath/);
  assert.match(bs.missingToolMessage('make', 'darwin'), /xcode-select --install/);
  assert.match(bs.missingToolMessage('make', 'win32'), /ezwinports\.make.*pacman -S make/);
  assert.match(bs.missingToolMessage('meson', 'linux'), /pip install meson.*drlove\.mesonPath/);
  assert.match(bs.missingToolMessage('nmake', 'win32'), /Desktop development with C\+\+/);
  assert.equal(bs.missingToolMessage('cmake', 'win32', 'D:\\x\\cmake.exe'), 'drlove.cmakePath points to a file that does not exist: D:\\x\\cmake.exe');
  const root = temp(t);
  write(root, 'CMakeLists.txt', 'project(x)');
  const project = bs.folderProject(root);
  assert.throws(() => bs.planFolderAction(project, 'build', { tools: {}, platform: 'linux' }),
    error => error instanceof bs.MissingToolError && error.tool === 'cmake' && /apt install cmake/.test(error.message));
});

test('Visual Studio developer environment helpers', () => {
  assert.equal(bs.vcvarsArchitecture('x64', 'x64'), 'x64');
  assert.equal(bs.vcvarsArchitecture('Win32', 'x64'), 'x64_x86');
  assert.equal(bs.vcvarsArchitecture('ARM64', 'x64'), 'x64_arm64');
  assert.equal(bs.vcvarsArchitecture('x64', 'arm64'), 'arm64_x64');
  assert.equal(bs.vcvarsArchitecture('amd64', 'x64'), 'x64');
  assert.deepEqual(bs.parseEnvironment('Path=C:\\a;C:\\b\r\nINCLUDE=C:\\inc\r\n=C:=C:\\\r\nnoise\r\nEMPTY=\r\n'), { Path: 'C:\\a;C:\\b', INCLUDE: 'C:\\inc', EMPTY: '' });
});

test('CMake presets: inheritance, macros, conditions, hidden presets, include and user presets', t => {
  const root = temp(t);
  write(root, 'CMakePresets.json', JSON.stringify({
    version: 6, include: ['cmake/more.json'],
    configurePresets: [
      { name: 'base', hidden: true, generator: 'Ninja', binaryDir: '${sourceDir}/out/build/${presetName}',
        architecture: { value: 'x64', strategy: 'external' }, cacheVariables: { CMAKE_EXPORT_COMPILE_COMMANDS: true, LEVEL: 'base' } },
      { name: 'x64-debug', displayName: 'x64 Debug', inherits: 'base', cacheVariables: { CMAKE_BUILD_TYPE: 'Debug', LEVEL: { type: 'STRING', value: 'child' } } },
      { name: 'vs', generator: 'Visual Studio 18 2026', architecture: 'x64', binaryDir: 'out/vs' },
      { name: 'linux-only', inherits: 'base', condition: { type: 'equals', lhs: '${hostSystemName}', rhs: 'Linux' } },
      { name: 'vendor', binaryDir: '$vendor{tool}/out' }
    ]
  }));
  write(root, 'cmake/more.json', JSON.stringify({ version: 6, configurePresets: [{ name: 'included', inherits: ['x64-debug'],
    binaryDir: '${fileDir}/../out/${sourceDirName}', environment: { ROOT: 'R' }, cacheVariables: { FROM_ENV: '$env{ROOT}', CMAKE_BUILD_TYPE: 'Release' } }] }));
  write(root, 'CMakeUserPresets.json', '// user presets\n{ "version": 6, "configurePresets": [ { "name": "mine", "inherits": "vs", }, ] }');
  const presets = bs.readCMakePresets(root, { platform: 'win32', env: {} });
  assert.deepEqual(presets.map(p => p.name), ['x64-debug', 'vs', 'vendor', 'included', 'mine']);
  const debug = presets.find(p => p.name === 'x64-debug');
  assert.equal(debug.displayName, 'x64 Debug');
  assert.equal(debug.generator, 'Ninja');
  assert.equal(debug.binaryDir, path.join(root, 'out', 'build', 'x64-debug'));
  assert.deepEqual(debug.architecture, { value: 'x64', strategy: 'external' });
  assert.deepEqual(debug.cacheVariables, { CMAKE_EXPORT_COMPILE_COMMANDS: 'true', LEVEL: 'child', CMAKE_BUILD_TYPE: 'Debug' });
  const vs = presets.find(p => p.name === 'vs');
  assert.deepEqual(vs.architecture, { value: 'x64', strategy: 'set' });
  assert.equal(vs.binaryDir, path.join(root, 'out', 'vs'), 'relative binaryDir: from the source folder');
  assert.equal(presets.find(p => p.name === 'vendor').binaryDir, undefined, 'vendor macros leave the folder to CMake');
  const included = presets.find(p => p.name === 'included');
  assert.equal(included.binaryDir, path.join(root, 'out', path.basename(root)));
  assert.equal(included.generator, 'Ninja', 'inherited from base through x64-debug');
  assert.equal(included.cacheVariables.FROM_ENV, 'R');
  assert.equal(included.cacheVariables.CMAKE_BUILD_TYPE, 'Release');
  assert.equal(presets.find(p => p.name === 'mine').generator, 'Visual Studio 18 2026');
  assert.ok(bs.readCMakePresets(root, { platform: 'linux', env: {} }).some(p => p.name === 'linux-only'));
  assert.deepEqual(bs.readCMakePresets(path.join(root, 'cmake')), []);
});

test('CMake plans: generators, configurations, developer environment, presets, clean and test', t => {
  const root = temp(t);
  write(root, 'app/CMakeLists.txt', 'project(App)');
  const project = bs.folderProject(path.join(root, 'app'));
  const build = path.join(root, 'app', 'build');
  // Never configured, default generator on Windows: Visual Studio (multi-configuration).
  let steps = bs.planFolderAction(project, 'build', { tools, platform: 'win32', jobs: 4 });
  assert.deepEqual(steps.map(s => s.args), [['-S', project.directory, '-B', build], ['--build', build, '--config', 'Debug', '--parallel', '4']]);
  assert.equal(steps[0].developer, undefined);
  assert.equal(steps[0].writes[0].file, path.join(build, '.cmake', 'api', 'v1', 'query', 'client-drlove', 'query.json'));
  assert.deepEqual(JSON.parse(steps[0].writes[0].content).requests.map(r => r.kind), ['codemodel', 'toolchains']);
  assert.deepEqual(bs.planFolderAction(project, 'clean', { tools, platform: 'win32' }), [], 'nothing to clean before configuring');
  // Single-configuration generators get the configuration when configuring.
  steps = bs.planFolderAction(project, 'configure', { tools, platform: 'linux', settings: { configuration: 'Release', generator: 'Ninja' } });
  assert.deepEqual(steps[0].args, ['-S', project.directory, '-B', build, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release']);
  // Ninja found outside PATH (Visual Studio's copy): CMake is told where it is.
  const bundled = { ...tools, ninja: { tool: 'ninja', path: 'C:\\VS\\Ninja\\ninja.exe', source: 'visual-studio' } };
  steps = bs.planFolderAction(project, 'configure', { tools: bundled, platform: 'win32', settings: { generator: 'Ninja' } });
  assert.deepEqual(steps[0].args.slice(-2), ['-DCMAKE_BUILD_TYPE=Debug', '-DCMAKE_MAKE_PROGRAM=C:\\VS\\Ninja\\ninja.exe']);
  assert.equal(steps[0].developer, bs.vcvarsArchitecture());

  // Configured with Ninja and MSVC (x64 host, x86 target): steps run in the matching developer environment.
  write(root, 'app/build/CMakeCache.txt', '# comment\n//help\nCMAKE_GENERATOR:INTERNAL=Ninja\nCMAKE_BUILD_TYPE:STRING=Debug\n' +
    'CMAKE_CXX_COMPILER:FILEPATH=C:/VS/VC/Tools/MSVC/14.50/bin/Hostx64/x86/cl.exe\n');
  assert.equal(bs.readCMakeCache(build).CMAKE_GENERATOR, 'Ninja');
  steps = bs.planFolderAction(project, 'build', { tools, platform: 'win32', jobs: 2, target: 'app' });
  assert.deepEqual(steps.map(s => s.args), [['--build', build, '--config', 'Debug', '--target', 'app', '--parallel', '2']]);
  assert.equal(steps[0].developer, 'x64_x86');
  // Another configuration: the single-configuration folder is configured again first.
  steps = bs.planFolderAction(project, 'rebuild', { tools, platform: 'win32', jobs: 2, settings: { configuration: 'Release' } });
  assert.deepEqual(steps.map(s => s.args[0]), ['-S', '--build']);
  assert.ok(steps[0].args.includes('-DCMAKE_BUILD_TYPE=Release') && !steps[0].args.includes('-G'));
  assert.ok(steps[1].args.includes('--clean-first'));
  assert.deepEqual(bs.planFolderAction(project, 'clean', { tools, platform: 'win32' })[0].args, ['--build', build, '--config', 'Debug', '--target', 'clean']);
  steps = bs.planFolderAction(project, 'test', { tools, platform: 'win32', jobs: 1 });
  assert.deepEqual(steps.map(s => [s.tool, s.command]), [['cmake', '/tools/cmake'], ['ctest', '/tools/ctest']]);
  assert.deepEqual(steps[1].args, ['--test-dir', build, '-C', 'Debug', '--output-on-failure']);
  assert.throws(() => bs.planFolderAction(project, 'test', { tools: { cmake: tools.cmake }, platform: 'win32' }), error => error.tool === 'ctest');
  // The Test Explorer's ctest commands run in the build folder, in the environment of the Test action.
  const step = bs.ctestStep(project, ['-C', 'Debug', '--show-only=json-v1'], { tools, platform: 'win32' });
  assert.deepEqual([step.tool, step.command, step.args, step.cwd, step.developer, step.writes],
    ['ctest', '/tools/ctest', ['-C', 'Debug', '--show-only=json-v1'], build, 'x64_x86', undefined]);
  // GCC (MinGW) builds do not use the MSVC environment.
  write(root, 'app/build/CMakeCache.txt', 'CMAKE_GENERATOR:INTERNAL=Ninja\nCMAKE_BUILD_TYPE:STRING=Debug\nCMAKE_CXX_COMPILER:FILEPATH=C:/msys64/ucrt64/bin/g++.exe\n');
  assert.equal(bs.planFolderAction(project, 'build', { tools, platform: 'win32' })[0].developer, undefined);

  // Presets: --preset, the preset's build folder, build type and architecture.
  const presets = [{ name: 'arm-release', generator: 'Ninja', binaryDir: path.join(root, 'app', 'out', 'build', 'arm-release'),
    architecture: { value: 'arm64', strategy: 'external' }, cacheVariables: { CMAKE_BUILD_TYPE: 'Release' } }];
  steps = bs.planFolderAction(project, 'build', { tools, platform: 'win32', presets, settings: { preset: 'arm-release' }, jobs: 3 });
  assert.deepEqual(steps.map(s => s.args), [['--preset', 'arm-release'], ['--build', presets[0].binaryDir, '--config', 'Release', '--parallel', '3']]);
  assert.equal(steps[0].developer, bs.vcvarsArchitecture('arm64'));
  assert.equal(bs.ctestStep(project, [], { tools, platform: 'win32', presets, settings: { preset: 'arm-release' } }).cwd, presets[0].binaryDir);
  assert.throws(() => bs.planFolderAction(project, 'build', { tools, presets, settings: { preset: 'gone' } }), /gone/);
});

test('Meson, Ninja, GNU Make and NMake plans', t => {
  const root = temp(t);
  write(root, 'm/meson.build', "project('m', 'c')");
  const meson = bs.folderProject(path.join(root, 'm'));
  const builddir = path.join(root, 'm', 'builddir');
  let steps = bs.planFolderAction(meson, 'build', { tools, settings: { configuration: 'RelWithDebInfo' } });
  assert.deepEqual(steps.map(s => s.args), [['setup', builddir, '--buildtype=debugoptimized'], ['compile', '-C', builddir]]);
  assert.deepEqual(bs.planFolderAction(meson, 'clean', { tools }), []);
  write(root, 'm/builddir/meson-private/coredata.dat');
  write(root, 'm/builddir/meson-info/intro-buildoptions.json', JSON.stringify([{ name: 'buildtype', value: 'debugoptimized' }]));
  steps = bs.planFolderAction(meson, 'rebuild', { tools, settings: { configuration: 'RelWithDebInfo' }, target: 'm' });
  assert.deepEqual(steps.map(s => s.args), [['compile', '-C', builddir, '--clean'], ['compile', '-C', builddir, 'm']]);
  assert.deepEqual(bs.planFolderAction(meson, 'build', { tools, settings: { configuration: 'Release' } })[0].args, ['setup', '--reconfigure', builddir, '--buildtype=release']);
  assert.deepEqual(bs.planFolderAction(meson, 'test', { tools, settings: { configuration: 'RelWithDebInfo' } }).map(s => s.args), [['test', '-C', builddir, '--print-errorlogs']]);

  write(root, 'n/build.ninja', 'rule cc\n  command = cl /nologo /c $in\nbuild a.obj: cc a.c\n');
  const ninja = bs.folderProject(path.join(root, 'n'));
  steps = bs.planFolderAction(ninja, 'rebuild', { tools, platform: 'win32' });
  assert.deepEqual(steps.map(s => s.args), [['-C', ninja.directory, '-t', 'clean'], ['-C', ninja.directory]]);
  assert.equal(steps[0].developer, bs.vcvarsArchitecture(), 'cl needs the developer environment');
  assert.equal(bs.planFolderAction(ninja, 'build', { tools, platform: 'linux' })[0].developer, undefined);
  assert.throws(() => bs.planFolderAction(ninja, 'configure', { tools }), /Ninja projects have no configure step/);
  assert.throws(() => bs.planFolderAction(ninja, 'test', { tools }), /no "test" target/);

  write(root, 'g/Makefile', 'CC := gcc\n.PHONY: all clean\nall: app\napp: main.o\n\t$(CC) -o $@ $^\nclean:\n\trm -f app\n');
  const make = bs.folderProject(path.join(root, 'g'));
  assert.deepEqual(bs.planFolderAction(make, 'rebuild', { tools, target: 'app' }).map(s => s.args), [['-f', 'Makefile', 'clean'], ['-f', 'Makefile', 'app']]);
  assert.throws(() => bs.planFolderAction(make, 'test', { tools }), /no "test" or "check" target/);
  assert.throws(() => bs.planFolderAction(make, 'build', { tools: {}, platform: 'linux' }), error => error.tool === 'make' && /build-essential/.test(error.message));
  write(root, 'h/makefile', 'all: x\n\techo x\n');
  const noClean = bs.folderProject(path.join(root, 'h'));
  assert.deepEqual(bs.planFolderAction(noClean, 'rebuild', { tools }).map(s => s.args), [['-f', 'makefile', '-B']], 'no clean target: --always-make');
  assert.throws(() => bs.planFolderAction(noClean, 'clean', { tools }), /no "clean" target/);

  write(root, 'w/Makefile', '!IF "$(CFG)" == ""\nCFG=Debug\n!ENDIF\nall: app.exe\napp.exe: main.c\n    cl /nologo main.c /Fe:app.exe\nclean:\n    del app.exe\ncheck: app.exe\n    app.exe\n');
  const nmake = bs.folderProject(path.join(root, 'w'));
  steps = bs.planFolderAction(nmake, 'rebuild', { tools: {}, platform: 'win32' });
  assert.deepEqual(steps.map(s => [s.tool, s.command, s.args, s.developer]), [['nmake', 'nmake.exe', ['/nologo', '/f', 'Makefile', '/a'], bs.vcvarsArchitecture()]]);
  assert.deepEqual(bs.planFolderAction(nmake, 'test', { tools: {}, platform: 'win32' })[0].args, ['/nologo', '/f', 'Makefile', 'check']);
  assert.throws(() => bs.planFolderAction(nmake, 'build', { tools, platform: 'linux' }), /NMake makefile/);
});

test('Makefile targets: rules, .PHONY and default goal; variables, patterns, commands and NMake syntax', () => {
  const text = ['# comment: not a rule', 'CC := gcc', 'FLAGS = -O2 -DX=1', 'export PATH := /bin', '.PHONY: all clean test',
    'all: app lib.a ## build everything', '', 'app: main.o util.o', '\t$(CC) -o $@ $^ # command: ignored', '%.o: %.c', '\t$(CC) -c $<',
    '$(OUT)/x: y', 'lib.a util.o :: z', 'define RECIPE', 'inside: define', 'endef', 'clean:', '\trm -f app', 'install: app; cp app /usr/bin',
    'test:', '    run: indented', 'C:\\out\\x.exe: y', 'long \\', '  continued: x'].join('\n');
  assert.deepEqual(bs.makefileTargets(text), [{ name: 'all', phony: true }, { name: 'app', phony: false }, { name: 'lib.a', phony: false },
    { name: 'util.o', phony: false }, { name: 'clean', phony: true }, { name: 'install', phony: false }, { name: 'test', phony: true },
    { name: 'long', phony: false }, { name: 'continued', phony: false }]);
  assert.ok(bs.isNMakeMakefile('!IF "$(CFG)" == ""\n!ENDIF'));
  assert.ok(bs.isNMakeMakefile('  !include <win32.mak>'));
  assert.ok(!bs.isNMakeMakefile('all:\n\t! test -f x\n'));
  assert.ok(bs.ninjaUsesMsvc('rule cc\n  command = "C:\\VS\\cl.exe" /c $in\n'));
  assert.ok(!bs.ninjaUsesMsvc('rule cc\n  command = gcc -c $in -o $out\n'));
});

test('Targets: ninja -t targets, executables and native debug configurations', () => {
  const targets = bs.parseNinjaTargets('app.exe: link\nall: phony\nobj/a.obj: cc\n', 'C:\\w', 'win32');
  assert.deepEqual(targets.map(t => [t.name, t.type, t.artifacts.length]), [['app.exe', 'executable', 1], ['all', 'phony', 0], ['obj/a.obj', 'file', 1]]);
  assert.equal(targets[0].artifacts[0], path.resolve('C:\\w', 'app.exe'));
  assert.equal(bs.targetProgram({ name: 'app', type: 'executable', artifacts: ['C:\\b\\app.pdb', 'C:\\b\\app.exe'] }, 'win32'), 'C:\\b\\app.exe');
  assert.equal(bs.targetProgram({ name: 'app', type: 'executable', artifacts: ['/b/app'] }, 'linux'), '/b/app');
  assert.equal(bs.targetProgram({ name: 'lib', type: 'static-library', artifacts: ['C:\\b\\lib.lib'] }, 'win32'), undefined);
  const msvc = bs.nativeDebugConfiguration('C:\\b\\app.exe', { name: 'app', compiler: 'MSVC' }, 'win32');
  assert.deepEqual([msvc.type, msvc.request, msvc.program, msvc.cwd, msvc.name], ['cppvsdbg', 'launch', 'C:\\b\\app.exe', path.dirname('C:\\b\\app.exe'), 'MS: app']);
  assert.equal(bs.nativeDebugConfiguration('C:\\b\\app.exe', { name: 'app', compiler: 'GNU' }, 'win32').type, 'cppdbg', 'MinGW programs use gdb');
  assert.equal(bs.nativeDebugConfiguration('/b/app', { name: 'app', compiler: 'GNU' }, 'linux').MIMode, 'gdb');
  assert.equal(bs.nativeDebugConfiguration('/b/app', { name: 'app', compiler: 'Clang' }, 'darwin').MIMode, 'lldb');
});

test('CMake File API reply: targets per configuration, artifacts, sources, compile groups and compilers', t => {
  const root = temp(t);
  const build = path.join(root, 'build');
  const reply = path.join(build, '.cmake', 'api', 'v1', 'reply');
  const source = root.replace(/\\/g, '/');
  write(reply, 'index-2025-01-01T00-00-00-0000.json', JSON.stringify({ cmake: { version: { string: '4.4.4' }, generator: { name: 'Visual Studio 18 2026', multiConfig: true } },
    objects: [], reply: { 'client-drlove': { 'query.json': { responses: [{ kind: 'codemodel', version: { major: 2, minor: 7 }, jsonFile: 'codemodel-v2-1.json' },
      { kind: 'toolchains', version: { major: 1, minor: 0 }, jsonFile: 'toolchains-v1-1.json' }] } } } }));
  write(reply, 'index-2024-01-01T00-00-00-0000.json', '{}');
  write(reply, 'codemodel-v2-1.json', JSON.stringify({ paths: { source, build: `${source}/build` }, configurations: [
    { name: 'Debug', targets: [{ name: 'app', jsonFile: 'target-app-Debug.json' }, { name: 'ALL_BUILD', jsonFile: 'target-all.json' }] }, { name: 'Release', targets: [] }] }));
  write(reply, 'target-app-Debug.json', JSON.stringify({ name: 'app', type: 'EXECUTABLE', artifacts: [{ path: 'Debug/app.exe' }, { path: 'Debug/app.pdb' }],
    paths: { source: 'src', build: 'src' }, sources: [{ path: 'src/main.cpp', compileGroupIndex: 0 }, { path: 'src/app.h' }],
    compileGroups: [{ language: 'CXX', languageStandard: { standard: '20' }, includes: [{ path: `${source}/include` }], defines: [{ define: 'UNICODE' }, { define: 'VERSION=2' }],
      compileCommandFragments: [{ fragment: '/W4 /EHsc' }], sourceIndexes: [0] }] }));
  write(reply, 'toolchains-v1-1.json', JSON.stringify({ toolchains: [{ language: 'CXX', compiler: { id: 'MSVC', path: 'C:/VS/cl.exe', version: '19.50' } }] }));
  const model = bs.readCMakeModel(build);
  assert.deepEqual([model.generator, model.multiConfig, model.cmakeVersion], ['Visual Studio 18 2026', true, '4.4.4']);
  assert.deepEqual(model.configurations.map(c => [c.name, c.targets.map(x => x.name)]), [['Debug', ['app']], ['Release', []]], 'ALL_BUILD is hidden');
  const app = model.configurations[0].targets[0];
  assert.equal(app.type, 'executable');
  assert.deepEqual(app.artifacts, [path.join(build, 'Debug', 'app.exe'), path.join(build, 'Debug', 'app.pdb')]);
  assert.equal(app.definedIn, path.join(root, 'src'));
  assert.deepEqual(app.sources, [path.join(root, 'src', 'main.cpp'), path.join(root, 'src', 'app.h')]);
  assert.deepEqual(app.compileGroups, [{ language: 'CXX', standard: '20', includes: [path.join(root, 'include')], defines: ['UNICODE', 'VERSION=2'],
    fragments: ['/W4 /EHsc'], sysroot: undefined, sources: [path.join(root, 'src', 'main.cpp')] }]);
  assert.deepEqual(model.compilers.CXX, { id: 'MSVC', path: 'C:/VS/cl.exe', version: '19.50' });
  assert.equal(bs.readCMakeModel(path.join(root, 'nothing')), undefined);
});

test('Target lists of Make projects, unconfigured or old CMake folders, and missing tools', async t => {
  const root = temp(t);
  write(root, 'mk/Makefile', '.PHONY: all\nall: hello.exe\nhello.exe: hello.c\n\tcc -o $@ $<\n');
  const make = bs.folderProject(path.join(root, 'mk'));
  const list = await bs.listTargets(make, { tools: {}, platform: 'win32' });
  assert.deepEqual(list.targets.map(x => [x.name, x.type]), [['all', 'phony'], ['hello.exe', 'executable']]);
  write(root, 'cm/CMakeLists.txt', 'project(x)');
  const cmake = bs.folderProject(path.join(root, 'cm'));
  const fresh = await bs.listTargets(cmake, { tools: {} });
  assert.deepEqual([fresh.configured, fresh.targets, fresh.buildDirectory, fresh.problem], [false, [], path.join(root, 'cm', 'build'), undefined]);
  write(root, 'cm/build/CMakeCache.txt', 'CMAKE_GENERATOR:INTERNAL=Unix Makefiles\n');
  const old = await bs.listTargets(cmake, { tools: {} });
  assert.deepEqual([old.configured, old.generator], [true, 'Unix Makefiles']);
  assert.match(old.problem, /Configure the project again/);
  write(root, 'nj/build.ninja', 'build all: phony\n');
  const ninja = await bs.listTargets(bs.folderProject(path.join(root, 'nj')), { tools: {}, platform: 'linux' });
  assert.match(ninja.problem, /Ninja was not found/);
});

test('Build output: GCC/Clang diagnostics, MSVC lines, CMake messages and make directories', () => {
  const owner = path.join(path.resolve('/w'), 'Makefile');
  assert.deepEqual(parseBuildLine("src/main.c:12:5: error: 'x' undeclared (first use in this function)", owner),
    { file: path.resolve('/w', 'src/main.c'), line: 11, column: 4, severity: 'error', code: '', message: "'x' undeclared (first use in this function)" });
  // Relative files resolve from the Makefile folder (GCC/Clang) or the folder of the project in brackets (MSVC);
  // Windows paths (MinGW, MSVC) are absolute on Windows only.
  const clang = parseBuildLine("C:\\w\\a.cpp:3:10: warning: unused variable 'y' [-Wunused-variable]", owner);
  assert.deepEqual([clang.file, clang.line, clang.column, clang.severity, clang.code, clang.message],
    [path.resolve(path.dirname(owner), 'C:\\w\\a.cpp'), 2, 9, 'warning', '-Wunused-variable', "unused variable 'y'"]);
  const fatal = parseBuildLine('/abs/x.c:7: fatal error: missing.h: No such file or directory', owner);
  assert.deepEqual([fatal.line, fatal.column, fatal.severity, fatal.message], [6, 0, 'error', 'missing.h: No such file or directory']);
  for (const line of ['In file included from /abs/x.c:1:', "x.c: In function 'main':", '/abs/x.c:7:3: note: declared here', 'make: *** [Makefile:3: all] Error 1'])
    assert.equal(parseBuildLine(line, owner), undefined, line);
  const msvc = parseBuildLine("C:\\w\\main.cpp(4,5): error C2065: 'x': undeclared identifier [C:\\w\\build\\app.vcxproj]", owner);
  assert.deepEqual([msvc.file, msvc.line, msvc.column, msvc.code], [path.resolve('C:\\w\\main.cpp'), 3, 4, 'C2065']);

  const source = path.resolve('/src');
  const cmake = new CMakeMessages(source);
  const found = [];
  for (const line of ['-- Configuring incomplete', 'CMake Error at sub/CMakeLists.txt:12 (add_executable):', '  Cannot find source file:', '',
    '    missing.cpp', '', '', 'CMake Warning (dev) in CMakeLists.txt:', '  No cmake_minimum_required command is present.',
    'CMake Error: The source directory "/nope" does not exist.', '-- Generating done']) {
    const message = cmake.push(line);
    if (message) found.push(message);
  }
  assert.equal(cmake.end(), undefined);
  assert.deepEqual(found.map(m => [path.relative(source, m.file), m.line, m.severity, m.code, m.message]), [
    [path.join('sub', 'CMakeLists.txt'), 11, 'error', 'add_executable', 'Cannot find source file: missing.cpp'],
    ['CMakeLists.txt', 0, 'warning', 'CMake', 'No cmake_minimum_required command is present.'],
    ['CMakeLists.txt', 0, 'error', 'CMake', 'The source directory "/nope" does not exist.']]);

  const stack = [];
  assert.ok(trackMakeDirectory(stack, "make[1]: Entering directory '/w/sub'"));
  assert.deepEqual(stack, ['/w/sub']);
  assert.ok(trackMakeDirectory(stack, "mingw32-make.exe[2]: Leaving directory 'C:/w/sub'"));
  assert.deepEqual(stack, []);
  assert.ok(!trackMakeDirectory(stack, 'gcc -c main.c'));
});

test('Pack output: created packages and symbol packages are found, other lines are ignored', () => {
  assert.equal(createdPackage("  Successfully created package 'C:\\w\\Lib\\bin\\Release\\Lib.1.2.0.nupkg'."), 'C:\\w\\Lib\\bin\\Release\\Lib.1.2.0.nupkg');
  assert.equal(createdPackage("Successfully created package '/w/bin/Debug/My Lib.1.0.0-beta.snupkg'."), '/w/bin/Debug/My Lib.1.0.0-beta.snupkg');
  for (const line of ['  Lib -> C:\\w\\Lib\\bin\\Debug\\net8.0\\Lib.dll', "Successfully created package 'C:\\w\\a.zip'.", ''])
    assert.equal(createdPackage(line), undefined, line);
});
