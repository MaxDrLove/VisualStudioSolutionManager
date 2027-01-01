// Runs inside the VS Code extension host started by scripts/screenshots.js. It stages each scene through the
// public UI (tree view, graphical windows, output panel) and captures the whole window with scripts/capture-window.ps1.
// MS_SCENES=name1,name2 captures a subset of the scenes.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vscode = require('vscode');

const root = process.env.MS_DEMO_ROOT;
const output = process.env.MS_SCREENSHOTS;
const captureScript = path.join(__dirname, 'capture-window.ps1');
const size = { width: 1480, height: 900 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const command = (id, ...args) => vscode.commands.executeCommand(id, ...args);
const wanted = process.env.MS_SCENES?.split(',').map(s => s.trim()).filter(Boolean);

// Window helper: resizes (no output file) or captures (output file) the window owning this extension host.
function windowShot(name) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', captureScript, '-ProcessId', String(process.pid)];
  if (name) args.push('-Output', path.join(output, `${name}.png`));
  else args.push('-Width', String(size.width), '-Height', String(size.height));
  console.log(execFileSync('powershell.exe', args, { encoding: 'utf8' }).trim());
}

// Clears transient UI (toasts, quick picks) and waits for animations before a capture.
async function capture(name, delay = 1200) {
  await command('notifications.clearAll');
  await sleep(delay);
  windowShot(name);
}

