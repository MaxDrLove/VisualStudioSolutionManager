const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } = require('@vscode/test-electron');
const { fixture, writeBuildProject, writeTestProject, legacyFixture } = require('./fixture');
const { ready: languagePackReady } = require('./i18n.warmup');

const suites = {
  // Tree, navigation, refresh, build and launch on a .slnx workspace.
  main(data) {
    const { write } = data;
    writeBuildProject(data);
    write('Build.slnx', `<Solution>
      <Configurations><Platform Name="Any CPU" /><Platform Name="x64" /></Configurations>
      <Project Path="Lib/Lib.csproj"><Platform Solution="*|x64" Project="x64" /></Project>
    </Solution>`);
    write('Second.slnx', '<Solution><Project Path="Missing.csproj" /></Solution>');
    write('Invalid.slnx', '<Solution><Project');
    write('App/appsettings.json', '{}');
    write('App/appsettings.Development.json', '{}');
  },
  // Every dialog-driven command, with scripted answers, on a .sln workspace.
  ui(data) {
    const { write, file } = data;
    const framework = writeBuildProject(data);
    write('App/App.csproj', fs.readFileSync(file('App', 'App.csproj'), 'utf8')
      .replace(/\s*<PackageReference Include="Example" Version="2.0.0" \/>/, '').replace('net8.0', framework));
    write('Lib/data.json', '{}');
    write('README.md', '# Demo\n');
    write('External.cs', 'class External {}');
    write('External2.cs', 'class External2 {}');
    write('Extra/Tool/Tool.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  },
  // F5 with the real C# (and on Windows C/C++) debuggers, installed in the isolated test extensions folder.
  debug(data) {
    const { write } = data;
    writeBuildProject(data);
    write('Lib/Class1.cs', 'var message = "MS Solution Manager";\nSystem.Console.WriteLine(message);\n');
    write('Debug.slnx', '<Solution>\n  <Configurations><Platform Name="x64" /></Configurations>\n  <Project Path="Lib/Lib.csproj" />\n</Solution>\n');
  },
  // French display language (language pack + --locale=fr): manifest, tree and .NET helper messages are translated.
  i18n() {},
  // Graphical windows (webviews) driven through their pages: test/windows/*.js (MS_WINDOWS=a,b runs a subset).
  windows(data) {
    const { write } = data;
    writeBuildProject(data);
    write('Lib/data.json', '{}');
  },
  // Folder Projects (Open Folder mode) next to the solution: a CMake project (library, executable and test) and an
  // NMake makefile (Windows) or GNU makefile.
  folders(data) {
    const { write } = data;
    write('Native/CMakeLists.txt', [
      'cmake_minimum_required(VERSION 3.15)', 'project(Native C)', 'enable_testing()',
      'add_library(core STATIC core.c)', 'add_executable(hello main.c)', 'target_link_libraries(hello PRIVATE core)',
      'add_test(NAME hello COMMAND hello)', ''
    ].join('\n'));
    write('Native/core.c', 'int core_value(void) { return 42; }\n');
    write('Native/main.c', '#include <stdio.h>\nint core_value(void);\nint main(void) { printf("%d\\n", core_value()); return 0; }\n');
    write('Legacy/tool.c', '#include <stdio.h>\nint main(void) { puts("tool"); return 0; }\n');
    write('Legacy/Makefile', process.platform === 'win32'
      ? '!IFNDEF CFG\nCFG = Debug\n!ENDIF\n\nall: tool.exe\n\ntool.exe: tool.c\n\tcl /nologo /Fetool.exe tool.c\n\nslow:\n\tping -n 120 127.0.0.1 >nul\n\nclean:\n\t-del /q tool.exe tool.obj 2>nul\n'
      : '.PHONY: all slow clean\nall: tool\n\ntool: tool.c\n\tcc -o tool tool.c\n\nslow:\n\tsleep 120\n\nclean:\n\trm -f tool\n');
  },
  // C/C++ IntelliSense through the C/C++ extension: a solution for the Visual C++ project that the test creates, and a
  // CMake project whose include folder, define and C++ standard come from its targets. Static assertions fail with a
  // known message only when IntelliSense uses the provided defines and include folders.
  intellisense(data) {
    const { write } = data;
    write('.vscode/settings.json', JSON.stringify({ 'C_Cpp.default.configurationProvider': 'drlove.ms-solution-manager', 'C_Cpp.errorSquiggles': 'enabled' }, null, 2));
    write('Native.slnx', '<Solution><Configurations><Platform Name="x64" /></Configurations></Solution>');
    write('Cm/CMakeLists.txt', [
      'cmake_minimum_required(VERSION 3.15)', 'project(Cm CXX)', 'add_executable(app main.cpp)', 'target_include_directories(app PRIVATE include)',
      'target_compile_definitions(app PRIVATE CM_FEATURE=1)', 'target_compile_features(app PRIVATE cxx_std_20)', ''
    ].join('\n'));
    write('Cm/include/cm.h', '#define CM_VALUE 2\n');
    write('Cm/main.cpp', '#include "cm.h"\nstatic_assert(CM_FEATURE == 2, "ms-cmake-define");\nstatic_assert(CM_VALUE == 3, "ms-cmake-include");\nint main() { return 0; }\n');
  },
  // Legacy .NET Framework solution using packages.config (legacyFixture) with a local package source, alone in the
  // workspace. Restored packages go to .vs/nuget-packages (NUGET_PACKAGES, see launch), never to the user's cache.
  legacy(data) {
    for (const entry of fs.readdirSync(data.root)) fs.rmSync(path.join(data.root, entry), { recursive: true, force: true });
    legacyFixture({ root: data.root, feed: true });
  },
  // Test Explorer: an MSTest project (writeTestProject) alone in its solution, a CMake project with CTest tests (Native)
  // and, on Windows, a Native Unit Test project (CppUnitTest) from the extension's template in its own solution (Visual
  // Studio MSBuild builds C++ projects, and builds them with .NET SDK projects only when it can load the .NET SDK), none
  // of them built before the tests run, and the C# and C/C++ extensions for Debug.
  async testing(data) {
    for (const entry of fs.readdirSync(data.root)) fs.rmSync(path.join(data.root, entry), { recursive: true, force: true });
    writeTestProject(data);
    data.write('Testing.slnx', '<Solution>\n  <Project Path="Tests/Tests.csproj" />\n</Solution>\n');
    data.write('Native/CMakeLists.txt', [
      'cmake_minimum_required(VERSION 3.20)', 'project(Native C)', 'enable_testing()', 'add_executable(tool main.c)',
      'add_test(NAME passes COMMAND tool pass)', 'add_test(NAME fails COMMAND tool fail)',
      'add_test(NAME skipped COMMAND tool skip)', 'set_tests_properties(skipped PROPERTIES SKIP_RETURN_CODE 77)',
      'add_test(NAME disabled COMMAND tool pass)', 'set_tests_properties(disabled PROPERTIES DISABLED TRUE)',
      'add_test(NAME env COMMAND tool env)', 'set_tests_properties(env PROPERTIES ENVIRONMENT "PROBE_VALUE=42" LABELS unit)', ''
    ].join('\n'));
    data.write('Native/main.c', [
      '#include <stdio.h>', '#include <stdlib.h>', '#include <string.h>', 'int main(int argc, char **argv) {',
      '  const char *mode = argc > 1 ? argv[1] : "pass";', '  printf("mode %s\\n", mode);',
      '  if (!strcmp(mode, "fail")) { fprintf(stderr, "failure detail\\n"); return 3; }', '  if (!strcmp(mode, "skip")) return 77;',
      '  if (!strcmp(mode, "env")) { const char *value = getenv("PROBE_VALUE"); printf("env %s\\n", value ? value : "-"); return value && !strcmp(value, "42") ? 0 : 1; }',
      '  return 0;', '}', ''
    ].join('\n'));
    if (process.platform === 'win32') await writeCppTestProject(data);
  },
  // Git integration with the built-in Git extension (disabled in the other suites' profile, enabled here by the workspace
  // settings): the Demo solution with a buildable Lib, committed, without any pending change.
  git(data) {
    const { write, root } = data;
    writeBuildProject(data);
    // A final line break, so that appending lines leaves the committed ones unchanged for Annotate.
    write('Lib/Class1.cs', 'System.Console.WriteLine("OK");\n');
    write('.gitignore', 'bin/\nobj/\n.vs/\n.vscode/\n');
    write('.vscode/settings.json', JSON.stringify({ 'git.enabled': true, 'git.autoRepositoryDetection': true }, null, 2));
    const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'user.name', 'MS Test');
    git('config', 'user.email', 'ms.test@example.com');
    git('config', 'core.autocrlf', 'false');
    git('add', '-A');
    git('commit', '-qm', 'Initial commit');
  },
  // C# refactorings with the real C# extension, alone in the workspace: a restored library whose RootNamespace is not its
  // name, with files named after their types (Engine.cs used by Car.cs), files whose namespace does not match their
  // folder (file-scoped Client.cs, block-scoped Store.cs, both used by Uses.cs) and files Sync Namespaces leaves alone
  // (already matching, generated, partial).
  csharp(data) {
    for (const entry of fs.readdirSync(data.root)) fs.rmSync(path.join(data.root, entry), { recursive: true, force: true });
    const { write, dotnet } = data;
    const framework = `net${dotnet('--version').split('.')[0]}.0`;
    write('Lib/Lib.csproj', `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>${framework}</TargetFramework>\n` +
      '    <RootNamespace>Contoso.Lib</RootNamespace>\n    <NuGetAudit>false</NuGetAudit>\n  </PropertyGroup>\n</Project>\n');
    write('Lib/Engine.cs', 'namespace Contoso.Lib;\n\npublic class Engine\n{\n    public int Power => 1;\n}\n');
    write('Lib/Car.cs', 'namespace Contoso.Lib;\n\npublic class Car\n{\n    public Engine Motor { get; } = new Engine();\n}\n');
    write('Lib/Uses.cs', 'namespace Contoso.Lib;\n\npublic class Uses\n{\n    public Client C { get; } = new Client();\n    public Store S { get; } = new Store();\n}\n');
    write('Lib/Services/Client.cs', 'namespace Contoso.Lib;\n\npublic class Client\n{\n}\n');
    write('Lib/Services/Data/Store.cs', 'namespace Contoso.Lib\n{\n    public class Store\n    {\n    }\n}\n');
    write('Lib/Services/Good.cs', 'namespace Contoso.Lib.Services;\n\npublic class Good\n{\n}\n');
    write('Lib/Services/Proxy.g.cs', 'namespace Contoso.Lib;\n\npublic class Proxy\n{\n}\n');
    write('Lib/Services/View.cs', 'namespace Contoso.Lib;\n\npublic partial class View\n{\n}\n');
    write('Lib/Services/View.Designer.cs', 'namespace Contoso.Lib;\n\npartial class View\n{\n    public int Width => 1;\n}\n');
    dotnet('new', 'sln', '--name', 'Refactor', '--format', 'sln', '--no-update-check');
    dotnet('sln', 'Refactor.sln', 'add', path.join('Lib', 'Lib.csproj'));
    dotnet('restore', 'Refactor.sln');
  }
};

const tests = {
  main: 'vscode.test.js', ui: 'ui.test.js', debug: 'debug.test.js', i18n: 'i18n.host.test.js', windows: 'windows.test.js', folders: 'folders.test.js',
  intellisense: 'intellisense.test.js', legacy: 'legacy.host.test.js', testing: 'testing.host.test.js', git: 'git.host.test.js', csharp: 'csharp.test.js'
};

// UnitTests.slnx with CppTests/CppTests.vcxproj, created like New Project > C++ Native Unit Test Project, and tests that
// pass, fail, are ignored and write to the log. Nothing is left when C++ projects cannot be created on this machine.
async function writeCppTestProject(data) {
  const { createCppProject, editSolution } = require('../out/core/SolutionParser');
  const solution = path.join(data.root, 'UnitTests.slnx');
  try {
    data.write('UnitTests.slnx', '<Solution>\n</Solution>\n');
    const project = path.join(data.root, 'CppTests', 'CppTests.vcxproj');
    await createCppProject(solution, project, 'test', ['x64']);
    await editSolution(solution, { action: 'addProjects', files: [project] });
    data.write('CppTests/CppTests.cpp', [
      '#include "CppUnitTest.h"', '', 'using namespace Microsoft::VisualStudio::CppUnitTestFramework;', '', 'namespace Probe', '{',
      '    TEST_CLASS(MathTests)', '    {', '    public:', '        TEST_METHOD(Adds)', '        {', '            int sum = 2 + 2;',
      '            Assert::AreEqual(4, sum);', '        }', '', '        TEST_METHOD(Fails)', '        {', '            Assert::AreEqual(5, 2 + 2, L"two and two");',
      '        }', '', '        BEGIN_TEST_METHOD_ATTRIBUTE(Ignored)', '            TEST_IGNORE()', '        END_TEST_METHOD_ATTRIBUTE()', '',
      '        TEST_METHOD(Ignored)', '        {', '        }', '', '        TEST_METHOD(Logs)', '        {', '            Logger::WriteMessage("log line");',
      '        }', '    };', '}', ''
    ].join('\r\n'));
  } catch (error) {
    console.log(`testing: no C++ test project (${error.message})`);
    for (const entry of ['UnitTests.slnx', 'CppTests']) fs.rmSync(path.join(data.root, entry), { recursive: true, force: true });
  }
}
// Extensions each suite needs, installed in its own isolated extensions folder.
const required = {
  debug: ['ms-dotnettools.csharp', ...process.platform === 'win32' ? ['ms-vscode.cpptools'] : []],
  i18n: ['ms-ceintl.vscode-language-pack-fr'],
  intellisense: ['ms-vscode.cpptools'],
  testing: ['ms-dotnettools.csharp', 'ms-vscode.cpptools'],
  csharp: ['ms-dotnettools.csharp']
};

function installExtensions(executable, directory, ids) {
  const installed = fs.existsSync(directory) ? fs.readdirSync(directory).map(name => name.toLowerCase()) : [];
  const missing = ids.filter(id => !installed.some(name => name.startsWith(`${id}-`)));
  if (!missing.length) return;
  const cli = resolveCliPathFromVSCodeExecutablePath(executable);
  execFileSync(`"${cli}"`, [`"--extensions-dir=${directory}"`, ...missing.flatMap(id => ['--install-extension', id])],
    { stdio: 'inherit', shell: true, timeout: 900000 });
}

async function launch(executable, name) {
  const data = fixture(name === 'ui' ? 'sln' : 'slnx');
  const { root, cleanup } = data;
  const profile = path.resolve(__dirname, '..', '.vscode-test');
  try {
    await suites[name](data);
    const extensions = !!required[name] || process.env.MS_TEST_EXTENSIONS === '1';
    // The language pack lives in its own folder so that the other suites keep an English UI.
    const extensionsDirectory = path.join(profile, name === 'i18n' ? 'extensions-i18n' : 'extensions');
    if (required[name]) installExtensions(executable, extensionsDirectory, required[name]);
    // MS_TEST_PROFILE gives concurrent runs of the same suite their own VS Code profile.
    const user = path.join(profile, `user-${name}${process.env.MS_TEST_PROFILE ? `-${process.env.MS_TEST_PROFILE}` : ''}`);
    // A quiet, deterministic profile: the built-in AI/agent features of recent builds slow down the first start.
    const settings = path.join(user, 'User', 'settings.json');
    if (!fs.existsSync(settings)) {
      fs.mkdirSync(path.dirname(settings), { recursive: true });
      fs.writeFileSync(settings, JSON.stringify({
        'chat.disableAIFeatures': true, 'workbench.startupEditor': 'none', 'git.enabled': false,
        'extensions.autoCheckUpdates': false, 'extensions.autoUpdate': false, 'telemetry.telemetryLevel': 'off'
      }, null, 2));
    }
    const args = [
      ...extensions ? [] : ['--disable-extensions'], ...name === 'i18n' ? ['--locale=fr'] : [],
      '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
      '--disable-updates', '--disable-telemetry', '--disable-gpu',
      `--user-data-dir=${user}`,
      `--extensions-dir=${extensionsDirectory}`,
      `--extensionDevelopmentPath=${path.resolve(__dirname, '..')}`
    ];
    // VS Code applies --locale through <user data>/languagepacks.json, which only its shared process writes, at startup:
    // a new profile (a fresh CI runner) starts once without a workspace to create it.
    const languagePacks = path.join(user, 'languagepacks.json');
    if (name === 'i18n' && !languagePackReady(languagePacks, 'fr'))
      execFileSync(executable, [...args, `--extensionTestsPath=${path.join(__dirname, 'i18n.warmup.js')}`],
        { stdio: 'inherit', timeout: 600000, env: { ...process.env, MS_LANGUAGE_PACKS: languagePacks } });
    execFileSync(executable, [root, ...args, `--extensionTestsPath=${path.join(__dirname, tests[name])}`], {
      stdio: 'inherit', timeout: Number(process.env.MS_TEST_TIMEOUT) || 3600000, env: {
        ...process.env, MS_TEST_ROOT: root, ...name === 'legacy' ? { NUGET_PACKAGES: path.join(root, '.vs', 'nuget-packages') } : {}
      }
    });
  } finally {
    cleanup();
  }
}

async function run() {
  const executable = process.env.VSCODE_EXECUTABLE_PATH || await downloadAndUnzipVSCode();
  const wanted = process.argv.slice(2);
  for (const name of wanted.length ? wanted : Object.keys(suites)) await launch(executable, name);
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
