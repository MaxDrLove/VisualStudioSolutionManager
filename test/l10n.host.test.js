const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { editSolution } = require('../out/core/SolutionParser');

// French display language: run.js installs the French language pack in an isolated extensions folder and starts
// VS Code with --locale=fr. Every layer must follow it: manifest contributions (package.nls.fr.json), runtime
// messages (l10n/bundle.l10n.fr.json) and the messages of the .NET helper (DRLOVE_L10N).
exports.run = async () => {
  assert.equal(vscode.env.language, 'fr');
  const extension = vscode.extensions.getExtension('drlove.drlove-solution-manager');
  const explorer = await extension.activate();
  const read = file => JSON.parse(fs.readFileSync(path.join(extension.extensionPath, file), 'utf8'));
  const french = read('l10n/bundle.l10n.fr.json');
  const nls = read('package.nls.fr.json');
  assert.equal(vscode.l10n.uri?.fsPath, vscode.Uri.file(path.join(extension.extensionPath, 'l10n', 'bundle.l10n.fr.json')).fsPath);

  // Manifest: command titles come from package.nls.fr.json (VS Code exposes them as { original, value }).
  const contributed = id => {
    const { title } = extension.packageJSON.contributes.commands.find(c => c.command === `drlove.${id}`);
    return typeof title === 'string' ? title : title.value;
  };
  assert.equal(contributed('buildSolution'), nls['command.buildSolution']);
  assert.equal(contributed('configurationManager'), nls['command.configurationManager']);

  // Tree: the project's Dependencies node and its groups are translated.
  const child = async (parent, name) => {
    const children = await explorer.getChildren(parent);
    const match = children.find(n => n.label === name);
    assert.ok(match, `${name} not found in: ${children.map(n => n.label).join(', ')}`);
    return match;
  };
  const solution = await child(undefined, 'Demo.slnx');
  const app = await child(await child(await child(solution, 'Sources'), 'Applications'), 'App');
  const dependencies = await child(app, french['Dependencies']);
  await child(dependencies, french['Projects']);
  assert.notEqual(french['Dependencies'], 'Dependencies');

  // .NET helper: its error messages are translated too.
  const file = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, 'Demo.slnx');
  await assert.rejects(editSolution(file, { action: 'addFolder', name: 'Sources' }),
    error => error.message === french['A solution folder with this name already exists.']);
  console.log('l10n: verified (French manifest, tree and .NET helper messages)');
};
