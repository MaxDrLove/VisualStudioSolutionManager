const test = require('node:test');
const assert = require('node:assert/strict');
const pkg = require('../package.json');

// Checks the package.json contributions without VS Code: every when clause parses and references declared
// commands, the context menus shown for each kind of tree node (contextValue), and the keyboard shortcuts.

// Minimal evaluator for the when-clause subset used in package.json.
function evaluate(when, context) {
  const tokens = [];
  const source = when.trim();
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i);
    let m;
    if ((m = /^\s+/.exec(rest))) { i += m[0].length; continue; }
    if ((m = /^(&&|\|\||==|!=|=~|!|\(|\))/.exec(rest))) tokens.push({ op: m[0] });
    else if ((m = /^\/((?:\\.|[^/\\])+)\/([a-z]*)/.exec(rest)) && tokens.at(-1)?.op === '=~') tokens.push({ regex: new RegExp(m[1], m[2]) });
    else if ((m = /^'[^']*'/.exec(rest))) tokens.push({ value: m[0].slice(1, -1) });
    else if ((m = /^[\w.-]+/.exec(rest))) tokens.push({ value: m[0] });
    else throw new Error(`Unexpected token in "${when}": ${rest}`);
    i += m[0].length;
  }
  let position = 0;
  const peek = () => tokens[position];
  const value = key => key === 'true' ? true : key === 'false' ? false : context[key];
  const primary = () => {
    const token = tokens[position++];
    if (token?.op === '!') return !primary();
    if (token?.op === '(') { const result = or(); position++; return result; }
    if (!token || token.value === undefined) throw new Error(`Invalid expression: ${when}`);
    const next = peek();
    if (next?.op === '==' || next?.op === '!=') {
      position++;
      const right = tokens[position++].value;
      const equal = String(value(token.value)) === right;
      return next.op === '==' ? equal : !equal;
    }
    if (next?.op === '=~') {
      position++;
      return tokens[position++].regex.test(String(value(token.value) ?? ''));
    }
    return !!value(token.value);
  };
  const and = () => { let result = primary(); while (peek()?.op === '&&') { position++; result = primary() && result; } return result; };
  const or = () => { let result = and(); while (peek()?.op === '||') { position++; result = and() || result; } return result; };
  const result = or();
  if (position !== tokens.length) throw new Error(`Unconsumed expression: ${when}`);
  return result;
}

const menus = pkg.contributes.menus;
// Commands (without the ms. prefix) shown in the explorer context menu, submenus included, for a node
// whose contextValue is viewItem.
function visible(viewItem, extra = {}) {
  const context = { view: 'msSolutionExplorer', viewItem, ...extra };
  const shown = new Set();
  const walk = menu => {
    for (const entry of menus[menu] ?? []) {
      if (entry.when && !evaluate(entry.when, context)) continue;
      if (entry.submenu) walk(entry.submenu);
      else shown.add(entry.command.replace(/^ms\./, ''));
    }
  };
  walk('view/item/context');
  return shown;
}

// Asserts that every command in present is shown and every command in absent is hidden for viewItem.
function expect(viewItem, present, absent, extra) {
  const shown = visible(viewItem, extra);
  for (const command of present) assert.ok(shown.has(command), `"${command}" should be shown for "${viewItem}"; visible: ${[...shown].join(', ')}`);
  for (const command of absent) assert.ok(!shown.has(command), `"${command}" should not be shown for "${viewItem}"`);
  return shown;
}

// Operator precedence, negation and regex matches (=~) behave like VS Code when clauses.
test('the mini evaluator follows the when-clause semantics', () => {
  assert.equal(evaluate('a && b || c', { a: true, b: false, c: true }), true);
  assert.equal(evaluate('a && !b', { a: true, b: true }), false);
  assert.equal(evaluate("view == x && viewItem =~ /^(file)\\b/", { view: 'x', viewItem: 'file cs' }), true);
  assert.equal(evaluate('viewItem =~ /^(?!.*\\b(readonly|missing)\\b)/', { viewItem: 'project cs readonly' }), false);
});

