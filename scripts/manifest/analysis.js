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

  // Analyze and Code Cleanup submenu of projects
  api.menu('drlove.analyzeMenu', 'manageAnalyzers', `${kind('project')} && ${managed}`, '1_analyzers@1');
  api.menu('drlove.analyzeMenu', 'sourceGenerators', `${kind('project')} && ${managed}`, '1_analyzers@2');
  // Add submenu (Visual Studio: Add > Analyzer..., Add > New EditorConfig)
  api.menu('drlove.add', 'addAnalyzer', `${kind('project')} && ${editable} && ${managed}`, '2@5');
  api.menu('drlove.add', 'newEditorConfig', `${kind('solution|project|folder')} && ${editable}`, '3@1');
  api.menu('drlove.add', 'newEmptyEditorConfig', `${kind('solution|project|folder')} && ${editable}`, '3@2');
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
  api.menu('drlove.projectTools', 'manageAnalyzers', `${kind('project')} && ${managed}`, '2_analysis@1');
  api.menu('drlove.projectTools', 'sourceGenerators', `${kind('project')} && ${managed}`, '2_analysis@2');

  api.customEditor({ viewType: 'drlove.editorConfig', displayName: 'EditorConfig Designer', filenamePattern: ['.editorconfig', '*.globalconfig'], priority: 'option' });
  api.customEditor({ viewType: 'drlove.ruleSet', displayName: 'Code Analysis Rule Set Editor', filenamePattern: '*.ruleset', priority: 'default' });
};
