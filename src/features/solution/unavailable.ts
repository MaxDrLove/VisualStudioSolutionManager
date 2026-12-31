// Unavailable projects (project file not found, or load failure), like Visual Studio: they show "(unavailable)" or
// "(load failed)" with the reason; "Locate Project File..." points the solution entry to another file (keeping its
// solution folder, configuration mappings and dependencies), "Reload Project" retries, Remove removes them.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Edit } from '../../core/SolutionParser';
import { withLoaded } from '../../core/SolutionTools';
import { applyEdit } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';
import { registerFeature } from '../registry';

/** Points the solution entry of a project to another project file of the same type. */
export async function locateProject(explorer: SolutionExplorer, solution: string, from: string, to: string): Promise<string | undefined> {
  const result = await applyEdit<{ path: string }>(explorer, solution, { action: 'solution.locateProject', data: { project: from, file: to } } as unknown as Edit, [to]);
  if (!result) return undefined;
  await explorer.projectChanged(solution, from, result.path);
  explorer.retry(solution, from);
  explorer.retry(solution, result.path);
  return result.path;
}

export function registerUnavailable(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerFeature(context, explorer, 'locateProject', async target => {
    const node = target?.node;
    const project = node?.project;
    if (!target || !node || !project || node.kind !== 'unloaded' && node.kind !== 'project') throw new Error(l10n.t('Select a project.'));
    const extension = path.extname(project.path).slice(1);
    const near = [path.dirname(project.path), path.dirname(target.solution)].find(directory => fs.existsSync(directory))!;
    const files = await vscode.window.showOpenDialog({
      title: l10n.t('Locate {0}', path.basename(project.path)), defaultUri: vscode.Uri.file(near), canSelectMany: false, openLabel: l10n.t('Open'),
      filters: extension ? { [l10n.t('{0} files', extension)]: [extension] } : undefined
    });
    if (!files?.[0]) return undefined;
    return locateProject(explorer, target.solution, project.path, files[0].fsPath);
  });

  // Reload Project of an unavailable project: loads it again (also when it was unloaded) and forgets the last failure.
  registerFeature(context, explorer, 'retryProjectLoad', async (target, nodes) => {
    const list = (nodes.length ? nodes : target?.node ? [target.node] : []).filter(n => n.project && (n.kind === 'unloaded' || n.kind === 'project'));
    if (!target || !list.length) throw new Error(l10n.t('Select a project.'));
    const info = await explorer.info(target.solution);
    await explorer.configure(target.solution, withLoaded(explorer.settings(target.solution), info.projects, list.map(n => n.project!.path)));
    for (const node of list) explorer.retry(node.solution, node.project!.path);
    const missing = list.find(n => !fs.existsSync(n.project!.path));
    if (missing) throw new Error(l10n.t('The project file was not found: {0}', missing.project!.path));
    return list.length;
  });
}
