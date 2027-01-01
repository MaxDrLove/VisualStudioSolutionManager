// Manifest contributions of the "integration" feature area (src/features/integration.ts): Open in Visual Studio, the Git
// submenu, the Pending Changes and Open Files filters, Attach to Process, Hot Reload, Diagnostic Tools and the C#
// refactorings (type rename with its file, Sync Namespaces). See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, not, and, V, dotnet, editable } = api;
  const vs = 'config.ms.visualStudioKeybindings';

  // Open in Visual Studio (Windows): files open with devenv /Edit, other items open their solution.
  api.command('openInVisualStudio', 'Open in Visual Studio', '$(link-external)');
  api.command('openSolutionInVisualStudio', 'Open Solution in Visual Studio', '$(link-external)', 'isWindows && ms.solutionLoaded');
  api.context('openInVisualStudio', `${kind('solution|project|unloaded|file|solutionFile|extraFile|fsFile')} && ${not('missing')} && isWindows`, '7_nav@2.5');
  api.title({ command: 'ms.openSolutionInVisualStudio', when: `${V} && ms.solutionLoaded && isWindows`, group: '1_solution@4' });

  // Developer Command Prompt and Developer PowerShell (Windows) in the folder of the item, and Open With... on files.
  api.command('openDeveloperCommandPrompt', 'Open Developer Command Prompt', '$(terminal-cmd)', 'isWindows && ms.solutionLoaded');
  api.command('openDeveloperPowerShell', 'Open Developer PowerShell', '$(terminal-powershell)', 'isWindows && ms.solutionLoaded');
  api.context('openDeveloperCommandPrompt', `${kind('solution|solutionFolder|project|unloaded|folder|fsFolder')} && isWindows`, '7_nav@3.1');
  api.context('openDeveloperPowerShell', `${kind('solution|solutionFolder|project|unloaded|folder|fsFolder')} && isWindows`, '7_nav@3.2');
  api.command('openWith', 'Open With...');
  api.context('openWith', `${kind('file|solutionFile|extraFile|fsFile')} && ${not('missing')}`, 'navigation@2');

  // Git submenu, while the Git extension has an open repository (ms.git).
  api.submenu('ms.git', 'Git');
  api.command('gitCommit', 'Commit or Stash...');
  api.command('gitUndo', 'Undo Changes...');
  api.command('gitStage', 'Stage');
  api.command('gitUnstage', 'Unstage');
  api.command('gitHistory', 'View History...');
  api.command('gitCompare', 'Compare with Unmodified...');
  api.command('gitBlame', 'Annotate (Blame)');
  api.item({ submenu: 'ms.git', when: and(`ms.git && ${kind('solution|solutionFolder|project|unloaded|folder|file|solutionFile|extraFile|fsFolder|fsFile')}`), group: '7_nav@5' });
  const oneFile = `${kind('solution|project|unloaded|file|solutionFile|extraFile|fsFile')} && ${not('missing')}`;
  api.menu('ms.git', 'gitCommit', undefined, '1@1');
  api.menu('ms.git', 'gitUndo', undefined, '1@2');
  api.menu('ms.git', 'gitStage', undefined, '2@1');
  api.menu('ms.git', 'gitUnstage', undefined, '2@2');
  api.menu('ms.git', 'gitHistory', undefined, '3@1');
  api.menu('ms.git', 'gitCompare', oneFile, '3@2');
  api.menu('ms.git', 'gitBlame', oneFile, '3@3');

  // Filter button of the title bar: Pending Changes Filter (Ctrl+[, P) and Open Files Filter (Ctrl+[, O), with a check mark
  // on the active one, plus a Clear Filter button while a filter is active.
  api.submenu('ms.filter', 'Filter', '$(filter)');
  api.command('filterPendingChanges', 'Pending Changes Filter', '$(git-commit)', 'ms.solutionLoaded', { toggled: 'ms.treeFilter == pending' });
  api.command('filterOpenFiles', 'Open Files Filter', '$(files)', 'ms.solutionLoaded', { toggled: 'ms.treeFilter == open' });
  api.command('filterErrors', 'Errors Only Filter', '$(error)', 'ms.solutionLoaded', { toggled: 'ms.treeFilter == errors' });
  api.command('clearFilter', 'Clear Filter', '$(filter-filled)', 'ms.treeFilter');
  api.title({ submenu: 'ms.filter', when: `${V} && ms.solutionLoaded`, group: 'navigation@3.5' });
  api.title({ command: 'ms.clearFilter', when: `${V} && ms.treeFilter`, group: 'navigation@3.6' });
  api.menu('ms.filter', 'filterPendingChanges', 'ms.git', '1@1');
  api.menu('ms.filter', 'filterOpenFiles', undefined, '1@2');
  api.menu('ms.filter', 'filterErrors', undefined, '1@3');
  const tree = `${vs} && focusedView == msSolutionExplorer && !inputFocus`;
  api.keybinding({ command: 'ms.filterPendingChanges', key: 'ctrl+[ p', when: `${tree} && ms.git` });
  api.keybinding({ command: 'ms.filterOpenFiles', key: 'ctrl+[ o', when: tree });

  // Attach to Process (Ctrl+Alt+P) and Reattach to Process (Shift+Alt+P), like the Debug menu of Visual Studio.
  api.command('attachToProcess', 'Attach to Process...', '$(debug-alt)', true);
  api.command('reattachToProcess', 'Reattach to Process', '$(debug-restart)', true);
  api.title({ command: 'ms.attachToProcess', when: V, group: '3_build@5' });
  api.keybinding({ command: 'ms.attachToProcess', key: 'ctrl+alt+p', when: vs });
  api.keybinding({ command: 'ms.reattachToProcess', key: 'shift+alt+p', when: vs });

  // Diagnostic Tools (Ctrl+Alt+F2 in Visual Studio): .NET counters, CPU usage and memory usage of a running .NET process.
  // On Linux, where Ctrl+Alt+F2 switches to another virtual console, Ctrl+Shift+Alt+F2.
  api.command('diagnosticTools', 'Diagnostic Tools...', '$(pulse)', true);
  api.title({ command: 'ms.diagnosticTools', when: V, group: '3_build@5.5' });
  api.keybinding({ command: 'ms.diagnosticTools', key: 'ctrl+alt+f2', when: `${vs} && !isLinux` });
  api.keybinding({ command: 'ms.diagnosticTools', key: 'ctrl+shift+alt+f2', when: `${vs} && isLinux` });

  // Dumps: Create Dump File (Visual Studio's Save Dump As, Task Manager's Create dump file) and the Dump Summary designer
  // (Visual Studio's Minidump File Summary), the default editor of dump files that VS Code cannot show otherwise.
  api.command('createDump', 'Create Dump File...', '$(file-binary)', true);
  api.command('openDump', 'Open Dump File...', undefined, true);
  api.title({ command: 'ms.createDump', when: V, group: '3_build@5.6' });
  api.customEditor({ viewType: 'ms.dumpSummary', displayName: 'Dump Summary', filenamePattern: ['*.dmp', '*.mdmp', '*.hdmp'], priority: 'default' });

  // All-in-One Search (Ctrl+Q, Visual Studio 2022 and later): files, types, members and features in one box. On Linux,
  // where Ctrl+Q quits VS Code, Ctrl+Alt+Q.
  api.command('allInOneSearch', 'All-in-One Search...', '$(search-fuzzy)', true);
  api.title({ command: 'ms.allInOneSearch', when: V, group: '5_view@0.5' });
  api.keybinding({ command: 'ms.allInOneSearch', key: 'ctrl+q', when: `${vs} && !isLinux` });
  api.keybinding({ command: 'ms.allInOneSearch', key: 'ctrl+alt+q', when: `${vs} && isLinux` });

  // Preview Selected Items (Visual Studio's Solution Explorer button): the selected file opens in the preview tab.
  api.setting('previewSelectedItems', {
    type: 'boolean', default: false,
    description: 'Open the file selected in Solution Explorer (with the mouse or the arrow keys) in the preview tab, without leaving Solution Explorer, like Visual Studio\'s "Preview Selected Items" button.'
  });
  api.command('previewSelectedItems', 'Preview Selected Items', '$(open-preview)', true, { toggled: 'config.ms.previewSelectedItems' });
  api.title({ command: 'ms.previewSelectedItems', when: V, group: '5_view@2' });

  // Hot Reload with dotnet watch: Start with Hot Reload (startup projects, or a .NET project from its context menu), then
  // while a session runs Apply Code Changes (Alt+F10, the flame button), Restart Application (Ctrl+Shift+F5) and
  // Stop Application (Shift+F5), outside debug sessions like in Visual Studio.
  const active = 'ms.hotReloadActive';
  api.command('hotReloadStartup', 'Start with Hot Reload', '$(flame)', 'ms.startupDefined');
  api.command('hotReloadProject', 'Debug: Start with Hot Reload', '$(flame)');
  api.command('hotReloadApply', 'Apply Code Changes', '$(flame)', active);
  api.command('hotReloadRestart', 'Restart Application', '$(debug-restart)', active);
  api.command('hotReloadStop', 'Stop Application', '$(debug-stop)', active);
  api.context('hotReloadProject', `${kind('project')} && ${dotnet}`, '2_debug@3.5');
  api.title({ command: 'ms.hotReloadApply', when: `${V} && ${active}`, group: 'navigation@2.1' });
  api.title({ command: 'ms.hotReloadStop', when: `${V} && ${active}`, group: 'navigation@2.2' });
  api.title({ command: 'ms.hotReloadStartup', when: `${V} && ms.startupDefined && !${active}`, group: '3_build@1.5' });
  api.title({ command: 'ms.hotReloadRestart', when: `${V} && ${active}`, group: '3_build@1.6' });
  api.keybinding({ command: 'ms.hotReloadApply', key: 'alt+f10', when: `${vs} && ${active}` });
  api.keybinding({ command: 'ms.hotReloadRestart', key: 'ctrl+shift+f5', when: `${vs} && ${active} && !inDebugMode` });
  api.keybinding({ command: 'ms.hotReloadStop', key: 'shift+f5', when: `${vs} && ${active} && !inDebugMode` });

  // C# refactorings through the C# extension: renaming a .cs file named after its type offers to rename the type and its
  // references (Visual Studio's "Prompt for symbolic renaming when renaming files" option), and Sync Namespaces changes
  // the namespaces of a C# project or folder to match the folder structure.
  api.command('syncNamespaces', 'Sync Namespaces', '$(symbol-namespace)');
  api.context('syncNamespaces', `${kind('project|folder')} && ${flag('cs')} && ${editable}`, '4_manage@7');
  api.setting('promptForSymbolicRename', { type: 'boolean', default: true,
    description: 'When a C# file is renamed in Solution Explorer and it declares a type with the same name, ask whether to rename the type and its references too (needs the C# extension), like Visual Studio\'s "Prompt for symbolic renaming when renaming files" option.' });
};
