// Manifest contributions of the "resources" feature area (src/features/resources.ts): commands, context menu and submenu
// entries, designers (customEditors) and settings. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, editable, cpp, dotnet, V } = api;

  // Designers: Visual Studio opens .resx and .settings files in their designer; the resource script and manifest
  // designers are offered with "Open With..." (and the commands below) so .rc/.manifest still open as text by default.
  api.customEditor({ viewType: 'ms.resxEditor', displayName: 'Managed Resources Editor', filenamePattern: '*.resx' });
  api.customEditor({ viewType: 'ms.settingsEditor', displayName: 'Settings Designer', filenamePattern: '*.settings' });
  api.customEditor({ viewType: 'ms.resourceEditor', displayName: 'Resource Editor', filenamePattern: ['*.rc', '*.rc2'], priority: 'option' });
  api.customEditor({ viewType: 'ms.manifestEditor', displayName: 'Manifest Editor', filenamePattern: '*.manifest', priority: 'option' });

  api.command('resourceView', 'Resource View', '$(file-media)');
  api.command('openResourceEditor', 'Open With Resource Editor');
  api.command('openManifestEditor', 'Open With Manifest Editor');
  api.command('localizationManager', 'Localization Manager...', '$(globe)');
  api.command('addApplicationManifest', 'Application Manifest File...');
  api.command('assemblyInformation', 'Assembly Information...');
  api.command('signing', 'Signing...', '$(key)');
  api.command('runCustomTool', 'Run Custom Tool', undefined, 'ms.solutionLoaded');
  api.command('transformAllTemplates', 'Transform All T4 Templates', undefined, 'ms.solutionLoaded');

  // Run Custom Tool: project items whose Custom Tool (Generator metadata) is set (.resx, .settings, .tt, MSBuild:Target).
  api.context('runCustomTool', `${kind('file')} && ${flag('customTool')} && ${flag('present')}`, '1_build@2');

  // Resource scripts (ResourceCompile items) and C++ projects: Resource View and the resource designer.
  const resourceScript = `${kind('file')} && ${flag('ResourceCompile')} && ${flag('present')}`;
  api.context('openResourceEditor', resourceScript, 'navigation@2');
  api.context('resourceView', `${resourceScript} || ${V} && ${kind('project')} && ${cpp}`, '4_manage@5');
  api.context('openResourceEditor', `${kind('project')} && ${cpp}`, '4_manage@6');
  // C++ Manifest items (Manifest Tool).
  api.context('openManifestEditor', `${kind('file')} && ${flag('Manifest')} && ${flag('present')}`, 'navigation@2');
  // .resx files of .NET projects: Localization Manager (one column per culture).
  api.context('localizationManager', `${kind('file')} && ${flag('EmbeddedResource')} && ${flag('present')} && ${dotnet}`, '4_manage@5');

  // Add > Application Manifest File (VS: Add > New Item > Application Manifest File).
  api.menu('ms.add', 'addApplicationManifest', `${kind('project|folder')} && ${editable} && ${flag('cs|vb|fs|cpp')}`, '1@5');
  // Project Tools: the Application > Assembly Information... dialog and the Signing page of .NET projects.
  api.menu('ms.projectTools', 'assemblyInformation', `${kind('project')} && ${editable} && ${dotnet}`, '3@1');
  api.menu('ms.projectTools', 'signing', `${kind('project')} && ${editable} && ${dotnet}`, '3@2');
};
