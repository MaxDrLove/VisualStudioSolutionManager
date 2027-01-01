// Manifest contributions of the "projects" feature area (src/features/projects.ts): commands, context menu and submenu
// entries, designers (customEditors) and settings. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, not, editable, dotnet } = api;
  api.command('targetFrameworks', 'Target Frameworks...', '$(versions)');
  api.command('projectSdk', 'Project SDK Manager...', '$(tools)');
  api.command('buildEvents', 'Build Events...', '$(terminal)');
  api.command('launchProfiles', 'Launch Profiles...', '$(debug-alt)');
  api.command('itemTypes', 'Item Types...', '$(list-tree)');
  api.command('customBuildActions', 'Custom Build Actions...', '$(symbol-enum)');
  api.command('projectCapabilities', 'Project Capabilities...', '$(checklist)');
  api.command('projectOverview', 'Project Overview', '$(info)');
  api.command('itemMetadata', 'Item Metadata...', '$(tag)');

  // "Project Tools" submenu of projects (shown for the solution too, where these entries are hidden).
  const project = `${kind('project')} && ${editable}`;
  const msbuild = `${project} && ${flag('cs|vb|fs|cpp|other')}`;
  api.menu('ms.projectTools', 'targetFrameworks', `${project} && ${dotnet}`, '1_project@1');
  api.menu('ms.projectTools', 'projectSdk', `${project} && ${dotnet}`, '1_project@2');
  api.menu('ms.projectTools', 'buildEvents', `${project} && ${flag('cs|vb|fs|cpp')}`, '1_project@3');
  api.menu('ms.projectTools', 'launchProfiles', `${project} && ${dotnet}`, '1_project@4');
  // Launch Profiles... next to Select Launch Profile and Open launchSettings.json (debug group of .NET projects).
  api.context('launchProfiles', `${project} && ${dotnet}`, '2_debug@4.5');
  api.menu('ms.projectTools', 'itemTypes', msbuild, '2_items@1');
  api.menu('ms.projectTools', 'customBuildActions', msbuild, '2_items@2');
  api.menu('ms.projectTools', 'projectCapabilities', msbuild, '3_info@1');
  api.menu('ms.projectTools', 'projectOverview', msbuild, '3_info@2');

  // Item Metadata: files and folders of MSBuild projects (several items of one project can be selected).
  api.context('itemMetadata', `${kind('file|folder')} && ${flag('cs|vb|fs|cpp|other')} && ${not('readonly')}`, '9_properties@3');
};