async function until(check, message, timeout = 120000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(250)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${message}`);
}

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.ms-solution-manager');
  const explorer = await extension.activate();
  // Same module instance as the extension (a path built from extensionPath may differ in drive letter case).
  const { Window } = require('../out/windows/Window');

  // ----- Window layout -----
  windowShot();
  await command('workbench.action.closeAuxiliaryBar');
  await command('workbench.action.closePanel');
  await command('msSolutionExplorer.focus');

  // ----- Tree helpers (nodes are SolutionNode instances: kind + name) -----
  const children = parent => explorer.getChildren(parent);
  const child = async (parent, name) => until(async () => (await children(parent)).find(node => node.name === name), `node ${name}`);
  const expand = async node => {
    await explorer.view.reveal(node, { expand: true, select: false, focus: false });
    await sleep(300);
    return node;
  };
  const solution = await until(async () => (await children(undefined)).find(node => node.name === 'Aurora.slnx'), 'Aurora.slnx');
  await expand(solution);
  const folder = async name => expand(await child(solution, name));
  const src = await folder('src');
  const native = await folder('native');
  await folder('Solution Items');
  const tests = await folder('tests');
  const app = await expand(await child(src, 'Aurora.App'));
  const core = await expand(await child(src, 'Aurora.Core'));
  const dependencies = await expand(await child(app, 'Dependencies'));
  for (const group of await children(dependencies)) await expand(group);
  await expand(await child(core, 'Services'));
  await expand(await child(core, 'Models'));
  const engine = await child(native, 'Aurora.Engine');
  await child(tests, 'Aurora.Tests');
  await command('ms.setStartup', app);

  // Opens a graphical window with its command and waits until its page has rendered.
  const openWindow = async (key, id, ...args) => {
    await command(id, ...args);
    const window = await until(() => Window.all.get(key), `window ${key}`);
    await window.idle(180000);
    return window;
  };
  const closeWindows = async () => {
    for (const window of [...Window.all.values()]) if (window.panel) window.close();
    await command('workbench.action.closeAllEditors');
  };
  const lower = file => file.toLowerCase();

  const scenes = {
    // Solution Explorer with the docked Properties window and the status bar toolbar.
    async explorer() {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'src', 'Aurora.App', 'Program.cs')), { preview: false });
      const service = vscode.Uri.file(path.join(root, 'src', 'Aurora.Core', 'Services', 'OrderService.cs'));
      await vscode.window.showTextDocument(service, { preview: false });
      await explorer.view.reveal(await child(await child(core, 'Services'), 'OrderService.cs'), { select: true, focus: false });
      await command('msProperties.focus');
      await explorer.view.reveal(await child(await child(core, 'Services'), 'OrderService.cs'), { select: true, focus: true });
      const properties = await until(() => Window.all.get('properties'), 'Properties window');
      await until(() => properties.state?.name === 'OrderService.cs', 'Properties of OrderService.cs');
      await properties.idle();
      await capture('explorer', 2500);
    },
    // Project Property Pages of the C# application.
    async properties() {
      await openWindow(`propertyPages:${lower(app.project.path)}`, 'ms.projectProperties', app);
      await capture('properties', 2000);
      await closeWindows();
    },
    // Property Pages of the C++ project on the C/C++ page, like the classic Visual Studio dialog.
    async 'properties-cpp'() {
      const window = await openWindow(`propertyPages:${lower(engine.project.path)}`, 'ms.projectProperties', engine);
      await window.send({ click: 'page-C/C++' });
      await window.idle();
      await capture('properties-cpp', 2000);
      await closeWindows();
    },
    async 'configuration-manager'() {
      await openWindow(`configurationManager:${lower(solution.solution)}`, 'ms.configurationManager', solution);
      await capture('configuration-manager', 2000);
      await closeWindows();
    },
    async 'startup-projects'() {
      await openWindow(`solutionPropertyPages:${lower(solution.solution)}`, 'ms.setStartupProjects', solution);
      await capture('startup-projects', 2000);
      await closeWindows();
    },
    // NuGet Package Manager with live nuget.org results.
    async nuget() {
      const window = await openWindow(`nuget:${lower(app.project.path)}`, 'ms.manageNuGet', app);
      await window.send({ click: 'tab-browse' });
      await window.send({ change: 'search', value: 'Serilog' });
      await window.send({ click: 'refresh' });
      await until(() => window.state.browse && window.state.browse.term === 'Serilog', 'NuGet search', 180000);
      await window.idle(60000);
      await window.send({ click: 'package-Serilog' });
      await window.idle(60000);
      await capture('nuget', 3000);
      await closeWindows();
    },
    async 'batch-build'() {
      await openWindow(`batchBuild:${lower(solution.solution)}`, 'ms.batchBuild', solution);
      await capture('batch-build', 2000);
      await closeWindows();
    },
    // Dependency Graph with the packages, Aurora.Core selected (its dependents highlighted).
    async 'dependency-graph'() {
      const window = await openWindow(`dependencyGraph:${lower(solution.solution)}`, 'ms.dependencyGraph', solution);
      await window.send({ change: 'show-packages', value: true });
      await window.idle(60000);
      await window.send({ click: `node-${window.state.layout.nodes.findIndex(n => n.label === 'Aurora.Core')}` });
      await window.idle();
      await capture('dependency-graph', 2000);
      await closeWindows();
    },
    // CMake Presets editor: x64-release inherits its generator, folders and cache variables (shown with their preset).
    async 'cmake-presets'() {
      const folder = path.join(root, 'native', 'Renderer');
      const file = path.join(folder, 'CMakePresets.json');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.25)\nproject(Renderer CXX)\nadd_executable(renderer main.cpp)\n');
      fs.writeFileSync(file, JSON.stringify({
        version: 6,
        configurePresets: [
          { name: 'windows-base', hidden: true, generator: 'Ninja', binaryDir: '${sourceDir}/out/build/${presetName}', installDir: '${sourceDir}/out/install/${presetName}',
            cacheVariables: { CMAKE_C_COMPILER: 'cl.exe', CMAKE_CXX_COMPILER: 'cl.exe' } },
          { name: 'x64-debug', displayName: 'x64 Debug', inherits: 'windows-base', architecture: { value: 'x64', strategy: 'external' },
            cacheVariables: { CMAKE_BUILD_TYPE: 'Debug' } },
          { name: 'x64-release', displayName: 'x64 Release', inherits: 'x64-debug', cacheVariables: { CMAKE_BUILD_TYPE: 'Release', ENABLE_LTO: { type: 'BOOL', value: true } } }
        ],
        buildPresets: [{ name: 'build-release', configurePreset: 'x64-release', jobs: 8 }],
        testPresets: [{ name: 'test-release', configurePreset: 'x64-release', output: { outputOnFailure: true } }],
        workflowPresets: [{ name: 'ci', steps: [{ type: 'configure', name: 'x64-release' }, { type: 'build', name: 'build-release' }, { type: 'test', name: 'test-release' }] }]
      }, null, 2) + '\n');
      await command('vscode.openWith', vscode.Uri.file(file), 'ms.cmakePresets');
      const window = await until(() => Window.all.get(`editor:ms.cmakePresets:${lower(file)}`), 'CMake Presets editor');
      await window.idle();
      await window.send({ click: 'preset-x64-release' });
      await window.idle();
      await capture('cmake-presets', 2000);
      await closeWindows();
    },
    // Build: MSBuild output + warning in the Problems panel and in the editor.
    async build() {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'src', 'Aurora.App', 'Program.cs')), { preview: false });
      // runBuild shows the "MS — Build" output channel itself.
      await command('ms.build', app).then(undefined, error => console.log(`Build: ${error.message}`));
      await until(() => vscode.languages.getDiagnostics().some(([, list]) => list.some(d => d.source === 'MS')), 'build diagnostics', 30000)
        .catch(() => console.log('No build diagnostics were reported.'));
      await capture('build', 2500);
      await command('workbench.actions.view.problems');
      await capture('problems', 2000);
      await command('workbench.action.closePanel');
    }
  };
  for (const [name, scene] of Object.entries(scenes)) {
    if (wanted && !wanted.includes(name) && !(name === 'build' && wanted.includes('problems'))) continue;
    console.log(`scene: ${name}`);
    try {
      await scene();
    } catch (error) {
      console.log(`scene ${name} failed: ${error.stack ?? error}`);
      await closeWindows();
    }
  }
};
