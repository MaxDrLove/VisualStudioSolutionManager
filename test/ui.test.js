const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { DragAndDrop } = require('../out/commands');
const { configurationTable, evaluateProject, evaluateProperties } = require('../out/core/SolutionParser');
const { installedTemplatePackages } = require('../out/core/Templates');
const { visualStudioInstallations } = require('../out/core/BuildSystems');

// ===== Scripted dialogs =====
// Every quick pick, input box, file dialog and modal confirmation is replaced by a queue of expected steps:
// each step checks the dialog kind and title, then answers it. Unexpected dialogs, title mismatches and
// leftover steps are reported as failures of the command that ran.
const window = vscode.window;
const queue = [];
const errors = [];
const infos = [];
const separator = vscode.QuickPickItemKind.Separator;
const labelOf = item => typeof item === 'string' ? item : item.label;
const matches = (matcher, item) => typeof matcher === 'function' ? matcher(item) : matcher.test(labelOf(item));
const describe = matcher => typeof matcher === 'function' ? 'predicate' : String(matcher);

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

window.showQuickPick = async (items, options) => next('pick', options?.title, { items: (await items).filter(i => i.kind !== separator), options });
window.showInputBox = async options => next('input', options?.title, options ?? {});
window.showOpenDialog = async options => next('open', options?.openLabel, options);
window.showSaveDialog = async options => next('save', options?.saveLabel, options);
window.showErrorMessage = async message => { errors.push(message); return undefined; };
window.showInformationMessage = async message => { infos.push(message); return undefined; };
window.showWarningMessage = async (message, ...rest) => {
  if (rest[0] && typeof rest[0] === 'object' && rest[0].modal) return next('confirm', message, { actions: rest.slice(1) });
  errors.push(`Warning: ${message}`);
  return undefined;
};

// Step builders: pick one item (or cancel with null), pick several items, type a value (undefined keeps the
// proposed value), answer a modal confirmation, and choose files in open/save dialogs.
const pick = (title, matcher, inspect) => queue.push({ kind: 'pick', title, answer: ({ items, options }) => {
  inspect?.(items, options);
  if (matcher === null) return undefined;
  const found = items.find(item => matches(matcher, item));
  if (!found) throw new Error(`${describe(matcher)} not found in: ${items.map(labelOf).join(' | ')}`);
  return options?.canPickMany ? [found] : found;
} });
const pickMany = (title, matchers) => queue.push({ kind: 'pick', title, answer: ({ items, options }) => {
  assert.ok(options?.canPickMany, 'multiple selection expected');
  const found = matchers.map(matcher => items.find(item => matches(matcher, item)));
  if (found.some(item => !item)) throw new Error(`${matchers.map(describe).join(', ')} not found in: ${items.map(labelOf).join(' | ')}`);
  return found;
} });
const cancel = title => pick(title, null);
const input = (title, value) => queue.push({ kind: 'input', title, answer: options => {
  const text = value === undefined ? options.value : value;
  const problem = options.validateInput?.(text);
  if (problem) throw new Error(`input "${text}" rejected: ${problem}`);
  return text;
} });
const confirm = (message, action) => queue.push({ kind: 'confirm', title: message, answer: ({ actions }) => {
  if (!actions.includes(action)) throw new Error(`action "${action}" not offered: ${actions.join(', ')}`);
  return action;
} });
const open = (label, files) => queue.push({ kind: 'open', title: label, answer: () => files.map(file => vscode.Uri.file(file)) });
const save = (label, file) => queue.push({ kind: 'save', title: label, answer: () => vscode.Uri.file(file) });

