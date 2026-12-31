// Generates the "contributes" section and metadata of package.json.
// The context menus mirror Visual Studio's Solution Explorer; tree items expose their state through `contextValue`
// ("<kind> <flag> <flag>..."), which the `when` clauses below match with regular expressions.
// Usage: npm run manifest   (rewrites package.json, keeping scripts and dependencies)
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
const repository = 'https://github.com/MaxDrLove/VisualStudioSolutionManager';

// ---- Localization: user-visible texts become %key% references resolved from package.nls[.<language>].json ----------
const english = {};
const nls = (key, text) => {
  english[key] = text;
  return `%${key}%`;
};

// ---- `when` clause helpers -------------------------------------------------------------------------------------------
// Context menus apply to the main tree and to the secondary Solution Explorer views (drloveSolutionExplorer1..3, see
// scripts/manifest/solution.js); the title bar entries and the scope commands belong to the main tree (MAIN).
const V = 'view =~ /^drloveSolutionExplorer[1-3]?$/';
const MAIN = 'view == drloveSolutionExplorer';
const kind = k => `viewItem =~ /^(${k})\\b/`;           // first word of contextValue: node kind
const flag = f => `viewItem =~ /\\b(${f})\\b/`;          // any later word: node flag
const not = f => `viewItem =~ /^(?!.*\\b(${f})\\b)/`;    // flag absent
const and = (...parts) => [V, ...parts].join(' && ');

// ---- Commands: [id, title, codicon?, Command Palette: true (always), false/undefined (hidden) or a when clause, extra
// command properties such as { toggled }?] ------------------------------------------------------------------------------
const commands = [
  ['gettingStarted', 'Get Started', '$(book)', true],
  ['openSolution', 'Open Solution...', '$(folder-opened)', true],
  ['newSolution', 'New Solution...', '$(new-file)', true],
  ['refresh', 'Refresh', '$(refresh)', true],
  ['search', 'Search Solution Explorer...', '$(search)', true],
  ['syncWithActiveDocument', 'Sync with Active Document', '$(target)', true],
  ['showAllFiles', 'Show All Files', '$(eye)', true],
  ['hideAllFiles', 'Hide Files Not in Project', '$(eye-closed)', true],
  ['scopeToThis', 'Scope to This'],
  ['clearScope', 'Back to Full View', '$(home)', true],
  ['selectConfiguration', 'Select Solution Configuration...', '$(gear)', true],
  ['configurationManager', 'Configuration Manager...', '$(settings)', true],
  ['projectDependencies', 'Project Dependencies...', '$(references)', true],
  ['buildOrder', 'Project Build Order...', '$(list-ordered)', true],
  ['build', 'Build', '$(tools)'],
  ['rebuild', 'Rebuild'],
  ['clean', 'Clean'],
  ['restore', 'Restore NuGet Packages'],
  ['publish', 'Publish'],
  ['pack', 'Pack'],
  ['test', 'Run Tests'],
  ['buildProjectOnly', 'Build Only This Project'],
  ['rebuildProjectOnly', 'Rebuild Only This Project'],
  ['cleanProjectOnly', 'Clean Only This Project'],
  ['buildSolution', 'Build Solution', '$(tools)', true],
  ['rebuildSolution', 'Rebuild Solution', undefined, true],
  ['cleanSolution', 'Clean Solution', undefined, true],
  ['batchBuild', 'Batch Build...', undefined, true],
  ['cancelBuild', 'Cancel Build', '$(debug-stop)', true],
  ['debugStartup', 'Start Debugging', '$(debug-start)', true],
  ['runStartup', 'Start Without Debugging', '$(run)', true],
  ['debugProject', 'Debug: Start New Instance'],
  ['runProject', 'Debug: Start Without Debugging'],
  ['setStartup', 'Set as Startup Project'],
  ['chooseStartup', 'Choose Startup Project...', undefined, true],
  ['setStartupProjects', 'Configure Startup Projects...', undefined, true],
  ['selectLaunchProfile', 'Launch Profile...'],
  ['openLaunchSettings', 'Open launchSettings.json'],
  ['mapProject', 'Project Configuration in Solution...'],
  ['selectFramework', 'Displayed Target Framework...'],
  ['projectProperties', 'Properties...', '$(settings-gear)'],
  ['fileProperties', 'Properties...', '$(settings-gear)'],
  ['propertyPages', 'Property Pages', '$(settings-gear)', true],
  ['showProperties', 'Properties Window', '$(wrench)', true],
  ['newProject', 'New Project...', '$(new-folder)', true],
  ['addProject', 'Existing Project...'],
  ['importProjects', 'Import Projects from Folder...'],
  ['newSolutionFolder', 'New Solution Folder...'],
  ['addSolutionItem', 'Existing Solution Item...'],
  ['renameSolutionFolder', 'Rename...'],
  ['removeSolutionFolder', 'Remove...'],
  ['removeSolutionItem', 'Remove from Solution'],
  ['migrateSolution', 'Migrate to .slnx...'],
  ['saveSolutionFilter', 'Save as Solution Filter (.slnf)...', undefined, true],
  ['moveProject', 'Move to Solution Folder...'],
  ['removeProject', 'Remove'],
  ['renameProject', 'Rename...'],
  ['unloadProject', 'Unload Project'],
  ['reloadProject', 'Reload Project'],
  ['newItem', 'New Item...'],
  ['addFile', 'Existing Item...'],
  ['addLink', 'Existing Item as Link...'],
  ['newFolder', 'New Folder / Filter...'],
  ['includeInProject', 'Include In Project'],
  ['removeFile', 'Exclude From Project'],
  ['deleteItem', 'Delete'],
  ['renameFile', 'Rename...'],
  ['renameFolder', 'Rename...'],
  ['removeFilter', 'Delete Filter'],
  ['addReference', 'Project Reference...'],
  ['addAssemblyReference', 'Assembly Reference...'],
  ['addFrameworkReference', 'Framework Reference...'],
  ['addComReference', 'COM Reference...'],
  ['removeReference', 'Remove Reference'],
  ['manageNuGet', 'Manage NuGet Packages...', '$(package)'],
  ['manageSolutionNuGet', 'Manage NuGet Packages for Solution...', '$(package)', true],
  ['manageVcpkg', 'Manage vcpkg Packages...', '$(package)'],
  ['manageTemplates', 'Manage Project Templates...', undefined, true],
  ['showTools', 'Detected SDKs and Compilers', undefined, true],
  ['analyze', 'Analyze Broken References', '$(warning)', true],
  ['openDefinition', 'Open File'],
  ['openToSide', 'Open to the Side'],
  ['openInTerminal', 'Open in Integrated Terminal'],
  ['revealInOS', 'Reveal in File Explorer'],
  ['copyPath', 'Copy Full Path'],
  ['copyRelativePath', 'Copy Relative Path'],
  ['copy', 'Copy'],
  ['cut', 'Cut'],
  ['paste', 'Paste'],
  ['rename', 'Rename'],
  ['properties', 'Properties'],
  ['delete', 'Delete / Remove']
];

