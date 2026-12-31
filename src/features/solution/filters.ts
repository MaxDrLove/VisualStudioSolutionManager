// Solution filters (.slnf), like Visual Studio: Load Direct Dependencies / Load Entire Dependency Tree of projects,
// Hide Unloaded Projects, Update Solution Filter (the loaded projects become the filter) and the Edit Solution Filter
// window (projects by solution folder with check boxes, saved into the open filter or a new .slnf).
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke, ProjectInfo, SolutionInfo } from '../../core/SolutionParser';
import { FilterNode, filterTree, isLoaded, withLoaded } from '../../core/SolutionTools';
import { applyEdit } from '../../ui';
import { same, SolutionExplorer, SolutionNode } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { registerFeature, Target } from '../registry';

const notFiltered = () => l10n.t('This solution is not opened through a solution filter: Save As... creates one.');

/** Projects the given ones depend on (project references, shared projects, build dependencies), excluding them. */
export async function dependenciesOf(explorer: SolutionExplorer, solution: string, projects: string[], recursive: boolean): Promise<string[]> {
  const result = await invoke<{ projects: string[] }>(solution, { action: 'solution.dependencies', data: { projects, recursive } },
    explorer.settings(solution));
  return result.projects;
}

/** Loads `projects` and the unloaded projects they depend on (directly or through the whole tree). Returns how many were loaded. */
export async function loadDependencies(explorer: SolutionExplorer, solution: string, projects: string[], recursive: boolean): Promise<number> {
  const info = await explorer.info(solution);
  const settings = explorer.settings(solution);
  const dependencies = await dependenciesOf(explorer, solution, projects, recursive);
  const wanted = [...projects, ...dependencies].filter(file => {
    const project = info.projects.find(p => same(p.path, file));
    return !!project?.exists && !isLoaded(settings, project);
  });
  if (wanted.length) await explorer.configure(solution, withLoaded(settings, info.projects, wanted));
  return wanted.length;
}

/** Writes the given projects into a solution filter, then shows it with exactly these projects loaded. */
async function saveFilter(explorer: SolutionExplorer, solution: string, destination: string, projects: string[]): Promise<string | undefined> {
  const result = await applyEdit<{ path: string }>(explorer, solution, { action: 'saveFilter', destination, projects });
  if (!result) return undefined;
  const info = await explorer.info(solution);
  // The open filter now lists the loaded projects: projects loaded on top of it or unloaded from it are no longer special.
  if (info.filter && same(info.filter, result.path)) await explorer.configure(solution, { ...explorer.settings(solution), loaded: [], unloaded: [] });
  else explorer.setSolution(vscode.Uri.file(result.path));
  return result.path;
}

/** Loaded projects of a solution (in the filter or loaded on top of it, and not unloaded). */
async function loadedProjects(explorer: SolutionExplorer, solution: string): Promise<{ info: SolutionInfo; loaded: ProjectInfo[] }> {
  const info = await explorer.info(solution);
  const settings = explorer.settings(solution);
  return { info, loaded: info.projects.filter(p => isLoaded(settings, p)) };
}

interface FilterRow { kind: 'folder' | 'project'; name: string; path: string; description?: string; id: string; children: FilterRow[] }

