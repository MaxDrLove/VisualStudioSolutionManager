// Runs inside the VS Code extension host started by scripts/screenshots.js. It stages each scene through the
// public UI (tree view, quick picks, output panel) and captures the whole window with scripts/capture-window.ps1.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vscode = require('vscode');

const root = process.env.DRLOVE_DEMO_ROOT;
const output = process.env.DRLOVE_SCREENSHOTS;
const captureScript = path.join(__dirname, 'capture-window.ps1');
const size = { width: 1480, height: 900 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const command = (id, ...args) => vscode.commands.executeCommand(id, ...args);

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

// Closes the quick pick of a looping command (Configuration Manager, NuGet...) until the command returns.
async function closeLoop(pending) {
  let done = false;
  void pending.finally(() => { done = true; });
  for (let attempt = 0; attempt < 6 && !done; attempt++) {
    await command('workbench.action.closeQuickOpen');
    await sleep(500);
  }
}

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.drlove-solution-manager');
  const explorer = await extension.activate();

  // ----- Window layout -----
  windowShot();
  await command('workbench.action.closeAuxiliaryBar');
  await command('workbench.action.closePanel');
  await command('drloveSolutionExplorer.focus');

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
  await child(native, 'Aurora.Engine');
  await child(tests, 'Aurora.Tests');

  // ----- 1. Solution Explorer -----
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'src', 'Aurora.App', 'Program.cs')), { preview: false });
  const service = vscode.Uri.file(path.join(root, 'src', 'Aurora.Core', 'Services', 'OrderService.cs'));
  await vscode.window.showTextDocument(service, { preview: false });
  await explorer.view.reveal(await child(await child(core, 'Services'), 'OrderService.cs'), { select: true, focus: false });
  await capture('explorer', 2500);

  // ----- 2. Configuration Manager -----
  let pending = Promise.resolve(command('drlove.configurationManager', solution));
  await capture('configuration-manager', 4000);
  await closeLoop(pending);

  // ----- 3. Project properties (MSBuild-evaluated property pages) -----
  pending = Promise.resolve(command('drlove.projectProperties', app));
  await capture('properties', 6000);
  await closeLoop(pending);

  // ----- 4. NuGet: answer "Browse..." and the search box, then show the live nuget.org results -----
  const window = vscode.window;
  const showQuickPick = window.showQuickPick;
  const showInputBox = window.showInputBox;
  window.showQuickPick = async (items, options) => {
    if (options?.title?.startsWith('NuGet —')) {
      window.showQuickPick = showQuickPick;
      return (await items).find(item => item.action === 'browse');
    }
    return showQuickPick(items, options);
  };
  window.showInputBox = async options => {
    window.showInputBox = showInputBox;
    return options?.title === 'Search NuGet packages' ? 'Serilog' : showInputBox(options);
  };
  pending = Promise.resolve(command('drlove.manageNuGet', app));
  await capture('nuget', 8000);
  await closeLoop(pending);
  window.showQuickPick = showQuickPick;
  window.showInputBox = showInputBox;

  // ----- 5. Build: MSBuild output + warning in the Problems panel and in the editor -----
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'src', 'Aurora.App', 'Program.cs')), { preview: false });
  // runBuild shows the "Dr.Love — Build" output channel itself.
  await command('drlove.build', app).then(undefined, error => console.log(`Build: ${error.message}`));
  await until(() => vscode.languages.getDiagnostics().some(([, list]) => list.some(d => d.source === 'Dr.Love')), 'build diagnostics', 30000)
    .catch(() => console.log('No build diagnostics were reported.'));
  await capture('build', 2500);
  await command('workbench.actions.view.problems');
  await capture('problems', 2000);
  await command('workbench.action.closePanel');
};
