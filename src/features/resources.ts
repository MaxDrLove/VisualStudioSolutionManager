// Resource editing: resource scripts (.rc), Windows manifests, application settings, ResX and localization, assembly information, strong name signing.
// - Designers (custom text editors): .resx and .settings open in their designer by default like Visual Studio; .rc and
//   .manifest designers are optional ("Open With...", "Open With Resource Editor", Add > Application Manifest).
// - Windows: Resource View (C++ projects), Localization Manager (.resx), Assembly Information and Signing (Property
//   Pages tools of .NET projects).
// - Generators run on save like VS custom tools: Resources.Designer.cs/.vb (ResXFileCodeGenerator), Settings.Designer
//   (SettingsSingleFileGenerator) and App.config, T4 templates in trusted workspaces; resource.h is saved with its .rc file.
// - Run Custom Tool (files whose Custom Tool is set) and Transform All T4 Templates (resources/customTool.ts).
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../core/l10n';
import { cultureOf } from '../core/Resx';
import { errorText } from '../ui';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { openWithDesigner, registerTextEditor } from '../windows/editors';
import { needProject, registerFeature, registerProjectTool } from './registry';
import { openAssemblyInformation } from './resources/assemblyInfo';
import { CustomToolResult, CustomTools } from './resources/customTool';
import { openLocalization } from './resources/localization';
import { addApplicationManifest, manifestEditor, manifestViewType } from './resources/manifest';
import { openResourceEditor, openResourceView, resourceEditor, resourceViewType, saveHeaderWith } from './resources/resourceScript';
import { regenerateResx, resxEditor, resxViewType } from './resources/resx';
import { regenerateSettings, settingsEditor, settingsViewType } from './resources/settings';
import { openSigning } from './resources/signing';

const dotnet = (language: string, sdkStyle: boolean) => language === 'cs' || language === 'vb' || language === 'fs' && sdkStyle;

export function registerResourceFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  registerTextEditor(context, explorer, resxViewType, resxEditor(explorer));
  registerTextEditor(context, explorer, settingsViewType, settingsEditor(explorer));
  registerTextEditor(context, explorer, manifestViewType, manifestEditor(explorer));
  registerTextEditor(context, explorer, resourceViewType, resourceEditor(explorer));

  registerFeature(context, explorer, 'resourceView', target => openResourceView(explorer, target), false);
  registerFeature(context, explorer, 'openResourceEditor', target => openResourceEditor(explorer, target), false);
  registerFeature(context, explorer, 'openManifestEditor', async target => {
    if (!target?.file || !/\.manifest$/i.test(target.file)) throw new Error(l10n.t('Select a .manifest file.'));
    await openWithDesigner(target.file, manifestViewType);
  }, false);
  registerFeature(context, explorer, 'localizationManager', target => {
    if (!target?.file) throw new Error(l10n.t('Select a .resx file.'));
    openLocalization(explorer, target.file);
  }, false);
  registerFeature(context, explorer, 'addApplicationManifest', target => addApplicationManifest(explorer, target));
  registerFeature(context, explorer, 'assemblyInformation', target => {
    const { solution, project } = needProject(target);
    return openAssemblyInformation(explorer, solution, project);
  }, false);
  registerFeature(context, explorer, 'signing', target => {
    const { solution, project } = needProject(target);
    return openSigning(explorer, solution, project);
  }, false);

  registerProjectTool({ command: 'assemblyInformation', label: l10n.t('Assembly Information...'), applies: e => e.engine === 'msbuild' && dotnet(e.language, e.sdkStyle) });
  registerProjectTool({ command: 'signing', label: l10n.t('Signing...'), applies: e => e.engine === 'msbuild' && dotnet(e.language, e.sdkStyle) });

  // Run Custom Tool on the selected files (or the active editor's file) and Transform All T4 Templates. Failures are
  // shown, the results are returned to the callers (windows, tests).
  const customTools = new CustomTools(explorer);
  context.subscriptions.push(customTools);
  const show = (results: CustomToolResult[]) => {
    const failed = results.filter(r => r.error);
    if (failed.length) {
      const first = `${path.basename(failed[0].file)}: ${failed[0].error}`;
      void vscode.window.showErrorMessage(`MS: ${failed.length > 1 ? `${l10n.t('{0} of {1} custom tools failed.', failed.length, results.length)} ${first}` : first}`);
    } else if (results.length) {
      vscode.window.setStatusBarMessage(l10n.t('Custom tool ran: {0}', results.map(r => path.basename(r.file)).join(', ')), 5000);
    }
    return results;
  };
  registerFeature(context, explorer, 'runCustomTool', async (target, nodes) => {
    const files = nodes.filter(n => (n.kind === 'file' || n.kind === 'fsFile') && n.file).map(n => n.file!);
    if (!files.length && target?.file && !target.node) files.push(target.file);
    const active = vscode.window.activeTextEditor?.document.uri;
    if (!files.length && active?.scheme === 'file') files.push(active.fsPath);
    if (!files.length) throw new Error(l10n.t('Select a file that has a custom tool.'));
    return show(await customTools.runAll(files));
  });
  registerFeature(context, explorer, 'transformAllTemplates', async target => {
    if (!target?.solution) throw new Error(l10n.t('Open a solution first.'));
    const results = await customTools.transformAll(target.solution);
    if (!results.length) void vscode.window.showInformationMessage(l10n.t('The solution has no T4 templates.'));
    return show(results);
  });

  // Custom tools run on save, like Visual Studio (ResXFileCodeGenerator, SettingsSingleFileGenerator, T4 templates), and
  // resource.h is saved with its resource script.
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(async document => {
    if (document.uri.scheme !== 'file') return;
    const file = document.uri.fsPath;
    const extension = path.extname(file).toLowerCase();
    try {
      if (extension === '.resx' && !cultureOf(path.basename(file))) {
        if (await regenerateResx(explorer, file, document.getText())) explorer.refresh();
      } else if (extension === '.settings') {
        if (await regenerateSettings(explorer, file, document.getText())) explorer.refresh();
      } else if (extension === '.rc') await saveHeaderWith(document);
      else if (extension === '.tt' || extension === '.t4') await customTools.saved(file);
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
    }
  }));
}
