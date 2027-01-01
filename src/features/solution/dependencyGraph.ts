// Dependency Graph window (solution context menu, like Visual Studio's Code Map for a solution): the projects of the
// solution with their project references, build dependencies and, optionally, NuGet packages, in a layered layout
// (src/core/DependencyGraph.ts). Selecting a node highlights what it depends on and what depends on it; double-click or
// Enter opens the project file; Export saves the graph as DGML (Visual Studio's graph format).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildGraph, GraphLayout, GraphOptions, GraphProject, layoutGraph, toDgml } from '../../core/DependencyGraph';
import { invoke } from '../../core/SolutionParser';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { registerFeature } from '../registry';

export function readDependencyGraph(explorer: SolutionExplorer, solution: string): Promise<GraphProject[]> {
  return invoke<GraphProject[]>(solution, { action: 'dependencyGraph' }, explorer.settings(solution));
}

export async function openDependencyGraph(explorer: SolutionExplorer, solution: string): Promise<Window | undefined> {
  const key = `dependencyGraph:${solution.toLowerCase()}`;
  const name = path.basename(solution, path.extname(solution));
  const options: GraphOptions = { packages: false, direction: 'TB' };
  let projects: GraphProject[] | undefined;
  let refresh = false;
  let layout: GraphLayout | undefined;

  const load = async () => {
    if (!projects || refresh) projects = await readDependencyGraph(explorer, solution);
    refresh = false;
    layout = layoutGraph(buildGraph(projects, options), options.direction);
    // Counted from the projects, so that hiding the packages does not change the totals.
    const packages = new Set(projects.flatMap(p => p.packages.map(k => `${k.name.toLowerCase()}@${k.version ?? ''}`)));
    return {
      title: l10n.t('Dependency Graph — {0}', name),
      subtitle: l10n.t('{0} projects, {1} references, {2} packages', layout.nodes.filter(n => n.kind !== 'package').length,
        layout.edges.filter(e => e.kind !== 'package').length, packages.size),
      packages: options.packages, direction: options.direction,
      errors: projects.filter(p => p.error).map(p => `${p.name}: ${p.error}`),
      layout: {
        width: layout.width, height: layout.height, cycles: layout.cycles,
        nodes: layout.nodes.map(n => ({
          id: n.id, label: n.label, kind: n.kind, detail: n.detail, path: n.path ?? null, missing: !!n.missing, error: n.error ?? null,
          x: n.x, y: n.y, width: n.width, height: n.height
        })),
        edges: layout.edges
      }
    };
  };

  const nodeOf = (id: string) => {
    const node = layout?.nodes.find(n => n.id === id);
    if (!node) throw new Error(l10n.t('The item no longer exists. Refresh the window.'));
    return node;
  };

  return Window.open(key, l10n.t('Dependency Graph — {0}', name), explorer, {
    page: 'dependencyGraph',
    strings: {
      showPackages: l10n.t('Show packages'), direction: l10n.t('Layout'), topToBottom: l10n.t('Top to bottom'), leftToRight: l10n.t('Left to right'),
      search: l10n.t('Search projects and packages'), zoomIn: l10n.t('Zoom In'), zoomOut: l10n.t('Zoom Out'), zoomReset: l10n.t('Actual Size'),
      open: l10n.t('Open'), export: l10n.t('Export DGML...'), refresh: l10n.t('Refresh'), close: l10n.t('Close'),
      project: l10n.t('Project'), external: l10n.t('Project outside the solution'), package: l10n.t('NuGet package'), shared: l10n.t('Shared project'),
      reference: l10n.t('Project reference'), build: l10n.t('Build dependency'), packageReference: l10n.t('Package reference'),
      missing: l10n.t('(unavailable)'), dependsOn: l10n.t('Depends on: {0}'), usedBy: l10n.t('Used by: {0}'), nothing: l10n.t('nothing'),
      cycles: l10n.t('Dependency cycles: {0}'), empty: l10n.t('This solution has no projects.'),
      hint: l10n.t('Select a node to highlight its dependencies and dependents; double-click opens the project file.'),
      errors: l10n.t('Some projects could not be evaluated: {0}')
    },
    load,
    actions: {
      options: (value: Partial<GraphOptions>) => {
        if (typeof value.packages === 'boolean') options.packages = value.packages;
        if (value.direction === 'TB' || value.direction === 'LR') options.direction = value.direction;
      },
      refresh: () => {
        refresh = true;
      },
      open: async ({ id }: { id: string }) => {
        const node = nodeOf(id);
        if (!node.path || !fs.existsSync(node.path) || fs.statSync(node.path).isDirectory())
          throw new Error(l10n.t('No file is associated with this item.'));
        await vscode.window.showTextDocument(vscode.Uri.file(node.path), { preview: true });
        return node.path;
      },
      export: async ({ file }: { file?: string } = {}) => {
        let target = file;
        if (!target) {
          const picked = await vscode.window.showSaveDialog({
            title: l10n.t('Export DGML'), defaultUri: vscode.Uri.file(path.join(path.dirname(solution), `${name}.dgml`)),
            filters: { [l10n.t('Directed graph (DGML)')]: ['dgml'] }
          });
          target = picked?.fsPath;
        }
        if (!target || !layout) return undefined;
        fs.writeFileSync(target, toDgml(layout, name, options.direction), 'utf8');
        return target;
      },
      close: () => CLOSE
    },
    free: ['open', 'export', 'close']
  });
}

export function registerDependencyGraph(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerFeature(context, explorer, 'dependencyGraph', async target => {
    if (!target) throw new Error(l10n.t('Open a solution first.'));
    await openDependencyGraph(explorer, target.solution);
  }, false);
}
