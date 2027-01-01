// Manifest contributions of the "analysis" feature area (src/features/analysis.ts): commands, context menu and submenu
// entries, designers (customEditors) and settings. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, not, editable, V } = api;
  const managed = flag('cs|vb');
  api.command('manageAnalyzers', 'Manage Analyzers...', '$(checklist)');
  api.command('sourceGenerators', 'Source Generators...', '$(symbol-event)');
  api.command('addAnalyzer', 'Analyzer...');
  api.command('newEditorConfig', 'New EditorConfig');
  api.command('newEmptyEditorConfig', 'New EditorConfig (Empty)');
  api.command('openEditorConfigDesigner', 'Open EditorConfig Designer', '$(settings-gear)');
  api.command('migrateRuleSet', 'Migrate to .globalconfig');
  api.command('codeCleanup', 'Run Code Cleanup', '$(sparkle)', 'ms.solutionLoaded');
  api.command('removeUnusedReferences', 'Remove Unused References...', '$(references)');

  // Remove Unused References... (Visual Studio: project and Dependencies node menus, next to Manage NuGet Packages...)
  api.context('removeUnusedReferences', `${kind('project|dependencies')} && ${managed} && ${editable}`, '4_manage@3.5');

  // Analyze and Code Cleanup submenu: Run Code Cleanup (dotnet format) of solutions and C# / Visual Basic projects
  api.menu('ms.analyzeMenu', 'codeCleanup', `${kind('solution')} || ${kind('project')} && ${managed}`, '0_cleanup@1');
  // Analyze and Code Cleanup submenu of projects
  api.menu('ms.analyzeMenu', 'manageAnalyzers', `${kind('project')} && ${managed}`, '1_analyzers@1');
  api.menu('ms.analyzeMenu', 'sourceGenerators', `${kind('project')} && ${managed}`, '1_analyzers@2');
  api.menu('ms.analyzeMenu', 'removeUnusedReferences', `${kind('project')} && ${managed} && ${editable}`, '1_analyzers@3');
  // Add submenu (Visual Studio: Add > Analyzer..., Add > New EditorConfig)
  api.menu('ms.add', 'addAnalyzer', `${kind('project')} && ${editable} && ${managed}`, '2@5');
  api.menu('ms.add', 'newEditorConfig', `${kind('solution|project|folder')} && ${editable}`, '3@1');
  api.menu('ms.add', 'newEmptyEditorConfig', `${kind('solution|project|folder')} && ${editable}`, '3@2');
  // Dependencies node and its Analyzers group
  const analyzersNode = `${kind('dependencies')} && ${managed} || ${V} && ${kind('group')} && ${flag('Analyzer')} && ${managed}`;
  api.context('addAnalyzer', `${kind('dependencies')} && ${managed} && ${editable} || ${V} && ${kind('group')} && ${flag('Analyzer')} && ${managed} && ${editable}`, '3_add@5');
  api.context('manageAnalyzers', analyzersNode, '4_manage@4');
  api.context('sourceGenerators', analyzersNode, '4_manage@5');
  // Files: .editorconfig / .globalconfig designer, rule set migration
  const present = `${kind('file|solutionFile|extraFile')} && ${not('missing')}`;
  api.context('openEditorConfigDesigner', `${present} && resourceFilename =~ /^\\.editorconfig$|\\.globalconfig$/i`, 'navigation@2');
  api.context('migrateRuleSet', `${present} && resourceExtname =~ /^\\.ruleset$/i`, '4_manage@4');

  // Property Pages > Tools (registerProjectTool) are also reachable from this submenu
  api.menu('ms.projectTools', 'manageAnalyzers', `${kind('project')} && ${managed}`, '2_analysis@1');
  api.menu('ms.projectTools', 'sourceGenerators', `${kind('project')} && ${managed}`, '2_analysis@2');

  api.customEditor({ viewType: 'ms.editorConfig', displayName: 'EditorConfig Designer', filenamePattern: ['.editorconfig', '*.globalconfig'], priority: 'option' });
  api.customEditor({ viewType: 'ms.ruleSet', displayName: 'Code Analysis Rule Set Editor', filenamePattern: '*.ruleset', priority: 'default' });

  // Class View (View > Class View, Ctrl+Shift+C) and Object Browser (View > Object Browser, Ctrl+Alt+J) of the C# and
  // Visual Basic projects: Go To Definition and Find All References on source symbols, Browse Definition opens the
  // Object Browser on the symbol.
  const vs = 'config.ms.visualStudioKeybindings';
  const C = 'view == msClassView';
  api.view({ id: 'msClassView', name: 'Class View', when: 'ms.solutionLoaded', visibility: 'collapsed' });
  api.command('classView', 'Class View', '$(symbol-class)', 'ms.solutionLoaded');
  api.command('objectBrowser', 'Object Browser...', '$(library)', 'ms.solutionLoaded');
  api.command('refreshClassView', 'Refresh Class View', '$(refresh)');
  api.command('classViewGoToDefinition', 'Go To Definition', '$(go-to-file)');
  api.command('classViewFindReferences', 'Find All References', '$(references)');
  api.command('classViewBrowseDefinition', 'Browse Definition', '$(library)');
  api.command('classViewCopyName', 'Copy Full Name', '$(copy)');
  api.viewTitle({ command: 'ms.objectBrowser', when: C, group: 'navigation@1' });
  api.viewTitle({ command: 'ms.refreshClassView', when: C, group: 'navigation@2' });
  api.item({ command: 'ms.classViewGoToDefinition', when: `${C} && viewItem =~ /^class(Type|Member|Link)\\b.*\\blocated\\b/`, group: '1_nav@1' });
  api.item({ command: 'ms.classViewBrowseDefinition', when: `${C} && viewItem =~ /^class(Project|Assembly|Type|Member)\\b|^classLink\\b.*\\bbrowsable\\b/`, group: '1_nav@2' });
  api.item({ command: 'ms.classViewFindReferences', when: `${C} && viewItem =~ /^class(Type|Member) located\\b/`, group: '1_nav@3' });
  api.item({ command: 'ms.classViewCopyName', when: `${C} && viewItem =~ /^class(Project|Assembly|Namespace|Type|Member|Link)\\b/`, group: '9_copy@1' });
  api.title({ command: 'ms.classView', when: `${V} && ms.solutionLoaded`, group: '5_view@3' });
  api.title({ command: 'ms.objectBrowser', when: `${V} && ms.solutionLoaded`, group: '5_view@4' });
  api.keybinding({ command: 'ms.classView', key: 'ctrl+shift+c', when: `${vs} && ms.solutionLoaded` });
  api.keybinding({ command: 'ms.objectBrowser', key: 'ctrl+alt+j', when: `${vs} && ms.solutionLoaded` });
};
