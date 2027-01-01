// Code analysis: source generators, Roslyn analyzers, EditorConfig, rule sets.
// - Source Generators explorer and Analyzers manager windows per C# / Visual Basic project (Analyze and Code Cleanup
//   submenu, Dependencies node, Property Pages tools);
// - EditorConfig designer (.editorconfig, *.globalconfig; "Open With") and Add > New EditorConfig;
// - Code Analysis rule set designer (*.ruleset) and Migrate to .globalconfig;
// - Remove Unused References... of C# / Visual Basic SDK-style projects (project and Dependencies node menus);
// - Class View (tree view) and Object Browser (window) of C# / Visual Basic projects and the assemblies they reference.
// The .NET helper actions are in core/Features/AnalysisFeatures.cs (Roslyn loaded from the installed SDK).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke } from '../core/SolutionParser';
import { checkSaved } from '../ui';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { openWithDesigner, registerTextEditor } from '../windows/editors';
import { l10n } from '../core/l10n';
import { needProject, registerFeature, registerProjectTool, Target } from './registry';
import { openAnalyzers } from './analysis/Analyzers';
import { registerClassView } from './analysis/ClassView';
import { openSourceGenerators, registerGeneratedContent } from './analysis/Generators';
import { openUnusedReferences } from './analysis/UnusedReferences';
import { editorConfigDesigner, editorConfigViewType, newEditorConfig } from './analysis/EditorConfigDesigner';
import { migrateRuleSet, ruleSetDesigner, ruleSetViewType } from './analysis/RuleSetDesigner';

/** The target's C# or Visual Basic project, or an error. */
function managedProject(target: Target | undefined): Target & { project: string } {
  const result = needProject(target);
  if (!/\.(cs|vb)proj$/i.test(result.project)) throw new Error(l10n.t('This command applies to C# and Visual Basic projects.'));
  return result;
}

export function registerAnalysisFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  registerGeneratedContent(context);
  registerClassView(context, explorer);

  registerFeature(context, explorer, 'manageAnalyzers', async target => {
    const { solution, project } = managedProject(target);
    await openAnalyzers(explorer, solution, project);
  });
  registerFeature(context, explorer, 'sourceGenerators', async target => {
    const { solution, project } = managedProject(target);
    await openSourceGenerators(explorer, solution, project);
  });
  registerFeature(context, explorer, 'removeUnusedReferences', async target => {
    const { solution, project } = managedProject(target);
    await openUnusedReferences(explorer, solution, project);
  });
  // Add Analyzer... (an analyzer assembly as an <Analyzer> item). A plain target can name the DLL in `file`.
  registerFeature(context, explorer, 'addAnalyzer', async target => {
    const { solution, project } = managedProject(target);
    let file = !target?.node && target?.file && /\.dll$/i.test(target.file) ? target.file : undefined;
    if (!file) {
      const picked = await vscode.window.showOpenDialog({
        title: l10n.t('Add Analyzer Assembly'), canSelectMany: false, defaultUri: vscode.Uri.file(path.dirname(project)),
        filters: { [l10n.t('Analyzer assemblies')]: ['dll'] }
      });
      file = picked?.[0]?.fsPath;
    }
    if (!file) return;
    if (!await explorer.approve(project)) return;
    checkSaved([project]);
    await invoke(solution, { action: 'addAnalyzerFile', project, file }, explorer.settings(solution));
    explorer.refresh();
  });

  registerTextEditor(context, explorer, editorConfigViewType, document => editorConfigDesigner(explorer, document));
  registerTextEditor(context, explorer, ruleSetViewType, document => ruleSetDesigner(explorer, document));
  registerFeature(context, explorer, 'newEditorConfig', async target => {
    if (!target) throw new Error(l10n.t('Open a solution first.'));
    return newEditorConfig(explorer, target, 'dotnet');
  });
  registerFeature(context, explorer, 'newEmptyEditorConfig', async target => {
    if (!target) throw new Error(l10n.t('Open a solution first.'));
    return newEditorConfig(explorer, target, 'empty');
  });
  registerFeature(context, explorer, 'openEditorConfigDesigner', async target => {
    const file = target?.file ?? vscode.window.activeTextEditor?.document.uri.fsPath;
    if (!file || !/\.(editorconfig|globalconfig)$/i.test(file) || !fs.existsSync(file))
      throw new Error(l10n.t('Select an .editorconfig or .globalconfig file.'));
    await openWithDesigner(file, editorConfigViewType);
  }, false);
  // Not exclusive: the designer's migration dialog runs actions of its own.
  registerFeature(context, explorer, 'migrateRuleSet', async target => {
    if (!target) throw new Error(l10n.t('Select a .ruleset file in Solution Explorer.'));
    await migrateRuleSet(target);
  }, false);

  const applies = (language: string) => language === 'cs' || language === 'vb';
  registerProjectTool({ command: 'manageAnalyzers', label: l10n.t('Analyzers...'), applies: evaluation => applies(evaluation.language) });
  registerProjectTool({ command: 'sourceGenerators', label: l10n.t('Source Generators...'), applies: evaluation => applies(evaluation.language) });
}
