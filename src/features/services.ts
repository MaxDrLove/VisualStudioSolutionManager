// Services and environments: connected services, WCF service references, OpenAPI clients, environments, user secrets,
// development certificates, containers, publish profiles. Every command accepts a tree node or a Target { solution, project } and opens a
// window (src/features/services/*.ts, pages media/webview/<page>.js); menus are in scripts/manifest/services.js.
// Web.config transforms (Add Config Transform, Preview Transform) are commands without window (services/configTransforms.ts).
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { Evaluation } from '../core/SolutionParser';
import { l10n } from '../core/l10n';
import { needProject, registerFeature, registerProjectTool, Target } from './registry';
import { addAspireOrchestration } from './services/aspire';
import { openCertificates } from './services/certificates';
import { disposeOutput } from './services/common';
import { ConfigTransforms, previewScheme } from './services/configTransforms';
import { openConnectedServices } from './services/connected';
import { openContainers } from './services/containers';
import { openDockerSupport } from './services/docker';
import { registerEndpoints } from './services/endpoints';
import { openEnvironments } from './services/environments';
import { openOpenApiClient } from './services/openapi';
import { openPublish } from './services/publish';
import { openUserSecrets } from './services/secrets';
import { openServiceReference } from './services/wcf';

/** .NET SDK-style projects (C#, Visual Basic, F#): where the services tools apply. */
const dotnetSdk = (evaluation: Evaluation) => evaluation.sdkStyle && ['cs', 'vb', 'fs'].includes(evaluation.language);

export function registerServiceFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  const project = (name: string, open: (solution: string, project: string) => Promise<unknown>) =>
    registerFeature(context, explorer, name, async (target: Target | undefined) => {
      const { solution, project: file } = needProject(target);
      await open(solution, file);
    });

  project('connectedServices', (solution, file) => openConnectedServices(explorer, solution, file));
  project('addConnectedService', (solution, file) => openConnectedServices(explorer, solution, file));
  project('addServiceReference', (solution, file) => openServiceReference(explorer, solution, file));
  project('addRestApiClient', (solution, file) => openOpenApiClient(explorer, solution, file));
  project('addDockerSupport', (solution, file) => openDockerSupport(explorer, solution, file, 'docker'));
  project('addOrchestratorSupport', (solution, file) => openDockerSupport(explorer, solution, file, 'compose'));
  registerFeature(context, explorer, 'addAspireOrchestration', async (target: Target | undefined) => {
    const { solution, project: file, node } = needProject(target);
    // New projects go to the solution folder of the project, like Visual Studio.
    let folder: string | undefined;
    for (let parent = node?.parent; parent && !folder; parent = parent.parent) if (parent.kind === 'solutionFolder') folder = parent.folder;
    await addAspireOrchestration(explorer, solution, file, folder);
  });
  project('manageUserSecrets', (solution, file) => openUserSecrets(explorer, solution, file));
  project('environments', (solution, file) => openEnvironments(explorer, solution, file));
  project('containerSettings', (solution, file) => openContainers(explorer, solution, file));
  project('publishContainer', (solution, file) => openContainers(explorer, solution, file, true));
  project('publishProfiles', (solution, file) => openPublish(explorer, solution, file));
  registerFeature(context, explorer, 'certificates', async (target: Target | undefined) => {
    if (!target?.solution) throw new Error(l10n.t('Open a solution first.'));
    await openCertificates(explorer, target.solution, target.project);
  });

  // Web.config transforms: Add Config Transform, and Preview Transform (from the tree, or the active editor's file).
  const transforms = new ConfigTransforms(explorer);
  context.subscriptions.push(transforms, vscode.workspace.registerTextDocumentContentProvider(previewScheme, transforms));
  registerFeature(context, explorer, 'addConfigTransforms', async target => {
    if (!target?.file) throw new Error(l10n.t('Select a Web.config file.'));
    return transforms.add(target.file);
  });
  registerFeature(context, explorer, 'previewTransform', async target => {
    const active = vscode.window.activeTextEditor?.document.uri;
    const file = target?.file && /\.config$/i.test(target.file) ? target.file : active?.scheme === 'file' ? active.fsPath : undefined;
    if (!file) throw new Error(l10n.t('Select a configuration transform file (for example Web.Release.config).'));
    return transforms.preview(file);
  }, false);

  registerProjectTool({ command: 'connectedServices', label: l10n.t('Connected Services...'), applies: dotnetSdk });
  registerProjectTool({ command: 'manageUserSecrets', label: l10n.t('Manage User Secrets...'), applies: dotnetSdk });
  registerProjectTool({ command: 'environments', label: l10n.t('Environments...'), applies: dotnetSdk });
  registerProjectTool({ command: 'certificates', label: l10n.t('Certificates...'), applies: dotnetSdk });
  registerProjectTool({ command: 'containerSettings', label: l10n.t('Container...'), applies: dotnetSdk });
  registerProjectTool({ command: 'publishContainer', label: l10n.t('Publish Container Image...'), applies: dotnetSdk });
  registerProjectTool({ command: 'publishProfiles', label: l10n.t('Publish...'), applies: dotnetSdk });
  // Endpoints Explorer and the requests of .http files.
  registerEndpoints(context, explorer);
  context.subscriptions.push({ dispose: disposeOutput });
}
