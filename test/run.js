const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } = require('@vscode/test-electron');
const { fixture, writeBuildProject } = require('./fixture');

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
    write('Lib/Class1.cs', 'var message = "Dr.Love";\nSystem.Console.WriteLine(message);\n');
    write('Debug.slnx', '<Solution>\n  <Configurations><Platform Name="x64" /></Configurations>\n  <Project Path="Lib/Lib.csproj" />\n</Solution>\n');
  },
  // French display language (language pack + --locale=fr): manifest, tree and .NET helper messages are translated.
  l10n() {},
  // Graphical windows (webviews) driven through their pages: test/windows/*.js (DRLOVE_WINDOWS=a,b runs a subset).
  windows(data) {
    const { write } = data;
    writeBuildProject(data);
    write('Lib/data.json', '{}');
  }
};

const tests = { main: 'vscode.test.js', ui: 'ui.test.js', debug: 'debug.test.js', l10n: 'l10n.host.test.js', windows: 'windows.test.js' };
// Extensions each suite needs, installed in its own isolated extensions folder.
const required = {
  debug: ['ms-dotnettools.csharp', ...process.platform === 'win32' ? ['ms-vscode.cpptools'] : []],
  l10n: ['ms-ceintl.vscode-language-pack-fr']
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
    suites[name](data);
    const extensions = !!required[name] || process.env.DRLOVE_TEST_EXTENSIONS === '1';
    // The language pack lives in its own folder so that the other suites keep an English UI.
    const extensionsDirectory = path.join(profile, name === 'l10n' ? 'extensions-l10n' : 'extensions');
    if (required[name]) installExtensions(executable, extensionsDirectory, required[name]);
    // DRLOVE_TEST_PROFILE gives concurrent runs of the same suite their own VS Code profile.
    const user = path.join(profile, `user-${name}${process.env.DRLOVE_TEST_PROFILE ? `-${process.env.DRLOVE_TEST_PROFILE}` : ''}`);
    // A quiet, deterministic profile: the built-in AI/agent features of recent builds slow down the first start.
    const settings = path.join(user, 'User', 'settings.json');
    if (!fs.existsSync(settings)) {
      fs.mkdirSync(path.dirname(settings), { recursive: true });
      fs.writeFileSync(settings, JSON.stringify({
        'chat.disableAIFeatures': true, 'workbench.startupEditor': 'none', 'git.enabled': false,
        'extensions.autoCheckUpdates': false, 'extensions.autoUpdate': false, 'telemetry.telemetryLevel': 'off'
      }, null, 2));
    }
    execFileSync(executable, [
      root, ...extensions ? [] : ['--disable-extensions'], ...name === 'l10n' ? ['--locale=fr'] : [],
      '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
      '--disable-updates', '--disable-telemetry', '--disable-gpu',
      `--user-data-dir=${user}`,
      `--extensions-dir=${extensionsDirectory}`,
      `--extensionDevelopmentPath=${path.resolve(__dirname, '..')}`,
      `--extensionTestsPath=${path.join(__dirname, tests[name])}`
    ], { stdio: 'inherit', timeout: Number(process.env.DRLOVE_TEST_TIMEOUT) || 3600000, env: { ...process.env, DRLOVE_TEST_ROOT: root } });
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
