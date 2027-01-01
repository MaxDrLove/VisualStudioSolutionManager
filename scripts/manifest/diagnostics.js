// Manifest contributions of the "diagnostics" feature area (src/features/diagnostics.ts): commands, context menu and submenu
// entries, designers (customEditors) and settings. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind } = api;
  api.command('projectLoadDiagnostics', 'Project Load Diagnostics...', undefined, true);
  api.command('designTimeInspector', 'Design-Time Build Inspector...');
  api.command('compatibilityChecker', 'Project Compatibility Checker...', undefined, true);
  api.command('buildWithBinaryLog', 'Build with Binary Log', undefined, true);
  api.command('openBinaryLog', 'Open Binary Log...', undefined, true);

  // "Analyze and Code Cleanup" submenu of solutions and projects
  api.menu('ms.analyzeMenu', 'projectLoadDiagnostics', kind('solution|project'), '2_diagnostics@1');
  api.menu('ms.analyzeMenu', 'designTimeInspector', kind('project'), '2_diagnostics@2');
  api.menu('ms.analyzeMenu', 'compatibilityChecker', kind('solution'), '2_diagnostics@3');
  api.menu('ms.analyzeMenu', 'buildWithBinaryLog', kind('solution|project'), '3_binlog@1');
  api.menu('ms.analyzeMenu', 'openBinaryLog', kind('solution|project'), '3_binlog@2');

  // MSBuild Structured Log Viewer: the default editor of *.binlog files (VS Code cannot show these binary files otherwise)
  api.customEditor({ viewType: 'ms.binlog', displayName: 'MSBuild Structured Log Viewer', filenamePattern: '*.binlog', priority: 'default' });
};
