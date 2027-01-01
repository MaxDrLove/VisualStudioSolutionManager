// Native build systems (src/core/BuildSystems.ts) and build output parsing (src/core/BuildOutput.ts): tool discovery,
// missing-tool guidance, CMake presets / cache / File API, command plans of CMake, Meson, Ninja, GNU Make and NMake
// projects, makefile and ninja targets, GCC/Clang and CMake diagnostics. Fake tools and temporary folders only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bs = require('../../out/core/BuildSystems');
const { parseBuildLine, CMakeMessages, trackMakeDirectory, createdPackage, stripAnsi, terminalLine } = require('../../out/core/BuildOutput');

const temp = t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-build-'));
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
  // A ms.<tool>Path setting wins, and is never replaced by another copy when its file is missing.
  const custom = { ...windows, overrides: { cmake: 'D:\\custom\\cmake.exe' } };
  assert.deepEqual(bs.findTool('cmake', custom), { tool: 'cmake', path: 'D:\\custom\\cmake.exe', source: 'setting' });
  assert.equal(bs.findTool('ctest', custom).path, 'D:\\custom\\ctest.exe', 'ctest comes with the configured cmake');
  assert.equal(bs.findTool('cmake', { ...windows, overrides: { cmake: 'D:\\missing\\cmake.exe' } }), undefined);
  // Elsewhere: no .exe, alternative names (gmake), folders that desktop sessions miss in PATH.
  const linux = { platform: 'linux', env: { PATH: '/usr/bin:/opt/bin' }, exists: f => f === '/opt/bin/gmake' || f === '/usr/local/bin/cmake' };
  assert.equal(bs.findTool('make', linux).path, '/opt/bin/gmake');
  assert.deepEqual(bs.findTool('cmake', linux), { tool: 'cmake', path: '/usr/local/bin/cmake', source: 'standard' });
  assert.equal(bs.findTool('ninja', linux), undefined);
  assert.equal(bs.toolSetting('ctest'), 'ms.cmakePath');
});

