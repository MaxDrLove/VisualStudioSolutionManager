// Project Overview and Project Capabilities: the evaluated ProjectCapability items (what Visual Studio uses to decide
// which features a project supports), key properties, item counts and resolved SDKs, in a window with two tabs; the
// capabilities are also shown as a "Capabilities" category of the docked Properties window for project nodes.
import { Evaluation } from '../../core/SolutionParser';
import { SolutionExplorer, SolutionNode, same } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { Row } from '../../windows/PropertiesView';
import { capabilityDescription } from '../../core/ProjectModel';
import { invoke } from '../../core/SolutionParser';
import { ProjectContext, query, windowKey } from './common';
import { l10n } from '../../core/l10n';

interface OverviewInfo {
  file: string;
  language: string;
  sdkStyle: boolean;
  sdk: string;
  engine: string;
  frameworks: string[];
  properties: Record<string, string>;
  capabilities: string[];
  counts: { type: string; count: number; reference: boolean }[];
  resolvedSdks: { name: string; version: string; path: string }[];
}

// Requested tab per window: commands opening an existing window switch its tab on the next load.
const requests = new Map<string, { tab: string; id: number }>();
let requestId = 0;

export async function openProjectOverview(explorer: SolutionExplorer, context: ProjectContext, tab: 'overview' | 'capabilities'): Promise<Window> {
  const key = windowKey('projectOverview', context);
  requests.set(key, { tab, id: ++requestId });
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    await existing.reload();
    return existing;
  }
  const window = Window.open(key, l10n.t('Project Overview — {0}', context.name), explorer, {
    page: 'projectOverview',
    strings: {
      title: l10n.t('Project Overview'), overview: l10n.t('Overview'), capabilities: l10n.t('Capabilities'),
      capabilitiesHint: l10n.t('Project capabilities (ProjectCapability items) tell Visual Studio and tools which features the project supports.'),
      capability: l10n.t('Capability'), description: l10n.t('Description'), filter: l10n.t('Filter capabilities'), noCapabilities: l10n.t('No capabilities.'),
      file: l10n.t('Project file'), language: l10n.t('Language'), format: l10n.t('Format'), sdkStyle: l10n.t('SDK-style'), legacy: l10n.t('Legacy (non-SDK)'),
      sdk: l10n.t('SDK'), engine: l10n.t('Evaluated by'), frameworks: l10n.t('Target frameworks'), properties: l10n.t('Properties'),
      property: l10n.t('Property'), value: l10n.t('Value'), items: l10n.t('Items'), type: l10n.t('Item type'), count: l10n.t('Count'),
      references: l10n.t('References'), resolvedSdks: l10n.t('Resolved SDKs'), refresh: l10n.t('Refresh'), count1: l10n.t('{0} capabilities')
    },
    load: async () => {
      const info = await query<OverviewInfo>(explorer, context, 'projectOverview');
      return {
        ...info, name: context.name, request: requests.get(key),
        capabilities: info.capabilities.map(name => ({ name, description: capabilityDescription(name) }))
      };
    },
    actions: {
      refresh: () => undefined,
      close: () => CLOSE
    },
    free: ['refresh', 'close']
  });
  return window;
}

// Capabilities category of the Properties window: one evaluation per project evaluation (the tree's cache).
const cache = new WeakMap<Evaluation, Promise<string[]>>();

export async function capabilityCategories(node: SolutionNode, explorer: SolutionExplorer): Promise<{ name: string; rows: Row[] }[]> {
  // C++ projects are evaluated by Visual Studio's MSBuild (native engine): too slow to follow the selection.
  if (node.kind !== 'project' || !node.project || /\.vcx?proj$/i.test(node.project.path)) return [];
  const file = node.project.path;
  // A node removed from the solution (stale selection after a refresh) is not evaluated again.
  if (!(await explorer.info(node.solution)).projects.some(p => same(p.path, file))) return [];
  // Project nodes do not carry their evaluation: the tree's cached one keys the capabilities.
  const evaluation = node.evaluation ?? await explorer.evaluation(node.solution, file);
  if (evaluation.engine !== 'msbuild') return [];
  let capabilities = cache.get(evaluation);
  if (!capabilities) {
    capabilities = invoke<{ capabilities: string[] }>(node.solution, { action: 'projectOverview', project: file, data: { capabilities: true } },
      explorer.settings(node.solution)).then(result => result.capabilities);
    cache.set(evaluation, capabilities);
    capabilities.catch(() => cache.delete(evaluation));
  }
  const names = await capabilities;
  return [{
    name: l10n.t('Capabilities'),
    rows: names.map(name => ({ key: `capability:${name}`, label: name, value: l10n.t('Yes'), editor: 'readonly', description: capabilityDescription(name) }))
  }];
}
