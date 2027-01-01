// Advanced project management: target frameworks, project SDKs, capabilities, item types, custom build actions, build events,
// launch profiles, item metadata.
// Each tool is a window (src/features/projects/*.ts, pages media/webview/<page>.js) backed by the .NET helper actions of
// core/Features/ProjectFeatures.cs; the tools are listed in the Property Pages "Tools" group and the "Project Tools" menu.
import * as vscode from 'vscode';
import { Evaluation } from '../core/SolutionParser';
import { projectFiles } from '../ui';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { propertyProviders } from '../windows/PropertiesView';
import { registerFeature, registerProjectTool, Target } from './registry';
import { ProjectContext, projectContext } from './projects/common';
import { openTargetFrameworks } from './projects/frameworks';
import { openProjectSdks } from './projects/sdk';
import { capabilityCategories, openProjectOverview } from './projects/overview';
import { openItemTypes } from './projects/itemTypes';
import { openBuildEvents } from './projects/buildEvents';
import { openLaunchProfiles } from './projects/launchProfiles';
import { openItemMetadata } from './projects/metadata';
import { l10n } from '../core/l10n';

const dotnet = (evaluation: Evaluation) => ['cs', 'vb', 'fs'].includes(evaluation.language);
const msbuild = (evaluation: Evaluation) => evaluation.engine === 'msbuild' && evaluation.language !== 'other';

export function registerProjectFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  // Window commands are not exclusive: a window serializes its own edits.
  const window = (name: string, open: (project: ProjectContext, target: Target, nodes: SolutionNode[]) => Promise<unknown>) =>
    registerFeature(context, explorer, name, async (target, nodes) => {
      const project = await projectContext(explorer, target);
      if (project) await open(project, target!, nodes);
    }, false);

  window('targetFrameworks', project => openTargetFrameworks(explorer, project));
  window('projectSdk', project => openProjectSdks(explorer, project));
  window('projectOverview', project => openProjectOverview(explorer, project, 'overview'));
  window('projectCapabilities', project => openProjectOverview(explorer, project, 'capabilities'));
  window('itemTypes', project => openItemTypes(explorer, project, 'items'));
  window('customBuildActions', project => openItemTypes(explorer, project, 'buildActions'));
  window('buildEvents', project => openBuildEvents(explorer, project));
  window('launchProfiles', project => openLaunchProfiles(explorer, project));
  window('itemMetadata', (project, target, nodes) => {
    // The selected files and folders (of one project), or the file of a plain target.
    const selected = nodes.filter(n => n.kind === 'file' || n.kind === 'folder');
    const files = selected.length ? projectFiles(selected).files : target.file ? [target.file] : [];
    return openItemMetadata(explorer, project, files);
  });

  registerProjectTool({ command: 'targetFrameworks', label: l10n.t('Target Frameworks...'), applies: e => dotnet(e) && e.sdkStyle });
  registerProjectTool({ command: 'projectSdk', label: l10n.t('Project SDK Manager...'), applies: e => e.sdkStyle && e.language !== 'cpp' });
  registerProjectTool({ command: 'buildEvents', label: l10n.t('Build Events...'), applies: e => dotnet(e) || e.language === 'cpp' });
  registerProjectTool({ command: 'launchProfiles', label: l10n.t('Launch Profiles...'), applies: e => dotnet(e) && e.sdkStyle });
  registerProjectTool({ command: 'itemTypes', label: l10n.t('Item Types...'), applies: msbuild });
  registerProjectTool({ command: 'customBuildActions', label: l10n.t('Custom Build Actions...'), applies: msbuild });
  registerProjectTool({ command: 'projectCapabilities', label: l10n.t('Project Capabilities...'), applies: msbuild });
  registerProjectTool({ command: 'projectOverview', label: l10n.t('Project Overview'), applies: msbuild });

  propertyProviders.push(capabilityCategories);
}
