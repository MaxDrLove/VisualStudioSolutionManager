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
    else if ((m = /^[\w.\-]+/.exec(rest))) tokens.push({ value: m[0] });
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
// Commands (without the drlove. prefix) shown in the explorer context menu, submenus included, for a node
// whose contextValue is viewItem.
function visible(viewItem, extra = {}) {
  const context = { view: 'drloveSolutionExplorer', viewItem, ...extra };
  const shown = new Set();
  const walk = (menu, inherited) => {
    for (const entry of menus[menu] ?? []) {
      if (entry.when && !evaluate(entry.when, context)) continue;
      if (entry.submenu) walk(entry.submenu, entry.submenu);
      else shown.add(entry.command.replace(/^drlove\./, ''));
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
  declared.add('drloveSolutionExplorer.focus');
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
    ['build', 'rebuild', 'clean', 'restore', 'batchBuild', 'configurationManager', 'setStartupProjects', 'newProject', 'addProject',
      'newSolutionFolder', 'addSolutionItem', 'manageSolutionNuGet', 'analyze', 'saveSolutionFilter', 'migrateSolution', 'openDefinition', 'copyPath'],
    ['newItem', 'renameProject', 'removeProject', 'cut', 'copy', 'deleteItem', 'paste']);
  assert.ok(sln.size > 20);
  expect('solution slnx', ['build', 'newProject'], ['migrateSolution']);
  expect('solution sln', ['paste'], [], { 'drlove.canPaste': true });
  expect('solutionFolder', ['newProject', 'addProject', 'newSolutionFolder', 'renameSolutionFolder', 'removeSolutionFolder', 'cut', 'scopeToThis'],
    ['build', 'deleteItem', 'copy', 'renameFile']);
  expect('solutionFile', ['removeSolutionItem', 'openToSide', 'copyPath', 'revealInOS'], ['deleteItem', 'renameFile', 'removeFile']);
  expect('solutionFile missing', ['removeSolutionItem'], ['openToSide']);
});

// Project commands depend on the language (C#/VB vs C++ vs other), read-only, startup and unloaded states.
test('project context menus by language and state', () => {
  expect('project cs editable',
    ['build', 'buildProjectOnly', 'rebuildProjectOnly', 'cleanProjectOnly', 'restore', 'publish', 'test', 'setStartup', 'debugProject', 'runProject',
      'selectLaunchProfile', 'openLaunchSettings', 'manageNuGet', 'projectDependencies', 'mapProject', 'selectFramework', 'moveProject',
      'renameProject', 'removeProject', 'unloadProject', 'projectProperties', 'newItem', 'addFile', 'addLink', 'newFolder', 'addReference',
      'addAssemblyReference', 'addFrameworkReference', 'addComReference', 'cut', 'openDefinition', 'openInTerminal'],
    ['manageVcpkg', 'reloadProject', 'deleteItem', 'renameFile', 'newProject', 'migrateSolution']);
  expect('project cpp editable startup',
    ['build', 'manageVcpkg', 'setStartup', 'projectProperties', 'newItem', 'addReference', 'newFolder'],
    ['restore', 'publish', 'test', 'manageNuGet', 'selectLaunchProfile', 'selectFramework', 'addAssemblyReference', 'addFrameworkReference', 'addComReference']);
  expect('project vb editable', ['manageNuGet', 'addFrameworkReference'], ['manageVcpkg']);
  expect('project other readonly', ['build', 'removeProject', 'unloadProject'],
    ['renameProject', 'projectProperties', 'newItem', 'addFile', 'manageNuGet', 'cut']);
  expect('unloaded cs editable unloadedLocal', ['reloadProject', 'removeProject', 'moveProject', 'openDefinition', 'projectDependencies'],
    ['build', 'unloadProject', 'newItem', 'projectProperties', 'setStartup']);
  expect('unloaded cs editable outsideFilter', ['reloadProject'], ['unloadProject']);
  expect('unloaded cs editable missing', ['removeProject', 'copyPath'], ['reloadProject', 'openDefinition', 'build']);
});