// ---- Context menu (view/item/context), grouped like Visual Studio -------------------------------------------------
const editable = not('readonly|missing');
const cpp = flag('cpp');
const notCpp = not('cpp');
const dotnet = flag('cs|vb|fs');
const item = [];
const add = (command, when, group) => item.push({ command: `drlove.${command}`, when: and(when), group });
const menus = { 'drlove.add': [], 'drlove.projectOnly': [], 'drlove.projectTools': [], 'drlove.analyzeMenu': [] };
// Submenu entries inherit the parent menu context, so their clauses do not repeat the view condition.
const addTo = (menu, command, when, group) => menus[menu].push({ command: `drlove.${command}`, when, group });

// Solution
add('build', kind('solution'), '1_build@1');
add('rebuild', kind('solution'), '1_build@2');
add('clean', kind('solution'), '1_build@3');
add('restore', kind('solution'), '1_build@4');
add('test', kind('solution'), '1_build@5');
add('batchBuild', kind('solution'), '1_build@6');
add('configurationManager', kind('solution'), '2_config@1');
add('selectConfiguration', kind('solution'), '2_config@2');
add('setStartupProjects', kind('solution'), '2_config@3');
add('projectDependencies', kind('solution'), '2_config@4');
add('buildOrder', kind('solution'), '2_config@5');
item.push({ submenu: 'drlove.add', when: `${and(`${kind('solution|solutionFolder|project|folder')} && ${editable}`)} || ${V} && ${kind('project|folder')} && ${flag('website')}`, group: '3_add@1' });
add('manageSolutionNuGet', kind('solution'), '4_manage@1');
add('analyze', kind('solution|project|issues'), '4_manage@3');
add('saveSolutionFilter', kind('solution'), '4_manage@4');
add('migrateSolution', `${kind('solution')} && ${flag('sln')}`, '4_manage@5');
// Feature submenus (filled by scripts/manifest/*.js; VS Code hides a submenu without visible entries)
item.push({ submenu: 'drlove.analyzeMenu', when: and(kind('solution|project')), group: '4_manage@6' });
item.push({ submenu: 'drlove.projectTools', when: and(kind('solution|project')), group: '5_settings@0' });
// Solution folders and solution items
add('renameSolutionFolder', kind('solutionFolder'), '6_edit@3');
add('removeSolutionFolder', kind('solutionFolder'), '6_edit@4');
add('removeSolutionItem', kind('solutionFile'), '6_edit@4');
// Projects
add('build', kind('project'), '1_build@1');
add('rebuild', kind('project'), '1_build@2');
add('clean', kind('project'), '1_build@3');
item.push({ submenu: 'drlove.projectOnly', when: and(kind('project')), group: '1_build@4' });
add('restore', `${kind('project')} && ${notCpp}`, '1_build@5');
add('pack', `${kind('project')} && ${dotnet}`, '1_build@5.5');
add('publish', `${kind('project')} && ${notCpp}`, '1_build@6');
add('test', `${kind('project')} && ${notCpp}`, '1_build@7');
add('setStartup', kind('project'), '2_debug@1');
add('debugProject', kind('project'), '2_debug@2');
add('runProject', kind('project'), '2_debug@3');
add('selectLaunchProfile', `${kind('project')} && ${notCpp}`, '2_debug@4');
add('openLaunchSettings', `${kind('project')} && ${notCpp}`, '2_debug@5');
add('manageNuGet', `${kind('project|dependencies|group|package')} && ${dotnet} && ${editable}`, '4_manage@1');
add('manageVcpkg', `${kind('project|dependencies|group')} && ${cpp}`, '4_manage@2');
add('projectDependencies', kind('project|unloaded'), '5_settings@1');
add('mapProject', kind('project'), '5_settings@2');
add('selectFramework', `${kind('project')} && ${notCpp}`, '5_settings@3');
add('moveProject', kind('project|unloaded'), '6_edit@5');
add('renameProject', `${kind('project')} && ${editable}`, '6_edit@3');
add('removeProject', kind('project|unloaded'), '6_edit@4');
add('unloadProject', kind('project'), '6_edit@6');
add('reloadProject', `${kind('unloaded')} && ${flag('unloadedLocal|outsideFilter')} && ${not('missing|unavailable')}`, '6_edit@6');
add('projectProperties', `${kind('project')} && ${editable}`, '9_properties@1');
// Files and folders
add('openToSide', `${kind('file|solutionFile|extraFile')} && ${not('missing')}`, 'navigation@1');
add('includeInProject', kind('extraFile'), '3_add@2');
add('cut', `${kind('file|folder|project|unloaded|solutionFolder|solutionFile')} && ${editable} && ${not('link|virtual')}`, '6_edit@1');
add('copy', `${kind('file|folder|extraFile')} && ${editable} && ${not('link|virtual')}`, '6_edit@1');
add('paste', `${kind('solution|solutionFolder|solutionFile|project|folder|file')} && drlove.canPaste`, '6_edit@2');
add('renameFile', `${kind('file')} && ${editable}`, '6_edit@3');
add('renameFolder', `${kind('folder')} && ${editable}`, '6_edit@3');
add('removeFile', `${kind('file|folder')} && ${not('readonly')}`, '6_edit@4');
add('deleteItem', `${kind('file|extraFile')} && ${editable} && ${not('link')}`, '6_edit@5');
add('deleteItem', `${kind('folder')} && ${flag('physical')} && ${not('virtual|readonly')}`, '6_edit@5');
add('removeFilter', `${kind('folder')} && ${flag('filter')} && ${editable}`, '6_edit@5');
add('fileProperties', `${kind('file')} && ${editable}`, '9_properties@1');
// Properties: solution property pages, and the Properties window for the other items
add('propertyPages', kind('solution'), '9_properties@1');
add('showProperties', `${kind('file')} && ${flag('readonly|missing')} || ${V} && ${kind('folder|reference|package|solutionFolder|solutionFile|extraFile|unloaded')}`, '9_properties@2');
// Dependencies and references
add('addReference', `${kind('dependencies')} || ${V} && ${kind('group')} && ${flag('ProjectReference')}`, '3_add@1');
add('addAssemblyReference', `${kind('dependencies')} && ${notCpp} || ${V} && ${kind('group')} && ${flag('Reference')}`, '3_add@2');
add('addFrameworkReference', `${kind('dependencies')} && ${dotnet} || ${V} && ${kind('group')} && ${flag('FrameworkReference')}`, '3_add@3');
add('addComReference', `${kind('dependencies')} && ${notCpp} || ${V} && ${kind('group')} && ${flag('COMReference')}`, '3_add@4');
add('removeReference', `${kind('reference|package')} && ${flag('explicit|Solution|Vcpkg')} && ${not('transitive')}`, '6_edit@4');
// Navigation and clipboard
add('scopeToThis', `${kind('solution|solutionFolder|project|folder')} && ${MAIN}`, '7_nav@1');
add('openDefinition', `${kind('solution|project|unloaded')} && ${not('missing')} || ${V} && ${kind('reference')} && ${flag('hasFile')}`, '7_nav@2');
add('openInTerminal', kind('solution|solutionFolder|project|folder'), '7_nav@3');
add('revealInOS', kind('solution|project|unloaded|folder|file|extraFile|solutionFile'), '7_nav@4');
add('copyPath', `${kind('solution|project|unloaded|folder|file|extraFile|solutionFile')} || ${V} && ${kind('reference')} && ${flag('hasFile')}`, '8_copy@1');
add('copyRelativePath', kind('solution|project|unloaded|folder|file|extraFile|solutionFile'), '8_copy@2');

