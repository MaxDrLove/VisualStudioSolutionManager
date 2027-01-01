// Add > .NET Aspire Orchestrator Support... (C# SDK-style executable projects), like Visual Studio: after confirmation,
// src/core/Aspire.ts creates or reuses the app host and service defaults projects and wires the project to them; the app
// host becomes the startup project (F5 starts the orchestration and its dashboard) and its code is shown.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { addOrchestration, aspireTemplates, orchestrationFramework } from '../../core/Aspire';
import { l10n } from '../../core/l10n';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';

export async function addAspireOrchestration(explorer: SolutionExplorer, solution: string, project: string, folder?: string): Promise<void> {
  if (!await explorer.approve(project)) return;
  const evaluation = await explorer.evaluation(solution, project);
  const name = path.basename(project, path.extname(project));
  if (evaluation.language !== 'cs' || !evaluation.sdkStyle) throw new Error(l10n.t('.NET Aspire orchestration applies to C# SDK-style projects.'));
  if (!evaluation.executable) throw new Error(l10n.t('.NET Aspire orchestrates projects that produce an executable: {0} is a library.', name));
  const framework = orchestrationFramework(evaluation.targetFrameworks.length ? evaluation.targetFrameworks : [evaluation.targetFramework]);
  const confirmed = await vscode.window.showInformationMessage(l10n.t('Add .NET Aspire orchestration to {0}?', name), {
    modal: true,
    detail: l10n.t('When the solution has none, an app host project and a service defaults project are created from the .NET Aspire templates. {0} is added to the app host and references the service defaults, which its startup code adds (AddServiceDefaults, MapDefaultEndpoints). The app host becomes the startup project.', name)
  }, l10n.t('Add'));
  if (!confirmed) return;
  // The startup code is edited on disk: its unsaved changes are saved first.
  for (const document of vscode.workspace.textDocuments)
    if (document.isDirty && evaluation.files.some(f => same(f.path, document.uri.fsPath))) await document.save();
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Adding .NET Aspire orchestration...') },
    progress => addOrchestration(solution, project, {
      sources: evaluation.files.filter(f => f.kind === 'Compile' && f.exists).map(f => f.path),
      framework,
      folder,
      progress: message => progress.report({ message }),
      install: async () => !!await vscode.window.showInformationMessage(
        l10n.t('The .NET Aspire project templates are not installed. Install {0} (dotnet new install)?', aspireTemplates), { modal: true }, l10n.t('Install'))
    }));
  if (!result) return;
  explorer.refresh();
  await explorer.configure(solution, { ...explorer.settings(solution), startup: [{ project: result.appHost, action: 'start' }] });
  const hostCode = result.edited.find(file => same(path.dirname(file), path.dirname(result.appHost)));
  await vscode.window.showTextDocument(vscode.Uri.file(hostCode ?? result.appHost), { preview: false });
  if (!result.startup)
    void vscode.window.showWarningMessage(l10n.t('The startup code of {0} was not found: call builder.AddServiceDefaults() and app.MapDefaultEndpoints() in it.', name));
}