/** Edit Solution Filter window: projects grouped by solution folder, checked when loaded. */
export function openSolutionFilterEditor(explorer: SolutionExplorer, solution: string): Window {
  const load = async () => {
    const { info, loaded } = await loadedProjects(explorer, solution);
    const projects: FilterRow[] = [];
    const folders: FilterRow[] = [];
    const rows = (nodes: FilterNode[]): FilterRow[] => nodes.map(node => {
      const list = node.kind === 'project' ? projects : folders;
      const row: FilterRow = { kind: node.kind, name: node.name, path: node.path, description: node.description, id: `${node.kind}-${list.length}`, children: [] };
      list.push(row);
      row.children = rows(node.children ?? []);
      return row;
    });
    const tree = rows(filterTree(info.folders, info.projects, path.dirname(info.path)));
    return {
      name: path.basename(info.path),
      filter: info.filter ? path.basename(info.filter) : null,
      tree,
      projects: projects.map(p => ({ id: p.id, name: p.name, path: p.path })),
      loaded: loaded.map(p => p.path)
    };
  };

  return Window.open(`solutionFilter:${solution.toLowerCase()}`, l10n.t('Edit Solution Filter — {0}', path.basename(solution)), explorer, {
    page: 'solutionFilter',
    strings: {
      check: l10n.t('Check the projects to load:'), selectAll: l10n.t('Select All'), selectNone: l10n.t('Select None'),
      dependencies: l10n.t('Add Dependencies'), save: l10n.t('Save'), saveAs: l10n.t('Save As...'),
      selected: l10n.t('{0} of {1} projects selected'), filter: l10n.t('Solution filter: {0}'), solution: l10n.t('Solution: {0}'),
      noFilter: notFiltered(), added: l10n.t('{0} dependencies added.'), noProjects: l10n.t('No projects in this solution.')
    },
    load,
    actions: {
      dependencies: async ({ projects }: { projects: string[] }) => {
        if (!projects?.length) throw new Error(l10n.t('Check at least one project.'));
        return await dependenciesOf(explorer, solution, projects, true);
      },
      save: async ({ projects }: { projects: string[] }) => {
        const info = await explorer.info(solution);
        if (!info.filter) throw new Error(notFiltered());
        if (!projects?.length) throw new Error(l10n.t('Check at least one project.'));
        return await saveFilter(explorer, solution, info.filter, projects) ? CLOSE : undefined;
      },
      saveAs: async ({ projects }: { projects: string[] }) => {
        if (!projects?.length) throw new Error(l10n.t('Check at least one project.'));
        const info = await explorer.info(solution);
        const file = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(info.filter ?? info.path.replace(/\.slnx?$/i, '.slnf')),
          filters: { [l10n.t('Solution Filter')]: ['slnf'] }, saveLabel: l10n.t('Save Filter')
        });
        if (!file) return undefined;
        return await saveFilter(explorer, solution, file.fsPath, projects) ? CLOSE : undefined;
      },
      close: () => CLOSE
    },
    free: ['close', 'dependencies']
  });
}

export function registerFilters(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  // Load Direct Dependencies / Load Entire Dependency Tree: the selected projects (loaded or not) and the projects
  // they depend on are loaded on top of the solution filter.
  const load = (recursive: boolean) => async (target: Target | undefined, nodes: SolutionNode[]) => {
    const selected = nodes.filter(n => (n.kind === 'project' || n.kind === 'unloaded') && n.project).map(n => n.project!.path);
    if (!selected.length && target?.project) selected.push(target.project);
    if (!target || !selected.length) throw new Error(l10n.t('Select a project in Solution Explorer.'));
    const count = await loadDependencies(explorer, target.solution, selected, recursive);
    if (!count) void vscode.window.showInformationMessage(l10n.t('All the dependencies are already loaded.'));
    return count;
  };
  registerFeature(context, explorer, 'loadDirectDependencies', load(false));
  registerFeature(context, explorer, 'loadDependencyTree', load(true));

  registerFeature(context, explorer, 'hideUnloadedProjects', () => explorer.setHideUnloaded(true), false);
  registerFeature(context, explorer, 'showUnloadedProjects', () => explorer.setHideUnloaded(false), false);

  // Update Solution Filter: the projects currently loaded become the content of the open .slnf.
  registerFeature(context, explorer, 'updateSolutionFilter', async target => {
    if (!target) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    const { info, loaded } = await loadedProjects(explorer, target.solution);
    if (!info.filter) throw new Error(notFiltered());
    if (!loaded.length) throw new Error(l10n.t('Load at least one project.'));
    return await saveFilter(explorer, target.solution, info.filter, loaded.map(p => p.path));
  });

  registerFeature(context, explorer, 'editSolutionFilter', async target => {
    if (!target) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    if (!await explorer.approve(target.solution)) return undefined;
    return openSolutionFilterEditor(explorer, target.solution);
  }, false);
}