// "Add" submenu: solution-level entries vs project-level entries
const solutionish = kind('solution|solutionFolder');
const projectish = `${kind('project|folder')} && ${editable}`;
addTo('drlove.add', 'newProject', solutionish, '1@1');
addTo('drlove.add', 'addProject', solutionish, '1@2');
addTo('drlove.add', 'importProjects', solutionish, '1@3');
addTo('drlove.add', 'newSolutionFolder', solutionish, '2@1');
addTo('drlove.add', 'addSolutionItem', solutionish, '2@2');
addTo('drlove.add', 'newItem', projectish, '1@1');
addTo('drlove.add', 'addFile', projectish, '1@2');
addTo('drlove.add', 'addLink', projectish, '1@3');
addTo('drlove.add', 'newFolder', projectish, '1@4');
addTo('drlove.add', 'addReference', `${kind('project')} && ${editable}`, '2@1');
addTo('drlove.add', 'addAssemblyReference', `${kind('project')} && ${editable} && ${notCpp}`, '2@2');
addTo('drlove.add', 'addFrameworkReference', `${kind('project')} && ${editable} && ${dotnet}`, '2@3');
addTo('drlove.add', 'addComReference', `${kind('project')} && ${editable} && ${notCpp}`, '2@4');
addTo('drlove.projectOnly', 'buildProjectOnly', kind('project'), '1@1');
addTo('drlove.projectOnly', 'rebuildProjectOnly', kind('project'), '1@2');
addTo('drlove.projectOnly', 'cleanProjectOnly', kind('project'), '1@3');

