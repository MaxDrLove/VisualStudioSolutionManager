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
  await vscode.commands.executeCommand(`drlove.${command}`, ...args.filter(arg => typeof arg !== 'number'));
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

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.drlove-solution-manager');
  const explorer = await extension.activate();
  // This suite scripts the quick pick versions of the dialogs; the graphical windows have their own suite (windows).
  await vscode.workspace.getConfiguration('drlove').update('dialogStyle', 'quickPick', vscode.ConfigurationTarget.Global);
  const root = vscode.Uri.file(process.env.DRLOVE_TEST_ROOT).fsPath;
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

  // ===== Keyboard dispatch through the tree selection =====
  // Commands invoked without a node (Alt+Enter, F2) act on the selected tree item.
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
    await run('rename', queue.push({ kind: 'input', title: /^Rename File$/, answer: options => {
      assert.equal(options.value, 'Class1.cs');
      return undefined;
    } }));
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
  const searching = vscode.commands.executeCommand('drlove.search');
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
  const contentSearch = vscode.commands.executeCommand('drlove.search');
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
  const nextSearch = vscode.commands.executeCommand('drlove.search');
  await until(() => fake, 'search not shown');
  assert.equal(fake.title, 'Search Solution Explorer: File Contents');
  trigger.fire(fake.buttons[0]);
  assert.equal(fake.title, 'Search Solution Explorer');
  fake.hide();
  await nextSearch;
  settle('search within file contents');
  console.log('MS UI: Alt+Enter and F2 shortcuts on the selection, solution search and file contents search verified.');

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
  await run('openSolution', open(/^Open Solution$/, [file('Demo.sln')]));
  console.log('MS UI: .slnf filter, .slnx migration, new solution and open verified.');
};

function findTool() {
  return require('../out/core/Packages').findVcpkg();
}
