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
  api.context('hideUnloadedProjects', `${kind('solution')} && !drlove.hideUnloaded`, '4_manage@7');
  api.context('showUnloadedProjects', `${kind('solution')} && drlove.hideUnloaded`, '4_manage@7');
  api.context('updateSolutionFilter', `${kind('solution')} && ${flag('slnf')}`, '4_manage@8');
  api.context('editSolutionFilter', kind('solution'), '4_manage@9');
  api.title({ command: 'drlove.hideUnloadedProjects', when: `${api.V} && drlove.solutionLoaded && !drlove.hideUnloaded`, group: '5_view@2' });
  api.title({ command: 'drlove.showUnloadedProjects', when: `${api.V} && drlove.solutionLoaded && drlove.hideUnloaded`, group: '5_view@2' });

  // Solution items and solution folders
  api.command('newSolutionItem', 'New Item...');
  api.command('renameSolutionItem', 'Rename...');
  api.command('moveToSolutionFolder', 'Move to Solution Folder...');
  api.menu('drlove.add', 'newSolutionItem', solutionish, '2@0');
  api.context('renameSolutionItem', `${kind('solutionFile')} && ${not('missing')}`, '6_edit@3');
  api.context('moveToSolutionFolder', kind('solutionFolder|solutionFile'), '6_edit@5');

  // Shared projects: Add > Shared Project Reference... (Reference Manager, "Shared Projects" tab)
  api.command('addSharedReference', 'Shared Project Reference...');
  api.menu('drlove.add', 'addSharedReference', `${kind('project')} && ${editable} && ${flag('cs|vb|cpp')}`, '2@5');
  api.context('addSharedReference', `${kind('dependencies')} && ${flag('cs|vb|cpp')} || ${api.V} && ${kind('group')} && ${flag('SharedProject')}`, '3_add@5');

  // Web site projects: files and folders edited directly on disk
  const website = `${kind('project|folder')} && ${flag('website')}`;
  api.command('newWebSiteItem', 'New Item...');
  api.command('addWebSiteFile', 'Existing Item...');
  api.command('newWebSiteFolder', 'New Folder');
  api.command('renameWebSiteItem', 'Rename...');
  api.command('deleteWebSiteItem', 'Delete');
  api.command('addExistingWebSite', 'Existing Web Site...');
  api.menu('drlove.add', 'newWebSiteItem', website, '1@1');
  api.menu('drlove.add', 'addWebSiteFile', website, '1@2');
  api.menu('drlove.add', 'newWebSiteFolder', website, '1@4');
  api.menu('drlove.add', 'addExistingWebSite', solutionish, '1@4');
  api.context('renameWebSiteItem', `${kind('file|folder')} && ${flag('website')}`, '6_edit@3');
  api.context('deleteWebSiteItem', `${kind('file|folder')} && ${flag('website')}`, '6_edit@5');

  // Unavailable projects (project file not found or load failure)
  api.command('locateProject', 'Locate Project File...');
  api.command('retryProjectLoad', 'Reload Project');
  api.context('locateProject', `${kind('unloaded')} && ${flag('unavailable')} && ${not('website')}`, '6_edit@6');
  api.context('retryProjectLoad', `${kind('unloaded')} && ${flag('unavailable')}`, '6_edit@7');

  // Solution Explorer views: secondary trees scoped to a node (Visual Studio opens a new Solution Explorer window)
  api.command('newSolutionExplorerView', 'New Solution Explorer View', '$(split-horizontal)', true);
  api.command('scopeViewToThis', 'Scope to This');
  api.command('inView', 'Run in Solution Explorer View');
  api.context('newSolutionExplorerView', kind('solution|solutionFolder|project|folder'), '7_nav@1.5');
  api.context('scopeViewToThis', `view =~ /^drloveSolutionExplorer[1-3]$/ && ${kind('solution|solutionFolder|project|folder')}`, '7_nav@1');
  const keys = [['rename', 'f2'], ['delete', 'delete', 'cmd+backspace'], ['copy', 'ctrl+c', 'cmd+c'], ['cut', 'ctrl+x', 'cmd+x'],
    ['paste', 'ctrl+v', 'cmd+v', 'drlove.canPaste'], ['properties', 'alt+enter', undefined, 'listHasSelectionOrFocus'],
    ['showProperties', 'f4', undefined, 'listHasSelectionOrFocus']];
  for (const n of views) {
    const view = `view == drloveSolutionExplorer${n}`;
    api.view({ id: `drloveSolutionExplorer${n}`, name: `Solution Explorer ${n + 1}`, when: `drlove.view${n}` });
    api.command(`showAllFilesView${n}`, 'Show All Files', '$(eye)');
    api.command(`hideAllFilesView${n}`, 'Hide Files Not in Project', '$(eye-closed)');
    api.command(`closeView${n}`, 'Close View', '$(close)');
    api.viewTitle({ command: `drlove.showAllFilesView${n}`, when: `${view} && !drlove.view${n}ShowAll`, group: 'navigation@4' });
    api.viewTitle({ command: `drlove.hideAllFilesView${n}`, when: `${view} && drlove.view${n}ShowAll`, group: 'navigation@4' });
    api.viewTitle({ command: 'drlove.refresh', when: view, group: 'navigation@6' });
    api.viewTitle({ command: `drlove.closeView${n}`, when: view, group: 'navigation@9' });
    // The tree editing keys act on the selection of the focused view.
    const focused = `focusedView == drloveSolutionExplorer${n} && !inputFocus`;
    for (const [command, key, mac, condition] of keys)
      api.keybinding({ command: 'drlove.inView', args: { view: n, command }, key, ...mac ? { mac } : {}, when: condition ? `${focused} && ${condition}` : focused });
  }
};
