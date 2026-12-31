// Services and environments: connected services, WCF service references, OpenAPI clients, environments, user secrets,
// development certificates, containers. Every command accepts a tree node or a Target { solution, project } and opens a
// window (src/features/services/*.ts, pages media/webview/<page>.js); menus are in scripts/manifest/services.js.
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { Evaluation } from '../core/SolutionParser';
import { l10n } from '../core/l10n';
import { needProject, registerFeature, registerProjectTool, Target } from './registry';
import { openCertificates } from './services/certificates';
import { disposeOutput } from './services/common';
import { openConnectedServices } from './services/connected';
import { openContainers } from './services/containers';
import { openDockerSupport } from './services/docker';
import { openEnvironments } from './services/environments';
import { openOpenApiClient } from './services/openapi';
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
  project('manageUserSecrets', (solution, file) => openUserSecrets(explorer, solution, file));
  project('environments', (solution, file) => openEnvironments(explorer, solution, file));
  project('containerSettings', (solution, file) => openContainers(explorer, solution, file));
  project('publishContainer', (solution, file) => openContainers(explorer, solution, file, true));
  registerFeature(context, explorer, 'certificates', async (target: Target | undefined) => {
    if (!target?.solution) throw new Error(l10n.t('Open a solution first.'));
    await openCertificates(explorer, target.solution, target.project);
  });

  registerProjectTool({ command: 'connectedServices', label: l10n.t('Connected Services...'), applies: dotnetSdk });
  registerProjectTool({ command: 'manageUserSecrets', label: l10n.t('Manage User Secrets...'), applies: dotnetSdk });
  registerProjectTool({ command: 'environments', label: l10n.t('Environments...'), applies: dotnetSdk });
  registerProjectTool({ command: 'certificates', label: l10n.t('Certificates...'), applies: dotnetSdk });
  registerProjectTool({ command: 'containerSettings', label: l10n.t('Container...'), applies: dotnetSdk });
  registerProjectTool({ command: 'publishContainer', label: l10n.t('Publish Container Image...'), applies: dotnetSdk });
  context.subscriptions.push({ dispose: disposeOutput });
}