// Every menu entry and keybinding refers to a declared command or submenu, and every when clause parses.
test('all when clauses are valid and reference declared commands', () => {
  const declared = new Set(pkg.contributes.commands.map(c => c.command));
  declared.add('msSolutionExplorer.focus');
  const submenus = new Set(pkg.contributes.submenus.map(s => s.id));
  for (const [menu, entries] of Object.entries(menus)) {
    for (const entry of entries) {
      if (entry.submenu) assert.ok(submenus.has(entry.submenu), `unknown submenu ${entry.submenu}`);
      else assert.ok(declared.has(entry.command), `${menu}: undeclared command ${entry.command}`);
      if (entry.when) evaluate(entry.when, {});
    }
  }
  for (const binding of pkg.contributes.keybindings) {
    assert.ok(declared.has(binding.command), `keybinding to an undeclared command ${binding.command}`);
    evaluate(binding.when ?? 'true', {});
  }
});

// .sln and .slnx solutions (migration and paste depend on the format and the clipboard), solution folders
// and solution items.
test('solution and solution folder context menus', () => {
  const sln = expect('solution sln',
    ['build', 'rebuild', 'clean', 'restore', 'batchBuild', 'configurationManager', 'setStartupProjects', 'startupProfiles', 'newProject', 'addProject',
      'newSolutionFolder', 'addSolutionItem', 'manageSolutionNuGet', 'analyze', 'saveSolutionFilter', 'migrateSolution', 'openDefinition', 'copyPath',
      'dependencyGraph'],
    ['newItem', 'renameProject', 'removeProject', 'cut', 'copy', 'deleteItem', 'paste']);
  assert.ok(sln.size > 20);
  expect('solution slnx', ['build', 'newProject'], ['migrateSolution']);
  expect('solution sln', ['paste'], [], { 'ms.canPaste': true });
  // Save Solution As, Reload and Close on solutions; a filter (.slnf) is not saved as a solution.
  expect('solution slnx', ['saveSolutionAs', 'reloadSolution', 'closeSolution', 'openDeveloperCommandPrompt', 'openDeveloperPowerShell'], [], { isWindows: true });
  expect('solution slnf', ['reloadSolution', 'closeSolution'], ['saveSolutionAs']);
  expect('solution sln', [], ['openDeveloperCommandPrompt', 'openDeveloperPowerShell'], { isWindows: false });
  expect('solutionFolder', ['build', 'rebuild', 'clean', 'newProject', 'addProject', 'newSolutionFolder', 'renameSolutionFolder', 'removeSolutionFolder', 'cut',
    'scopeToThis'], ['restore', 'test', 'runTarget', 'deleteItem', 'copy', 'renameFile', 'startupProfiles', 'dependencyGraph']);
  expect('solutionFile', ['removeSolutionItem', 'openToSide', 'copyPath', 'revealInOS'], ['deleteItem', 'renameFile', 'removeFile']);
  expect('solutionFile missing', ['removeSolutionItem'], ['openToSide']);
});

// Project commands depend on the language (C#/VB vs C++ vs other), read-only, startup and unloaded states.
test('project context menus by language and state', () => {
  expect('project cs editable',
    ['build', 'buildProjectOnly', 'rebuildProjectOnly', 'cleanProjectOnly', 'restore', 'pack', 'publish', 'publishProfiles', 'test', 'runTarget', 'setStartup', 'debugProject', 'runProject',
      'hotReloadProject', 'selectLaunchProfile', 'openLaunchSettings', 'launchProfiles', 'manageNuGet', 'projectDependencies', 'mapProject', 'selectFramework', 'moveProject',
      'renameProject', 'removeProject', 'unloadProject', 'projectProperties', 'newItem', 'addFile', 'addLink', 'newFolder', 'addReference',
      'addAssemblyReference', 'addFrameworkReference', 'addComReference', 'cut', 'openDefinition', 'openInTerminal', 'syncNamespaces', 'removeUnusedReferences'],
    ['manageVcpkg', 'reloadProject', 'deleteItem', 'renameFile', 'newProject', 'migrateSolution']);
  expect('project cpp editable startup',
    ['build', 'runTarget', 'manageVcpkg', 'setStartup', 'projectProperties', 'newItem', 'addReference', 'newFolder'],
    ['restore', 'pack', 'publish', 'publishProfiles', 'test', 'manageNuGet', 'selectLaunchProfile', 'launchProfiles', 'selectFramework', 'addAssemblyReference', 'addFrameworkReference', 'addComReference',
      'hotReloadProject', 'syncNamespaces', 'compileFile', 'removeUnusedReferences']);
  expect('project vb editable', ['manageNuGet', 'addFrameworkReference', 'removeUnusedReferences'], ['manageVcpkg', 'syncNamespaces']);
  expect('project other readonly', ['build', 'removeProject', 'unloadProject'],
    ['renameProject', 'projectProperties', 'newItem', 'addFile', 'manageNuGet', 'cut', 'syncNamespaces', 'removeUnusedReferences']);
  expect('unloaded cs editable unloadedLocal', ['reloadProject', 'removeProject', 'moveProject', 'openDefinition', 'projectDependencies'],
    ['build', 'unloadProject', 'newItem', 'projectProperties', 'setStartup', 'syncNamespaces']);
  expect('unloaded cs editable outsideFilter', ['reloadProject'], ['unloadProject']);
  expect('unloaded cs editable missing', ['removeProject', 'copyPath'], ['reloadProject', 'openDefinition', 'build']);
});