// Physical folders, C++ filters, virtual folders, local/linked/missing files and files outside the project.
test('folder and file context menus', () => {
  expect('folder physical cs', ['newItem', 'addFile', 'newFolder', 'renameFolder', 'removeFile', 'deleteItem', 'cut', 'copy', 'openInTerminal'],
    ['removeFilter', 'renameProject', 'build']);
  expect('folder physical cs virtual', ['newItem', 'removeFile'], ['deleteItem', 'cut', 'copy']);
  expect('folder filter cpp', ['newItem', 'newFolder', 'renameFolder', 'removeFilter', 'removeFile', 'cut', 'copy'], ['deleteItem']);
  expect('folder physical other readonly', ['scopeToThis', 'revealInOS'], ['newItem', 'renameFolder', 'deleteItem', 'removeFile', 'cut']);
  expect('file cs Compile local present', ['openToSide', 'renameFile', 'removeFile', 'deleteItem', 'fileProperties', 'cut', 'copy', 'copyPath', 'copyRelativePath'],
    ['includeInProject', 'newItem', 'removeFilter']);
  expect('file cs Compile link present', ['removeFile', 'renameFile', 'fileProperties'], ['deleteItem', 'cut', 'copy']);
  expect('file cs None local missing', ['removeFile'], ['openToSide', 'deleteItem', 'renameFile', 'fileProperties', 'cut', 'copy']);
  expect('file cpp ClCompile local present', ['fileProperties', 'deleteItem', 'cut', 'copy'], []);
  expect('file other None local present readonly', ['openToSide', 'copyPath'], ['removeFile', 'deleteItem', 'renameFile', 'cut', 'copy']);
  expect('extraFile cs', ['includeInProject', 'deleteItem', 'copy', 'openToSide'], ['removeFile', 'renameFile', 'cut']);
});

// The Dependencies/References node, its groups, and individual references and packages (explicit, implicit,
// transitive, broken).
test('dependency and reference context menus', () => {
  expect('dependencies cs', ['addReference', 'addAssemblyReference', 'addFrameworkReference', 'addComReference', 'manageNuGet'], ['manageVcpkg', 'removeReference']);
  expect('dependencies cpp', ['addReference', 'manageVcpkg'], ['addAssemblyReference', 'addFrameworkReference', 'addComReference', 'manageNuGet']);
  expect('group ProjectReference cs', ['addReference', 'manageNuGet'], ['addAssemblyReference', 'addComReference']);
  expect('group PackageReference cs', ['manageNuGet'], ['addReference']);
  expect('group COMReference cs', ['addComReference'], ['addReference', 'addAssemblyReference']);
  expect('group Vcpkg cpp', ['manageVcpkg'], ['manageNuGet']);
  expect('package PackageReference cs explicit present', ['removeReference', 'manageNuGet'], ['openDefinition', 'copyPath']);
  expect('reference ProjectReference cs explicit present hasFile', ['removeReference', 'openDefinition', 'copyPath'], []);
  expect('reference ProjectReference cs explicit broken hasFile', ['removeReference', 'openDefinition'], []);
  expect('reference FrameworkReference cs implicit present', [], ['removeReference', 'openDefinition']);
  expect('reference SharedProject cs explicit present hasFile', ['openDefinition'], ['removeReference']);
  expect('reference Vcpkg cpp', ['removeReference'], ['openDefinition']);
  expect('reference Solution cpp hasFile', ['removeReference', 'openDefinition'], []);
  expect('package transitive cs', ['manageNuGet'], ['removeReference']);
  expect('issues', ['analyze'], ['build']);
});

// Visual Studio shortcuts are active only in the focused explorer tree (not while typing) and follow the
// solution, paste, debugging and build states and the drlove.visualStudioKeybindings setting.
test('keyboard shortcuts', () => {
  const bindings = key => pkg.contributes.keybindings.filter(b => b.key === key);
  const active = (key, context) => bindings(key).filter(b => evaluate(b.when ?? 'true', context)).map(b => b.command);
  const tree = { focusedView: 'drloveSolutionExplorer', listHasSelectionOrFocus: true, 'drlove.solutionLoaded': true,
    'drlove.startupDefined': true, 'config.drlove.visualStudioKeybindings': true };
  assert.deepEqual(active('f2', tree), ['drlove.rename']);
  assert.deepEqual(active('delete', tree), ['drlove.delete']);
  assert.deepEqual(active('alt+enter', tree), ['drlove.properties']);
  assert.deepEqual(active('ctrl+v', tree), []);
  assert.deepEqual(active('ctrl+v', { ...tree, 'drlove.canPaste': true }), ['drlove.paste']);
  assert.deepEqual(active('f2', { ...tree, inputFocus: true }), []);
  assert.deepEqual(active('f2', { ...tree, focusedView: 'workbench.explorer.fileView' }), []);
  assert.deepEqual(active('f5', tree), ['drlove.debugStartup']);
  assert.deepEqual(active('f5', { ...tree, inDebugMode: true }), []);
  assert.deepEqual(active('f5', { ...tree, 'config.drlove.visualStudioKeybindings': false }), []);
  assert.deepEqual(active('ctrl+shift+b', tree), ['drlove.buildSolution']);
  assert.deepEqual(active('ctrl+shift+b', { ...tree, 'drlove.building': true }), []);
  assert.deepEqual(active('ctrl+pausebreak', { 'drlove.building': true }), ['drlove.cancelBuild']);
});
