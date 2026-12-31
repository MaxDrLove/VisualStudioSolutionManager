// Resource editing: resource scripts (.rc), Windows manifests, application settings, ResX and localization, assembly information, strong name signing.
// - Designers (custom text editors): .resx and .settings open in their designer by default like Visual Studio; .rc and
//   .manifest designers are optional ("Open With...", "Open With Resource Editor", Add > Application Manifest).
// - Windows: Resource View (C++ projects), Localization Manager (.resx), Assembly Information and Signing (Property
//   Pages tools of .NET projects).
// - Generators run on save like VS custom tools: Resources.Designer.cs/.vb (ResXFileCodeGenerator), Settings.Designer
//   (SettingsSingleFileGenerator) and App.config; resource.h is saved with its .rc file.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../core/l10n';
import { cultureOf } from '../core/Resx';
import { errorText } from '../ui';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { openWithDesigner, registerTextEditor } from '../windows/editors';
import { needProject, registerFeature, registerProjectTool } from './registry';
import { openAssemblyInformation } from './resources/assemblyInfo';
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

  // Custom tools run on save, like Visual Studio (ResXFileCodeGenerator, SettingsSingleFileGenerator), and resource.h is
  // saved with its resource script.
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
    } catch (error) {
      void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
    }
  }));
}