// Physical folders, C++ filters, virtual folders, local/linked/missing files and files outside the project.
test('folder and file context menus', () => {
  expect('folder physical cs', ['newItem', 'addFile', 'newFolder', 'renameFolder', 'removeFile', 'deleteItem', 'cut', 'copy', 'openInTerminal', 'syncNamespaces'],
    ['removeFilter', 'renameProject', 'build']);
  expect('folder physical cs virtual', ['newItem', 'removeFile'], ['deleteItem', 'cut', 'copy']);
  expect('folder filter cpp', ['newItem', 'newFolder', 'renameFolder', 'removeFilter', 'removeFile', 'cut', 'copy'], ['deleteItem', 'syncNamespaces']);
  expect('folder physical vb', ['newItem'], ['syncNamespaces']);
  expect('folder physical other readonly', ['scopeToThis', 'revealInOS'], ['newItem', 'renameFolder', 'deleteItem', 'removeFile', 'cut', 'syncNamespaces']);
  expect('file cs Compile local present', ['openToSide', 'renameFile', 'removeFile', 'deleteItem', 'fileProperties', 'cut', 'copy', 'copyPath', 'copyRelativePath'],
    ['includeInProject', 'newItem', 'removeFilter', 'syncNamespaces']);
  expect('file cs Compile link present', ['removeFile', 'renameFile', 'fileProperties'], ['deleteItem', 'cut', 'copy']);
  expect('file cs None local missing', ['removeFile'], ['openToSide', 'deleteItem', 'renameFile', 'fileProperties', 'cut', 'copy']);
  expect('file cpp ClCompile local present', ['compileFile', 'fileProperties', 'deleteItem', 'cut', 'copy'], []);
  expect('file cpp ClInclude local present', ['fileProperties'], ['compileFile']);
  expect('file cpp ClCompile local missing', [], ['compileFile']);
  expect('file cs Compile local present', [], ['compileFile']);
  // Run Custom Tool: items whose Custom Tool (Generator metadata) is set, when the file exists.
  expect('file cs None local present customTool', ['runCustomTool', 'openToSide'], []);
  expect('file vb EmbeddedResource local present customTool', ['runCustomTool'], []);
  expect('file cs None local missing customTool', [], ['runCustomTool']);
  expect('file cs Compile local present', [], ['runCustomTool']);
  // Web.config transforms: Add Config Transform on Web.config, Preview Transform on the transform files.
  expect('file cs Content local present webConfig', ['addConfigTransforms'], ['previewTransform']);
  expect('file other None local present webConfig readonly', [], ['addConfigTransforms']);
  expect('file cs None local present configTransform', ['previewTransform'], ['addConfigTransforms']);
  expect('file cs None local missing configTransform', [], ['previewTransform']);
  expect('file other None local present readonly', ['openToSide', 'copyPath'], ['removeFile', 'deleteItem', 'renameFile', 'cut', 'copy']);
  expect('extraFile cs', ['includeInProject', 'deleteItem', 'copy', 'openToSide'], ['removeFile', 'renameFile', 'cut']);
  // Types and members of code files: References view commands and rename only.
  expect('symbol type', ['findAllReferences', 'showBaseTypes', 'showDerivedTypes', 'renameSymbol'],
    ['viewCallHierarchy', 'openToSide', 'copyPath', 'cut', 'copy', 'deleteItem', 'renameFile', 'fileProperties', 'openWith', 'revealInOS']);
  expect('symbol member', ['findAllReferences', 'viewCallHierarchy', 'renameSymbol'], ['showBaseTypes', 'showDerivedTypes']);
  // Open With on the files that exist; the developer shells (Windows) on the items that have a folder.
  expect('file cs Compile local present', ['openWith'], ['openDeveloperCommandPrompt']);
  expect('solutionFile', ['openWith'], []);
  expect('file cs None local missing', [], ['openWith']);
  expect('folder physical cs', ['openDeveloperCommandPrompt', 'openDeveloperPowerShell'], ['openWith'], { isWindows: true });
  expect('unloaded cs editable unloadedLocal', ['openInTerminal', 'openDeveloperPowerShell'], [], { isWindows: true });
});

