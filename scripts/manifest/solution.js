// Manifest contributions of the "solution" feature area (src/features/solution.ts): commands, context menu and submenu
// entries, designers (customEditors) and settings. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, not, editable } = api;
  const solutionish = kind('solution|solutionFolder');
  const views = [1, 2, 3];

  // Solution filters (.slnf)
  api.command('loadDirectDependencies', 'Load Direct Dependencies');
  api.command('loadDependencyTree', 'Load Entire Dependency Tree');
  api.command('hideUnloadedProjects', 'Hide Unloaded Projects', '$(filter)', true);
  api.command('showUnloadedProjects', 'Show Unloaded Projects', '$(filter-filled)', true);
  api.command('updateSolutionFilter', 'Update Solution Filter', undefined, true);
  api.command('editSolutionFilter', 'Edit Solution Filter...', undefined, true);
  const dependencies = `${kind('project|unloaded')} && ${flag('inFilter')} && ${not('unavailable')}`;
  api.context('loadDirectDependencies', dependencies, '6_edit@7');
  api.context('loadDependencyTree', dependencies, '6_edit@8');
  api.context('hideUnloadedProjects', `${kind('solution')} && !ms.hideUnloaded`, '4_manage@7');
  api.context('showUnloadedProjects', `${kind('solution')} && ms.hideUnloaded`, '4_manage@7');
  api.context('updateSolutionFilter', `${kind('solution')} && ${flag('slnf')}`, '4_manage@8');
  api.context('editSolutionFilter', kind('solution'), '4_manage@9');
  api.title({ command: 'ms.hideUnloadedProjects', when: `${api.V} && ms.solutionLoaded && !ms.hideUnloaded`, group: '5_view@2' });
  api.title({ command: 'ms.showUnloadedProjects', when: `${api.V} && ms.solutionLoaded && ms.hideUnloaded`, group: '5_view@2' });

  // Solution items and solution folders
  api.command('newSolutionItem', 'New Item...');
  api.command('renameSolutionItem', 'Rename...');
  api.command('moveToSolutionFolder', 'Move to Solution Folder...');
  api.menu('ms.add', 'newSolutionItem', solutionish, '2@0');
  api.context('renameSolutionItem', `${kind('solutionFile')} && ${not('missing')}`, '6_edit@3');
  api.context('moveToSolutionFolder', kind('solutionFolder|solutionFile'), '6_edit@5');

  // Shared projects: Add > Shared Project Reference... (Reference Manager, "Shared Projects" tab)
  api.command('addSharedReference', 'Shared Project Reference...');
  api.menu('ms.add', 'addSharedReference', `${kind('project')} && ${editable} && ${flag('cs|vb|cpp')}`, '2@5');
  api.context('addSharedReference', `${kind('dependencies')} && ${flag('cs|vb|cpp')} || ${api.V} && ${kind('group')} && ${flag('SharedProject')}`, '3_add@5');

  // Web site projects: files and folders edited directly on disk
  const website = `${kind('project|folder')} && ${flag('website')}`;
  api.command('newWebSiteItem', 'New Item...');
  api.command('addWebSiteFile', 'Existing Item...');
  api.command('newWebSiteFolder', 'New Folder');
  api.command('renameWebSiteItem', 'Rename...');
  api.command('deleteWebSiteItem', 'Delete');
  api.command('addExistingWebSite', 'Existing Web Site...');
  api.menu('ms.add', 'newWebSiteItem', website, '1@1');
  api.menu('ms.add', 'addWebSiteFile', website, '1@2');
  api.menu('ms.add', 'newWebSiteFolder', website, '1@4');
  api.menu('ms.add', 'addExistingWebSite', solutionish, '1@4');
  api.context('renameWebSiteItem', `${kind('file|folder')} && ${flag('website')}`, '6_edit@3');
  api.context('deleteWebSiteItem', `${kind('file|folder')} && ${flag('website')}`, '6_edit@5');

  // Unavailable projects (project file not found or load failure)
  api.command('locateProject', 'Locate Project File...');
  api.command('retryProjectLoad', 'Reload Project');
  api.context('locateProject', `${kind('unloaded')} && ${flag('unavailable')} && ${not('website')}`, '6_edit@6');
  api.context('retryProjectLoad', `${kind('unloaded')} && ${flag('unavailable')}`, '6_edit@7');

  // NuGet Package Manager settings (Visual Studio: Tools > Options > NuGet Package Manager): nuget.config and NuGet Audit
  api.command('nugetSettings', 'NuGet Package Manager Settings...', '$(settings-gear)', 'ms.solutionLoaded');
  api.context('nugetSettings', kind('solution'), '4_manage@1.5');
  api.title({ command: 'ms.nugetSettings', when: `${api.V} && ms.solutionLoaded`, group: '4_tools@1.5' });

  // Dependency Graph (Visual Studio: Code Map of the solution): projects, references, build dependencies and packages
  api.command('dependencyGraph', 'Dependency Graph...', '$(type-hierarchy)', 'ms.solutionLoaded');
  api.context('dependencyGraph', kind('solution'), '2_config@5.5');
  api.title({ command: 'ms.dependencyGraph', when: `${api.V} && ms.solutionLoaded`, group: '4_tools@4.5' });

  // Types and members of code files (Visual Studio 2019 and later), from the language extension, with the References view
  api.setting('showCodeSymbols', {
    type: 'boolean', default: true,
    description: 'Show the types and members of code files under them in Solution Explorer (C# and C/C++ files, F# with Ionide), from their language extension, like Visual Studio.'
  });
  api.command('findAllReferences', 'Find All References');
  api.command('viewCallHierarchy', 'View Call Hierarchy');
  api.command('showBaseTypes', 'Base Types');
  api.command('showDerivedTypes', 'Derived Types');
  api.command('renameSymbol', 'Rename...');
  api.context('findAllReferences', kind('symbol'), '1_symbol@1');
  api.context('viewCallHierarchy', `${kind('symbol')} && ${flag('member')}`, '1_symbol@2');
  api.context('showBaseTypes', `${kind('symbol')} && ${flag('type')}`, '1_symbol@3');
  api.context('showDerivedTypes', `${kind('symbol')} && ${flag('type')}`, '1_symbol@4');
  api.context('renameSymbol', kind('symbol'), '6_edit@3');

  // Solution Explorer views: secondary trees scoped to a node (Visual Studio opens a new Solution Explorer window)
  api.command('newSolutionExplorerView', 'New Solution Explorer View', '$(split-horizontal)', true);
  api.command('scopeViewToThis', 'Scope to This');
  api.command('inView', 'Run in Solution Explorer View');
  api.context('newSolutionExplorerView', kind('solution|solutionFolder|project|folder'), '7_nav@1.5');
  api.context('scopeViewToThis', `view =~ /^msSolutionExplorer[1-3]$/ && ${kind('solution|solutionFolder|project|folder')}`, '7_nav@1');
  const keys = [['rename', 'f2'], ['delete', 'delete', 'cmd+backspace'], ['copy', 'ctrl+c', 'cmd+c'], ['cut', 'ctrl+x', 'cmd+x'],
    ['paste', 'ctrl+v', 'cmd+v', 'ms.canPaste'], ['properties', 'alt+enter', undefined, 'listHasSelectionOrFocus'],
    ['showProperties', 'f4', undefined, 'listHasSelectionOrFocus'],
    ['addNewItem', 'ctrl+shift+a', undefined, 'config.ms.visualStudioKeybindings'],
    ['addExistingItem', 'shift+alt+a', undefined, 'config.ms.visualStudioKeybindings']];
  for (const n of views) {
    const view = `view == msSolutionExplorer${n}`;
    api.view({ id: `msSolutionExplorer${n}`, name: `Solution Explorer ${n + 1}`, when: `ms.view${n}` });
    api.command(`showAllFilesView${n}`, 'Show All Files', '$(eye)');
    api.command(`hideAllFilesView${n}`, 'Hide Files Not in Project', '$(eye-closed)');
    api.command(`closeView${n}`, 'Close View', '$(close)');
    api.viewTitle({ command: `ms.showAllFilesView${n}`, when: `${view} && !ms.view${n}ShowAll`, group: 'navigation@4' });
    api.viewTitle({ command: `ms.hideAllFilesView${n}`, when: `${view} && ms.view${n}ShowAll`, group: 'navigation@4' });
    api.viewTitle({ command: 'ms.refresh', when: view, group: 'navigation@6' });
    api.viewTitle({ command: `ms.closeView${n}`, when: view, group: 'navigation@9' });
    // The tree editing keys act on the selection of the focused view.
    const focused = `focusedView == msSolutionExplorer${n} && !inputFocus`;
    for (const [command, key, mac, condition] of keys)
      api.keybinding({ command: 'ms.inView', args: { view: n, command }, key, ...mac ? { mac } : {}, when: condition ? `${focused} && ${condition}` : focused });
  }
};
