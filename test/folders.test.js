// Folder Projects (Open Folder mode) in VS Code, next to a solution: the CMake and make projects of the workspace are
// found; CMake configures with the installed tools and lists its targets (File API); a compile error reaches the
// Problems panel at its line; the Release configuration builds and starts an executable target; CTest runs; Clean
// deletes the outputs; an NMake makefile builds in the MSVC environment and Cancel Build stops it; a missing tool tells
// how to install it; a new build file appears without reloading.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { discoverTools, visualStudioInstallations } = require('../out/core/BuildSystems');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Error notifications are recorded; quick picks answer with the item labelled `answer`.
const errors = [];
let answer;
vscode.window.showErrorMessage = async message => { errors.push(message); return undefined; };
vscode.window.showInformationMessage = async () => undefined;
vscode.window.showQuickPick = async (items, options) => {
  const list = await items;
  const found = list.find(item => item.label === answer);
  if (!found) throw new Error(`"${answer}" not found in ${options?.title}: ${list.map(item => item.label).join(', ')}`);
  answer = undefined;
  return found;
};

// Runs a command and returns the error messages it showed.
async function run(command, ...args) {
  errors.length = 0;
  await vscode.commands.executeCommand(command, ...args);
  return errors.splice(0);
}
const succeeds = async (command, ...args) => assert.deepEqual(await run(command, ...args), [], `${command} failed`);

// Resolves with the exit code of the next process task started by Dr.Love.
const taskEnd = () => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    subscription.dispose();
    reject(new Error('The program did not exit.'));
  }, 60000);
  const subscription = vscode.tasks.onDidEndTaskProcess(event => {
    if (event.execution.task.source !== 'Dr.Love') return;
    clearTimeout(timer);
    subscription.dispose();
    resolve(event.exitCode);
  });
});