// The Dependencies/References node, its groups, and individual references and packages (explicit, implicit,
// transitive, broken).
test('dependency and reference context menus', () => {
  expect('dependencies cs', ['addReference', 'addAssemblyReference', 'addFrameworkReference', 'addComReference', 'manageNuGet'], ['manageVcpkg', 'removeReference']);
  // Target framework nodes of multi-targeted projects (Dependencies > net8.0) have the Dependencies menus.
  expect('dependencies cs targetFramework', ['addReference', 'addAssemblyReference', 'addFrameworkReference', 'addComReference', 'manageNuGet',
    'removeUnusedReferences'], ['manageVcpkg', 'removeReference', 'migratePackagesConfig']);
  expect('dependencies cpp', ['addReference', 'manageVcpkg'], ['addAssemblyReference', 'addFrameworkReference', 'addComReference', 'manageNuGet']);
  expect('group ProjectReference cs', ['addReference', 'manageNuGet'], ['addAssemblyReference', 'addComReference']);
  expect('group PackageReference cs', ['manageNuGet'], ['addReference']);
  expect('group COMReference cs', ['addComReference'], ['addReference', 'addAssemblyReference']);
  expect('group Vcpkg cpp', ['manageVcpkg'], ['manageNuGet']);
  expect('package PackageReference cs explicit present', ['removeReference', 'manageNuGet'], ['openDefinition', 'copyPath']);
  expect('reference ProjectReference cs explicit present hasFile', ['removeReference', 'openDefinition', 'copyPath', 'revealInOS'], []);
  expect('reference ProjectReference cs explicit broken hasFile', ['removeReference', 'openDefinition'], []);
  expect('reference FrameworkReference cs implicit present', [], ['removeReference', 'openDefinition']);
  expect('reference SharedProject cs explicit present hasFile', ['openDefinition', 'removeReference'], []);
  expect('reference Vcpkg cpp', ['removeReference'], ['openDefinition']);
  expect('reference Solution cpp hasFile', ['removeReference', 'openDefinition'], []);
  expect('package transitive cs', ['manageNuGet'], ['removeReference']);
  expect('issues', ['analyze'], ['build']);
  // packages.config projects: "Migrate packages.config to PackageReference..." on References and on the file (.NET only).
  expect('dependencies cs packagesConfig', ['migratePackagesConfig', 'manageNuGet'], []);
  expect('file vb None local present packagesConfig', ['migratePackagesConfig', 'openToSide'], []);
  expect('dependencies cs', [], ['migratePackagesConfig']);
  expect('file cs None local present', [], ['migratePackagesConfig']);
  expect('dependencies cpp packagesConfig', [], ['migratePackagesConfig']);
  expect('project cs editable', [], ['migratePackagesConfig', 'convertToSdkStyle']);
  // Legacy C# projects: "Convert to SDK-Style Project..." when the project file can be modified.
  expect('project cs editable classic', ['convertToSdkStyle', 'manageNuGet'], []);
  expect('project cs readonly classic', [], ['convertToSdkStyle']);
  expect('file cs Compile local present classic', [], ['convertToSdkStyle']);
});