test('Missing tools: install guidance per platform and the setting to use', t => {
  assert.match(bs.missingToolMessage('cmake', 'win32'), /winget install Kitware\.CMake.*C\+\+ CMake tools for Windows.*ms\.cmakePath/);
  assert.match(bs.missingToolMessage('ninja', 'win32'), /Ninja-build\.Ninja.*ms\.ninjaPath/);
  assert.match(bs.missingToolMessage('make', 'linux'), /build-essential.*ms\.makePath/);
  assert.match(bs.missingToolMessage('make', 'darwin'), /xcode-select --install/);
  assert.match(bs.missingToolMessage('make', 'win32'), /ezwinports\.make.*pacman -S make/);
  assert.match(bs.missingToolMessage('meson', 'linux'), /pip install meson.*ms\.mesonPath/);
  assert.match(bs.missingToolMessage('nmake', 'win32'), /Desktop development with C\+\+/);
  assert.equal(bs.missingToolMessage('cmake', 'win32', 'D:\\x\\cmake.exe'), 'ms.cmakePath points to a file that does not exist: D:\\x\\cmake.exe');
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

// Developer Command Prompt and Developer PowerShell terminals: the tools of the solution platform (the processor's for
// Any CPU), cmd.exe quoting that survives '&' and parentheses in paths, and the terminal's folder kept.
test('Developer Command Prompt and Developer PowerShell', () => {
  const vs = { path: 'C:\\VS (R&D)\\18', name: 'Visual Studio Community 2026', version: '18.0.11222.15' };
  const cmd = bs.developerShell('cmd', vs, 'Win32', 'x64', 'C:\\Windows');
  assert.equal(cmd.shellPath, path.join('C:\\Windows', 'System32', 'cmd.exe'));
  assert.equal(cmd.shellArgs, `/s /k ""${path.join(vs.path, 'Common7', 'Tools', 'VsDevCmd.bat')}" -arch=x86 -host_arch=x64"`);
  assert.deepEqual(cmd.env, { VSCMD_START_DIR: '.' });
  assert.equal(cmd.name, 'Developer Command Prompt - Visual Studio Community 2026');
  const ps = bs.developerShell('powershell', { ...vs, path: "C:\\O'Brien\\VS" }, 'Any CPU', 'arm64', 'C:\\Windows');
  assert.equal(ps.shellPath, path.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.deepEqual(ps.shellArgs.slice(0, 2), ['-NoExit', '-Command']);
  assert.match(ps.shellArgs[2], /Import-Module '.*O''Brien.*Microsoft\.VisualStudio\.DevShell\.dll'; Enter-VsDevShell -VsInstallPath 'C:\\O''Brien\\VS' -SkipAutomaticLocation -DevCmdArguments '-arch=arm64 -host_arch=arm64' \}$/);
  // Before Visual Studio 2022 17.4, ARM64 machines run the x64 tools.
  assert.match(bs.developerShell('cmd', { ...vs, version: '16.11.5' }, 'ARM64', 'arm64').shellArgs, /-arch=arm64 -host_arch=x64"$/);
  assert.match(bs.developerShell('cmd', vs, 'x64', 'x64').shellArgs, /-arch=x64 -host_arch=x64"$/);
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

// TypeScript Project template (.esproj): the files, the npm package name and the JavaScript SDK; the project starts with
// its StartupCommand through the shell (npm start when unset) and is debugged by VS Code's JavaScript debugger.
test('TypeScript Project template: files, npm name, start and debug plans', () => {
  const { typescriptProject, npmPackageName, javaScriptSdkVersion } = require('../../out/core/Templates');
  const { launchPlan, debugConfiguration, debuggerExtension } = require('../../out/core/Launch');
  const files = typescriptProject('My Web.App');
  assert.deepEqual(Object.keys(files).sort(), ['.gitignore', 'My Web.App.esproj', 'package.json', 'src/greeting.test.ts', 'src/greeting.ts', 'src/index.ts',
    'tsconfig.json']);
  assert.ok(files['My Web.App.esproj'].startsWith(`<Project Sdk="Microsoft.VisualStudio.JavaScript.Sdk/${javaScriptSdkVersion}">\n`));
  assert.match(files['My Web.App.esproj'], /<StartupCommand>npm start<\/StartupCommand>/);
  const manifest = JSON.parse(files['package.json']);
  assert.deepEqual([manifest.name, manifest.scripts.build, manifest.scripts.start], ['my-web.app', 'tsc', 'node dist/index.js']);
  assert.equal(JSON.parse(files['tsconfig.json']).compilerOptions.outDir, 'dist');
  assert.match(files['src/index.ts'], /greeting\(process\.argv\[2\] \?\? "My Web\.App"\)/);
  assert.deepEqual(['Café Bar', '..x', 'A--', '***'].map(npmPackageName), ['caf-bar', 'x', 'a', 'app']);

  const root = path.join(os.tmpdir(), 'ms-esproj');
  const project = path.join(root, 'Web.esproj');
  const evaluation = { language: 'other', targetPath: path.join(root, 'dist'), properties: { StartupCommand: 'npm run dev -- --port 5173' } };
  assert.deepEqual(launchPlan(project, evaluation), { command: 'npm run dev -- --port 5173', args: [], cwd: root, env: {}, extra: [], shell: true });
  assert.equal(launchPlan(project, { ...evaluation, properties: {} }).command, 'npm start');
  assert.deepEqual(debugConfiguration(project, evaluation), { type: 'node-terminal', request: 'launch', name: 'MS: Web', command: 'npm run dev -- --port 5173', cwd: root });
  assert.equal(debuggerExtension('other', project).id, 'ms-vscode.js-debug');
  assert.equal(debuggerExtension('cs').id, 'ms-dotnettools.csharp');
});

test('CMake Project template: files, names, presets listed per platform and their configure plan', t => {
  const { cmakeProject } = require('../../out/core/Templates');
  const root = temp(t);
  const files = cmakeProject('My App+');
  assert.deepEqual(Object.keys(files).sort(), ['.gitignore', 'CMakeLists.txt', 'CMakePresets.json', 'src/CMakeLists.txt', 'src/core.cpp', 'src/core.h',
    'src/main.cpp', 'tests/CMakeLists.txt', 'tests/core_tests.cpp']);
  assert.match(files['CMakeLists.txt'], /^project\("My App\+" VERSION 1\.0 LANGUAGES CXX\)$/m);
  assert.match(files['src/CMakeLists.txt'], /^add_executable\(My_App\+ main\.cpp\)$/m);
  assert.match(files['src/core.h'], /^namespace My_App_$/m);
  assert.match(files['tests/CMakeLists.txt'], /^add_test\(NAME My_App\+_tests COMMAND My_App\+_tests\)$/m);
  assert.match(cmakeProject('test')['src/CMakeLists.txt'], /^add_executable\(test_app main\.cpp\)$/m, 'CMake reserves the "test" target');
  assert.match(cmakeProject('2D "Plot"')['CMakeLists.txt'], /^project\("2D \\"Plot\\"" VERSION/m);
  assert.match(cmakeProject('2D "Plot"')['src/core.h'], /^namespace _2D__Plot_$/m);
  for (const [relative, content] of Object.entries(files)) write(root, relative, content);
  const windows = bs.readCMakePresets(root, { platform: 'win32', env: {} });
  assert.deepEqual(windows.map(p => p.name), ['x64-debug', 'x64-release', 'x86-debug', 'x86-release']);
  const release = windows.find(p => p.name === 'x64-release');
  assert.deepEqual([release.generator, release.binaryDir, release.architecture, release.cacheVariables],
    ['Ninja', path.join(root, 'out', 'build', 'x64-release'), { value: 'x64', strategy: 'external' },
      { CMAKE_C_COMPILER: 'cl.exe', CMAKE_CXX_COMPILER: 'cl.exe', CMAKE_BUILD_TYPE: 'Release' }]);
  assert.deepEqual(bs.readCMakePresets(root, { platform: 'linux', env: {} }).map(p => p.name), ['linux-debug']);
  assert.deepEqual(bs.readCMakePresets(root, { platform: 'darwin', env: {} }).map(p => p.name), ['macos-debug']);
  // x86 presets configure in the x86 developer environment of MSVC, in the preset's own build folder.
  const plan = bs.planFolderAction(bs.folderProject(root), 'configure', { tools, platform: 'win32', presets: windows, settings: { preset: 'x86-debug' } });
  assert.deepEqual([plan[0].args, plan[0].developer], [['--preset', 'x86-debug'], bs.vcvarsArchitecture('x86')]);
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
  assert.equal(steps[0].writes[0].file, path.join(build, '.cmake', 'api', 'v1', 'query', 'client-ms', 'query.json'));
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
    objects: [], reply: { 'client-ms': { 'query.json': { responses: [{ kind: 'codemodel', version: { major: 2, minor: 7 }, jsonFile: 'codemodel-v2-1.json' },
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

// Build terminal (ms.buildOutput = "terminal"): lines printed by MSBuild with ForceConsoleColor (the reset of a colored
// line starts the next one).
test('Build terminal: MSBuild colors kept and ignored by the problem parser, uncolored problems and MS lines colored', () => {
  const error = "\x1b[31;1mC:\\w\\Program.cs(1,38): error CS0103: The name 'missing' does not exist in the current context [C:\\w\\Probe.csproj]";
  const warning = "\x1b[m\x1b[33;1mC:\\w\\Program.cs(1,5): warning CS0168: The variable 'unused' is declared but never used [C:\\w\\Probe.csproj]";
  assert.equal(stripAnsi(error), error.slice('\x1b[31;1m'.length));
  assert.equal(stripAnsi(warning), warning.slice('\x1b[m\x1b[33;1m'.length));
  assert.equal(stripAnsi('\x1b]9;4;3;\x1b\\  Restored \x1b[1mApp\x1b[22m\x1b7\x1b(B'), '  Restored App');
  assert.deepEqual([parseBuildLine(error, 'C:\\w\\Probe.csproj')?.code, parseBuildLine(warning, 'C:\\w\\Probe.csproj')?.severity], ['CS0103', 'warning']);
  assert.equal(terminalLine(error), error);
  const gcc = "src/main.c:12:5: warning: unused variable 'y' [-Wunused-variable]";
  assert.equal(terminalLine(gcc), `\x1b[33m${gcc}\x1b[0m`);
  assert.equal(terminalLine('main.cpp(4,5): error C2065: undeclared identifier'), '\x1b[31mmain.cpp(4,5): error C2065: undeclared identifier\x1b[0m');
  assert.equal(terminalLine('  Lib -> C:\\w\\bin\\Debug\\Lib.dll'), '  Lib -> C:\\w\\bin\\Debug\\Lib.dll');
  assert.deepEqual(['title', 'success', 'failure', 'cancelled'].map(tone => terminalLine('==========', tone)),
    ['\x1b[0;1m==========\x1b[0m', '\x1b[0;32m==========\x1b[0m', '\x1b[0;31m==========\x1b[0m', '\x1b[0;33m==========\x1b[0m']);
});

test('Pack output: created packages and symbol packages are found, other lines are ignored', () => {
  assert.equal(createdPackage("  Successfully created package 'C:\\w\\Lib\\bin\\Release\\Lib.1.2.0.nupkg'."), 'C:\\w\\Lib\\bin\\Release\\Lib.1.2.0.nupkg');
  assert.equal(createdPackage("Successfully created package '/w/bin/Debug/My Lib.1.0.0-beta.snupkg'."), '/w/bin/Debug/My Lib.1.0.0-beta.snupkg');
  for (const line of ['  Lib -> C:\\w\\Lib\\bin\\Debug\\net8.0\\Lib.dll', "Successfully created package 'C:\\w\\a.zip'.", ''])
    assert.equal(createdPackage(line), undefined, line);
});

// Run MSBuild Target...: typed target lists and Name=Value global properties (values keep '=' and may be empty).
test('Run MSBuild Target: target names and global properties', () => {
  const { parseTargets, parseProperties } = require('../../out/core/SolutionParser');
  assert.deepEqual(parseTargets(' Restore ; Build;'), ['Restore', 'Build']);
  assert.deepEqual(parseTargets('_GenerateRestoreGraph'), ['_GenerateRestoreGraph']);
  for (const text of ['', ' ; ', 'Build;Not a target', 'Build Release', '1Build']) assert.equal(parseTargets(text), undefined, text);
  assert.deepEqual(parseProperties(''), {});
  assert.deepEqual(parseProperties(' Configuration = Release ; DefineConstants=A=1;Empty=; '),
    { Configuration: 'Release', DefineConstants: 'A=1', Empty: '' });
  for (const text of ['Configuration', 'Bad Name=1', '=Release', 'Configuration=Release;2x=1'])
    assert.throws(() => parseProperties(text), /Invalid property/, text);
});

// CMake Presets editor (src/core/CMakePresets.ts, src/core/JsonEdit.ts appendJsonItem).
test('appendJsonItem: own-line items, one-line arrays, end-of-line comments, trailing commas, empty and missing arrays', () => {
  const { appendJsonItem } = require('../../out/core/JsonEdit');
  const text = '{\r\n    "items": [\r\n        {\r\n            "a": 1\r\n        } // first\r\n    ]\r\n}\r\n';
  assert.equal(appendJsonItem(text, ['items'], { b: 2 }),
    '{\r\n    "items": [\r\n        {\r\n            "a": 1\r\n        }, // first\r\n        {\r\n            "b": 2\r\n        }\r\n    ]\r\n}\r\n');
  assert.equal(appendJsonItem('{ "list": ["a", "b"] }', ['list'], 'c'), '{ "list": ["a", "b", "c"] }');
  assert.equal(appendJsonItem('{\n  "list": [\n    1,\n  ]\n}', ['list'], 2), '{\n  "list": [\n    1,\n    2,\n  ]\n}');
  assert.equal(appendJsonItem('{\n  "list": []\n}', ['list'], 3), '{\n  "list": [\n    3\n  ]\n}');
  assert.equal(appendJsonItem('{\n  "a": 1\n}', ['list'], 4), '{\n  "a": 1,\n  "list": [\n    4\n  ]\n}');
  assert.throws(() => appendJsonItem('{ "a": 1 }', ['a'], 2), /not a JSON array/);
});

test('CMake presets: inheritance, include files, user presets and validation like CMake', t => {
  const presets = require('../../out/core/CMakePresets');
  const root = temp(t);
  const main = write(root, 'CMakePresets.json', JSON.stringify({
    version: 6,
    include: ['presets/base.json'],
    configurePresets: [
      { name: 'windows-base', hidden: true, inherits: 'common', architecture: { value: 'x64', strategy: 'external' },
        cacheVariables: { CMAKE_BUILD_TYPE: 'Debug', USE_X: { type: 'BOOL', value: true } } },
      { name: 'x64-debug', inherits: ['windows-base'], displayName: 'x64 Debug', cacheVariables: { CMAKE_BUILD_TYPE: 'Debug' } },
      { name: 'x64-release', inherits: 'x64-debug', cacheVariables: { CMAKE_BUILD_TYPE: 'Release', USE_X: null } }
    ],
    buildPresets: [{ name: 'build-debug', configurePreset: 'x64-debug', jobs: 4 }, { name: 'orphan' }],
    workflowPresets: [{ name: 'ci', steps: [{ type: 'configure', name: 'x64-debug' }, { type: 'build', name: 'missing' }] }]
  }, null, 4));
  const base = write(root, 'presets/base.json', JSON.stringify({ version: 6, configurePresets: [
    { name: 'common', hidden: true, generator: 'Ninja', binaryDir: '${sourceDir}/out/build/${presetName}' }] }));
  const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;

  const model = presets.analyzePresets(main, fs.readFileSync(main, 'utf8'), read);
  assert.equal(model.version, 6);
  assert.deepEqual(model.files, [base]);
  assert.deepEqual(model.presets.filter(p => !p.local).map(p => p.name), ['common']);
  const debug = presets.findPreset(model, 'configurePresets', 'x64-debug');
  const release = presets.findPreset(model, 'configurePresets', 'x64-release');
  assert.deepEqual(presets.effectiveField(model, release, 'generator'), { value: 'Ninja', source: 'common' }, 'through two levels and an include file');
  assert.deepEqual(presets.effectiveField(model, release, 'architecture.strategy'), { value: 'external', source: 'windows-base' });
  assert.equal(presets.effectiveField(model, release, 'displayName'), undefined, 'displayName is not inherited');
  assert.deepEqual(presets.effectiveMap(model, debug, 'cacheVariables'), [
    { name: 'CMAKE_BUILD_TYPE', value: 'Debug', source: 'x64-debug' }, { name: 'USE_X', value: { type: 'BOOL', value: true }, source: 'windows-base' }]);
  assert.deepEqual(presets.effectiveMap(model, release, 'cacheVariables'), [
    { name: 'CMAKE_BUILD_TYPE', value: 'Release', source: 'x64-release' }, { name: 'USE_X', value: null, source: 'x64-release' }], 'null unsets');
  assert.deepEqual(model.problems.map(p => p.message), [
    'orphan has no configure preset (set one or inherit it).',
    'Step 2 of the workflow ci uses a build preset that does not exist: missing.']);

  // CMakeUserPresets.json includes CMakePresets.json; the user file's own version applies to its presets.
  const user = path.join(root, 'CMakeUserPresets.json');
  const userModel = presets.analyzePresets(user, JSON.stringify({ version: 2, configurePresets: [
    { name: 'mine', inherits: 'x64-debug', installDir: 'out/install' },
    { name: 'loop-a', inherits: 'loop-b', hidden: true }, { name: 'loop-b', inherits: 'loop-a', hidden: true }],
  packagePresets: [{ name: 'pkg', configurePreset: 'mine' }] }), read);
  assert.deepEqual(userModel.files, [main, base]);
  assert.deepEqual(presets.effectiveField(userModel, presets.findPreset(userModel, 'configurePresets', 'mine'), 'binaryDir'),
    { value: '${sourceDir}/out/build/${presetName}', source: 'common' }, 'generator and binaryDir inherited: no error before version 3');
  assert.deepEqual(userModel.problems.map(p => [p.severity, p.message]), [
    ['warning', '"installDir" needs version 3 or later (the file has version 2).'],
    ['error', '"packagePresets" needs version 6 or later (the file has version 2).'],
    ['error', 'loop-a inherits from itself (cycle).'], ['error', 'loop-b inherits from itself (cycle).']]);

  const broken = presets.analyzePresets(main, '{ "configurePresets": [ { "name": "a", "inherits": "nope" }, { "name": "a" }, {} ], "include": ["gone.json"] }', read);
  assert.deepEqual(broken.problems.map(p => p.message), [
    'Preset 3 of "configurePresets" has no name.', `The included file ${path.join(root, 'gone.json')} was not found.`,
    'The "version" field is missing (CMake requires it).', 'The name a is used by more than one preset.',
    'a inherits from nope, which does not exist.', 'The name a is used by more than one preset.']);
});

test('CMake presets: edits keep the indentation, the line endings and the fields the editor does not show', () => {
  const presets = require('../../out/core/CMakePresets');
  const vendor = '"vendor": { "example.com/tool": { "keep": true } }';
  const text = ['{', '    "version": 3,', '    "configurePresets": [', '        {', '            "name": "base",', '            "hidden": true,',
    '            "generator": "Ninja",', `            ${vendor}`, '        },', '        {', '            "name": "debug",', '            "inherits": "base",',
    '            "architecture": "x64"', '        }', '    ],', '    "buildPresets": [', '        { "name": "build", "configurePreset": "debug" }', '    ]', '}', ''
  ].join('\r\n');
  const json = value => JSON.parse(value);
  const read = () => undefined;

  // Fields: added after the last member with the document's indentation; architecture switches between its two forms.
  const binary = presets.setPresetField(text, 'configurePresets', 1, 'binaryDir', 'out/debug');
  assert.ok(binary.includes('            "architecture": "x64",\r\n            "binaryDir": "out/debug"\r\n        }'), binary);
  const strategy = presets.setPresetField(binary, 'configurePresets', 1, 'architecture.strategy', 'external');
  assert.ok(strategy.includes('"architecture": {\r\n                "value": "x64",\r\n                "strategy": "external"\r\n            },'), strategy);
  assert.equal(presets.setPresetField(strategy, 'configurePresets', 1, 'architecture.strategy', ''), binary, 'back to the string form');
  assert.equal(presets.setPresetField(binary, 'configurePresets', 1, 'binaryDir', ''), text, 'an empty value removes the field');
  const inherits = presets.setPresetField(text, 'configurePresets', 1, 'inherits', 'base, other');
  assert.deepEqual(json(inherits).configurePresets[1].inherits, ['base', 'other']);
  assert.equal(json(presets.setPresetField(text, 'configurePresets', 1, 'inherits', 'base')).configurePresets[1].inherits, 'base', 'string form kept');
  const build = presets.setPresetField(presets.setPresetField(text, 'buildPresets', 0, 'jobs', '8'), 'buildPresets', 0, 'cleanFirst', 'true');
  assert.ok(build.includes('{ "name": "build", "configurePreset": "debug", "jobs": 8, "cleanFirst": true }'), build);
  const filter = presets.setPresetField(text, 'buildPresets', 0, 'targets', 'app, tests');
  assert.deepEqual(json(filter).buildPresets[0].targets, ['app', 'tests']);
  assert.throws(() => presets.setPresetField(text, 'buildPresets', 0, 'jobs', 'many'), /whole number/);
  assert.throws(() => presets.setPresetField(text, 'buildPresets', 0, 'cleanFirst', 'maybe'), /true or false/);
  assert.throws(() => presets.setPresetField(text, 'buildPresets', 0, 'generator', 'Ninja'), /Unknown field/);
  assert.throws(() => presets.setPresetField(text, 'buildPresets', 5, 'jobs', '1'), /no longer exists/);

  // Nested test fields: removing the last one removes the emptied objects.
  const tests = presets.addPreset(text, 'testPresets', { name: 'test', configurePreset: 'debug' });
  const output = presets.setPresetField(tests, 'testPresets', 0, 'filter.include.name', 'Unit');
  assert.deepEqual(json(output).testPresets[0].filter, { include: { name: 'Unit' } });
  assert.equal(presets.setPresetField(output, 'testPresets', 0, 'filter.include.name', ''), tests);

  // Presets: new ones formatted like the others, version raised for newer kinds, names unique.
  let model = presets.analyzePresets('CMakePresets.json', text, read);
  assert.equal(presets.uniqueName(model, 'configurePresets', 'debug'), 'debug-2');
  const added = presets.addPreset(text, 'configurePresets', presets.newPreset(model, 'configurePresets', 'release'));
  assert.ok(added.includes('        },\r\n        {\r\n            "name": "release",\r\n            "displayName": "release",\r\n            "generator": "Ninja",'), added);
  assert.throws(() => presets.addPreset(text, 'configurePresets', { name: 'debug' }), /already used/);
  const workflow = presets.addPreset(text, 'workflowPresets', presets.newPreset(model, 'workflowPresets', 'ci'));
  assert.equal(json(workflow).version, 6, 'workflow presets need version 6');
  assert.deepEqual(json(workflow).workflowPresets, [{ name: 'ci', steps: [{ type: 'configure', name: 'debug' }] }]);
  const copy = presets.duplicatePreset(text, 'configurePresets', 0, 'base-copy');
  assert.deepEqual(json(copy).configurePresets[2], { ...json(text).configurePresets[0], name: 'base-copy' }, 'vendor fields copied');
  const removed = presets.removePreset(text, 'configurePresets', 0);
  assert.deepEqual(json(removed).configurePresets.map(p => p.name), ['debug']);
  assert.ok(removed.startsWith('{\r\n    "version": 3,\r\n    "configurePresets": [\r\n        {\r\n            "name": "debug",'), removed);

  // Rename: inherits, configurePreset and workflow steps follow.
  let renamed = presets.renamePreset(workflow, 'configurePresets', 0, 'common');
  renamed = presets.renamePreset(renamed, 'configurePresets', 1, 'dbg');
  assert.equal(json(renamed).configurePresets[1].inherits, 'common');
  assert.equal(json(renamed).buildPresets[0].configurePreset, 'dbg');
  assert.deepEqual(json(renamed).workflowPresets[0].steps, [{ type: 'configure', name: 'dbg' }]);
  assert.throws(() => presets.renamePreset(text, 'configurePresets', 1, 'base'), /already used/);
  const steps = presets.setWorkflowSteps(renamed, 0, [{ type: 'configure', name: 'dbg' }, { type: 'build', name: 'build' }]);
  assert.deepEqual(json(steps).workflowPresets[0].steps, [{ type: 'configure', name: 'dbg' }, { type: 'build', name: 'build' }]);
  model = presets.analyzePresets('CMakePresets.json', steps, read);
  assert.deepEqual(model.problems, [], 'valid after the edits');
  const other = presets.setWorkflowSteps(presets.addPreset(steps, 'configurePresets', { name: 'other', binaryDir: 'out/other' }), 0,
    [{ type: 'configure', name: 'other' }, { type: 'build', name: 'build' }]);
  assert.deepEqual(presets.analyzePresets('CMakePresets.json', other, read).problems.map(p => p.message),
    ['Step 2 of the workflow ci uses build, whose configure preset is not other.']);
  assert.throws(() => presets.setWorkflowSteps(renamed, 0, [{ type: 'deploy', name: 'x' }]), /Unknown step type/);
  assert.equal(json(presets.setPresetsVersion(text, 8)).version, 8);
  assert.throws(() => presets.setPresetsVersion(text, 0), /whole number/);

  // Cache and environment variables: typed values, BOOL, unset (null), rename; the emptied map is removed.
  assert.deepEqual(presets.mapValue('cacheVariables', 'true', 'BOOL'), { type: 'BOOL', value: true });
  assert.deepEqual(presets.mapValue('cacheVariables', 'C:/tools', 'PATH'), { type: 'PATH', value: 'C:/tools' });
  assert.equal(presets.mapValue('cacheVariables', 'ON'), 'ON');
  assert.equal(presets.mapValue('environment', null), null);
  assert.throws(() => presets.mapValue('cacheVariables', 'x', 'TEXT'), /Unknown cache variable type/);
  const variable = presets.setMapEntry(text, 'configurePresets', 1, 'cacheVariables', 'CMAKE_BUILD_TYPE', 'Debug');
  assert.ok(variable.includes('            "architecture": "x64",\r\n            "cacheVariables": {\r\n                "CMAKE_BUILD_TYPE": "Debug"\r\n            }\r\n'), variable);
  const second = presets.setMapEntry(variable, 'configurePresets', 1, 'cacheVariables', 'USE_X', { type: 'BOOL', value: false });
  const moved = presets.renameMapEntry(second, 'configurePresets', 1, 'cacheVariables', 'USE_X', 'USE_Y');
  assert.deepEqual(json(moved).configurePresets[1].cacheVariables, { CMAKE_BUILD_TYPE: 'Debug', USE_Y: { type: 'BOOL', value: false } });
  assert.throws(() => presets.renameMapEntry(moved, 'configurePresets', 1, 'cacheVariables', 'USE_Y', 'CMAKE_BUILD_TYPE'), /already used/);
  assert.equal(presets.setMapEntry(variable, 'configurePresets', 1, 'cacheVariables', 'MISSING', undefined), variable, 'nothing to remove');
  assert.equal(presets.setMapEntry(variable, 'configurePresets', 1, 'cacheVariables', 'CMAKE_BUILD_TYPE', undefined), text);
  assert.throws(() => presets.setMapEntry(text, 'buildPresets', 0, 'cacheVariables', 'A', '1'), /Unknown field/);
  for (const edited of [binary, strategy, build, added, workflow, renamed, steps, variable, moved]) assert.ok(edited.includes(vendor), 'vendor field kept');

  // New file: a configure preset like Visual Studio's, valid for CMake.
  const created = presets.newPresetsFile();
  assert.deepEqual(json(created).configurePresets.map(p => [p.name, p.generator]), [['default', 'Ninja']]);
  assert.deepEqual(presets.analyzePresets('CMakePresets.json', created, read).problems, []);
});