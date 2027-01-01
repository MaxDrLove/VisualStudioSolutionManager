// C# refactorings with the real C# extension (its Roslyn language server): renaming a .cs file named after its type
// offers to rename the type and its references (Yes, No, Cancel, a file not named after a type, the prompt turned off),
// and Sync Namespaces on a folder then on the project changes the namespaces to match the folders, references included,
// leaving matching, generated and partial files alone. The library still builds afterwards.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vscode = require('vscode');

// ===== Scripted dialogs (as in ui.test.js) =====
// Input boxes and modal confirmations answer from a queue of expected steps; unexpected dialogs, errors and non-modal
// warnings fail the command that ran. Information messages are collected.
const window = vscode.window;
const queue = [];
const errors = [];
const infos = [];

function next(kind, title, payload) {
  const step = queue.shift();
  if (!step) {
    errors.push(`Unexpected dialog: ${kind} "${title}"`);
    return undefined;
  }
  if (step.kind !== kind || !step.title.test(title ?? '')) {
    errors.push(`Expected ${step.kind} ${step.title}, got ${kind} "${title}"`);
    queue.length = 0;
    return undefined;
  }
  try {
    return step.answer(payload);
  } catch (error) {
    errors.push(`${kind} "${title}": ${error.message}`);
    queue.length = 0;
    return undefined;
  }
}

window.showQuickPick = async (items, options) => next('pick', options?.title, {});
window.showInputBox = async options => next('input', options?.title, options ?? {});
window.showErrorMessage = async message => { errors.push(message); return undefined; };
window.showInformationMessage = async message => { infos.push(message); return undefined; };
window.showWarningMessage = async (message, ...rest) => {
  if (rest[0] && typeof rest[0] === 'object' && rest[0].modal) return next('confirm', message, { actions: rest.slice(1), detail: rest[0].detail });
  errors.push(`Warning: ${message}`);
  return undefined;
};

const input = (title, value) => queue.push({ kind: 'input', title, answer: options => {
  const problem = options.validateInput?.(value);
  if (problem) throw new Error(`input "${value}" rejected: ${problem}`);
  return value;
} });
// Answers a modal confirmation with one of its buttons, or closes it (Cancel) when action is undefined.
const confirm = (message, action, inspect) => queue.push({ kind: 'confirm', title: message, answer: ({ actions, detail }) => {
  inspect?.(detail);
  if (action === undefined) return undefined;
  if (!actions.includes(action)) throw new Error(`action "${action}" not offered: ${actions.join(', ')}`);
  return action;
} });

