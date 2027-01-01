// Manifest contributions of the Folder Projects view (src/folders.ts, src/views/FolderProjects.ts): CMake, Meson, Ninja
// and Make projects of the workspace folders, their commands, menus, settings, keyboard shortcut and activation events.
// See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const F = 'view == msFolderProjects';
  const project = 'viewItem =~ /^folderProject\\b/';
  const target = 'viewItem =~ /^folderTarget\\b/';
  const configurable = 'viewItem =~ /^folderProject\\b.*\\bconfigurable\\b/';
  const configuredCMake = 'viewItem =~ /^folderProject cmake\\b.*\\bconfigured\\b/';
  const runnable = 'viewItem =~ /^folderTarget\\b.*\\brunnable\\b/';
  const item = (command, when, group) => api.item({ command: `ms.${command}`, when: `${F} && ${when}`, group });

  api.view({ id: 'msFolderProjects', name: 'Folder Projects', when: 'ms.folderProjects' });
  for (const file of ['CMakeLists.txt', '*/CMakeLists.txt', 'CMakePresets.json', 'meson.build', 'build.ninja', 'Makefile', 'makefile', 'GNUmakefile'])
    api.activation(`workspaceContains:${file}`);

  api.command('folderRefresh', 'Refresh Folder Projects', '$(refresh)', true);
  api.command('folderConfigure', 'Configure', '$(gear)');
  api.command('folderBuild', 'Build', '$(tools)');
  api.command('folderRebuild', 'Rebuild');
  api.command('folderClean', 'Clean');
  api.command('folderTest', 'Run Tests', '$(beaker)');
  api.command('folderBuildTarget', 'Build Target', '$(tools)');
  api.command('folderDebug', 'Start Debugging', '$(debug-start)');
  api.command('folderRun', 'Start Without Debugging', '$(run)');
  api.command('folderSelectConfiguration', 'Select Folder Project Configuration...', '$(settings)', true);
  api.command('folderDeleteCache', 'Delete Cache and Reconfigure');
  api.command('folderOpenBuildFile', 'Open Build File', '$(go-to-file)');
  api.command('folderEditPresets', 'Edit CMake Presets...', '$(json)');
  api.command('newCMakeProject', 'New CMake Project...', '$(new-folder)', true);
  // CMake Presets editor: Open With... on the presets files, "Edit CMake Presets..." on CMake projects.
  api.customEditor({ viewType: 'ms.cmakePresets', displayName: 'CMake Presets Editor', filenamePattern: ['CMakePresets.json', 'CMakeUserPresets.json'], priority: 'option' });

  api.title({ command: 'ms.cancelBuild', when: `${F} && ms.building`, group: 'navigation@0' });
  api.title({ command: 'ms.folderRefresh', when: F, group: 'navigation@2' });
  api.title({ command: 'ms.newCMakeProject', when: F, group: '0_new@1' });
  api.title({ command: 'ms.showTools', when: F, group: '1_tools@1' });

  item('folderBuild', `${project} && !ms.building`, 'inline@1');
  item('folderBuild', project, '1_build@1');
  item('folderRebuild', project, '1_build@2');
  item('folderClean', project, '1_build@3');
  item('folderTest', project, '1_build@4');
  item('folderConfigure', configurable, '2_config@1');
  item('folderSelectConfiguration', configurable, '2_config@2');
  item('folderDeleteCache', configuredCMake, '2_config@3');
  item('folderEditPresets', 'viewItem =~ /^folderProject cmake\\b/', '2_config@4');
  item('folderOpenBuildFile', `${project} || ${F} && ${target}`, '3_nav@1');
  item('folderDebug', runnable, 'inline@1');
  item('folderRun', runnable, 'inline@2');
  item('folderBuildTarget', `${target} && !ms.building`, 'inline@3');
  item('folderBuildTarget', target, '1_build@1');
  item('folderDebug', runnable, '2_debug@1');
  item('folderRun', runnable, '2_debug@2');

  // Visual Studio's Ctrl+Shift+B in Open Folder mode, when no solution is loaded.
  api.keybinding({ command: 'ms.folderBuild', key: 'ctrl+shift+b', mac: 'cmd+shift+b',
    when: 'config.ms.visualStudioKeybindings && ms.folderProjects && !ms.solutionLoaded && !ms.building' });

  const tool = (name, label, folders) => api.setting(`${name}Path`, { type: 'string', default: '', scope: 'machine-overridable',
    description: `Path of ${label}. Empty: ${folders}.` });
  tool('cmake', 'cmake (ctest is taken from the same folder)', 'PATH, then the CMake bundled with Visual Studio, then the standard install folder');
  tool('ninja', 'ninja', 'PATH, then the Ninja bundled with Visual Studio');
  tool('make', 'GNU make (make, gmake or mingw32-make)', 'PATH, then MSYS2 and GnuWin32 on Windows');
  tool('meson', 'meson', 'PATH, then the standard install folder');
  api.setting('cmakeGenerator', { type: 'string', default: '', examples: ['Ninja', 'Ninja Multi-Config', 'Visual Studio 18 2026', 'Visual Studio 17 2022', 'Unix Makefiles'],
    description: 'CMake generator of new build folders. Empty: the CMake default (Visual Studio on Windows, Unix Makefiles elsewhere). Existing build folders keep their generator.' });
};