// Visual Studio shortcuts are active only in the focused explorer tree (not while typing) and follow the
// solution, paste, debugging and build states and the ms.visualStudioKeybindings setting.
test('keyboard shortcuts', () => {
  const bindings = key => pkg.contributes.keybindings.filter(b => b.key === key);
  const active = (key, context) => bindings(key).filter(b => evaluate(b.when ?? 'true', context)).map(b => b.command);
  const tree = { focusedView: 'msSolutionExplorer', listHasSelectionOrFocus: true, 'ms.solutionLoaded': true,
    'ms.startupDefined': true, 'config.ms.visualStudioKeybindings': true };
  assert.deepEqual(active('f2', tree), ['ms.rename']);
  assert.deepEqual(active('delete', tree), ['ms.delete']);
  assert.deepEqual(active('alt+enter', tree), ['ms.properties']);
  assert.deepEqual(active('ctrl+v', tree), []);
  assert.deepEqual(active('ctrl+v', { ...tree, 'ms.canPaste': true }), ['ms.paste']);
  assert.deepEqual(active('f2', { ...tree, inputFocus: true }), []);
  assert.deepEqual(active('f2', { ...tree, focusedView: 'workbench.explorer.fileView' }), []);
  assert.deepEqual(active('f5', tree), ['ms.debugStartup']);
  assert.deepEqual(active('f5', { ...tree, inDebugMode: true }), []);
  assert.deepEqual(active('f5', { ...tree, 'config.ms.visualStudioKeybindings': false }), []);
  assert.deepEqual(active('ctrl+shift+b', tree), ['ms.buildSolution']);
  assert.deepEqual(active('ctrl+shift+b', { ...tree, 'ms.building': true }), []);
  assert.deepEqual(active('ctrl+pausebreak', { 'ms.building': true }), ['ms.cancelBuild']);
  // Compile (Ctrl+F7): the active C/C++ document from the editor ("activeEditor" skips the tree selection), the selected
  // file from the tree.
  const editor = { editorTextFocus: true, editorLangId: 'cpp', 'ms.solutionLoaded': true, 'config.ms.visualStudioKeybindings': true };
  const compile = context => bindings('ctrl+f7').filter(b => evaluate(b.when ?? 'true', context)).map(b => `${b.command}:${b.args}`);
  assert.deepEqual(compile(editor), ['ms.compileFile:activeEditor']);
  assert.deepEqual(compile({ ...editor, editorLangId: 'c' }), ['ms.compileFile:activeEditor']);
  assert.deepEqual(compile({ ...editor, editorLangId: 'csharp' }), []);
  assert.deepEqual(compile({ ...editor, 'ms.building': true }), []);
  assert.deepEqual(compile({ ...editor, 'config.ms.visualStudioKeybindings': false }), []);
  assert.deepEqual(compile(tree), ['ms.compileFile:undefined']);
  // Open Folder mode: Ctrl+Shift+B builds the folder project when no solution is loaded.
  const folderMode = { 'config.ms.visualStudioKeybindings': true, 'ms.folderProjects': true };
  assert.deepEqual(active('ctrl+shift+b', folderMode), ['ms.folderBuild']);
  assert.deepEqual(active('ctrl+shift+b', { ...tree, 'ms.folderProjects': true }), ['ms.buildSolution'], 'a loaded solution wins');
  assert.deepEqual(active('ctrl+shift+b', { ...folderMode, 'ms.building': true }), []);
  // Secondary Solution Explorer views route the editing keys to their own selection.
  const view = { ...tree, focusedView: 'msSolutionExplorer2' };
  const routed = (key, context) => bindings(key).filter(b => evaluate(b.when ?? 'true', context)).map(b => `${b.command}:${b.args?.view}:${b.args?.command}`);
  assert.deepEqual(routed('f2', view), ['ms.inView:2:rename']);
  assert.deepEqual(routed('delete', view), ['ms.inView:2:delete']);
  assert.deepEqual(routed('ctrl+v', view), []);
  assert.deepEqual(routed('ctrl+v', { ...view, 'ms.canPaste': true }), ['ms.inView:2:paste']);
  assert.deepEqual(routed('f2', { ...view, inputFocus: true }), []);
});