// ---- View title bar: inline buttons ("navigation") and the "..." overflow menu -------------------------------------
const title = [
  { command: 'drlove.cancelBuild', when: `${MAIN} && drlove.building`, group: 'navigation@0' },
  { command: 'drlove.buildSolution', when: `${MAIN} && drlove.solutionLoaded && !drlove.building`, group: 'navigation@1' },
  { command: 'drlove.debugStartup', when: `${MAIN} && drlove.startupDefined`, group: 'navigation@2' },
  { command: 'drlove.search', when: MAIN, group: 'navigation@3' },
  { command: 'drlove.showAllFiles', when: `${MAIN} && !drlove.showAll`, group: 'navigation@4' },
  { command: 'drlove.hideAllFiles', when: `${MAIN} && drlove.showAll`, group: 'navigation@4' },
  { command: 'drlove.clearScope', when: `${MAIN} && drlove.scoped`, group: 'navigation@5' },
  { command: 'drlove.refresh', when: MAIN, group: 'navigation@6' },
  { command: 'drlove.showProperties', when: `${MAIN} && drlove.solutionLoaded`, group: 'navigation@7' },
  { command: 'drlove.openSolution', when: MAIN, group: '1_solution@1' },
  { command: 'drlove.newSolution', when: MAIN, group: '1_solution@2' },
  { command: 'drlove.newProject', when: `${MAIN} && drlove.solutionLoaded`, group: '1_solution@3' },
  { command: 'drlove.selectConfiguration', when: `${MAIN} && drlove.solutionLoaded`, group: '2_config@1' },
  { command: 'drlove.configurationManager', when: `${MAIN} && drlove.solutionLoaded`, group: '2_config@2' },
  { command: 'drlove.setStartupProjects', when: `${MAIN} && drlove.solutionLoaded`, group: '2_config@3' },
  { command: 'drlove.runStartup', when: `${MAIN} && drlove.startupDefined`, group: '3_build@1' },
  { command: 'drlove.rebuildSolution', when: `${MAIN} && drlove.solutionLoaded`, group: '3_build@2' },
  { command: 'drlove.cleanSolution', when: `${MAIN} && drlove.solutionLoaded`, group: '3_build@3' },
  { command: 'drlove.batchBuild', when: `${MAIN} && drlove.solutionLoaded`, group: '3_build@4' },
  { command: 'drlove.manageSolutionNuGet', when: `${MAIN} && drlove.solutionLoaded`, group: '4_tools@1' },
  { command: 'drlove.manageTemplates', when: MAIN, group: '4_tools@2' },
  { command: 'drlove.showTools', when: MAIN, group: '4_tools@3' },
  { command: 'drlove.analyze', when: `${MAIN} && drlove.solutionLoaded`, group: '4_tools@4' },
  { command: 'drlove.syncWithActiveDocument', when: MAIN, group: '5_view@1' },
  { command: 'drlove.gettingStarted', when: MAIN, group: '6_help@1' }
];

