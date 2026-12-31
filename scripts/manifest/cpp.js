// Manifest contributions of the "cpp" feature area (src/features/cpp.ts): commands, context menu and submenu
// entries, designers (customEditors) and settings. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, cpp, editable } = api;
  api.command('cppPropertyManager', 'Property Manager...', '$(layers)');
  api.command('cppFilters', 'Edit Filters...', '$(filter)');
  api.command('cppPrecompiledHeaders', 'Precompiled Headers...', '$(file-binary)');
  api.command('cppPchDiagnostics', 'Precompiled Header Diagnostics', '$(warning)');
  api.command('cppModules', 'C++ Modules...', '$(symbol-module)');
  api.command('cppNewModule', 'Module Interface Unit (.ixx)...', '$(new-file)');
  api.command('cppBuildCustomizations', 'Build Customizations...', '$(extensions)');
  api.command('cppCustomBuildTool', 'Custom Build Tool...', '$(tools)');
  api.command('cppRetarget', 'Retarget Projects...', '$(arrow-up)', true);
  api.command('cppToolsets', 'C++ Toolsets', '$(server-environment)', true);

  // C++ project: Project Tools submenu, Retarget Projects at the top level (like Visual Studio).
  const project = `${kind('project')} && ${cpp} && ${editable}`;
  api.menu('drlove.projectTools', 'cppPropertyManager', project, '3_cpp@1');
  api.menu('drlove.projectTools', 'cppFilters', project, '3_cpp@2');
  api.menu('drlove.projectTools', 'cppPrecompiledHeaders', project, '3_cpp@3');
  api.menu('drlove.projectTools', 'cppModules', project, '3_cpp@4');
  api.menu('drlove.projectTools', 'cppBuildCustomizations', project, '3_cpp@5');
  api.menu('drlove.projectTools', 'cppCustomBuildTool', project, '3_cpp@6');
  api.menu('drlove.projectTools', 'cppToolsets', project, '3_cpp@7');
  api.menu('drlove.analyzeMenu', 'cppPchDiagnostics', project, '3_cpp@1');
  api.menu('drlove.add', 'cppNewModule', project, '1@5');
  api.context('cppRetarget', project, '5_settings@5');
  api.context('cppRetarget', kind('solution'), '2_config@6');
  // C++ filters and files.
  api.context('cppFilters', `${kind('folder')} && ${flag('filter')} && ${editable}`, '9_properties@3');
  api.context('cppCustomBuildTool', `${kind('file')} && ${cpp} && ${editable} && ${flag('present')}`, '9_properties@2');
};