// Folder Projects view (CMake, Meson, Ninja, Make): build commands on every project, configuration commands on CMake
// and Meson projects, Delete Cache once CMake is configured, Start and Debug on executable targets; Solution Explorer
// and Folder Projects commands never appear in each other's view.
test('Folder Projects context menus', () => {
  const folder = { view: 'msFolderProjects' };
  expect('folderProject cmake configurable presets configured', ['folderBuild', 'folderRebuild', 'folderClean', 'folderTest', 'folderConfigure',
    'folderSelectConfiguration', 'folderDeleteCache', 'folderEditPresets', 'folderOpenBuildFile'], ['build', 'rename', 'folderRun', 'folderBuildTarget'], folder);
  expect('folderProject cmake configurable', ['folderConfigure', 'folderSelectConfiguration', 'folderEditPresets'], ['folderDeleteCache'], folder);
  expect('folderProject meson configurable', ['folderConfigure', 'folderSelectConfiguration'], ['folderDeleteCache', 'folderEditPresets'], folder);
  expect('folderProject make', ['folderBuild', 'folderRebuild', 'folderClean', 'folderOpenBuildFile'], ['folderConfigure', 'folderSelectConfiguration', 'folderDeleteCache', 'folderEditPresets'], folder);
  expect('folderTarget executable runnable', ['folderBuildTarget', 'folderDebug', 'folderRun', 'folderOpenBuildFile'], ['folderBuild', 'folderClean'], folder);
  expect('folderTarget static-library', ['folderBuildTarget', 'folderOpenBuildFile'], ['folderDebug', 'folderRun'], folder);
  expect('folderFile', [], ['folderBuild', 'folderBuildTarget', 'openToSide', 'folderOpenBuildFile'], folder);
  expect('folderInfo', [], ['folderBuild', 'folderBuildTarget'], folder);
  expect('project cs', ['build'], ['folderBuild', 'folderBuildTarget', 'folderRun']);
});

// Solution filters, solution items, shared projects, web sites, unavailable projects and the secondary Solution
// Explorer views (msSolutionExplorer1..3 share the context menus of the main tree).
test('solution area context menus and views', () => {
  expect('solution slnf', ['updateSolutionFilter', 'editSolutionFilter', 'hideUnloadedProjects', 'newSolutionItem', 'addExistingWebSite',
    'newSolutionExplorerView', 'scopeToThis'], ['showUnloadedProjects', 'scopeViewToThis']);
  expect('solution slnx', ['editSolutionFilter', 'showUnloadedProjects'], ['updateSolutionFilter', 'hideUnloadedProjects'], { 'ms.hideUnloaded': true });
  expect('solutionFolder', ['newSolutionItem', 'moveToSolutionFolder', 'newSolutionExplorerView'], ['renameSolutionItem']);
  expect('solutionFile', ['renameSolutionItem', 'moveToSolutionFolder', 'cut'], []);
  expect('solutionFile missing', ['moveToSolutionFolder'], ['renameSolutionItem']);
  expect('project cs editable inFilter', ['loadDirectDependencies', 'loadDependencyTree', 'addSharedReference', 'newSolutionExplorerView'], []);
  expect('project cs editable', ['addSharedReference'], ['loadDirectDependencies', 'loadDependencyTree']);
  expect('project fs editable', [], ['addSharedReference']);
  expect('unloaded cs editable outsideFilter inFilter', ['loadDirectDependencies', 'reloadProject'], ['locateProject', 'retryProjectLoad']);
  expect('dependencies cs', ['addSharedReference'], []);
  expect('group SharedProject cs', ['addSharedReference'], []);
  expect('unloaded cs editable missing unavailable', ['locateProject', 'retryProjectLoad', 'removeProject', 'moveProject'], ['reloadProject', 'loadDirectDependencies']);
  expect('unloaded cs editable unavailable loadFailed', ['locateProject', 'retryProjectLoad', 'openDefinition'], ['reloadProject']);
  expect('project other readonly website', ['newWebSiteItem', 'addWebSiteFile', 'newWebSiteFolder'], ['newItem', 'addFile', 'renameProject', 'addSharedReference']);
  expect('folder physical other readonly website', ['newWebSiteItem', 'newWebSiteFolder', 'renameWebSiteItem', 'deleteWebSiteItem'], ['newItem', 'renameFolder', 'deleteItem']);
  expect('file other None local present readonly website', ['renameWebSiteItem', 'deleteWebSiteItem', 'openToSide'], ['renameFile', 'deleteItem']);
  // A secondary view shows the same context menus, with its own "Scope to This".
  const secondary = { view: 'msSolutionExplorer1' };
  expect('project cs editable', ['build', 'newItem', 'addReference', 'renameProject', 'scopeViewToThis', 'newSolutionExplorerView'], ['scopeToThis'], secondary);
  expect('file cs Compile local present', ['renameFile', 'deleteItem', 'cut', 'copy'], [], secondary);
  assert.equal(visible('project cs editable', { view: 'workbench.explorer.fileView' }).size, 0);
  // The secondary views and their title bar buttons are contributed and shown only while used.
  const views = pkg.contributes.views.ms.map(v => v.id);
  for (const n of [1, 2, 3]) {
    assert.ok(views.includes(`msSolutionExplorer${n}`));
    assert.equal(pkg.contributes.views.ms.find(v => v.id === `msSolutionExplorer${n}`).when, `ms.view${n}`);
    const titles = menus['view/title'].filter(e => evaluate(e.when, { view: `msSolutionExplorer${n}` })).map(e => e.command);
    assert.deepEqual(titles.sort(), [`ms.closeView${n}`, 'ms.refresh', `ms.showAllFilesView${n}`].sort());
  }
  const main = menus['view/title'].filter(e => evaluate(e.when, { view: 'msSolutionExplorer', 'ms.solutionLoaded': true })).map(e => e.command);
  assert.ok(main.includes('ms.search') && main.includes('ms.hideUnloadedProjects') && !main.includes('ms.closeView1'));
});

