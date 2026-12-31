const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.drlove-solution-manager');
  const explorer = await extension.activate();
  // Every command contributed in package.json must be registered at activation.
  const commands = await vscode.commands.getCommands(true);
  for (const { command } of extension.packageJSON.contributes.commands) {
    assert.ok(commands.includes(command), `Command not registered: ${command}`);
  }
  const root = vscode.workspace.workspaceFolders[0].uri;
  const child = async (parent, name) => {
    const children = await explorer.getChildren(parent);
    const match = children.find(n => n.label === name);
    assert.ok(match, `${name} not found in: ${children.map(n => n.tooltip || n.label).join(', ')}`);
    return match;
  };

  // ===== Tree, references, navigation and automatic refresh =====
  // Several solutions in one workspace: a project missing on disk is shown as unloaded, an unparsable
  // solution shows an error node; solution folders, project references, physical folders and linked files
  // are browsable; creating a file on disk refreshes the tree through the file watcher.
  const buildRoot = await child(undefined, 'Build.slnx');
  const project = await child(buildRoot, 'Lib');
  const active = { configurationName: 'Release', platform: 'x64' };
  const missing = await child(await child(undefined, 'Second.slnx'), 'Missing');
  const kind = node => node.contextValue.split(' ')[0];
  assert.equal(kind(missing), 'unloaded');
  // Project tooltips name the detected technology, like the project type Visual Studio shows.
  assert.equal(project.tooltip, `${path.join(root.fsPath, 'Lib', 'Lib.csproj')}\nC# (.NET SDK) · Microsoft.NET.Sdk`);
  assert.match(missing.tooltip, /Missing\.csproj/);
  const invalid = await explorer.getChildren(await child(undefined, 'Invalid.slnx'));
  assert.equal(kind(invalid[0]), 'error');
  const solution = await child(undefined, 'Demo.slnx');
  const sources = await child(solution, 'Sources');
  const group = await child(sources, 'Applications');
  const app = await child(group, 'App');
  await vscode.commands.executeCommand('drlove.openDefinition', app);
  assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, path.join(root.fsPath, 'App', 'App.csproj'));
  const references = await child(await child(app, 'Dependencies'), 'Projects');
  const reference = (await explorer.getChildren(references))[0];
  assert.equal(kind(reference), 'reference');
  assert.match(reference.contextValue, /\bProjectReference\b/);
  assert.equal(reference.reference.path, path.join(root.fsPath, 'Lib', 'Lib.csproj'));
  // "modèle" and "Partagé" are deliberately non-ASCII to cover Unicode folder names.
  const file = await child(await child(await child(app, 'src'), 'modèle'), 'A.cs');
  await vscode.commands.executeCommand(file.command.command, ...file.command.arguments);
  assert.equal(vscode.window.activeTextEditor.document.getText(), 'class A {}');
  const linked = await child(await child(app, 'Partagé'), 'Code.cs');
  assert.equal(linked.resourceUri.fsPath, path.join(root.fsPath, 'Shared.cs'));
  const added = vscode.Uri.joinPath(root, 'App', 'src', 'New.cs');
  // VS Code's disk watcher starts asynchronously (slower with a fresh profile): recreate the file until an event arrives.
  const refreshed = () => new Promise(resolve => {
    const timer = setTimeout(() => {
      subscription.dispose();
      resolve(false);
    }, 5000);
    const subscription = explorer.onDidChangeTreeData(() => {
      clearTimeout(timer);
      subscription.dispose();
      resolve(true);
    });
  });
  let seen = false;
  for (let attempt = 0; attempt < 4 && !seen; attempt++) {
    const waiting = refreshed();
    if (attempt) await vscode.workspace.fs.delete(added);
    await vscode.workspace.fs.writeFile(added, Buffer.from(''));
    seen = await waiting;
  }
  assert.ok(seen, 'No refresh after creating a file.');
  await child(await child(app, 'src'), 'New.cs');
  await vscode.commands.executeCommand('drlove.refresh');
  await child(undefined, 'Second.slnx');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('Dr.Love: activation, multiple solutions, errors, tree, references, navigation and automatic refresh verified.');

  // ===== File nesting, Show All Files, locate, unload/reload, copy/paste, analysis, tools report =====
  // appsettings.Development.json is nested under appsettings.json; files outside the project only appear with
  // Show All Files; a path on disk is located in the tree; a project can be unloaded and reloaded; pasting a
  // copied file next to itself creates "A - Copy.cs"; Analyze reports the missing project in the Problems panel;
  // the tools report lists the detected SDKs.
  const appNode = async () => child(await child(await child(await child(undefined, 'Demo.slnx'), 'Sources'), 'Applications'), 'App');
  await child(await child(await appNode(), 'appsettings.json'), 'appsettings.Development.json');
  assert.ok(!(await explorer.getChildren(await appNode())).some(n => n.label === 'Ignored.cs'));
  await vscode.commands.executeCommand('drlove.showAllFiles');
  assert.equal(kind(await child(await appNode(), 'Ignored.cs')), 'extraFile');
  await vscode.commands.executeCommand('drlove.hideAllFiles');
  const located = await explorer.locate(path.join(root.fsPath, 'App', 'src', 'modèle', 'A.cs'));
  assert.equal(located?.label, 'A.cs');
  await vscode.commands.executeCommand('drlove.unloadProject', await appNode());
  const unloaded = await child(await child(await child(undefined, 'Demo.slnx'), 'Sources'), 'Applications');
  assert.equal(kind(await child(unloaded, 'App')), 'unloaded');
  await vscode.commands.executeCommand('drlove.reloadProject', await child(unloaded, 'App'));
  assert.equal(kind(await appNode()), 'project');
  const model = await child(await child(await appNode(), 'src'), 'modèle');
  await vscode.commands.executeCommand('drlove.copy', await child(model, 'A.cs'));
  await vscode.commands.executeCommand('drlove.paste', model);
  await child(await child(await child(await appNode(), 'src'), 'modèle'), 'A - Copy.cs');
  await vscode.commands.executeCommand('drlove.analyze', await child(undefined, 'Second.slnx'));
  const second = vscode.Uri.joinPath(root, 'Second.slnx');
  assert.ok(vscode.languages.getDiagnostics(second).some(d => d.source === 'Dr.Love' && /Missing\.csproj/.test(d.message)));
  await vscode.commands.executeCommand('drlove.showTools', solution);
  assert.match(vscode.window.activeTextEditor.document.getText(), /^# Detected SDKs and Compilers\r?\n[\s\S]*dotnet/i);
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  console.log('Dr.Love: nesting, all files, locate, unload, copy and paste, analysis and tools report verified.');

  // ===== Per-solution settings =====
  // The active configuration (Release | x64 includes a conditional file) and the startup project survive a
  // refresh and only apply to the solution they were set on.
  assert.ok(!(await explorer.getChildren(project)).some(n => n.label === 'Special.cs'));
  await explorer.configure(buildRoot.solution, { active });
  await child(project, 'Special.cs');
  await vscode.commands.executeCommand('drlove.setStartup', project);
  assert.deepEqual(explorer.settings(buildRoot.solution).startup, [{ project: project.file, action: 'start' }]);
  await vscode.commands.executeCommand('drlove.refresh');
  const refreshedRoot = await child(undefined, 'Build.slnx');
  assert.equal(refreshedRoot.description, 'Release | x64');
  assert.match((await child(refreshedRoot, 'Lib')).description, /^Startup · /);
  assert.ok(!explorer.settings(solution.solution).active);
  assert.equal(explorer.settings(solution.solution).startup.length, 0);
  console.log('Dr.Love: configuration and startup kept after refresh, isolated per solution.');

  // ===== Build diagnostics and launch =====
  // A compile error is reported in the Problems panel on the right line, then the fixed project is built and
  // started (Ctrl+F5) as a task that must exit with code 0 and clear the diagnostics.
  const source = vscode.Uri.joinPath(root, 'Lib', 'Special.cs');
  await vscode.workspace.fs.writeFile(source, Buffer.from('\n#error intentional\n'));
  await vscode.commands.executeCommand('drlove.build', project);
  const errors = () => vscode.languages.getDiagnostics(source).filter(d => d.source === 'Dr.Love');
  assert.ok(errors().some(d => d.code === 'CS1029' && d.range.start.line === 1), JSON.stringify(errors()));
  await vscode.workspace.fs.writeFile(source, Buffer.from('class Special {}'));
  const launched = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      subscription.dispose();
      reject(new Error('The startup project did not exit.'));
    }, 30000);
    const subscription = vscode.tasks.onDidEndTaskProcess(event => {
      if (event.execution.task.source !== 'Dr.Love') return;
      clearTimeout(timer);
      subscription.dispose();
      resolve(event.exitCode);
    });
  });
  await vscode.commands.executeCommand('drlove.runStartup', buildRoot);
  assert.equal(await launched, 0);
  assert.equal(errors().length, 0);
  console.log('Dr.Love: Release x64, CS1029 diagnostic, fix and executable launch verified.');
};
