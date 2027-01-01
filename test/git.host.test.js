// Git integration through VS Code's Git extension, on a committed Demo solution: the Pending Changes and Open Files filters
// of Solution Explorer, the Git status badges of projects and solutions, and the Git submenu (Stage, Unstage, Compare with
// Unmodified, View History, Annotate, Undo Changes).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { gitDecoration } = require('../out/features/integration/gitDecorations');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];

async function until(check, message, timeout = 60000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(200)) {
    if (errors.length) throw new Error(errors.join(' | '));
    if (await check()) return;
  }
  throw new Error(message);
}

exports.run = async () => {
  const explorer = await vscode.extensions.getExtension('drlove.ms-solution-manager').activate();
  const root = vscode.Uri.file(process.env.MS_TEST_ROOT).fsPath;
  const file = (...parts) => path.join(root, ...parts);
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const window = vscode.window;
  // Dialogs: errors and unexpected warnings fail the suite; quick picks and confirmations are answered from `answers`.
  const answers = [];
  window.showErrorMessage = async message => { errors.push(message); return undefined; };
  window.showWarningMessage = async (message, options, ...actions) => {
    const answer = answers.shift();
    if (!answer || answer.kind !== 'confirm' || !answer.title.test(message)) errors.push(`Unexpected warning: ${message}`);
    else if (!actions.includes(answer.action)) errors.push(`"${answer.action}" not offered by: ${message}`);
    else return answer.action;
    return undefined;
  };
  window.showQuickPick = async (items, options) => {
    const answer = answers.shift();
    const list = await items;
    if (!answer || answer.kind !== 'pick' || !answer.title.test(options?.title ?? '')) {
      errors.push(`Unexpected quick pick: ${options?.title}`);
      return undefined;
    }
    const item = list.find(i => answer.label.test(i.label));
    if (!item) errors.push(`${answer.label} not found in ${options.title}: ${list.map(i => i.label).join(' | ')}`);
    return item;
  };
  const settle = what => {
    if (answers.length) errors.push(`${what}: dialogs not shown: ${answers.splice(0).map(a => a.title).join(', ')}`);
    if (errors.length) throw new Error(errors.splice(0).join(' | '));
  };

  const git = (await vscode.extensions.getExtension('vscode.git').activate()).getAPI(1);
  await until(() => git.repositories.some(r => same(r.rootUri.fsPath, root)), 'the Git repository was not opened');
  const repository = git.repositories.find(r => same(r.rootUri.fsPath, root));
  explorer.setSolution(vscode.Uri.file(file('Demo.slnx')));

  // Paths of the visible tree, like "Demo.slnx/Sources/Applications/Lib/Class1.cs" (filtered trees are small and expanded).
  const labelText = node => typeof node.label === 'string' ? node.label : node.label?.label;
  async function paths(node, prefix = '') {
    const result = [];
    for (const child of await explorer.getChildren(node)) {
      const name = `${prefix}${labelText(child)}`;
      result.push(name);
      if (child.collapsibleState !== vscode.TreeItemCollapsibleState.None) result.push(...await paths(child, `${name}/`));
    }
    return result;
  }
  const expectTree = async (expected, message) => {
    let last;
    for (const started = Date.now(); Date.now() - started < 60000; await sleep(200)) {
      if (errors.length) throw new Error(errors.join(' | '));
      if (JSON.stringify(last = await paths()) === JSON.stringify(expected)) return;
    }
    throw new Error(`${message}: ${JSON.stringify(last)}`);
  };
  const node = async (...names) => {
    let current;
    for (const name of names) {
      current = (await explorer.getChildren(current)).find(n => labelText(n) === name);
      assert.ok(current, `${names.join('/')} not found`);
    }
    return current;
  };
  const folder = 'Demo.slnx/Sources/Applications';
  const lib = (...names) => node('Demo.slnx', 'Sources', 'Applications', 'Lib', ...names);
  const containers = ['Demo.slnx', 'Demo.slnx/Sources', folder];

  // ===== Pending Changes Filter =====
  const class1 = file('Lib', 'Class1.cs');
  const newFile = file('Lib', 'New.cs');
  const original = fs.readFileSync(class1, 'utf8');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('ms.filterPendingChanges');
  assert.equal(explorer.filter?.id, 'pending');
  assert.equal(explorer.view.message, 'Pending Changes Filter: files with Git changes.');
  await expectTree(['Demo.slnx'], 'nothing is shown without changes');
  fs.appendFileSync(class1, '// changed\n');
  fs.writeFileSync(newFile, 'class New {}\n');
  const libChanges = [`${folder}/Lib`, `${folder}/Lib/Class1.cs`, `${folder}/Lib/New.cs`];
  await expectTree([...containers, ...libChanges], 'modified and new files are shown');
  // Git badges: the project and the solution show the most important change (modified before untracked) and the counts.
  const badge = target => { const value = gitDecoration(target); return value && `${value.badge} ${value.tooltip}`; };
  const libProject = file('Lib', 'Lib.csproj');
  const appProject = file('App', 'App.csproj');
  await until(() => badge(libProject) === 'M Pending changes: 1 modified, 1 untracked', `Lib badge: ${badge(libProject)}`);
  await until(() => badge(file('Demo.slnx')) === 'M Pending changes: 1 modified, 1 untracked', `solution badge: ${badge(file('Demo.slnx'))}`);
  assert.equal(badge(appProject), undefined);
  // The filter follows the repository: a change in App shows it, undoing the change hides it again.
  const a = file('App', 'src', 'modèle', 'A.cs');
  const code = fs.readFileSync(a, 'utf8');
  fs.appendFileSync(a, '\n');
  const app = `${folder}/App`;
  await expectTree([...containers, app, `${app}/src`, `${app}/src/modèle`, `${app}/src/modèle/A.cs`, ...libChanges], 'the change in App is shown');
  await until(() => badge(appProject) === 'M Pending changes: 1 modified', `App badge: ${badge(appProject)}`);
  await until(() => badge(file('Demo.slnx')) === 'M Pending changes: 2 modified, 1 untracked', `solution badge: ${badge(file('Demo.slnx'))}`);
  fs.writeFileSync(a, code);
  await expectTree([...containers, ...libChanges], 'the undone change in App is hidden');
  await until(() => badge(appProject) === undefined, `App badge not cleared: ${badge(appProject)}`);
  // Running the command again removes the filter.
  await vscode.commands.executeCommand('ms.filterPendingChanges');
  assert.equal(explorer.filter, undefined);
  assert.equal(explorer.view.message, undefined);
  assert.ok((await explorer.getChildren(await lib())).some(n => labelText(n) === 'Dependencies'), 'the full tree is back');
  settle('Pending Changes Filter');
  console.log('MS Git: Pending Changes Filter (changed and new files, live updates, toggle) and project and solution badges verified.');

  // ===== Open Files Filter =====
  await window.showTextDocument(vscode.Uri.file(newFile), { preview: false });
  await vscode.commands.executeCommand('ms.filterOpenFiles');
  assert.equal(explorer.filter?.id, 'open');
  assert.equal(explorer.view.message, 'Open Files Filter: files open in editors.');
  await expectTree([...containers, `${folder}/Lib`, `${folder}/Lib/New.cs`], 'the open file is shown');
  await window.showTextDocument(vscode.Uri.file(class1), { preview: false });
  await expectTree([...containers, ...libChanges], 'a newly opened file is added');
  await vscode.commands.executeCommand('ms.clearFilter');
  assert.equal(explorer.filter, undefined);
  settle('Open Files Filter');
  console.log('MS Git: Open Files Filter (open tabs, live updates, Clear Filter) verified.');

  // ===== Git submenu =====
  const indexed = () => repository.state.indexChanges.some(c => same(c.uri.fsPath, newFile));
  assert.equal(await vscode.commands.executeCommand('ms.gitStage', await lib('New.cs')), 1);
  await until(indexed, 'New.cs was not staged');
  assert.equal(await vscode.commands.executeCommand('ms.gitUnstage', await lib('New.cs')), 1);
  await until(() => !indexed(), 'New.cs was not unstaged');
  settle('Stage and Unstage');

  // File System view: Stage and Unstage on a folder apply to the changes under it (Class1.cs modified, New.cs new); the
  // Pending Changes Filter keeps the folders containing changes.
  await vscode.commands.executeCommand('ms.fileSystemView');
  try {
    const fsLib = (await explorer.getChildren(await node('Demo.slnx'))).find(n => labelText(n) === 'Lib');
    assert.equal(fsLib?.contextValue, 'fsFolder');
    const staged = () => repository.state.indexChanges.filter(c => [class1, newFile].some(f => same(c.uri.fsPath, f))).length;
    assert.equal(await vscode.commands.executeCommand('ms.gitStage', fsLib), 2);
    await until(() => staged() === 2, 'the changes under Lib were not staged');
    assert.equal(await vscode.commands.executeCommand('ms.gitUnstage', fsLib), 2);
    await until(() => staged() === 0, 'the changes under Lib were not unstaged');
    await vscode.commands.executeCommand('ms.filterPendingChanges');
    await expectTree(['Demo.slnx', 'Demo.slnx/Lib', 'Demo.slnx/Lib/Class1.cs', 'Demo.slnx/Lib/New.cs'], 'the File System view shows the folders with changes');
    await vscode.commands.executeCommand('ms.filterPendingChanges');
    settle('File System view');
  } finally {
    await vscode.commands.executeCommand('ms.solutionView');
  }

  // Compare with Unmodified: HEAD (git: URI) against the file on disk.
  await vscode.commands.executeCommand('ms.gitCompare', await lib('Class1.cs'));
  await until(() => {
    const input = window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputTextDiff && input.original.scheme === 'git' && input.modified.scheme === 'file' && same(input.modified.fsPath, class1);
  }, 'the comparison was not opened');
  settle('Compare with Unmodified');

  // View History: the commits of a file, then of a project (and the files of the chosen commit).
  const committed = uri => uri?.scheme === 'git' && JSON.parse(uri.query).ref.length === 40;
  answers.push({ kind: 'pick', title: /^History — Class1\.cs$/, label: /^\$\(git-commit\) Initial commit$/ });
  await vscode.commands.executeCommand('ms.gitHistory', await lib('Class1.cs'));
  await until(() => committed(window.activeTextEditor?.document.uri) && same(window.activeTextEditor.document.uri.fsPath, class1), 'the committed file was not opened');
  answers.push({ kind: 'pick', title: /^History — Lib$/, label: /Initial commit/ }, { kind: 'pick', title: / — Initial commit$/, label: /^Special\.cs$/ });
  await vscode.commands.executeCommand('ms.gitHistory', await lib());
  await until(() => committed(window.activeTextEditor?.document.uri) && same(window.activeTextEditor.document.uri.fsPath, file('Lib', 'Special.cs')),
    'the file of the commit was not opened');
  settle('View History');

  // Annotate (Blame): the first line comes from the initial commit, the appended line is not committed; run again to hide.
  const [commit] = await repository.log({ maxEntries: 1 });
  const labels = await vscode.commands.executeCommand('ms.gitBlame', await lib('Class1.cs'));
  assert.match(labels[0], new RegExp(`^${commit.hash.slice(0, 7)} \\d{4}-\\d{2}-\\d{2} MS Test$`));
  assert.equal(labels[1], 'Not committed yet', JSON.stringify(labels));
  assert.deepEqual(await vscode.commands.executeCommand('ms.gitBlame', await lib('Class1.cs')), []);
  settle('Annotate');

  // Undo Changes: a modified file goes back to its committed content, a new file is deleted.
  answers.push({ kind: 'confirm', title: /^Undo the changes to Class1\.cs\?$/, action: 'Undo Changes' });
  assert.equal(await vscode.commands.executeCommand('ms.gitUndo', await lib('Class1.cs')), 1);
  assert.equal(fs.readFileSync(class1, 'utf8'), original);
  answers.push({ kind: 'confirm', title: /^Undo the changes to New\.cs\?$/, action: 'Undo Changes' });
  assert.equal(await vscode.commands.executeCommand('ms.gitUndo', await lib('New.cs')), 1);
  assert.ok(!fs.existsSync(newFile), 'New.cs was not deleted');
  settle('Undo Changes');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('MS Git: Stage, Unstage (files and File System view folders), Compare with Unmodified, View History, Annotate and Undo Changes verified.');
};