// File System view: folders and files on disk get the navigation, path, terminal, Open With and Git entries, never the
// commands of project items; project files keep the project commands without Scope to This, Cut or Paste. The Switch
// Views buttons alternate, and Show All Files is hidden in the File System view.
test('File System view context menus and buttons', () => {
  const context = { 'ms.git': true, isWindows: true, 'ms.canPaste': true };
  expect('fsFile', ['openToSide', 'openWith', 'revealInOS', 'copyPath', 'copyRelativePath', 'openInVisualStudio', 'gitStage', 'gitBlame'],
    ['includeInProject', 'renameFile', 'deleteItem', 'removeFile', 'cut', 'copy', 'paste', 'showProperties', 'scopeToThis', 'newItem', 'openInTerminal'], context);
  expect('fsFolder', ['scopeToThis', 'openInTerminal', 'openDeveloperPowerShell', 'revealInOS', 'copyPath', 'copyRelativePath', 'gitHistory', 'gitStage'],
    ['newItem', 'addFile', 'renameFolder', 'deleteItem', 'removeFile', 'paste', 'cut', 'copy', 'gitBlame', 'showProperties', 'openWith'], context);
  expect('project cs editable fs', ['build', 'rebuild', 'clean', 'setStartup', 'debugProject', 'renameProject', 'manageNuGet', 'newItem', 'revealInOS'],
    ['scopeToThis', 'cut', 'paste'], context);
  expect('project cs editable', ['scopeToThis', 'cut', 'paste'], [], context);
  const titles = extra => menus['view/title'].filter(e => evaluate(e.when, { view: 'msSolutionExplorer', 'ms.solutionLoaded': true, ...extra })).map(e => e.command);
  assert.ok(titles({}).includes('ms.fileSystemView') && titles({}).includes('ms.showAllFiles') && !titles({}).includes('ms.solutionView'));
  assert.ok(titles({ 'ms.fileSystemView': true }).includes('ms.solutionView'));
  assert.deepEqual(titles({ 'ms.fileSystemView': true }).filter(c => ['ms.fileSystemView', 'ms.showAllFiles', 'ms.hideAllFiles'].includes(c)), []);
});

