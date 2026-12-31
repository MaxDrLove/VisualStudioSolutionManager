// Project system diagnostics ("Analyze and Code Cleanup" submenu, Property Pages tools, .binlog designer):
// - Project Load Diagnostics (solution or project): how each project loads (status, evaluation time, SDK resolution and
//   global.json, MSBuild instance and toolset, imports with conditions, evaluation errors, restore state, suggested fixes);
// - MSBuild Structured Log Viewer (designer for *.binlog) and "Build with Binary Log" (builds with -bl, then opens the log);
// - Design-Time Build Inspector (project): the evaluation as design-time builds see it and the design-time targets;
// - Project Compatibility Checker (solution): framework, package, SDK, targeting pack, toolset and platform compatibility.
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { buildRunner } from '../builds';
import { binaryLogPath } from '../core/Diagnostics';
import { l10n } from '../core/l10n';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { openWithDesigner, registerReadonlyEditor } from '../windows/editors';
import { binaryLogSpec } from './diagnostics/BinaryLogViewer';
import { compatibilityDiagnostics, openCompatibilityChecker } from './diagnostics/CompatibilityChecker';
import { openDesignTimeInspector } from './diagnostics/DesignTimeInspector';
import { openLoadDiagnostics } from './diagnostics/LoadDiagnostics';
import { needProject, registerFeature, registerProjectTool, Target } from './registry';

function needSolution(target: Target | undefined): Target {
  if (!target?.solution) throw new Error(l10n.t('Open a solution first.'));
  return target;
}

export function registerDiagnosticsFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  context.subscriptions.push(compatibilityDiagnostics());
  registerReadonlyEditor(context, explorer, 'drlove.binlog', uri => binaryLogSpec(explorer, uri));

  // The windows open without taking the explorer lock: their own actions take it when they change something.
  registerFeature(context, explorer, 'projectLoadDiagnostics', async target => {
    const { solution, project } = needSolution(target);
    await openLoadDiagnostics(explorer, solution, project);
  }, false);

  registerFeature(context, explorer, 'designTimeInspector', async target => {
    const { solution, project } = needProject(target);
    await openDesignTimeInspector(explorer, solution, project);
  }, false);

  registerFeature(context, explorer, 'compatibilityChecker', async target => {
    await openCompatibilityChecker(explorer, needSolution(target).solution);
  }, false);

  // Builds the project (or the solution) with -bl into obj/ (or the solution's .vs folder), then opens the log, also
  // when the build failed (that is when the log is the most useful). Resolves to the log path (undefined when cancelled).
  registerFeature(context, explorer, 'buildWithBinaryLog', async target => {
    const { solution, project } = needSolution(target);
    if (!buildRunner) throw new Error(l10n.t('Builds are not available.'));
    const log = project ? binaryLogPath(project, 'project') : binaryLogPath(solution, 'solution');
    let failure: unknown;
    try {
      if (!await buildRunner(solution, project, 'Build', { binaryLog: log })) return undefined;
    } catch (error) {
      failure = error;
    }
    if (fs.existsSync(log)) await openWithDesigner(log, 'drlove.binlog');
    if (failure) throw failure;
    return log;
  });

  // Opens a .binlog file: the file passed as target, or one chosen in a file dialog.
  registerFeature(context, explorer, 'openBinaryLog', async target => {
    let file = target?.file && /\.binlog$/i.test(target.file) ? target.file : undefined;
    if (!file) {
      const chosen = await vscode.window.showOpenDialog({
        canSelectMany: false, openLabel: l10n.t('Open'), title: l10n.t('Open Binary Log'),
        filters: { [l10n.t('MSBuild binary logs')]: ['binlog'] }
      });
      file = chosen?.[0]?.fsPath;
    }
    if (file) await openWithDesigner(file, 'drlove.binlog');
    return file;
  }, false);

  registerProjectTool({ command: 'projectLoadDiagnostics', label: l10n.t('Project Load Diagnostics...'), applies: () => true });
  registerProjectTool({ command: 'designTimeInspector', label: l10n.t('Design-Time Build Inspector...'), applies: () => true });
  registerProjectTool({ command: 'buildWithBinaryLog', label: l10n.t('Build with Binary Log'), applies: () => true });
}