// Dialog helpers return queue lengths: only tree nodes are forwarded to the command.
async function run(command, ...args) {
  await vscode.commands.executeCommand(`ms.${command}`, ...args.filter(arg => typeof arg !== 'number'));
  const failures = errors.splice(0);
  if (queue.length) failures.push(`dialogs not shown: ${queue.splice(0).map(s => `${s.kind} ${s.title}`).join(', ')}`);
  if (failures.length) throw new Error(`${command}: ${failures.join(' | ')}`);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.run = async () => {
  const explorer = await vscode.extensions.getExtension('drlove.ms-solution-manager').activate();
  const root = vscode.Uri.file(process.env.MS_TEST_ROOT).fsPath;
  const file = (...parts) => path.join(root, 'Lib', ...parts);
  const read = (...parts) => fs.readFileSync(file(...parts), 'utf8');
  const labelText = node => typeof node.label === 'string' ? node.label : node.label?.label;
  const child = async (parent, name) => {
    const list = await explorer.getChildren(parent);
    const found = list.find(n => labelText(n) === name);
    assert.ok(found, `${name} not found in: ${list.map(labelText).join(', ')}`);
    return found;
  };
  // Node of the Lib project, or of a folder or file in it.
  const at = async (...names) => {
    let node = await child(await child(undefined, 'Refactor.sln'), 'Lib');
    for (const name of names) node = await child(node, name);
    return node;
  };
  const unsaved = () => vscode.workspace.textDocuments.filter(d => d.isDirty).map(d => d.uri.fsPath);

  // The C# extension has loaded the project once a definition request from Car.cs reaches Engine.cs.
  await vscode.extensions.getExtension('ms-dotnettools.csharp').activate();
  const car = await vscode.workspace.openTextDocument(file('Car.cs'));
  await vscode.window.showTextDocument(car);
  const reference = car.positionAt(car.getText().indexOf('Engine Motor') + 1);
  for (const started = Date.now(); ; await sleep(2000)) {
    const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', car.uri, reference) ?? [];
    if (definitions.some(d => (d.uri ?? d.targetUri).fsPath.toLowerCase() === file('Engine.cs').toLowerCase())) break;
    if (Date.now() - started > 600000) throw new Error('The C# extension did not load Lib.csproj');
  }
  console.log('MS C# refactorings: the C# extension loaded Lib.csproj.');

  // ===== Rename File =====
  // Yes: the type and its references are renamed and saved before the file is renamed, like Visual Studio.
  await run('renameFile', await at('Engine.cs'), input(/^Rename File$/, 'Turbine.cs'),
    confirm(/^You are renaming a file\. Would you also like to perform a rename in this project of all references to the code element 'Engine'\?$/, 'Yes'));
  assert.ok(!fs.existsSync(file('Engine.cs')), 'Engine.cs still exists');
  assert.equal(read('Turbine.cs'), 'namespace Contoso.Lib;\n\npublic class Turbine\n{\n    public int Power => 1;\n}\n');
  assert.equal(read('Car.cs'), 'namespace Contoso.Lib;\n\npublic class Car\n{\n    public Turbine Motor { get; } = new Turbine();\n}\n');
  assert.deepEqual(unsaved(), []);
  await at('Turbine.cs');
  // No: the file only.
  await run('renameFile', await at('Car.cs'), input(/^Rename File$/, 'Vehicle.cs'), confirm(/the code element 'Car'\?$/, 'No'));
  assert.ok(!fs.existsSync(file('Car.cs')), 'Car.cs still exists');
  assert.equal(read('Vehicle.cs'), 'namespace Contoso.Lib;\n\npublic class Car\n{\n    public Turbine Motor { get; } = new Turbine();\n}\n');
  // Cancel: nothing changes.
  await run('renameFile', await at('Uses.cs'), input(/^Rename File$/, 'Consumer.cs'), confirm(/the code element 'Uses'\?$/, undefined));
  assert.ok(fs.existsSync(file('Uses.cs')) && !fs.existsSync(file('Consumer.cs')), 'Uses.cs renamed after Cancel');
  // A name already taken: the file rename is refused, so the type is not renamed either (no question).
  input(/^Rename File$/, 'Turbine.cs');
  await vscode.commands.executeCommand('ms.renameFile', await at('Uses.cs'));
  assert.deepEqual([queue.length, errors.splice(0).map(e => /already exists/.test(e))], [0, [true]]);
  assert.match(read('Uses.cs'), /^public class Uses$/m);
  assert.match(read('Turbine.cs'), /^public class Turbine$/m);
  // A file not named after its type (Vehicle.cs declares Car): no question.
  await run('renameFile', await at('Vehicle.cs'), input(/^Rename File$/, 'Auto.cs'));
  assert.match(read('Auto.cs'), /^public class Car$/m);
  // ms.promptForSymbolicRename turned off: no question, the file only.
  const settings = () => vscode.workspace.getConfiguration('ms');
  await settings().update('promptForSymbolicRename', false, vscode.ConfigurationTarget.Global);
  try {
    await run('renameFile', await at('Turbine.cs'), input(/^Rename File$/, 'Rotor.cs'));
    assert.match(read('Rotor.cs'), /^public class Turbine$/m);
  } finally {
    await settings().update('promptForSymbolicRename', undefined, vscode.ConfigurationTarget.Global);
  }
  console.log('MS C# refactorings: Rename File with Yes, No and Cancel, a name already taken, a file not named after its type and the prompt turned off verified.');

  // ===== Sync Namespaces =====
  const untouched = ['Services/Good.cs', 'Services/Proxy.g.cs', 'Services/View.cs', 'Services/View.Designer.cs'].map(name => [name, read(...name.split('/'))]);
  // On the Services/Data folder: Store.cs (block-scoped) only, and Uses.cs gets the using directive it needs.
  infos.length = 0;
  await run('syncNamespaces', await at('Services', 'Data'),
    confirm(/^Change the namespace of 1 file\(s\) to match the folder structure\?$/, 'Sync Namespaces',
      detail => assert.match(detail, /^Services\/Data\/Store\.cs: Contoso\.Lib → Contoso\.Lib\.Services\.Data$/m)));
  assert.equal(read('Services', 'Data', 'Store.cs'), 'namespace Contoso.Lib.Services.Data\n{\n    public class Store\n    {\n    }\n}\n');
  assert.match(read('Uses.cs'), /^using Contoso\.Lib\.Services\.Data;$/m);
  assert.equal(read('Services', 'Client.cs'), 'namespace Contoso.Lib;\n\npublic class Client\n{\n}\n');
  assert.deepEqual(infos.splice(0), ['Sync Namespaces changed 2 file(s).']);
  // On the project: Client.cs (file-scoped) is the only file left; matching, generated and partial files stay as they are.
  await run('syncNamespaces', await at(),
    confirm(/^Change the namespace of 1 file\(s\) to match the folder structure\?$/, 'Sync Namespaces',
      detail => assert.match(detail, /^Services\/Client\.cs: Contoso\.Lib → Contoso\.Lib\.Services$/m)));
  assert.equal(read('Services', 'Client.cs'), 'namespace Contoso.Lib.Services;\n\npublic class Client\n{\n}\n');
  assert.match(read('Uses.cs'), /^using Contoso\.Lib\.Services;$/m);
  for (const [name, text] of untouched) assert.equal(read(...name.split('/')), text, `${name} changed`);
  assert.deepEqual(infos.splice(0), ['Sync Namespaces changed 2 file(s).']);
  assert.deepEqual(unsaved(), []);
  // Nothing left to change.
  await run('syncNamespaces', await at());
  assert.deepEqual(infos.splice(0), ['The namespaces of Lib already match the folder structure.']);
  execFileSync('dotnet', ['build', file('Lib.csproj'), '-nologo', '-v', 'q'], { cwd: root, encoding: 'utf8', windowsHide: true });
  console.log('MS C# refactorings: Sync Namespaces on a folder and on the project verified; the library still builds.');

  // ===== Types and members =====
  // With the C# extension, Auto.cs (Car.cs renamed above, still declaring Car) lists its type (without the file-scoped
  // namespace) and the type its property.
  const carNode = await at('Auto.cs');
  assert.equal(carNode.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
  const [carType] = await explorer.getChildren(carNode);
  assert.deepEqual([labelText(carType), carType.contextValue, carType.iconPath.id], ['Car', 'symbol type', 'symbol-class']);
  const [motor] = await explorer.getChildren(carType);
  // The C# extension names members with their type, like Visual Studio's Solution Explorer: "Motor : Turbine".
  assert.match(labelText(motor), /^Motor( : Turbine)?$/);
  assert.deepEqual([motor.contextValue, motor.iconPath.id], ['symbol member', 'symbol-property']);
  console.log('MS C# refactorings: types and members of Auto.cs listed from the C# extension.');
};
