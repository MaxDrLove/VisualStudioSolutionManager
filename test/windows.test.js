// Graphical windows (webviews). Each module in test/windows/ exports `async helpers => {}`: it opens a window with its
// command (or a designer with helpers.designer), drives the page like a user (simulated clicks and edits through
// Window.send) or calls its actions, then checks the files written. MS_WINDOWS=name1,name2 runs a subset of the
// modules; feature areas name theirs "<area>-<feature>.js".
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { Window } = require('../out/windows/Window');
const { evaluateProject } = require('../out/core/SolutionParser');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// A check reading a file that the .NET helper is replacing (atomic File.Replace) can meet a sharing violation (EBUSY or
// EPERM on Windows): it is evaluated again on the next poll.
async function until(check, message, timeout = 60000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(100)) {
    try {
      if (await check()) return;
    } catch (error) {
      if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error;
    }
  }
  throw new Error(message);
}

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.ms-solution-manager');
  const explorer = await extension.activate();
  const root = vscode.Uri.file(process.env.MS_TEST_ROOT).fsPath;
  const file = (...parts) => path.join(root, ...parts);
  const read = (...parts) => fs.readFileSync(file(...parts), 'utf8');

  // Error toasts and unexpected modal dialogs are failures; information messages are recorded.
  const errors = [];
  const infos = [];
  vscode.window.showErrorMessage = async message => { errors.push(message); return undefined; };
  vscode.window.showInformationMessage = async message => { infos.push(message); return undefined; };
  vscode.window.showWarningMessage = async (message, ...rest) => {
    errors.push(`Unexpected ${rest[0]?.modal ? 'modal ' : ''}warning: ${message}`);
    return undefined;
  };

  const labelText = node => typeof node.label === 'string' ? node.label : node.label?.label;
  const children = async parent => explorer.getChildren(parent);
  const child = async (parent, name) => {
    const list = await children(parent);
    const found = list.find(n => labelText(n) === name);
    assert.ok(found, `${name} not found in: ${list.map(labelText).join(', ')}`);
    return found;
  };
  const solutionNode = async (name = 'Demo.slnx') => child(undefined, name);
  // Projects can sit in solution folders: search the solution structure only.
  const project = async (name, solution = 'Demo.slnx') => {
    const pending = [await solutionNode(solution)];
    while (pending.length) {
      const list = await children(pending.shift());
      const found = list.find(n => labelText(n) === name && (n.kind === 'project' || n.kind === 'unloaded'));
      if (found) return found;
      pending.push(...list.filter(n => n.kind === 'solutionFolder'));
    }
    throw new Error(`Project ${name} not found`);
  };
  // Item under a project: item('Lib', 'Folder', 'File.cs').
  const item = async (projectName, ...names) => {
    let node = await project(projectName);
    for (const name of names) node = await child(node, name);
    return node;
  };

  // Runs a command and returns the window it opened (or revealed), once rendered.
  const open = async (command, key, ...args) => {
    await vscode.commands.executeCommand(`ms.${command}`, ...args);
    check(command);
    let window;
    await until(() => (window = Window.all.get(key)), `${command} did not open window ${key}; open: ${[...Window.all.keys()].join(', ')}`);
    await window.idle();
    return window;
  };
  // Opens a file with a designer (custom editor, windows/editors.ts) and returns its window, once rendered.
  const designer = async (filePath, viewType) => {
    const uri = vscode.Uri.file(filePath);
    await vscode.commands.executeCommand('vscode.openWith', uri, viewType);
    const key = `editor:${viewType}:${uri.fsPath.toLowerCase()}`;
    let window;
    await until(() => (window = Window.all.get(key)), `${viewType} did not open ${filePath}; open: ${[...Window.all.keys()].join(', ')}`);
    await window.idle();
    check(`open ${viewType}`);
    return window;
  };
  // Simulates user input in a window's page, waits for the resulting actions and renders, and checks for errors.
  const click = async (window, id) => {
    await window.send({ click: id });
    await window.idle();
    check(`click #${id} in ${window.key}`);
  };
  const change = async (window, id, value) => {
    await window.send({ change: id, value });
    await window.idle();
    check(`change #${id} in ${window.key}`);
  };
  // Focuses the element and sends it a key, as a keyboard user would (Enter, ' ', ArrowRight...). A window hidden
  // behind an editor is shown first: hidden elements cannot take the focus.
  const press = async (window, id, key) => {
    if (window.panel && !window.panel.visible) {
      window.panel.reveal(undefined, true);
      await until(() => window.panel.visible, `${window.key} not shown`);
    }
    await window.send({ press: id, key });
    await window.idle();
    check(`press ${key} on #${id} in ${window.key}`);
  };
  // Fails on error toasts and page/action errors collected since the last check.
  const check = what => {
    const failures = errors.splice(0);
    for (const window of Window.all.values()) failures.push(...window.errors.splice(0).map(e => `${window.key}: ${e}`));
    if (failures.length) throw new Error(`${what}: ${failures.join(' | ')}`);
  };
  const evaluate = (solution, projectFile) => evaluateProject(solution, projectFile, explorer.settings(solution));

  const helpers = {
    assert, vscode, explorer, Window, root, file, read, errors, infos, until, sleep, labelText, children, child,
    solutionNode, project, item, open, designer, click, change, press, check, evaluate, solution: file('Demo.slnx')
  };

  const directory = path.join(__dirname, 'windows');
  const wanted = process.env.MS_WINDOWS?.split(',').map(s => s.trim()).filter(Boolean);
  const modules = fs.readdirSync(directory).filter(name => name.endsWith('.js')).map(name => name.slice(0, -3))
    .filter(name => !wanted || wanted.includes(name)).sort();
  assert.ok(modules.length, 'no window test selected');
  for (const name of modules) {
    console.log(`windows: ${name}...`);
    await require(path.join(directory, `${name}.js`))(helpers);
    check(name);
    // Each module starts without open windows; designers left dirty are saved so closing never prompts.
    for (const window of [...Window.all.values()]) if (window.panel) window.close();
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.uri.scheme === 'file') await document.save();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    console.log(`windows: ${name} verified`);
  }
};