// IDE integration: Open in Visual Studio (Windows only), the Git submenu (while Git has an open repository), the Filter
// button with its check marks and the Clear Filter button, and the Visual Studio shortcuts of the filters, Attach and
// Diagnostic Tools (not on Linux, where Ctrl+Alt+F2 switches virtual consoles).
test('integration area menus, filters and shortcuts', () => {
  const ide = { isWindows: true, 'ms.git': true };
  const git = ['gitCommit', 'gitUndo', 'gitStage', 'gitUnstage', 'gitHistory'];
  expect('solution sln', ['openInVisualStudio', ...git, 'gitCompare', 'gitBlame'], [], ide);
  expect('project cs editable', ['openInVisualStudio', ...git, 'gitCompare', 'gitBlame'], [], ide);
  expect('file cs Compile local present', ['openInVisualStudio', ...git, 'gitCompare', 'gitBlame'], [], ide);
  expect('file cs None local missing', git, ['openInVisualStudio', 'gitCompare', 'gitBlame'], ide);
  expect('folder physical cs', git, ['openInVisualStudio', 'gitCompare', 'gitBlame'], ide);
  expect('dependencies cs', [], ['openInVisualStudio', 'gitCommit'], ide);
  expect('project cs editable', [], ['openInVisualStudio', ...git]);
  const title = context => menus['view/title'].filter(e => evaluate(e.when, { view: 'msSolutionExplorer', 'ms.solutionLoaded': true, ...context }))
    .map(e => e.command ?? e.submenu);
  assert.ok(title({}).includes('ms.filter') && !title({}).includes('ms.clearFilter'));
  assert.ok(title({ 'ms.treeFilter': 'pending' }).includes('ms.clearFilter'));
  assert.ok(title({ isWindows: true }).includes('ms.openSolutionInVisualStudio') && !title({}).includes('ms.openSolutionInVisualStudio'));
  const filters = context => menus['ms.filter'].filter(e => !e.when || evaluate(e.when, context)).map(e => e.command);
  assert.deepEqual(filters({}), ['ms.filterOpenFiles', 'ms.filterErrors']);
  assert.deepEqual(filters({ 'ms.git': true }), ['ms.filterPendingChanges', 'ms.filterOpenFiles', 'ms.filterErrors']);
  const command = id => pkg.contributes.commands.find(c => c.command === id);
  assert.equal(command('ms.filterPendingChanges').toggled, 'ms.treeFilter == pending');
  assert.equal(command('ms.filterOpenFiles').toggled, 'ms.treeFilter == open');
  assert.equal(pkg.contributes.submenus.find(s => s.id === 'ms.filter').icon, '$(filter)');
  const palette = id => pkg.contributes.menus.commandPalette.find(e => e.command === id)?.when;
  assert.equal(palette('ms.attachToProcess'), undefined);
  assert.equal(palette('ms.openSolutionInVisualStudio'), 'isWindows && ms.solutionLoaded');
  assert.equal(palette('ms.gitStage'), 'false');
  const active = (key, context) => pkg.contributes.keybindings.filter(b => b.key === key && evaluate(b.when ?? 'true', context)).map(b => b.command);
  const tree = { focusedView: 'msSolutionExplorer', 'config.ms.visualStudioKeybindings': true };
  assert.deepEqual(active('ctrl+[ p', { ...tree, 'ms.git': true }), ['ms.filterPendingChanges']);
  assert.deepEqual(active('ctrl+[ p', tree), []);
  assert.deepEqual(active('ctrl+[ o', tree), ['ms.filterOpenFiles']);
  assert.deepEqual(active('ctrl+[ o', { ...tree, inputFocus: true }), []);
  assert.deepEqual(active('ctrl+alt+p', { 'config.ms.visualStudioKeybindings': true }), ['ms.attachToProcess']);
  assert.deepEqual(active('shift+alt+p', { 'config.ms.visualStudioKeybindings': true }), ['ms.reattachToProcess']);
  assert.ok(title({}).includes('ms.diagnosticTools'));
  assert.equal(palette('ms.diagnosticTools'), undefined);
  assert.deepEqual(active('ctrl+alt+f2', { 'config.ms.visualStudioKeybindings': true, isWindows: true }), ['ms.diagnosticTools']);
  assert.deepEqual(active('ctrl+alt+f2', { 'config.ms.visualStudioKeybindings': true, isLinux: true }), []);
});