// ---- Keyboard shortcuts: tree editing keys plus optional Visual Studio global shortcuts ---------------------------
const focused = 'focusedView == drloveSolutionExplorer && !inputFocus';
const vs = 'config.drlove.visualStudioKeybindings';
const keybindings = [
  { command: 'drlove.rename', key: 'f2', when: focused },
  { command: 'drlove.delete', key: 'delete', mac: 'cmd+backspace', when: focused },
  { command: 'drlove.copy', key: 'ctrl+c', mac: 'cmd+c', when: focused },
  { command: 'drlove.cut', key: 'ctrl+x', mac: 'cmd+x', when: focused },
  { command: 'drlove.paste', key: 'ctrl+v', mac: 'cmd+v', when: `${focused} && drlove.canPaste` },
  { command: 'drlove.properties', key: 'alt+enter', when: `${focused} && listHasSelectionOrFocus` },
  { command: 'drlove.showProperties', key: 'f4', when: `${focused} && listHasSelectionOrFocus` },
  { command: 'drlove.buildSolution', key: 'ctrl+shift+b', mac: 'cmd+shift+b', when: `${vs} && drlove.solutionLoaded && !drlove.building` },
  { command: 'drlove.cancelBuild', key: 'ctrl+pausebreak', when: 'drlove.building' },
  { command: 'drlove.debugStartup', key: 'f5', when: `${vs} && drlove.startupDefined && !inDebugMode` },
  { command: 'drlove.runStartup', key: 'ctrl+f5', when: `${vs} && drlove.startupDefined && !inDebugMode` },
  { command: 'drloveSolutionExplorer.focus', key: 'ctrl+alt+l', when: vs },
  { command: 'drlove.search', key: 'ctrl+;', when: `${vs} && drlove.solutionLoaded` }
];

