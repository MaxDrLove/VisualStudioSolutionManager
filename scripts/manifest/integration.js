// Manifest contributions of the "integration" feature area (src/features/integration.ts): Open in Visual Studio, the Git
// submenu, the Pending Changes and Open Files filters, and Attach to Process. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, not, and, V } = api;
  const vs = 'config.drlove.visualStudioKeybindings';

  // Open in Visual Studio (Windows): files open with devenv /Edit, other items open their solution.
  api.command('openInVisualStudio', 'Open in Visual Studio', '$(link-external)');
  api.command('openSolutionInVisualStudio', 'Open Solution in Visual Studio', '$(link-external)', 'isWindows && drlove.solutionLoaded');
  api.context('openInVisualStudio', `${kind('solution|project|unloaded|file|solutionFile|extraFile')} && ${not('missing')} && isWindows`, '7_nav@2.5');
  api.title({ command: 'drlove.openSolutionInVisualStudio', when: `${V} && drlove.solutionLoaded && isWindows`, group: '1_solution@4' });

  // Git submenu, while the Git extension has an open repository (drlove.git).
  api.submenu('drlove.git', 'Git');
  api.command('gitCommit', 'Commit or Stash...');
  api.command('gitUndo', 'Undo Changes...');
  api.command('gitStage', 'Stage');
  api.command('gitUnstage', 'Unstage');
  api.command('gitHistory', 'View History...');
  api.command('gitCompare', 'Compare with Unmodified...');
  api.command('gitBlame', 'Annotate (Blame)');
  api.item({ submenu: 'drlove.git', when: and(`drlove.git && ${kind('solution|solutionFolder|project|unloaded|folder|file|solutionFile|extraFile')}`), group: '7_nav@5' });
  const oneFile = `${kind('solution|project|unloaded|file|solutionFile|extraFile')} && ${not('missing')}`;
  api.menu('drlove.git', 'gitCommit', undefined, '1@1');
  api.menu('drlove.git', 'gitUndo', undefined, '1@2');
  api.menu('drlove.git', 'gitStage', undefined, '2@1');
  api.menu('drlove.git', 'gitUnstage', undefined, '2@2');
  api.menu('drlove.git', 'gitHistory', undefined, '3@1');
  api.menu('drlove.git', 'gitCompare', oneFile, '3@2');
  api.menu('drlove.git', 'gitBlame', oneFile, '3@3');

  // Filter button of the title bar: Pending Changes Filter (Ctrl+[, P) and Open Files Filter (Ctrl+[, O), with a check mark
  // on the active one, plus a Clear Filter button while a filter is active.
  api.submenu('drlove.filter', 'Filter', '$(filter)');
  api.command('filterPendingChanges', 'Pending Changes Filter', '$(git-commit)', 'drlove.solutionLoaded', { toggled: 'drlove.treeFilter == pending' });
  api.command('filterOpenFiles', 'Open Files Filter', '$(files)', 'drlove.solutionLoaded', { toggled: 'drlove.treeFilter == open' });
  api.command('clearFilter', 'Clear Filter', '$(filter-filled)', 'drlove.treeFilter');
  api.title({ submenu: 'drlove.filter', when: `${V} && drlove.solutionLoaded`, group: 'navigation@3.5' });
  api.title({ command: 'drlove.clearFilter', when: `${V} && drlove.treeFilter`, group: 'navigation@3.6' });
  api.menu('drlove.filter', 'filterPendingChanges', 'drlove.git', '1@1');
  api.menu('drlove.filter', 'filterOpenFiles', undefined, '1@2');
  const tree = `${vs} && focusedView == drloveSolutionExplorer && !inputFocus`;
  api.keybinding({ command: 'drlove.filterPendingChanges', key: 'ctrl+[ p', when: `${tree} && drlove.git` });
  api.keybinding({ command: 'drlove.filterOpenFiles', key: 'ctrl+[ o', when: tree });

  // Attach to Process (Ctrl+Alt+P) and Reattach to Process (Shift+Alt+P), like the Debug menu of Visual Studio.
  api.command('attachToProcess', 'Attach to Process...', '$(debug-alt)', true);
  api.command('reattachToProcess', 'Reattach to Process', '$(debug-restart)', true);
  api.title({ command: 'drlove.attachToProcess', when: V, group: '3_build@5' });
  api.keybinding({ command: 'drlove.attachToProcess', key: 'ctrl+alt+p', when: vs });
  api.keybinding({ command: 'drlove.reattachToProcess', key: 'shift+alt+p', when: vs });
};