exports.run = async () => {
  const { folderProjects: view } = await vscode.extensions.getExtension('drlove.drlove-solution-manager').activate();
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const file = (...parts) => path.join(root, ...parts);
  const child = async (label, parent) => {
    const children = await view.getChildren(parent);
    const found = children.find(node => node.label === label);
    assert.ok(found, `${label} not found in: ${children.map(node => node.label).join(', ')}`);
    return found;
  };
  const problems = source => vscode.languages.getDiagnostics(vscode.Uri.file(source)).filter(d => d.source === 'Dr.Love');

  // ===== Detection =====
  const projects = await view.all();
  assert.deepEqual(projects.map(project => `${view.label(project)} ${project.buildSystem}`).sort(), ['Legacy make', 'Native cmake']);
  let native = await child('Native');
  assert.equal(native.contextValue, 'folderProject cmake configurable');
  assert.equal(native.description, 'CMake · Debug');
  const unconfigured = await view.getChildren(native);
  assert.equal(unconfigured[0].contextValue, 'folderInfo');
  assert.equal(unconfigured[0].command.command, 'drlove.folderConfigure');
  const legacy = await child('Legacy');
  assert.equal(legacy.contextValue, 'folderProject make');
  assert.deepEqual((await view.getChildren(legacy)).map(node => node.label), process.platform === 'win32'
    ? ['all', 'tool.exe', 'slow', 'clean'] : ['all', 'tool', 'slow', 'clean']);
  console.log('Dr.Love folders: CMake and make projects found next to the solution, makefile targets listed.');

  const tools = await discoverTools();
  // The tools report lists the native build tools: version, path and origin, or how to install them.
  await succeeds('drlove.showTools');
  const report = vscode.window.activeTextEditor.document.getText();
  assert.match(report, /^## Native build tools$/m);
  for (const [tool, name] of [['cmake', 'CMake'], ['ninja', 'Ninja'], ['meson', 'Meson']]) {
    const info = tools[tool];
    assert.ok(report.includes(info ? `**${name}**: ${info.version} — \`${info.path}\`` : `**${name}**: _not detected_ — ${name} was not found`), `${name} in:\n${report}`);
  }
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  console.log('Dr.Love folders: native build tools in the tools report verified.');

  const msvc = process.platform === 'win32' && (await visualStudioInstallations()).some(vs => vs.vcvars);
  if (!tools.cmake || (process.platform === 'win32' && !msvc)) {
    console.log('Dr.Love folders: CMake or the MSVC build tools are not installed, builds skipped.');
    return;
  }

  // ===== CMake: configure, targets, compile error, Release, run, CTest, clean =====
  await succeeds('drlove.folderConfigure', native);
  native = await child('Native');
  assert.equal(native.contextValue, 'folderProject cmake configurable configured');
  let hello = await child('hello', native);
  assert.equal(hello.contextValue, process.platform === 'win32' ? 'folderTarget executable runnable' : hello.contextValue);
  assert.equal((await child('core', native)).description, 'Static Library');
  await child('main.c', hello);
  await succeeds('drlove.folderOpenBuildFile', hello);
  assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, file('Native', 'CMakeLists.txt'));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  const main = file('Native', 'main.c');
  const valid = fs.readFileSync(main, 'utf8');
  fs.writeFileSync(main, '#include <stdio.h>\nint core_value(void);\nint main(void) { return missing; }\n');
  const failure = await run('drlove.folderBuild', native);
  assert.equal(failure.length, 1);
  assert.match(failure[0], /failed/);
  assert.ok(problems(main).some(d => d.range.start.line === 2 && (d.code === 'C2065' || /missing/.test(d.message))), JSON.stringify(problems(main)));
  fs.writeFileSync(main, valid);

  answer = 'Release';
  await succeeds('drlove.folderSelectConfiguration', native);
  native = await child('Native');
  assert.equal(native.description, 'CMake · Release');
  hello = await child('hello', native);
  const ended = taskEnd();
  await succeeds('drlove.folderRun', hello);
  assert.equal(await ended, 0);
  assert.equal(problems(main).length, 0);
  const program = (await view.targets(native.project)).targets.find(target => target.name === 'hello').artifacts[0];
  assert.ok(fs.existsSync(program), program);
  if (process.platform === 'win32') assert.match(program, /[\\/]Release[\\/]hello\.exe$/i);
  await succeeds('drlove.folderTest', native);
  await succeeds('drlove.folderClean', native);
  assert.ok(!fs.existsSync(program), `${program} not deleted by Clean`);
  console.log('Dr.Love folders: CMake configure, File API targets, compile error in Problems, Release build, run, CTest and clean verified.');

  // ===== NMake (Windows): build in the MSVC environment, compile error, Cancel Build, clean =====
  if (process.platform === 'win32') {
    const tool = file('Legacy', 'tool.exe');
    await succeeds('drlove.folderBuild', legacy);
    assert.ok(fs.existsSync(tool));
    const source = file('Legacy', 'tool.c');
    const original = fs.readFileSync(source, 'utf8');
    fs.writeFileSync(source, 'int main(void) { return missing; }\n');
    assert.equal((await run('drlove.folderBuild', legacy)).length, 1);
    assert.ok(problems(source).some(d => d.code === 'C2065' && d.range.start.line === 0), JSON.stringify(problems(source)));
    fs.writeFileSync(source, original);

    const started = Date.now();
    const slow = run('drlove.folderBuildTarget', await child('slow', legacy));
    await sleep(3000);
    await vscode.commands.executeCommand('drlove.cancelBuild');
    assert.deepEqual(await slow, []);
    assert.ok(Date.now() - started < 60000, 'Cancel Build did not stop nmake');
    await succeeds('drlove.folderClean', legacy);
    assert.ok(!fs.existsSync(tool));
    console.log('Dr.Love folders: NMake build with MSVC, compile error in Problems, Cancel Build and clean verified.');
  }

  // ===== New build file and missing tool =====
  // VS Code's disk watcher can miss the very first event of a fresh profile: the file is created again if needed.
  const meson = file('Extra', 'meson.build');
  let found;
  for (let attempt = 0; attempt < 4 && !found; attempt++) {
    if (attempt) fs.rmSync(meson);
    fs.mkdirSync(path.dirname(meson), { recursive: true });
    fs.writeFileSync(meson, "project('extra', 'c')\n");
    for (const until = Date.now() + 5000; Date.now() < until && !found; await sleep(250))
      found = (await view.all()).find(project => project.buildSystem === 'meson');
  }
  assert.ok(found, 'meson.build not detected');
  const extra = await child('Extra');
  if (!tools.meson) {
    const missing = await run('drlove.folderBuild', extra);
    assert.equal(missing.length, 1);
    assert.match(missing[0], /Meson was not found.*drlove\.mesonPath/);
  }
  console.log('Dr.Love folders: build file created without reloading and missing tool message verified.');
};