// ---- "Get Started" walkthrough (Help > Welcome, or the "Get Started" command) -------------------------------------
const step = (id, stepTitle, description, image, altText, completionEvents) => ({
  id, title: nls(`walkthrough.${id}.title`, stepTitle), description: nls(`walkthrough.${id}.description`, description),
  media: { image, altText: nls(`walkthrough.${id}.altText`, altText) }, completionEvents
});
const walkthroughs = [{
  id: 'gettingStarted',
  title: nls('walkthrough.title', 'Get Started with MS Solution Manager'),
  description: nls('walkthrough.description', 'Use Visual Studio 2026, 2022 and 2019 solutions in VS Code: browse, edit, build and debug them like in Solution Explorer.'),
  steps: [
    step('open', 'Open a Visual Studio solution',
      'Solutions (.sln, .slnx, .slnf) in the workspace are detected automatically.\n[Open Solution...](command:drlove.openSolution)\n[New Solution...](command:drlove.newSolution)',
      'media/screenshots/explorer.png', 'Solution Explorer showing a C#, C++ and F# solution',
      ['onCommand:drlove.openSolution', 'onCommand:drlove.newSolution', 'onView:drloveSolutionExplorer']),
    step('explore', 'Browse like in Solution Explorer',
      'Solution folders, projects, dependencies, filters and nested files. Use **Show All Files**, **Scope to This** and **Ctrl+;** to search.\n[Search Solution Explorer](command:drlove.search)',
      'media/screenshots/explorer.png', 'Project tree with dependencies and nested files',
      ['onCommand:drlove.search', 'onCommand:drlove.showAllFiles']),
    step('configure', 'Configurations and startup projects',
      'Pick Debug/Release and x86/x64/ARM64/Any CPU, map project configurations and choose one or several startup projects.\n[Configuration Manager...](command:drlove.configurationManager)\n[Configure Startup Projects...](command:drlove.setStartupProjects)',
      'media/screenshots/configuration-manager.png', 'Configuration Manager',
      ['onCommand:drlove.configurationManager', 'onCommand:drlove.selectConfiguration']),
    step('build', 'Build, run and debug',
      '**Ctrl+Shift+B** builds the solution with dotnet or Visual Studio MSBuild; errors land in **Problems**. **F5** debugs, **Ctrl+F5** runs.\n[Build Solution](command:drlove.buildSolution)',
      'media/screenshots/build.png', 'Build output and Problems panel',
      ['onCommand:drlove.buildSolution', 'onCommand:drlove.debugStartup']),
    step('packages', 'NuGet, vcpkg and templates',
      'Browse, install, update and consolidate NuGet packages, manage vcpkg ports for C++ and dotnet new templates.\n[Manage NuGet Packages for Solution...](command:drlove.manageSolutionNuGet)',
      'media/screenshots/nuget.png', 'NuGet package manager',
      ['onCommand:drlove.manageSolutionNuGet', 'onCommand:drlove.manageNuGet']),
    step('tools', 'Properties, tools and diagnostics',
      'Edit project properties per configuration, see detected .NET SDKs, MSBuild and Visual Studio instances, C++ toolsets and vcpkg, and find broken references.\n[Detected SDKs and Compilers](command:drlove.showTools)\n[Analyze Broken References](command:drlove.analyze)',
      'media/screenshots/properties.png', 'Project property pages',
      ['onCommand:drlove.showTools', 'onCommand:drlove.analyze', 'onCommand:drlove.projectProperties'])
  ]
}];

// ---- Feature areas: scripts/manifest/<area>.js add their commands, menus, designers and settings -------------------
// Each fragment exports `api => {}`; see the api object for what it can contribute. Fragments run in file name order.
const customEditors = [];
const extraSettings = {};
const extraViews = [];
const extraActivation = [];
const extraSubmenus = [];
const api = {
  nls, V, MAIN, kind, flag, not, and, editable, cpp, notCpp, dotnet,
  /**
   * Command: id without "drlove.", English title, optional codicon, Command Palette visibility (true, a when clause, or
   * hidden when omitted) and extra command properties (e.g. { toggled: 'when clause' } for a check mark in menus).
   */
  command: (id, commandTitle, icon, palette, extra) => commands.push([id, commandTitle, icon, palette, extra]),
  /** Submenu 'drlove.x' (English label, optional codicon for title bar buttons), filled with api.menu. */
  submenu: (id, label, icon) => {
    extraSubmenus.push({ id, label: nls(`submenu.${id.replace(/^drlove\./, '')}`, label), ...icon ? { icon } : {} });
    menus[id] = [];
  },
  /** Solution Explorer context menu entry (view/item/context); `when` gets the view condition added. */
  context: (command, when, group) => add(command, when, group),
  /** Context menu entry of another view: { command: 'drlove.x', when (with its own view condition), group }. */
  item: entry => item.push(entry),
  /** Entry of a submenu: 'drlove.add', 'drlove.projectTools', 'drlove.analyzeMenu' or one declared with api.submenu (no view condition needed). */
  menu: (menu, command, when, group) => addTo(menu, command, when, group),
  /** View title bar entry: { command: 'drlove.x' | submenu: 'drlove.x', when (with the view condition), group }; `V` designates the main Solution Explorer tree there. */
  title: entry => title.push({ ...entry, ...entry.when ? { when: entry.when.split(V).join(MAIN) } : {} }),
  /** Title bar entry of a secondary Solution Explorer view (its `when` is used as is). */
  viewTitle: entry => title.push(entry),
  keybinding: entry => keybindings.push(entry),
  /** Activation event, for example 'workspaceContains:CMakeLists.txt'. */
  activation: event => extraActivation.push(event),
  /** Designer: { viewType: 'drlove.x', displayName, filenamePattern: '*.resx' | ['*.a', '*.b'], priority: 'default' | 'option' }. */
  customEditor: ({ viewType, displayName, filenamePattern, priority = 'default' }) => customEditors.push({
    viewType, displayName: nls(`customEditor.${viewType.replace(/^drlove\./, '')}`, displayName),
    selector: [].concat(filenamePattern).map(pattern => ({ filenamePattern: pattern })), priority
  }),
  /** Setting drlove.<name>: JSON schema whose description is English text (localized through package.nls). */
  setting: (name, schema) => {
    extraSettings[`drlove.${name}`] = { ...schema, ...schema.description ? { description: nls(`configuration.${name}`, schema.description) } : {} };
  },
  /** View in the Solution Explorer container: { id, name (English), type?, when? }. */
  view: ({ id, name, ...rest }) => extraViews.push({ id, name: nls(`view.${id}`, name), icon: 'media/activitybar.svg', contextualTitle: 'MS', ...rest })
};
const fragments = path.join(__dirname, 'manifest');
for (const name of fs.readdirSync(fragments).filter(f => f.endsWith('.js')).sort()) require(path.join(fragments, name))(api);