// Dialog helpers return queue lengths: only tree nodes are forwarded to the command.
async function run(command, ...args) {
  await vscode.commands.executeCommand(`ms.${command}`, ...args.filter(arg => typeof arg !== 'number'));
  settle(command);
}
function settle(what) {
  const failures = errors.splice(0);
  if (queue.length) failures.push(`dialogs not shown: ${queue.splice(0).map(s => `${s.kind} ${s.title}`).join(', ')}`);
  if (failures.length) throw new Error(`${what}: ${failures.join(' | ')}`);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message, timeout = 30000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(100)) if (await check()) return;
  throw new Error(message);
}
// Waits until the tree view has received the nodes it asked for: VS Code's own tree commands (Collapse All) fail with
// "Data tree node not found" while a refresh is in progress.
async function treeIdle(explorer) {
  let pending = 0;
  let last = Date.now();
  explorer.getChildren = async node => {
    pending++;
    last = Date.now();
    try {
      return await Object.getPrototypeOf(explorer).getChildren.call(explorer, node);
    } finally {
      pending--;
      last = Date.now();
    }
  };
  try {
    await until(() => !pending && Date.now() - last > 500, 'the tree kept refreshing');
  } finally {
    delete explorer.getChildren;
  }
}

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.ms-solution-manager');
  const explorer = await extension.activate();
  // This suite scripts the quick pick versions of the dialogs; the graphical windows have their own suite (windows).
  await vscode.workspace.getConfiguration('ms').update('dialogStyle', 'quickPick', vscode.ConfigurationTarget.Global);
  const root = vscode.Uri.file(process.env.MS_TEST_ROOT).fsPath;
  const file = (...parts) => path.join(root, ...parts);
  const read = (...parts) => fs.readFileSync(file(...parts), 'utf8');
  const solution = file('Demo.sln');
  const labelText = node => typeof node.label === 'string' ? node.label : node.label?.label;
  const kind = node => node.contextValue.split(' ')[0];
  const children = async parent => explorer.getChildren(parent);
  const child = async (parent, name) => {
    const list = await children(parent);
    const found = list.find(n => labelText(n) === name);
    assert.ok(found, `${name} not found in: ${list.map(labelText).join(', ')}`);
    return found;
  };
  const missing = async (parent, name) => assert.ok(!(await children(parent)).some(n => labelText(n) === name), `${name} still present`);
  const top = name => child(undefined, name);
  // Projects can move between solution folders: search the solution structure only.
  const project = async (name, rootName = 'Demo.sln') => {
    const pending = [await top(rootName)];
    while (pending.length) {
      const node = pending.shift();
      for (const entry of await children(node)) {
        if ((entry.kind === 'project' || entry.kind === 'unloaded') && labelText(entry) === name) return entry;
        if (entry.kind === 'solutionFolder') pending.push(entry);
      }
    }
    throw new Error(`Project ${name} not found in ${rootName}`);
  };
  const at = async (projectName, ...names) => {
    let node = await project(projectName);
    for (const name of names) node = await child(node, name);
    return node;
  };
  const info = () => explorer.info(solution);

  // ===== Solution structure =====
  // Solution folders (create, rename, remove), solution items, moving a project into a folder, removing and
  // re-adding a project, importing projects found under a folder, and renaming a project (references follow).
  await run('newSolutionFolder', await top('Demo.sln'), input(/^New Solution Folder$/, 'Tools'));
  await run('renameSolutionFolder', await child(await top('Demo.sln'), 'Tools'), input(/^Rename Solution Folder$/, 'Tooling'));
  await run('addSolutionItem', await child(await top('Demo.sln'), 'Tooling'), open(/^Add to Solution$/, [file('README.md')]));
  await child(await child(await top('Demo.sln'), 'Tooling'), 'README.md');
  await run('removeSolutionItem', await child(await child(await top('Demo.sln'), 'Tooling'), 'README.md'),
    confirm(/^Remove 1 item\(s\) from the solution\?$/, 'Remove'));
  await missing(await child(await top('Demo.sln'), 'Tooling'), 'README.md');
  await run('moveProject', await project('Lib'), pick(/^Destination Folder$/, /Tooling/));
  await child(await child(await top('Demo.sln'), 'Tooling'), 'Lib');
  // Removing a solution folder removes the projects it contains from the solution, but keeps them on disk.
  await run('delete', await child(await top('Demo.sln'), 'Tooling'), confirm(/^Remove folder "Tooling"\?$/, 'Remove'));
  assert.ok(!(await info()).projects.some(p => p.name === 'Lib'));
  assert.ok(fs.existsSync(file('Lib', 'Lib.csproj')));
  await run('addProject', await top('Demo.sln'), open(/^Add$/, [file('Lib', 'Lib.csproj')]));
  await child(await top('Demo.sln'), 'Lib');
  await run('importProjects', await top('Demo.sln'), open(/^Scan Folder$/, [file('Extra')]),
    pick(/^Import Existing Projects$/, /^Tool\.csproj$/));
  await project('Tool');
  await run('removeProject', await project('Tool'), confirm(/^Remove "Tool" from the solution\?$/, 'Remove'));
  assert.ok(!(await info()).projects.some(p => p.name === 'Tool'));
  await run('renameProject', await project('Lib'), input(/^Rename Project$/, 'CoreLib.csproj'));
  assert.ok(fs.existsSync(file('Lib', 'CoreLib.csproj')));
  assert.match(read('App', 'App.csproj'), /Lib[\\/]CoreLib\.csproj/);
  await run('rename', await project('CoreLib'), input(/^Rename Project$/, 'Lib.csproj'));
  assert.match(read('App', 'App.csproj'), /Lib[\\/]Lib\.csproj/);
  console.log('MS UI: solution folders and items, moving, removing, adding, importing and renaming projects verified.');

  // ===== Configuration manager, dependencies, mapping =====
  // Adds a solution platform (without project platforms) and a configuration (with project configurations),
  // renames the configuration, removes the platform, toggles Build for a project row, switches the active
  // configuration, then checks project dependencies, the computed build order and the project configuration mapping.
  const manager = /^Configuration Manager — Demo\.sln$/;
  const before = await info();
  const platform = ['ARM64', 'x86', 'x64'].find(p => !before.platforms.includes(p));
  await run('configurationManager', await top('Demo.sln'),
    pick(manager, /^\$\(add\) New platform\.\.\.$/), pick(/^New solution platform$/, new RegExp(`^${platform}$`)),
    pick(/^Copy settings from$/, /^Any CPU$/), pick(/^Create new project platforms\?$/, /^No$/),
    pick(manager, /^\$\(add\) New configuration\.\.\.$/), input(/^New configuration name$/, 'Staging'),
    pick(/^Copy settings from$/, /^Release$/), pick(/^Create new project configurations\?$/, /^Yes$/),
    pick(manager, /^\$\(edit\) Rename configuration\.\.\.$/), pick(/^Configuration$/, /^Staging$/), input(/^New name$/, 'QA'),
    pick(manager, /^\$\(trash\) Remove platform\.\.\.$/), pick(/^Platform$/, new RegExp(`^${platform}$`)),
    confirm(new RegExp(`^Remove "${platform}" from the solution\\?$`), 'Remove'),
    pick(manager, /^\$\(project\) App$/), pick(/^App — Debug \| Any CPU$/, /^\$\(close\) Do not build in this configuration$/),
    cancel(manager));
  let current = await info();
  assert.ok(current.buildTypes.includes('QA') && !current.buildTypes.includes('Staging'), current.buildTypes.join());
  assert.ok(!current.platforms.includes(platform));
  assert.match(read('App', 'App.csproj'), /<Configurations>[^<]*(Staging|QA)/);
  const appRow = async () => (await configurationTable(solution, explorer.settings(solution))).projects.find(p => p.name === 'App')
    .rows.find(r => r.solution.configurationName === 'Debug' && r.solution.platform === 'Any CPU');
  assert.equal((await appRow()).build, false);
  // Properties on the solution node opens the Configuration Manager too.
  await run('properties', await top('Demo.sln'),
    pick(manager, /^\$\(project\) App$/), pick(/^App — Debug \| Any CPU$/, /^\$\(check\) Build in this configuration$/),
    pick(manager, /^\$\(gear\) Active solution configuration: /), pick(/^Active solution configuration$/, /^Release \| Any CPU$/),
    cancel(/^Configuration Manager — Demo\.sln$/));
  assert.equal((await appRow()).build, true);
  assert.equal(explorer.settings(solution).active.configurationName, 'Release');
  await run('selectConfiguration', await top('Demo.sln'), pick(/^Active Solution Configuration — Demo\.sln$/, /^Debug \| Any CPU$/));
  assert.equal(explorer.settings(solution).active.configurationName, 'Debug');
  await run('projectDependencies', await project('App'), pickMany(/^App depends on\.\.\.$/, [/^Lib$/]));
  assert.ok((await info()).projects.find(p => p.name === 'App').dependencies.some(d => /Lib\.csproj$/.test(d)));
  let order;
  await run('buildOrder', await top('Demo.sln'), pick(/^Project Build Order — Demo\.sln$/, null, items => { order = items.map(labelOf); }));
  assert.deepEqual(order, ['1. Lib', '2. App']);
  await run('mapProject', await project('Lib'), pick(/^Lib — Project configuration to use for Debug \| Any CPU$/, /^Release \| Any ?CPU$/),
    confirm(/^Map Debug \| Any CPU to Release \| Any ?CPU for Lib\?$/, 'Save'));
  assert.equal((await info()).projects.find(p => p.name === 'Lib').mapping.configurationName, 'Release');
  await run('mapProject', await project('Lib'), pick(/^Lib — Project configuration to use for Debug \| Any CPU$/, /^Debug \| Any ?CPU$/),
    confirm(/^Map Debug \| Any CPU to Debug \| Any ?CPU for Lib\?$/, 'Save'));
  console.log('MS UI: configuration manager, active configuration, dependencies, build order and mapping verified.');

  // ===== Project and file properties =====
  // Project property pages: a global property, a per-configuration property with suggested values and a
  // custom MSBuild property; then file properties (Copy to Output Directory, Build Action, Depends Upon).
  await run('projectProperties', await project('Lib'),
    pick(/^Properties — Lib$/, /^Default namespace$/), input(/^Default namespace — All Configurations$/, 'Contoso.CoreLib'),
    pick(/^Properties — Lib$/, /^Optimize code$/), pick(/^Optimize code — All Configurations$/, /^true$/),
    pick(/^Properties — Lib$/, /^\$\(add\) Other MSBuild property\.\.\.$/), input(/^MSBuild property name$/, 'ContosoCustom'),
    input(/^ContosoCustom — All Configurations$/, 'value'),
    cancel(/^Properties — Lib$/));
  const libProperties = await evaluateProperties(solution, file('Lib', 'Lib.csproj'), explorer.settings(solution), ['ContosoCustom']);
  assert.deepEqual([libProperties.properties.RootNamespace, libProperties.properties.Optimize, libProperties.properties.ContosoCustom], ['Contoso.CoreLib', 'true', 'value']);
  await run('fileProperties', await at('Lib', 'data.json'),
    pick(/^Properties — data\.json$/, /^Copy to Output Directory: /), pick(/^Copy to Output Directory$/, /^Copy if newer$/),
    pick(/^Properties — data\.json$/, /^Build Action: /), pick(/^Build Action$/, /^Content$/),
    pick(/^Properties — data\.json$/, /^Depends Upon: /), input(/^Depends Upon$/, 'Class1.cs'),
    cancel(/^Properties — data\.json$/));
  const data = (await evaluateProject(solution, file('Lib', 'Lib.csproj'), explorer.settings(solution))).files.find(f => f.path === file('Lib', 'data.json'));
  assert.deepEqual([data.kind, data.metadata.CopyToOutputDirectory, data.metadata.DependentUpon], ['Content', 'PreserveNewest', 'Class1.cs']);
  // DependentUpon nests the file under its parent in the tree.
  await child(await at('Lib', 'Class1.cs'), 'data.json');
  console.log('MS UI: project properties (global and custom) and file properties verified.');

  // ===== Files and folders =====
  // New items from a built-in template (the generated class uses the new root namespace) and from a dotnet new
  // item template, folders, adding an external file (copied) and a link, renaming, excluding, including a hidden
  // file, deleting, then drag and drop inside a project, between projects and from the OS file explorer.
  await run('newItem', await project('Lib'), pick(/^Add New Item$/, /^Class$/), input(/^Item Name$/, 'Engine'));
  assert.equal(read('Lib', 'Engine.cs'), 'namespace Contoso.CoreLib;\n\npublic class Engine\n{\n}\n');
  await run('newItem', await project('Lib'), pick(/^Add New Item$/, /^\$\(list-unordered\) dotnet new Templates\.\.\.$/),
    pick(/^dotnet new Item Templates$/, item => item.description === 'interface'), input(/^Item Name$/, 'IService'));
  assert.match(read('Lib', 'IService.cs'), /interface IService/);
  await run('newFolder', await project('Lib'), input(/^New Folder$/, 'Services'));
  await run('addFile', await at('Lib', 'Services'), open(/^Add$/, [file('External.cs')]));
  await at('Lib', 'Services', 'External.cs');
  assert.ok(fs.existsSync(file('External.cs')), 'the original file must stay in place');
  await run('addLink', await project('Lib'), open(/^Add as Link$/, [file('Shared.cs')]));
  assert.match((await at('Lib', 'Shared.cs')).contextValue, /\blink\b/);
  await run('rename', await at('Lib', 'Engine.cs'), input(/^Rename File$/, 'Engine2.cs'));
  assert.ok(fs.existsSync(file('Lib', 'Engine2.cs')) && !fs.existsSync(file('Lib', 'Engine.cs')));
  await run('removeFile', await at('Lib', 'Shared.cs'), confirm(/^Exclude 1 file\(s\) from the project\?$/, 'Exclude'));
  await missing(await project('Lib'), 'Shared.cs');
  await run('showAllFiles');
  await run('includeInProject', await at('App', 'Ignored.cs'));
  await run('hideAllFiles');
  assert.equal(kind(await at('App', 'Ignored.cs')), 'file');
  await run('renameFolder', await at('Lib', 'Services'), input(/^Rename Folder$/, 'Svc'));
  assert.ok(fs.existsSync(file('Lib', 'Svc', 'External.cs')));
  await run('delete', await at('Lib', 'Svc', 'External.cs'), confirm(/^Delete "External\.cs"\?$/, 'Delete'));
  assert.ok(!fs.existsSync(file('Lib', 'Svc', 'External.cs')));

  const dnd = new DragAndDrop(explorer);
  const drag = async (sources, target) => {
    const transfer = new vscode.DataTransfer();
    dnd.handleDrag(sources, transfer);
    await dnd.handleDrop(target, transfer);
    settle('drag and drop');
  };
  await drag([await at('Lib', 'Engine2.cs')], await at('Lib', 'Svc'));
  assert.ok(fs.existsSync(file('Lib', 'Svc', 'Engine2.cs')) && !fs.existsSync(file('Lib', 'Engine2.cs')), 'move within the project');
  await drag([await at('Lib', 'IService.cs')], await project('App'));
  assert.ok(fs.existsSync(file('App', 'IService.cs')) && fs.existsSync(file('Lib', 'IService.cs')), 'copy between projects');
  const external = new vscode.DataTransfer();
  external.set('text/uri-list', new vscode.DataTransferItem(vscode.Uri.file(file('External2.cs')).toString()));
  await dnd.handleDrop(await project('App'), external);
  settle('drop from the file explorer');
  await at('App', 'External2.cs');
  await drag([await project('App')], await child(await top('Demo.sln'), 'Sources'));
  await child(await child(await top('Demo.sln'), 'Sources'), 'App');
  console.log('MS UI: new item (built-in and dotnet new), folders, add, link, rename, exclude, include, delete and drag and drop verified.');

  // ===== New projects and references =====
  // A dotnet new class library, then project, shared framework, assembly and (on Windows) COM references:
  // each one is added, shown under its Dependencies group and removed again.
  await run('newProject', await top('Demo.sln'), pick(/^New Project$/, item => /^classlib · /.test(item.description ?? '')),
    pick(/^Language$/, /^C#$/), input(/^Project Name$/, 'Utils'), input(/^Project Location$/));
  assert.ok(fs.existsSync(file('Utils', 'Utils.csproj')));
  await project('Utils');
  await run('addReference', await at('Lib', 'Dependencies'), pickMany(/^Add Project References$/, [/^Utils$/]));
  const utilsReference = await at('Lib', 'Dependencies', 'Projects', 'Utils');
  await run('openDefinition', utilsReference);
  assert.equal(vscode.window.activeTextEditor.document.uri.fsPath.toLowerCase(), file('Utils', 'Utils.csproj').toLowerCase());
  await run('delete', utilsReference, confirm(/^Remove 1 reference\(s\)\?$/, 'Remove'));
  assert.doesNotMatch(read('Lib', 'Lib.csproj'), /Utils\.csproj/);
  await run('addFrameworkReference', await project('Lib'), pick(/^Add Shared Framework Reference$/, /^Microsoft\.AspNetCore\.App$/));
  await run('removeReference', await at('Lib', 'Dependencies', 'Frameworks', 'Microsoft.AspNetCore.App'), confirm(/^Remove 1 reference\(s\)\?$/, 'Remove'));
  await run('addAssemblyReference', await project('Lib'), pick(/^Add Assembly Reference$/, /^\$\(symbol-namespace\) Framework assembly\.\.\.$/),
    input(/^Assembly name$/, 'System.Windows.Forms'));
  await run('removeReference', await at('Lib', 'Dependencies', 'Assemblies', 'System.Windows.Forms'), confirm(/^Remove 1 reference\(s\)\?$/, 'Remove'));
  if (process.platform === 'win32') {
    await run('addComReference', await project('Lib'), pick(/^Add COM Reference$/, /^Microsoft Scripting Runtime$/));
    await run('removeReference', await at('Lib', 'Dependencies', 'COM', 'Microsoft_Scripting_Runtime'), confirm(/^Remove 1 reference\(s\)\?$/, 'Remove'));
  }
  assert.doesNotMatch(read('Lib', 'Lib.csproj'), /FrameworkReference|<Reference |COMReference/);
  console.log('MS UI: new dotnet new project, project, framework, assembly and COM references verified.');

  // ===== NuGet =====
  // Project manager: browse and install, change version, list updates, audit vulnerabilities, uninstall.
  // Solution manager: install into another project, then consolidate the two versions on the newest one.
  // Requires network access to nuget.org.
  await run('manageNuGet', await project('Utils'),
    pick(/^NuGet — Utils$/, /^\$\(search\) Browse\.\.\.$/), input(/^Search NuGet packages$/, 'Newtonsoft.Json'),
    pick(/^NuGet results$/, /^Newtonsoft\.Json$/), pick(/^Version of Newtonsoft\.Json$/, /^12\.0\.1$/),
    pick(/^NuGet — Utils$/, /^\$\(package\) Newtonsoft\.Json$/), pick(/^Newtonsoft\.Json$/, /^\$\(versions\) Change version\.\.\.$/),
    pick(/^Version of Newtonsoft\.Json$/, /^13\.0\.1$/),
    pick(/^NuGet — Utils$/, /^\$\(arrow-up\) Updates\.\.\.$/), pick(/^Update$/, null, items => assert.ok(items.some(i => i.label === 'Newtonsoft.Json'))),
    pick(/^NuGet — Utils$/, /^\$\(shield\) Vulnerabilities\.\.\.$/),
    cancel(/^NuGet — Utils$/));
  assert.match(read('Utils', 'Utils.csproj'), /Include="Newtonsoft.Json" Version="13.0.1"/);
  await run('manageSolutionNuGet', await top('Demo.sln'),
    pick(/^NuGet for Solution — Demo\.sln$/, /^\$\(search\) Browse and install\.\.\.$/), input(/^Search NuGet packages$/, 'Newtonsoft.Json'),
    pick(/^NuGet results$/, /^Newtonsoft\.Json$/), pick(/^Version of Newtonsoft\.Json$/, /^12\.0\.1$/),
    pickMany(/^Install Newtonsoft\.Json 12\.0\.1 into\.\.\.$/, [/^Lib$/]),
    pick(/^NuGet for Solution — Demo\.sln$/, /^\$\(merge\) Consolidate versions\.\.\.$/), pick(/^Packages with multiple versions$/, /^Newtonsoft\.Json$/),
    pick(/^Common version for Newtonsoft\.Json$/, /^13\.0\.1$/),
    cancel(/^NuGet for Solution — Demo\.sln$/));
  assert.match(read('Lib', 'Lib.csproj'), /Include="Newtonsoft.Json" Version="13.0.1"/);
  assert.ok(infos.some(m => /^(\d+ vulnerable package\(s\)\. See the MS — Packages output for details\.|No known vulnerabilities\.)$/.test(m)), infos.join(' | '));
  await run('delete', await at('Lib', 'Dependencies', 'Packages', 'Newtonsoft.Json'), confirm(/^Remove 1 reference\(s\)\?$/, 'Remove'));
  assert.doesNotMatch(read('Lib', 'Lib.csproj'), /Newtonsoft/);
  await run('manageNuGet', await project('Utils'), pick(/^NuGet — Utils$/, /^\$\(package\) Newtonsoft\.Json$/), pick(/^Newtonsoft\.Json$/, /^\$\(trash\) Uninstall$/),
    confirm(/^Uninstall Newtonsoft\.Json\?$/, 'Uninstall'), cancel(/^NuGet — Utils$/));
  assert.doesNotMatch(read('Utils', 'Utils.csproj'), /Newtonsoft/);
  console.log('MS UI: NuGet per project (install, version, updates, audit, uninstall) and for the solution (install, consolidation) verified.');

  // ===== Templates =====
  // Installs then uninstalls a dotnet new template package (skipped when the machine already has it, so a
  // user-installed package is never removed).
  const templatePackage = 'NUnit3.DotNetNew.Template';
  if (!(await installedTemplatePackages(root)).includes(templatePackage)) {
    const templates = /^Project and Item Templates \(dotnet new\)$/;
    await run('manageTemplates', await top('Demo.sln'),
      pick(templates, /^\$\(cloud-download\) Install template package\.\.\.$/), input(/^Template package$/, templatePackage),
      pick(templates, new RegExp(`^${templatePackage.replaceAll('.', '\\.')}$`)),
      confirm(new RegExp(`^Uninstall ${templatePackage.replaceAll('.', '\\.')}\\?$`), 'Uninstall'),
      cancel(templates));
    assert.ok(!(await installedTemplatePackages(root)).includes(templatePackage));
  }

  // ===== C++ and vcpkg =====
  // A generated static library, filters, a new source file inside a filter, a per-configuration C/C++ property,
  // per-configuration exclusion of a file, and vcpkg manifest mode (add a port, enable the manifest, remove the port).
  if (process.platform === 'win32') {
    await run('newProject', await top('Demo.sln'), pick(/^New Project$/, /^\$\(file-code\) C\+\+ Static Library$/), input(/^Project Name$/, 'Native'),
      input(/^Project Location$/));
    const native = file('Native', 'Native.vcxproj');
    assert.ok(fs.existsSync(native));
    await run('newFolder', await project('Native'), input(/^New Filter$/, 'Kernel'));
    await run('newItem', await at('Native', 'Kernel'), pick(/^Add New Item$/, /^Source File$/), input(/^Item Name$/, 'calc'));
    await at('Native', 'Kernel', 'calc.cpp');
    await run('projectProperties', await project('Native'),
      pick(/^Properties — Native$/, /^C\+\+ Language Standard$/), pick(/^C\+\+ Language Standard — .+ \| .+$/, /^stdcpp20$/), cancel(/^Properties — Native$/));
    const nativeEvaluation = await evaluateProject(solution, native, explorer.settings(solution));
    const scope = { configurationName: nativeEvaluation.configuration, platform: nativeEvaluation.platform };
    assert.equal((await evaluateProperties(solution, native, explorer.settings(solution), [], scope)).definitions.ClCompile.LanguageStandard, 'stdcpp20');
    await run('fileProperties', await at('Native', 'Kernel', 'calc.cpp'), pick(/^Properties — calc\.cpp$/, /^Excluded From Build \(.+\): No$/),
      cancel(/^Properties — calc\.cpp$/));
    assert.equal((await evaluateProject(solution, native, explorer.settings(solution))).files.find(f => f.path === file('Native', 'calc.cpp')).metadata.ExcludedFromBuild, 'true');
    await run('manageVcpkg', await project('Native'),
      pick(/^vcpkg — Native$/, /^\$\(add\) Add port\.\.\.$/), input(/^(Search vcpkg ports|vcpkg port name)$/, 'fmt'),
      ...findTool() ? [pick(/^vcpkg ports$/, /^fmt$/)] : [],
      pick(/^vcpkg — Native$/, /^\$\(check\) Enable manifest mode in the project$/),
      cancel(/^vcpkg — Native$/));
    assert.deepEqual(JSON.parse(read('Native', 'vcpkg.json')).dependencies, ['fmt']);
    assert.match(fs.readFileSync(native, 'utf8'), /<VcpkgEnableManifest>true<\/VcpkgEnableManifest>/);
    await run('delete', await at('Native', 'References', 'vcpkg Packages', 'fmt'), confirm(/^Remove 1 reference\(s\)\?$/, 'Remove'));
    assert.deepEqual(JSON.parse(read('Native', 'vcpkg.json')).dependencies, []);
    // Removing a filter keeps its files in the project, at the project root.
    await run('delete', await at('Native', 'Kernel'), confirm(/^Remove filter "Kernel"\?$/, 'Remove'));
    await at('Native', 'calc.cpp');
    await run('removeProject', await project('Native'), confirm(/^Remove "Native" from the solution\?$/, 'Remove'));
    console.log('MS UI: C++ project, filters, new item, per-configuration C++ properties, exclusion and vcpkg verified.');
  }

  // ===== CMake Project =====
  // New Project > CMake Project: the files of the template in the chosen folder and CMakeLists.txt opened; the solution
  // is unchanged (CMake projects open as folders, in Folder Projects).
  const solutionText = read('Demo.sln');
  await run('newProject', await top('Demo.sln'), pick(/^New Project$/, /^\$\(file-code\) CMake Project$/), input(/^Project Name$/, 'Gauge'),
    input(/^Project Location$/));
  for (const created of ['CMakeLists.txt', 'CMakePresets.json', 'src/main.cpp', 'tests/core_tests.cpp'])
    assert.ok(fs.existsSync(file('Gauge', ...created.split('/'))), `${created} not created`);
  await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === file('Gauge', 'CMakeLists.txt'), 'CMakeLists.txt not opened');
  assert.equal(read('Demo.sln'), solutionText, 'the solution changed');
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  fs.rmSync(file('Gauge'), { recursive: true, force: true });
  settle('CMake project');
  console.log('MS UI: New Project > CMake Project verified.');

  // ===== TypeScript Project =====
  // New Project > TypeScript Project: the files of the template in the chosen folder, the .esproj added to the solution
  // and opened; the project is then removed from the solution and deleted.
  await run('newProject', await top('Demo.sln'), pick(/^New Project$/, /^\$\(file-code\) TypeScript Project$/), input(/^Project Name$/, 'Web.Client'),
    input(/^Project Location$/));
  for (const created of ['Web.Client.esproj', 'package.json', 'tsconfig.json', 'src/index.ts', 'src/greeting.ts', 'src/greeting.test.ts', '.gitignore'])
    assert.ok(fs.existsSync(file('Web.Client', ...created.split('/'))), `${created} not created`);
  assert.match(read('Demo.sln'), /"Web\.Client", "Web\.Client\\Web\.Client\.esproj"/);
  await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === file('Web.Client', 'Web.Client.esproj'), 'Web.Client.esproj not opened');
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  await run('removeProject', await project('Web.Client'), confirm(/^Remove "Web\.Client" from the solution\?$/, 'Remove'));
  assert.doesNotMatch(read('Demo.sln'), /Web\.Client/);
  fs.rmSync(file('Web.Client'), { recursive: true, force: true });
  console.log('MS UI: New Project > TypeScript Project verified.');

  // ===== Keyboard dispatch through the tree selection =====
  // Commands invoked without a node (Alt+Enter, F2) act on the selected tree item.
  const keyboardStart = Date.now();
  const trace = [];
  const traced = [
    explorer.view.onDidChangeSelection(event => trace.push(`${Date.now() - keyboardStart}ms selection [${event.selection.map(labelText).join(', ')}]`)),
    explorer.onDidChangeTreeData(node => trace.push(`${Date.now() - keyboardStart}ms changed ${node ? labelText(node) : '(all)'}`))
  ];
  await explorer.view.reveal(await at('Lib', 'Class1.cs'), { select: true, focus: true });
  await until(() => labelText(explorer.view.selection[0] ?? {}) === 'Class1.cs', 'selection not applied');
  await run('properties', pick(/^Properties — Class1\.cs$/, null));
  await run('rename', queue.push({ kind: 'input', title: /^Rename File$/, answer: options => {
    assert.equal(options.value, 'Class1.cs');
    return undefined;
  } }));
  // A full refresh empties TreeView.selection until the tree has fetched the nodes again (held here): keyboard
  // commands still act on the item selected last, unless it is gone from disk.
  let release;
  const held = new Promise(resolve => release = resolve);
  explorer.getChildren = async node => { await held; return Object.getPrototypeOf(explorer).getChildren.call(explorer, node); };
  try {
    explorer.refresh();
    await until(() => !explorer.view.selection.length, 'the refresh did not empty the tree selection');
    trace.push(`${Date.now() - keyboardStart}ms held refresh, explorer.selection [${explorer.selection.map(labelText).join(', ')}]`);
    await run('rename', queue.push({ kind: 'input', title: /^Rename File$/, answer: options => {
      assert.equal(options.value, 'Class1.cs');
      return undefined;
    } })).catch(error => { throw new Error(`${error.message}\n${trace.join('\n')}`); });
    fs.renameSync(file('Lib', 'Class1.cs'), file('Lib', 'Class1.moved'));
    try {
      assert.deepEqual(explorer.selection, []);
    } finally {
      fs.renameSync(file('Lib', 'Class1.moved'), file('Lib', 'Class1.cs'));
    }
  } finally {
    delete explorer.getChildren;
    release();
  }
  await until(() => labelText(explorer.view.selection[0] ?? {}) === 'Class1.cs', 'selection not restored after the refresh');
  for (const listener of traced) listener.dispose();

  // ===== Search =====
  // The search quick pick is replaced by a fake one: results must list the moved file with its project and
  // folder, and accepting a result opens it.
  let fake;
  const accept = new vscode.EventEmitter();
  const hide = new vscode.EventEmitter();
  const changeValue = new vscode.EventEmitter();
  const trigger = new vscode.EventEmitter();
  window.createQuickPick = () => (fake = {
    items: [], selectedItems: [], buttons: [], value: '', busy: false, onDidAccept: accept.event, onDidHide: hide.event,
    onDidChangeValue: changeValue.event, onDidTriggerButton: trigger.event, show() {}, hide() { hide.fire(); }, dispose() {}
  });
  const searching = vscode.commands.executeCommand('ms.search');
  await until(() => fake && !fake.busy && fake.items.length, 'search did not finish', 60000);
  const found = fake.items.find(i => i.label === 'Engine2.cs');
  assert.ok(found, fake.items.map(i => i.label).join(', '));
  assert.match(found.description, /^Lib · Svc$/);
  fake.selectedItems = [found];
  accept.fire();
  await searching;
  await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === file('Lib', 'Svc', 'Engine2.cs'), 'result not opened');
  settle('search');
  // Search Within File Contents (title button): lines of the solution files containing the text, case-insensitive;
  // accepting a line opens the file with the match selected. The mode is remembered for the next search.
  fake = undefined;
  const contentSearch = vscode.commands.executeCommand('ms.search');
  await until(() => fake && !fake.busy && fake.items.length, 'search did not finish', 60000);
  assert.equal(fake.title, 'Search Solution Explorer');
  trigger.fire(fake.buttons[0]);
  assert.equal(fake.title, 'Search Solution Explorer: File Contents');
  fake.value = 'writeline("ok")';
  changeValue.fire(fake.value);
  await until(() => !fake.busy && fake.items.some(i => i.file === file('Lib', 'Class1.cs')), 'content search did not find Class1.cs', 60000);
  const line = fake.items.find(i => i.file === file('Lib', 'Class1.cs'));
  assert.deepEqual([line.label, line.description, line.line, line.column], ['System.Console.WriteLine("OK");', 'Class1.cs:1 · Lib', 1, 15]);
  fake.selectedItems = [line];
  accept.fire();
  await contentSearch;
  await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === file('Lib', 'Class1.cs') &&
    vscode.window.activeTextEditor.selection.start.character === 15 && vscode.window.activeTextEditor.selection.end.character === 30, 'line not opened');
  fake = undefined;
  const nextSearch = vscode.commands.executeCommand('ms.search');
  await until(() => fake, 'search not shown');
  assert.equal(fake.title, 'Search Solution Explorer: File Contents');
  // Match Case and Use Regular Expressions (remembered per workspace, shown in the title): the length of each match
  // selects it when the line is opened.
  const option = name => fake.buttons.find(b => b.option === name);
  const lineOf = () => fake.items.find(i => i.file === file('Lib', 'Class1.cs'));
  trigger.fire(option('matchCase'));
  assert.equal(fake.title, 'Search Solution Explorer: File Contents (Match Case)');
  fake.value = 'WriteLine("OK")';
  changeValue.fire(fake.value);
  await until(() => !fake.busy && lineOf()?.length === 15, 'Match Case: exact text not found', 60000);
  fake.value = 'writeline("ok")';
  changeValue.fire(fake.value);
  await until(() => !fake.busy && !lineOf(), 'Match Case ignored', 60000);
  trigger.fire(option('matchCase'));
  trigger.fire(option('regex'));
  assert.equal(fake.title, 'Search Solution Explorer: File Contents (Use Regular Expressions)');
  fake.value = 'write\\w+\\("ok"\\)';
  changeValue.fire(fake.value);
  await until(() => !fake.busy && lineOf()?.column === 15 && lineOf().length === 15, 'regular expression not matched', 60000);
  fake.value = 'write(';
  changeValue.fire(fake.value);
  await until(() => !fake.busy && /^\$\(error\) Invalid regular expression: /.test(fake.items[0]?.label ?? ''), 'invalid expression not reported', 60000);
  trigger.fire(option('regex'));
  trigger.fire(fake.buttons[0]);
  assert.equal(fake.title, 'Search Solution Explorer');
  fake.hide();
  await nextSearch;
  settle('search within file contents');
  console.log('MS UI: Alt+Enter and F2 shortcuts on the selection, solution search and file contents search verified.');

  // ===== Add New Item (Ctrl+Shift+A) and Add Existing Item (Shift+Alt+A) =====
  // The shortcuts dispatch to New Item / Existing Item for the folder of the selected file, to the solution item commands
  // for the solution, and from the editor ("activeEditor" argument) to the folder of the active document.
  const commands = vscode.commands;
  const execute = commands.executeCommand;
  const dispatched = [];
  commands.executeCommand = (id, ...args) => {
    if (/^ms\.(newItem|addFile|newSolutionItem|addSolutionItem)$/.test(id)) {
      dispatched.push(`${id} ${labelText(args[0])}`);
      return Promise.resolve();
    }
    return execute.call(commands, id, ...args);
  };
  try {
    await explorer.view.reveal(await at('Lib', 'Svc', 'Engine2.cs'), { select: true, focus: true });
    await until(() => labelText(explorer.view.selection[0] ?? {}) === 'Engine2.cs', 'Engine2.cs not selected');
    await execute.call(commands, 'ms.addNewItem');
    await execute.call(commands, 'ms.addExistingItem');
    await explorer.view.reveal(await top('Demo.sln'), { select: true, focus: true });
    await until(() => labelText(explorer.view.selection[0] ?? {}) === 'Demo.sln', 'the solution not selected');
    await execute.call(commands, 'ms.addNewItem');
    await execute.call(commands, 'ms.addExistingItem');
    await vscode.window.showTextDocument(vscode.Uri.file(file('Lib', 'Class1.cs')));
    await execute.call(commands, 'ms.addNewItem', 'activeEditor');
  } finally {
    commands.executeCommand = execute;
  }
  assert.deepEqual(dispatched, ['ms.newItem Svc', 'ms.addFile Svc', 'ms.newSolutionItem Demo.sln', 'ms.addSolutionItem Demo.sln', 'ms.newItem Lib']);
  settle('Add New Item and Add Existing Item shortcuts');

  // ===== All-in-One Search (Ctrl+Q) =====
  // Files of the solution, types and members of a workspace symbol provider (registered here) and the commands, with the
  // "f:", "t:" and ">" filters; accepting a type opens its file at its position. Its own fake quick pick: the searches
  // above stay subscribed to the events of theirs (their fake dispose() does not remove the listeners).
  const allInOneEvents = { accept: new vscode.EventEmitter(), hide: new vscode.EventEmitter(), changeValue: new vscode.EventEmitter() };
  window.createQuickPick = () => (fake = {
    items: [], selectedItems: [], buttons: [], value: '', busy: false, onDidAccept: allInOneEvents.accept.event,
    onDidHide: allInOneEvents.hide.event, onDidChangeValue: allInOneEvents.changeValue.event, onDidTriggerButton: trigger.event,
    show() {}, hide() { allInOneEvents.hide.fire(); }, dispose() {}
  });
  const engine2 = file('Lib', 'Svc', 'Engine2.cs');
  const at2 = line => new vscode.Location(vscode.Uri.file(engine2), new vscode.Range(line, 0, line, 0));
  const symbols = vscode.languages.registerWorkspaceSymbolProvider({
    provideWorkspaceSymbols: query => /engine/i.test(query) ? [
      new vscode.SymbolInformation('EngineCore', vscode.SymbolKind.Class, 'Contoso', at2(0)),
      new vscode.SymbolInformation('StartEngine', vscode.SymbolKind.Method, 'EngineCore', at2(0)),
      new vscode.SymbolInformation('Engines', vscode.SymbolKind.Namespace, '', at2(0))
    ] : []
  });
  try {
    fake = undefined;
    const allInOne = vscode.commands.executeCommand('ms.allInOneSearch');
    await until(() => fake && !fake.busy && fake.items.some(i => i.file === engine2), 'All-in-One Search did not list the files', 60000);
    assert.equal(fake.title, 'All-in-One Search');
    const names = () => fake.items.map(i => i.kind === separator ? `[${i.label}]` : i.label.replace(/^\$\([^)]+\) /, ''));
    fake.value = 'f:engine2';
    allInOneEvents.changeValue.fire(fake.value);
    assert.deepEqual(names(), ['[Files]', 'Engine2.cs']);
    fake.value = 'engine';
    allInOneEvents.changeValue.fire(fake.value);
    await until(() => !fake.busy && fake.items.some(i => i.symbol), 'types and members not listed');
    // Sections in Visual Studio's order; namespaces are neither types nor members.
    const sections = {};
    let section;
    for (const name of names()) if (name.startsWith('[')) sections[section = name] = []; else sections[section].push(name);
    assert.deepEqual(Object.keys(sections), ['[Files]', '[Types]', '[Members]']);
    assert.ok(sections['[Files]'].includes('Engine2.cs'), sections['[Files]'].join());
    assert.deepEqual([sections['[Types]'], sections['[Members]']], [['EngineCore'], ['StartEngine']]);
    fake.value = '> sync with active';
    allInOneEvents.changeValue.fire(fake.value);
    assert.deepEqual(fake.items.filter(i => i.command).map(i => i.command), ['ms.syncWithActiveDocument']);
    fake.value = 't:engine';
    allInOneEvents.changeValue.fire(fake.value);
    await until(() => !fake.busy && names().join() === '[Types],EngineCore', `t: lists types only: ${names().join()}`);
    fake.selectedItems = [fake.items.find(i => i.symbol)];
    allInOneEvents.accept.fire();
    await allInOne;
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === engine2, 'the type was not opened');
  } finally {
    symbols.dispose();
  }
  settle('All-in-One Search');

  // ===== Preview Selected Items =====
  // While on, selecting a file opens it in the preview tab; once off, selecting a file opens nothing.
  await vscode.commands.executeCommand('ms.previewSelectedItems');
  assert.equal(vscode.workspace.getConfiguration('ms').get('previewSelectedItems'), true);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await explorer.view.reveal(await at('Lib', 'Class1.cs'), { select: true, focus: true });
  await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === file('Lib', 'Class1.cs'), 'the selected file was not previewed');
  assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview, true);
  await vscode.commands.executeCommand('ms.previewSelectedItems');
  assert.equal(vscode.workspace.getConfiguration('ms').get('previewSelectedItems'), false);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await explorer.view.reveal(await at('Lib', 'Svc', 'Engine2.cs'), { select: true, focus: true });
  await sleep(1000);
  assert.equal(vscode.window.activeTextEditor, undefined, 'a file opened while Preview Selected Items is off');
  settle('Preview Selected Items');
  console.log('MS UI: Add New Item and Add Existing Item shortcuts, All-in-One Search and Preview Selected Items verified.');

  // ===== Open in Visual Studio =====
  // Windows with a Visual Studio IDE: devenv.exe is not started, child_process.spawn is intercepted for it only.
  const ides = process.platform === 'win32' ? (await visualStudioInstallations()).filter(vs => vs.devenv) : [];
  if (ides.length) {
    const childProcess = require('node:child_process');
    const spawn = childProcess.spawn;
    const launched = [];
    childProcess.spawn = (command, args, options) => {
      if (!/[\\/]devenv\.exe$/i.test(command)) return spawn(command, args, options);
      launched.push({ command, args, detached: options.detached });
      return { once(event, listener) { if (event === 'spawn') setImmediate(listener); return this; }, unref() {} };
    };
    const choose = () => ides.length > 1 && pick(/^Open in Visual Studio$/, () => true);
    try {
      choose();
      await run('openInVisualStudio', await top('Demo.sln'));
      choose();
      await run('openInVisualStudio', await at('Lib', 'Class1.cs'));
      choose();
      await run('openInVisualStudio', await project('Lib'));
      choose();
      await run('openSolutionInVisualStudio');
    } finally {
      childProcess.spawn = spawn;
    }
    assert.deepEqual(launched.map(l => l.args), [[solution], ['/Edit', file('Lib', 'Class1.cs')], [solution], [solution]]);
    assert.ok(launched.every(l => l.detached && ides.some(vs => vs.devenv === l.command)), JSON.stringify(launched));
    console.log(`MS UI: Open in Visual Studio verified (${ides.map(vs => vs.name).join(', ')}).`);
  }

  // ===== Startup, launch profiles, builds =====
  // launchSettings.json creation and profile selection, startup projects, batch build, build project only,
  // restore, publish, a dotnet new NUnit project run by the test command, Ctrl+F5, and F5 falling back to
  // "Start Without Debugging" when the C# extension is not installed.
  await run('openLaunchSettings', await project('Lib'), confirm(/^Create launchSettings\.json\?$/, 'Create'));
  assert.ok(fs.existsSync(file('Lib', 'Properties', 'launchSettings.json')));
  await run('selectLaunchProfile', await project('Lib'), pick(/^Launch Profile — Lib$/, /^Lib$/));
  assert.equal(explorer.settings(solution).profiles[file('Lib', 'Lib.csproj')], 'Lib');
  await run('setStartupProjects', await top('Demo.sln'), pickMany(/^Multiple Startup Projects$/, [/^Lib$/]));
  assert.deepEqual(explorer.settings(solution).startup, [{ project: file('Lib', 'Lib.csproj'), action: 'start' }]);
  // Multi-project launch profiles: the startup projects saved as a shared profile in Demo.slnLaunch (the file of Visual
  // Studio, with the launch profile of each project), applied after the startup projects changed, then deleted.
  const profilesTitle = /^Multi-Project Launch Profiles — Demo\.sln$/;
  await run('startupProfiles', await top('Demo.sln'), pick(profilesTitle, /Save Startup Projects as Profile\.\.\.$/),
    input(/^Save Startup Projects as Profile$/, 'Lib only'), pick(/^Save Startup Projects as Profile$/, /^Share Profile$/));
  assert.deepEqual(JSON.parse(read('Demo.slnLaunch')), [{ Name: 'Lib only', Projects: [{ Path: 'Lib\\Lib.csproj', Action: 'Start', DebugTarget: 'Lib' }] }]);
  await explorer.configure(solution, { ...explorer.settings(solution), startup: [] });
  await run('startupProfiles', await top('Demo.sln'), pick(profilesTitle, /^Lib only$/, items => assert.equal(items[0].description, 'Shared')));
  assert.deepEqual(explorer.settings(solution).startup, [{ project: file('Lib', 'Lib.csproj'), action: 'start' }]);
  await run('startupProfiles', await top('Demo.sln'), pick(profilesTitle, /Delete Profile\.\.\.$/, items => assert.equal(items[0].description, 'Shared · Current')),
    pick(/^Delete Profile$/, /^Lib only$/), confirm(/^Delete the launch profile "Lib only"\?$/, 'Delete'));
  assert.ok(!fs.existsSync(file('Demo.slnLaunch')), 'Demo.slnLaunch not deleted');
  await run('batchBuild', await top('Demo.sln'), pickMany(/^Batch Build: Select Configurations$/, [/^Debug \| Any CPU$/, /^Release \| Any CPU$/]),
    pick(/^Batch Build: Select Action$/, /^Build$/));
  assert.ok(infos.some(m => /^Batch Build succeeded \(2 configurations\)\.$/.test(m)), infos.join(' | '));
  await run('buildProjectOnly', await project('Lib'));
  await run('restore', await top('Demo.sln'));
  await run('publish', await project('Lib'));
  assert.ok(fs.readdirSync(file('Lib', 'bin'), { recursive: true }).some(p => /publish[\\/]Lib\.dll$/i.test(p)), 'publish output not found');
  // Pack: dotnet pack on the project; the package path comes from the pack output.
  await run('pack', await project('Lib'));
  assert.ok(fs.readdirSync(file('Lib', 'bin'), { recursive: true }).some(p => /(^|[\\/])Lib\.1\.0\.0\.nupkg$/i.test(p)), 'package not created');
  assert.ok(infos.some(m => m === 'Package created: Lib.1.0.0.nupkg'), infos.join(' | '));
  await run('newProject', await top('Demo.sln'), pick(/^New Project$/, item => /^nunit · /.test(item.description ?? '')),
    pick(/^Language$/, /^C#$/), input(/^Project Name$/, 'Tests'), input(/^Project Location$/));
  await run('test', await project('Tests'));
  const ended = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The program did not exit.')), 60000);
    const subscription = vscode.tasks.onDidEndTaskProcess(event => {
      if (event.execution.task.source !== 'MS') return;
      clearTimeout(timer);
      subscription.dispose();
      resolve(event.exitCode);
    });
  });
  let exit = ended();
  await run('runProject', await project('Lib'));
  assert.equal(await exit, 0);
  if (!vscode.extensions.getExtension('ms-dotnettools.csharp')) {
    exit = ended();
    await run('debugStartup', await top('Demo.sln'),
      confirm(/^Debugging Lib requires the C# \(ms-dotnettools\.csharp\) extension\.$/, 'Start Without Debugging'));
    assert.equal(await exit, 0);
  }
  console.log('MS UI: launchSettings, profile, multiple startup, batch build, project only, restore, publish, pack, tests, run and F5 without debugger verified.');

  // ===== Build controls =====
  // Build on a solution folder builds the projects it contains (and their references), Build on several selected projects
  // builds the selection; Run MSBuild Target lists the project's targets, passes global properties and proposes the last
  // run first; the verbosity and parallel build settings reach MSBuild; "stop at the first error" cancels a project still
  // building when another one fails.
  const pathOf = async name => (await project(name)).project.path;
  const outputOf = async name => (await evaluateProject(solution, await pathOf(name), explorer.settings(solution))).targetPath;
  const [appDll, libDll, testsDll] = [await outputOf('App'), await outputOf('Lib'), await outputOf('Tests')];
  await run('clean', await top('Demo.sln'));
  assert.ok(![appDll, libDll, testsDll].some(f => fs.existsSync(f)), 'outputs not cleaned');
  await run('build', await child(await top('Demo.sln'), 'Sources'));
  assert.ok(fs.existsSync(appDll) && fs.existsSync(libDll) && !fs.existsSync(testsDll), 'Build on the Sources folder');
  const testsNode = await project('Tests');
  await run('build', testsNode, [await project('Lib'), testsNode]);
  assert.ok(fs.existsSync(testsDll), 'Build Selection');

  await run('runTarget', await project('Lib'), pick(/^Run MSBuild Target: Lib$/, /^CheckSelection$/, items => {
    assert.ok(['Build', 'Rebuild', 'Clean'].every(name => items.some(i => i.label === name)), items.map(labelOf).join(' | '));
    assert.ok(!items.some(i => i.label.startsWith('_')), 'internal targets listed');
  }), input(/^Run MSBuild Target: Global Properties$/, 'Configuration=Release;Platform=x64'));
  assert.match(read('Lib', 'result.txt'), /^Release\|x64\|/);
  await run('runTarget', await project('Lib'), pick(/^Run MSBuild Target: Lib$/, /Enter Target Names/, items => {
    assert.deepEqual([items[0].label, items[0].description], ['CheckSelection', 'Configuration=Release;Platform=x64']);
  }), input(/^Run MSBuild Target: Target Names$/), input(/^Run MSBuild Target: Global Properties$/, 'Configuration=Staging'));
  assert.match(read('Lib', 'result.txt'), /^Staging\|/);

  const { buildRunner } = require('../out/builds');
  const configuration = vscode.workspace.getConfiguration('ms');
  const lines = [];
  await configuration.update('buildVerbosity', 'detailed', vscode.ConfigurationTarget.Global);
  await configuration.update('maxParallelBuilds', 3, vscode.ConfigurationTarget.Global);
  // Lib is up to date: without the fast up-to-date check, MSBuild builds it anyway.
  await configuration.update('fastUpToDateCheck', false, vscode.ConfigurationTarget.Global);
  try {
    assert.ok(await buildRunner(solution, await pathOf('Lib'), 'Build', { onOutput: line => lines.push(line) }));
  } finally {
    await configuration.update('buildVerbosity', undefined, vscode.ConfigurationTarget.Global);
    await configuration.update('maxParallelBuilds', undefined, vscode.ConfigurationTarget.Global);
    await configuration.update('fastUpToDateCheck', undefined, vscode.ConfigurationTarget.Global);
  }
  assert.ok(lines.some(line => / -verbosity:detailed -maxCpuCount:3 /.test(line)), lines.slice(0, 3).join('\n'));

  // Tests fails to compile while App waits for a minute after PrepareForBuild: the first error stops the solution build.
  fs.writeFileSync(file('Directory.Build.targets'), `<Project><Target Name="Wait" AfterTargets="PrepareForBuild" Condition="'$(MSBuildProjectName)' == 'App'">
    <Exec Command="node -e &quot;setTimeout(() => {}, 60000)&quot;" /></Target></Project>`);
  const broken = path.join(path.dirname(await pathOf('Tests')), 'Broken.cs');
  fs.writeFileSync(broken, 'class Broken { int value = ; }\n');
  await configuration.update('stopBuildOnFirstError', true, vscode.ConfigurationTarget.Global);
  const started = Date.now();
  try {
    await vscode.commands.executeCommand('ms.buildSolution');
  } finally {
    await configuration.update('stopBuildOnFirstError', undefined, vscode.ConfigurationTarget.Global);
    fs.rmSync(file('Directory.Build.targets'));
    fs.rmSync(broken);
  }
  assert.ok(Date.now() - started < 45000, `the build went on for ${Date.now() - started} ms`);
  const stopped = errors.splice(0);
  assert.equal(stopped.length, 1, stopped.join(' | '));
  assert.match(stopped[0], /^MS: Build — Demo\.sln · .+ failed\. See the Problems and Output panels\.$/);
  assert.ok(vscode.languages.getDiagnostics(vscode.Uri.file(broken)).some(d => d.code === 'CS1525'), 'CS1525 in the Problems panel');
  console.log('MS UI: build on a solution folder, Build Selection, Run MSBuild Target, build verbosity and parallel builds, stop at the first error verified.');

  // ===== New solutions, migration, filters =====
  // Saves a .slnf filter (projects outside the filter are flagged), migrates the .sln to .slnx, creates a new
  // solution and reopens the original one.
  await run('saveSolutionFilter', await top('Demo.sln'), pickMany(/^Solution Filter Projects$/, [/^Lib$/]), save(/^Save Filter$/, file('Demo.slnf')));
  assert.deepEqual(JSON.parse(read('Demo.slnf')).solution.projects, [path.join('Lib', 'Lib.csproj')]);
  assert.match((await project('App', 'Demo.slnf')).contextValue, /\boutsideFilter\b/);
  await run('migrateSolution', await top('Demo.sln'), confirm(/^Create a \.slnx copy of this solution\?$/, 'Migrate'));
  assert.ok(fs.existsSync(file('Demo.slnx')));
  await project('Lib', 'Demo.slnx');
  await run('newSolution', save(/^Create Solution$/, file('New.slnx')));
  await top('New.slnx');
  // New Sample Solution: the Showcase sample copied to the proposed folder and opened (the whole .sln on Windows, the
  // cross-platform filter elsewhere) for the installed .NET; removed once Demo.sln is open again.
  await run('newSampleSolution', input(/^Sample Solution Location$/));
  const sample = process.platform === 'win32' ? 'Showcase.sln' : 'Showcase.slnf';
  assert.equal(explorer.current, file('Showcase', sample));
  await project('Core.FSharp', sample);
  if (process.platform === 'win32') await project('Launcher', sample);
  assert.match(read('Showcase', 'Directory.Build.props'), /<ShowcaseFramework>net\d+\.\d+<\/ShowcaseFramework>/);
  await run('openSolution', open(/^Open Solution$/, [file('Demo.sln')]));
  fs.rmSync(file('Showcase'), { recursive: true, force: true, maxRetries: 5 });
  console.log('MS UI: .slnf filter, .slnx migration, new solution, sample solution and open verified.');

  // ===== Save Solution As, Close, Recent Solutions, Reload, Open With =====
  // Fake quick pick for the commands with item buttons: accept(item) selects an item, press(item, tooltip) clicks one
  // of its buttons. Each quick pick has its own events.
  let shown;
  window.createQuickPick = () => {
    const accept = new vscode.EventEmitter();
    const hide = new vscode.EventEmitter();
    const button = new vscode.EventEmitter();
    return shown = {
      items: [], selectedItems: [], buttons: [], value: '', onDidAccept: accept.event, onDidHide: hide.event, onDidTriggerItemButton: button.event,
      onDidChangeValue: () => ({ dispose() {} }), onDidTriggerButton: () => ({ dispose() {} }), show() {}, hide() { hide.fire(); }, dispose() {},
      accept(item) { this.selectedItems = [item]; accept.fire(); },
      press(item, tooltip) { button.fire({ item, button: item.buttons.find(b => b.tooltip === tooltip) }); }
    };
  };
  // Runs a command showing a quick pick, waits for its items, and returns { done } (the command's completion).
  const showing = async command => {
    shown = undefined;
    const done = Promise.resolve(command());
    await until(() => shown?.items.length, 'quick pick not shown');
    return { done };
  };
  const entry = predicate => {
    const found = shown.items.find(predicate);
    assert.ok(found, shown.items.map(i => i.label).join(' | '));
    return found;
  };
  // Save Solution As: the copy (in a subfolder, as .slnx) becomes the current solution with the settings of the original.
  const copy = file('Copies', 'Demo Copy.slnx');
  fs.mkdirSync(file('Copies'));
  await run('saveSolutionAs', await top('Demo.sln'), save(/^Save Solution$/, copy));
  assert.equal(explorer.current, copy);
  await project('Lib', 'Demo Copy.slnx');
  assert.deepEqual(explorer.settings(copy), explorer.settings(solution));
  // Close Solution: the copy leaves the tree; Recent Solutions lists it, pins it and reopens it.
  await run('closeSolution', await top('Demo Copy.slnx'));
  await missing(undefined, 'Demo Copy.slnx');
  let pending = (await showing(() => vscode.commands.executeCommand('ms.recentSolutions'))).done;
  shown.press(entry(i => i.file === copy), 'Pin');
  await until(() => shown.items[0].label === 'Pinned' && shown.items[1].file === copy, 'not pinned');
  shown.accept(entry(i => i.file === copy));
  await pending;
  settle('recent solutions');
  await project('Lib', 'Demo Copy.slnx');
  assert.equal(explorer.current, copy);
  assert.equal(explorer.recent.find(e => e.path === copy).pinned, true);
  // Remove from List, and a solution that no longer exists is offered for removal.
  pending = (await showing(() => vscode.commands.executeCommand('ms.recentSolutions'))).done;
  shown.press(entry(i => i.file === copy), 'Remove from List');
  await until(() => !shown.items.some(i => i.file === copy), 'not removed from the list');
  shown.hide();
  await pending;
  assert.ok(!explorer.recent.some(e => e.path === copy));
  // A refresh does not record the current solution again.
  explorer.refresh();
  await top('Demo Copy.slnx');
  assert.ok(!explorer.recent.some(e => e.path === copy), 'the current solution was recorded again by a refresh');
  // Two writes 150 ms apart: VS Code's global state returns the first one again for about 200 ms (sent back by its main
  // process), the list read is still the second one.
  const recentBefore = explorer.recent;
  const quickPinned = [{ path: file('Quick.sln'), pinned: true }, ...recentBefore];
  await explorer.setRecent([{ path: file('Quick.sln') }, ...recentBefore]);
  await sleep(150);
  await explorer.setRecent(quickPinned);
  for (const started = Date.now(); Date.now() - started < 600; await sleep(5)) assert.deepEqual(explorer.recent, quickPinned);
  await explorer.setRecent(recentBefore);
  await explorer.setRecent([{ path: file('Gone.sln') }, ...explorer.recent]);
  pending = (await showing(() => vscode.commands.executeCommand('ms.recentSolutions'))).done;
  assert.equal(entry(i => i.file === file('Gone.sln')).detail, 'Not found');
  confirm(/no longer exists\. Remove it from the list\?$/, 'Remove');
  shown.accept(entry(i => i.file === file('Gone.sln')));
  await pending;
  settle('recent solutions: missing file');
  assert.ok(!explorer.recent.some(e => e.path === file('Gone.sln')));
  console.log('MS UI: Save Solution As, Close Solution and Recent Solutions (pin, remove, missing file) verified.');

  // Reload Solution: a project that failed to load stays "(load failed)" after a refresh, and loads with Reload Solution.
  const libText = read('Lib', 'Lib.csproj');
  fs.writeFileSync(file('Lib', 'Lib.csproj'), '<Project');
  explorer.refresh();
  await children(await project('Lib')).catch(() => []);
  await until(async () => /\bloadFailed\b/.test((await project('Lib')).contextValue), 'Lib did not fail to load', 60000);
  fs.writeFileSync(file('Lib', 'Lib.csproj'), libText);
  explorer.refresh();
  assert.match((await project('Lib')).contextValue, /\bloadFailed\b/);
  await run('reloadSolution', await top('Demo.sln'));
  assert.equal((await project('Lib')).kind, 'project');
  await at('Lib', 'Class1.cs');
  console.log('MS UI: Reload Solution verified.');

  // Open With: Set as Default / Reset Default (files.associations), XML (Text) Editor, and an added program (node) that
  // runs the file, listed afterwards until removed.
  fs.writeFileSync(file('Lib', 'notes.cfgx'), '<settings />');
  fs.writeFileSync(file('Lib', 'marker.js'), "require('fs').writeFileSync(__filename + '.ran', 'ok');");
  explorer.refresh();
  const associations = () => vscode.workspace.getConfiguration('files').get('associations') ?? {};
  pending = (await showing(async () => vscode.commands.executeCommand('ms.openWith', await at('Lib', 'notes.cfgx')))).done;
  assert.equal(shown.title, 'Open With - notes.cfgx');
  shown.press(entry(i => i.label === 'XML (Text) Editor'), 'Set as Default');
  await until(() => associations()['*.cfgx'] === 'xml' && entry(i => i.label === 'XML (Text) Editor').description === 'Default', 'XML editor not set as default');
  shown.press(entry(i => i.label === 'XML (Text) Editor'), 'Reset Default');
  await until(() => !associations()['*.cfgx'] && !entry(i => i.label === 'XML (Text) Editor').description, 'default not reset');
  shown.accept(entry(i => i.label === 'XML (Text) Editor'));
  await pending;
  settle('open with');
  assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, file('Lib', 'notes.cfgx'));
  assert.equal(vscode.window.activeTextEditor.document.languageId, 'xml');
  const nodeProgram = require('node:child_process').execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8' })
    .split(/\r?\n/)[0].trim();
  // The open dialog returns the path as VS Code writes it (lower-case drive letter on Windows).
  const isNode = item => !!item.program && path.relative(item.program, nodeProgram) === '';
  pending = (await showing(async () => vscode.commands.executeCommand('ms.openWith', await at('Lib', 'marker.js')))).done;
  open(/^Add Program$/, [nodeProgram]);
  shown.accept(entry(i => i.label === 'Add Program...'));
  await pending;
  settle('open with: add program');
  await until(() => fs.existsSync(file('Lib', 'marker.js.ran')), 'the added program did not run the file');
  pending = (await showing(async () => vscode.commands.executeCommand('ms.openWith', await at('Lib', 'marker.js')))).done;
  shown.press(entry(isNode), 'Remove from List');
  await until(() => !shown.items.some(isNode), 'program not removed');
  shown.hide();
  await pending;
  settle('open with: remove program');
  console.log('MS UI: Open With (Set as Default, XML editor, Add Program, Remove from List) verified.');

  // ===== Errors Only Filter, problem badges, restored expansion =====
  // An error and a warning in Lib/Class1.cs: Lib and the solutions containing it get a badge, and the Errors Only Filter
  // keeps Class1.cs with its project and solution until the error is gone. The problems reported earlier stay in the
  // Problems panel (CS1525 of the deleted Tests/Broken.cs above): the solution adds them up as well.
  const { problemDecoration } = require('../out/features/integration/problemDecorations');
  const counts = target => {
    const tooltip = problemDecoration(target)?.tooltip ?? '0 errors, 0 warnings';
    const match = /^(\d+) errors, (\d+) warnings$/.exec(tooltip);
    assert.ok(match, tooltip);
    return `${match[1]} errors, ${match[2]} warnings`;
  };
  const libProject = file('Lib', 'Lib.csproj');
  await sleep(1000);
  assert.equal(problemDecoration(libProject), undefined);
  const [errorsBefore, warningsBefore] = counts(solution).match(/\d+/g).map(Number);
  assert.ok(errorsBefore >= 1, 'CS1525 of Broken.cs counted for Demo.sln');
  const problems = vscode.languages.createDiagnosticCollection('ms-ui-test');
  problems.set(vscode.Uri.file(file('Lib', 'Class1.cs')), [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 6), 'Broken', vscode.DiagnosticSeverity.Error),
    new vscode.Diagnostic(new vscode.Range(0, 0, 0, 6), 'Unused', vscode.DiagnosticSeverity.Warning)]);
  const expected = `${errorsBefore + 1} errors, ${warningsBefore + 1} warnings`;
  await until(() => counts(libProject) === '1 errors, 1 warnings' && counts(solution) === expected,
    `no problem badges: Lib ${counts(libProject)}, Demo.sln ${counts(solution)} instead of ${expected}`);
  assert.equal(problemDecoration(libProject).badge, '1');
  assert.equal(problemDecoration(solution).badge, errorsBefore + 1 > 9 ? '9+' : String(errorsBefore + 1));
  await run('filterErrors');
  assert.deepEqual((await children(await project('Lib'))).map(labelText), ['Class1.cs']);
  problems.clear();
  await until(async () => !(await children(await top('Demo.sln'))).some(node => labelText(node) === 'Lib'), 'the filter kept Lib without errors');
  await until(() => !problemDecoration(libProject) && counts(solution) === `${errorsBefore} errors, ${warningsBefore} warnings`, 'badge not cleared');
  await run('clearFilter');
  problems.dispose();
  // Restore hierarchy state: after Collapse All, expanding Lib is remembered, and the next session (a new Solution
  // Explorer reading the saved state) creates Lib expanded and App collapsed.
  await treeIdle(explorer);
  await vscode.commands.executeCommand('workbench.actions.treeView.msSolutionExplorer.collapseAll');
  const lib = await project('Lib');
  await explorer.view.reveal(lib, { expand: true });
  await until(() => explorer.state.get('ms.expansion')?.[lib.id] === true, 'expansion not saved');
  const saved = explorer.state.get('ms.expansion');
  const { SolutionExplorer } = require('../out/views/SolutionExplorer');
  const nextSession = new SolutionExplorer({ get: (key, fallback) => key === 'ms.expansion' ? saved : fallback, update: async () => {}, keys: () => [] });
  const roots = await nextSession.getChildren();
  const findProject = async (nodes, name) => {
    for (const node of nodes) {
      if (node.kind === 'project' && labelText(node) === name) return node;
      if (node.kind === 'solutionFolder') {
        const found = await findProject(await nextSession.getChildren(node), name);
        if (found) return found;
      }
    }
    return undefined;
  };
  const demo = roots.find(r => labelText(r) === 'Demo.sln');
  const top2 = await nextSession.getChildren(demo);
  assert.equal((await findProject(top2, 'Lib')).collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
  assert.equal((await findProject(top2, 'App')).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
  nextSession.dispose();
  console.log('MS UI: Errors Only Filter, problem badges and restored expansion verified.');

  // ===== Types and members of code files =====
  // With a language extension listing document symbols (a C# provider registered here in place of the C# extension),
  // Shapes.cs lists its type without the namespace and the type its members; a member opens the file at its name; Find
  // All References, Base Types and F2 start from the symbol; editing the document lists the symbols again.
  const getExtension = vscode.extensions.getExtension;
  vscode.extensions.getExtension = id => id === 'ms-dotnettools.csharp' ? { id } : getExtension.call(vscode.extensions, id);
  const shapes = file('Lib', 'Shapes.cs');
  fs.writeFileSync(shapes, 'namespace Lib.Shapes\n{\n    public class Circle\n    {\n        public double Radius { get; set; }\n        public double Area() => 3.14 * Radius * Radius;\n    }\n}\n');
  const wordAt = (document, position) => document.getText(document.getWordRangeAtPosition(position));
  const searched = { references: [], types: [], renames: [] };
  const providers = [
    vscode.languages.registerDocumentSymbolProvider({ language: 'csharp' }, { provideDocumentSymbols: document => {
      const text = document.getText();
      const range = (index, length) => new vscode.Range(document.positionAt(index), document.positionAt(index + length));
      const type = /class (\w+)/.exec(text);
      if (!type) return [];
      const circle = new vscode.DocumentSymbol(type[1], '', vscode.SymbolKind.Class, range(type.index, text.lastIndexOf('}') - type.index), range(type.index + 6, type[1].length));
      circle.children = [...text.matchAll(/public double (\w+)(\(\)| \{)/g)].map(member => new vscode.DocumentSymbol(member[1], '',
        member[2] === '()' ? vscode.SymbolKind.Method : vscode.SymbolKind.Property, range(member.index, member[0].length), range(member.index + 14, member[1].length)));
      const namespace = new vscode.DocumentSymbol('Lib.Shapes', '', vscode.SymbolKind.Namespace, range(0, text.length), range(10, 10));
      namespace.children = [circle];
      return [namespace];
    } }),
    vscode.languages.registerReferenceProvider({ language: 'csharp' }, { provideReferences: (document, position) => {
      searched.references.push(wordAt(document, position));
      return [new vscode.Location(document.uri, position)];
    } }),
    vscode.languages.registerTypeHierarchyProvider({ language: 'csharp' }, {
      prepareTypeHierarchy: (document, position) => {
        searched.types.push(wordAt(document, position));
        const range = document.getWordRangeAtPosition(position);
        return [new vscode.TypeHierarchyItem(vscode.SymbolKind.Class, wordAt(document, position), '', document.uri, range, range)];
      },
      provideTypeHierarchySupertypes: () => [], provideTypeHierarchySubtypes: () => []
    }),
    vscode.languages.registerRenameProvider({ language: 'csharp' }, {
      prepareRename: (document, position) => {
        searched.renames.push(wordAt(document, position));
        return document.getWordRangeAtPosition(position);
      },
      provideRenameEdits: () => new vscode.WorkspaceEdit()
    })
  ];
  try {
    await until(async () => (await children(await project('Lib'))).some(node => labelText(node) === 'Shapes.cs'), 'Shapes.cs not in Lib');
    const shapesNode = await child(await project('Lib'), 'Shapes.cs');
    assert.equal(shapesNode.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    const [circle, ...others] = await children(shapesNode);
    assert.deepEqual(others, []);
    assert.deepEqual([labelText(circle), circle.contextValue, circle.iconPath.id], ['Circle', 'symbol type', 'symbol-class']);
    assert.equal(circle.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    const members = await children(circle);
    assert.deepEqual(members.map(m => [labelText(m), m.contextValue, m.iconPath.id, m.collapsibleState]),
      [['Radius', 'symbol member', 'symbol-property', 0], ['Area', 'symbol member', 'symbol-method', 0]]);
    await vscode.commands.executeCommand(members[1].command.command, ...members[1].command.arguments);
    const editor = vscode.window.activeTextEditor;
    assert.equal(editor.document.uri.fsPath.toLowerCase(), shapes.toLowerCase());
    assert.equal(editor.document.getText(editor.selection), 'Area');
    await run('findAllReferences', members[0]);
    await until(() => searched.references.includes('Radius'), 'references not searched from Radius');
    // The References view shows one input at a time: switching while it still renders the references makes it log errors.
    await sleep(1500);
    await run('showBaseTypes', circle);
    await until(() => searched.types.includes('Circle'), 'base types not searched from Circle');
    // The rename input field waits for the user, and the command with it: cancelled once shown (cancelRenameInput does
    // nothing before), then the command completes.
    let renamed = false;
    const renaming = run('rename', members[1]).finally(() => { renamed = true; });
    await until(() => searched.renames.includes('Area'), 'rename not started on Area');
    await until(async () => {
      if (!renamed) await vscode.commands.executeCommand('cancelRenameInput');
      return renamed;
    }, 'the rename input field was not cancelled');
    await renaming;
    // An edit adding a member lists the symbols of Shapes.cs again.
    const listed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Shapes.cs not refreshed after the edit')), 10000);
      const subscription = explorer.onDidChangeTreeData(node => {
        if (node?.file?.toLowerCase() !== shapes.toLowerCase()) return;
        clearTimeout(timer);
        subscription.dispose();
        resolve(node);
      });
    });
    const edit = new vscode.WorkspaceEdit();
    edit.insert(editor.document.uri, editor.document.positionAt(editor.document.getText().indexOf('    }\n}')), '        public double Diameter() => 2 * Radius;\n');
    assert.ok(await vscode.workspace.applyEdit(edit));
    const [updated] = await children(await listed);
    assert.deepEqual((await children(updated)).map(labelText), ['Radius', 'Area', 'Diameter']);
    // The setting turns the symbols off: code files no longer expand.
    await vscode.workspace.getConfiguration('ms').update('showCodeSymbols', false, vscode.ConfigurationTarget.Global);
    assert.equal((await child(await project('Lib'), 'Shapes.cs')).collapsibleState, vscode.TreeItemCollapsibleState.None);
  } finally {
    await vscode.workspace.getConfiguration('ms').update('showCodeSymbols', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    vscode.extensions.getExtension = getExtension;
    providers.forEach(provider => provider.dispose());
    fs.rmSync(shapes, { force: true });
  }
  console.log('MS UI: types and members of code files (symbols, navigation, Find All References, Base Types, rename, edits, setting) verified.');

  // ===== Scope to This: Back, Forward, Home =====
  // Back and Forward return to the scopes left with Scope to This and Back to Full View (Home), like Visual Studio; a new
  // scope drops the Forward history.
  const scopeRoots = async () => (await explorer.getChildren()).map(labelText);
  const libNode = await project('Lib');
  const propertiesNode = await child(libNode, 'Properties');
  await run('scopeToThis', libNode);
  assert.deepEqual(await scopeRoots(), ['Lib']);
  await run('scopeToThis', propertiesNode);
  assert.deepEqual(await scopeRoots(), ['Properties']);
  await run('clearScope');
  assert.ok((await scopeRoots()).includes('Demo.sln'));
  await run('scopeBack');
  assert.deepEqual(await scopeRoots(), ['Properties']);
  await run('scopeBack');
  assert.deepEqual(await scopeRoots(), ['Lib']);
  await run('scopeForward');
  assert.deepEqual(await scopeRoots(), ['Properties']);
  await run('scopeBack');
  await run('scopeToThis', propertiesNode);
  await run('scopeForward');
  assert.deepEqual(await scopeRoots(), ['Properties'], 'Forward after a new scope');
  await run('scopeBack');
  await run('scopeBack');
  assert.ok((await scopeRoots()).includes('Demo.sln'));
  console.log('MS UI: Scope to This with Back, Forward and Back to Full View verified.');

  // ===== File System view =====
  // Switch Views shows the folders and files on disk (build output and .vs included, not .git), folders first; the project
  // files of the solution keep the project commands (Set as Startup Project) without expanding; Scope to This works on
  // folders; locate finds the files on disk, or their item of the solution view; a filter keeps the folders containing
  // matching files; files created in the build output redraw the tree; Switch to Solution View comes back.
  const created = [file('.vs', 'ms-fs-view.txt'), file('Lib', 'bin', 'ms-fs-view.txt')];
  const gitFolder = file('.git');
  const hadGit = fs.existsSync(gitFolder);
  for (const entry of created) {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, '');
  }
  if (!hadGit) fs.mkdirSync(gitFolder);
  const settingsBefore = explorer.settings(solution);
  try {
    await run('fileSystemView');
    assert.equal(explorer.fileSystemView, true);
    const fsRoot = await top('Demo.sln');
    assert.ok(fsRoot.id.startsWith('fs:'), fsRoot.id);
    const rootEntries = await children(fsRoot);
    const rootNames = rootEntries.map(labelText);
    for (const name of ['.vs', 'App', 'Lib', 'Demo.sln', 'README.md', 'External.cs']) assert.ok(rootNames.includes(name), `${name} not in ${rootNames.join(', ')}`);
    assert.ok(!rootNames.includes('.git'), rootNames.join(', '));
    const rootKinds = rootEntries.map(kind);
    assert.ok(rootKinds.lastIndexOf('fsFolder') < rootKinds.indexOf('fsFile'), rootNames.join(', '));
    const libFolder = await child(fsRoot, 'Lib');
    assert.equal(kind(libFolder), 'fsFolder');
    const libProject = await child(libFolder, 'Lib.csproj');
    assert.deepEqual([kind(libProject), libProject.contextValue.split(' ').includes('fs'), libProject.collapsibleState],
      ['project', true, vscode.TreeItemCollapsibleState.None]);
    assert.deepEqual(await children(libProject), []);
    assert.ok((await children(await child(libFolder, 'bin'))).some(n => labelText(n) === 'ms-fs-view.txt'));
    assert.ok((await children(await child(fsRoot, '.vs'))).some(n => labelText(n) === 'ms-fs-view.txt'));
    await explorer.configure(solution, { ...settingsBefore, startup: [] });
    await run('setStartup', libProject);
    assert.ok(explorer.settings(solution).startup.some(entry => entry.project.toLowerCase() === file('Lib', 'Lib.csproj').toLowerCase()));
    assert.match((await child(await child(await top('Demo.sln'), 'Lib'), 'Lib.csproj')).description, /Startup/);
    await run('scopeToThis', await child(await top('Demo.sln'), 'Lib'));
    assert.deepEqual((await explorer.getChildren()).map(labelText), ['Lib']);
    await run('clearScope');
    assert.equal(kind(await explorer.locate(file('Lib', 'bin', 'ms-fs-view.txt'))), 'fsFile');
    assert.equal(kind(await explorer.locate(file('Lib', 'Class1.cs'))), 'fsFile');
    assert.equal(kind(await explorer.locate(file('Lib', 'Class1.cs'), false)), 'file');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.window.showTextDocument(vscode.Uri.file(created[1]));
    await run('filterOpenFiles');
    try {
      const filtered = await top('Demo.sln');
      assert.deepEqual((await children(filtered)).map(labelText), ['Lib']);
      assert.deepEqual((await children(await child(filtered, 'Lib'))).map(labelText), ['bin']);
    } finally {
      await run('clearFilter');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    const redrawn = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the File System view was not redrawn')), 10000);
      const subscription = explorer.onDidChangeTreeData(() => {
        clearTimeout(timer);
        subscription.dispose();
        resolve();
      });
    });
    created.push(file('Lib', 'obj', 'ms-fs-view.txt'));
    fs.mkdirSync(path.dirname(created[2]), { recursive: true });
    fs.writeFileSync(created[2], '');
    await redrawn;
    await run('solutionView');
    assert.equal(explorer.fileSystemView, false);
    const logical = await top('Demo.sln');
    assert.ok(!logical.id.startsWith('fs:'), logical.id);
    assert.ok((await children(logical)).some(n => kind(n) === 'project'));
  } finally {
    if (explorer.fileSystemView) await run('solutionView');
    await explorer.configure(solution, settingsBefore);
    for (const entry of created) fs.rmSync(entry, { force: true });
    if (!hadGit) fs.rmSync(gitFolder, { recursive: true, force: true });
  }
  console.log('MS UI: File System view (disk layout, project commands, Scope to This, locate, filters, redraw, Switch Views) verified.');
};

function findTool() {
  return require('../out/core/Packages').findVcpkg();
}