// ---- Manifest ---------------------------------------------------------------------------------------------------
Object.assign(pkg, {
  name: 'drlove-solution-manager',
  displayName: nls('extension.displayName', 'MS Solution Manager'),
  description: nls('extension.description', 'Visual Studio 2026, 2022 and 2019 Solution Explorer for VS Code: .sln/.slnx solutions, C#, VB, F# and C++ projects, configurations, MSBuild builds, debugging, NuGet and vcpkg.'),
  version: '0.10.0',
  publisher: 'drlove',
  license: 'MIT',
  icon: 'media/icon.png',
  galleryBanner: { color: '#1b1033', theme: 'dark' },
  repository: { type: 'git', url: `${repository}.git` },
  bugs: { url: `${repository}/issues` },
  homepage: `${repository}#readme`,
  keywords: ['visual studio', 'solution explorer', 'sln', 'slnx', 'csproj', 'vcxproj', 'msbuild', 'nuget', 'vcpkg', 'c#', 'c++', 'f#', 'vb'],
  categories: ['Programming Languages', 'Debuggers', 'Other'],
  activationEvents: ['onView:drloveSolutionExplorer', 'workspaceContains:**/*.{sln,slnx,slnf}', ...extraActivation],
  // Runtime messages: l10n/bundle.l10n.<language>.json, selected by VS Code from its display language.
  l10n: './l10n',
  // MSBuild, dotnet, compilers and debuggers run where the workspace is: on the remote machine in WSL, SSH, containers
  // and Codespaces.
  extensionKind: ['workspace']
});
pkg.contributes = {
  viewsContainers: { activitybar: [{ id: 'drlove', title: nls('container.title', 'Solution Explorer'), icon: 'media/activitybar.svg' }] },
  views: { drlove: [
    { id: 'drloveSolutionExplorer', name: nls('view.name', 'Solution Explorer'), icon: 'media/activitybar.svg', contextualTitle: 'MS' },
    { id: 'drloveProperties', type: 'webview', name: nls('view.properties', 'Properties'), icon: 'media/activitybar.svg', contextualTitle: 'MS',
      when: 'drlove.solutionLoaded' },
    ...extraViews
  ] },
  viewsWelcome: [{
    view: 'drloveSolutionExplorer',
    contents: nls('view.welcome', 'No Visual Studio solution (.sln, .slnx, .slnf) was found in this workspace.\n[Open Solution...](command:drlove.openSolution)\n[New Solution...](command:drlove.newSolution)\nNew here? [Get Started](command:drlove.gettingStarted)')
  }],
  walkthroughs,
  commands: commands.map(([id, commandTitle, icon, , extra]) => ({
    command: `drlove.${id}`, title: nls(`command.${id}`, commandTitle), category: 'MS', ...icon ? { icon } : {},
    ...id === 'cancelBuild' ? { enablement: 'drlove.building' } : {}, ...extra
  })),
  submenus: [{ id: 'drlove.add', label: nls('submenu.add', 'Add') }, { id: 'drlove.projectOnly', label: nls('submenu.projectOnly', 'Project Only') },
    { id: 'drlove.projectTools', label: nls('submenu.projectTools', 'Project Tools') },
    { id: 'drlove.analyzeMenu', label: nls('submenu.analyzeMenu', 'Analyze and Code Cleanup') }, ...extraSubmenus],
  menus: {
    commandPalette: commands.filter(([, , , palette]) => palette !== true).map(([id, , , palette]) => ({ command: `drlove.${id}`, when: palette || 'false' }))
      .concat([{ command: 'drlove.cancelBuild', when: 'drlove.building' }]),
    'view/title': title,
    'view/item/context': item,
    ...menus
  },
  keybindings,
  ...customEditors.length ? { customEditors } : {},
  configuration: {
    title: nls('configuration.title', 'MS Solution Manager'),
    properties: {
      ...Object.fromEntries(Object.entries({
        prefetch: [true, 'Evaluate loaded projects in the background when a solution is opened.'],
        fileNesting: [true, 'Nest dependent files (DependentUpon, .designer, .xaml.cs, appsettings.*.json...).'],
        trackActiveItem: [false, 'Automatically select the active document in Solution Explorer.'],
        visualStudioKeybindings: [true, 'Enable Visual Studio shortcuts (F5, Ctrl+F5, Ctrl+Shift+B, Ctrl+Alt+L, Ctrl+;).'],
        saveBeforeBuild: [true, 'Save modified files before building.'],
        statusBar: [true, 'Show the solution configuration, startup project, Start and Build buttons in the status bar.']
      }).map(([name, [value, description]]) =>
        [`drlove.${name}`, { type: 'boolean', default: value, description: nls(`configuration.${name}`, description) }])),
      'drlove.dialogStyle': {
        type: 'string', enum: ['window', 'quickPick'], default: 'window',
        description: nls('configuration.dialogStyle', 'How Visual Studio dialogs open: Property Pages, Configuration Manager, NuGet, Startup Projects, Batch Build...'),
        enumDescriptions: [
          nls('configuration.dialogStyle.window', 'Graphical windows, like Visual Studio.'),
          nls('configuration.dialogStyle.quickPick', 'Quick picks in the Command Palette (keyboard only).')
        ]
      },
      ...extraSettings
    }
  },
  taskDefinitions: [{ type: 'drlove', required: ['project'], properties: { project: { type: 'string', description: nls('task.project', 'Project file being launched.') } } }]
};

pkg.capabilities = {
  untrustedWorkspaces: { supported: false, description: nls('capabilities.untrustedWorkspaces', 'MSBuild evaluation can run code from project files, so it requires a trusted workspace.') },
  virtualWorkspaces: false
};
pkg.scripts = {
  ...pkg.scripts,
  test: 'npm run compile && node --test test/menus.test.js test/l10n.test.js test/network.test.js test/core.test.js test/native.test.js test/legacy.test.js test/vstest.test.js "test/unit/*.test.js"',
  manifest: 'node scripts/generate-manifest.js',
  l10n: 'node scripts/l10n.js',
  media: 'node scripts/render-media.js',
  screenshots: 'node scripts/screenshots.js',
  // vsce runs vscode:prepublish (npm run compile) before packaging.
  package: 'vsce package'
};

// Canonical key order keeps package.json readable and diffs small.
const order = ['name', 'displayName', 'description', 'version', 'publisher', 'license', 'icon', 'galleryBanner', 'repository', 'bugs',
  'homepage', 'engines', 'categories', 'keywords', 'activationEvents', 'main', 'l10n', 'extensionKind', 'capabilities', 'contributes', 'scripts',
  'devDependencies', 'dependencies'];
const ordered = Object.fromEntries([
  ...order.filter(key => key in pkg).map(key => [key, pkg[key]]),
  ...Object.entries(pkg).filter(([key]) => !order.includes(key))
]);
fs.writeFileSync(file, JSON.stringify(ordered, null, 2) + '\n');
fs.writeFileSync(path.join(__dirname, '..', 'package.nls.json'), JSON.stringify(english, null, 2) + '\n');
console.log(`${pkg.contributes.commands.length} commands, ${item.length} context menu entries, ${Object.keys(english).length} localizable texts`);
// Translations are maintained by hand: report keys that are missing or obsolete (npm run l10n checks them too).
for (const language of ['fr', 'de', 'it', 'ja']) {
  const translated = path.join(__dirname, '..', `package.nls.${language}.json`);
  const keys = fs.existsSync(translated) ? Object.keys(JSON.parse(fs.readFileSync(translated, 'utf8'))) : [];
  const missing = Object.keys(english).filter(key => !keys.includes(key));
  const obsolete = keys.filter(key => !(key in english));
  if (missing.length || obsolete.length) console.log(`  package.nls.${language}.json: ${missing.length} missing, ${obsolete.length} obsolete`);
}
