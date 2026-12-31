// Shared projects, like Visual Studio: "Add > Shared Project Reference..." (the "Shared Projects" tab of the Reference
// Manager: check or clear the solution's .shproj / .vcxitems projects, which adds or removes
// <Import Project="..\X\X.projitems" Label="Shared" /> in the project) and new C# Shared Projects.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Edit, invoke } from '../../core/SolutionParser';
import { applyEdit } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';
import { needProject, registerFeature } from '../registry';

export interface SharedProject {
  name: string;
  /** .shproj or .vcxitems file. */
  project: string;
  /** File imported by the referencing projects (.projitems, or the .vcxitems itself). */
  items: string;
  referenced: boolean;
}

/** Shared projects of the solution a project can reference, with the ones it references. */
export async function sharedProjects(explorer: SolutionExplorer, solution: string, project: string): Promise<SharedProject[]> {
  return invoke<SharedProject[]>(solution, { action: 'solution.sharedProjects', data: { project } }, explorer.settings(solution));
}

/** Adds and removes shared project imports (.projitems / .vcxitems files) of a project. */
export async function setSharedReferences(explorer: SolutionExplorer, solution: string, project: string, add: string[], remove: string[]): Promise<boolean> {
  if (!add.length && !remove.length) return false;
  return !!await applyEdit(explorer, solution, { action: 'solution.setSharedReferences', data: { project, add, remove } } as unknown as Edit, [project]);
}

/** Creates a C# Shared Project (.shproj + .projitems, Visual Studio template) and adds it to the solution. */
export async function createSharedProject(explorer: SolutionExplorer, solution: string, file: string, folder?: string): Promise<{ path: string; items: string } | undefined> {
  return applyEdit<{ path: string; items: string }>(explorer, solution,
    { action: 'solution.createSharedProject', data: { file, folder: folder ?? null } } as unknown as Edit);
}

export function registerShared(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerFeature(context, explorer, 'addSharedReference', async target => {
    const { solution, project } = needProject(target);
    const list = await sharedProjects(explorer, solution, project);
    if (!list.length) throw new Error(l10n.t('This solution has no shared projects that {0} can reference.', path.basename(project)));
    const picked = await vscode.window.showQuickPick(list.map(shared => ({
      label: shared.name, description: path.relative(path.dirname(solution), shared.project), detail: shared.items, picked: shared.referenced, shared
    })), { title: l10n.t('Reference Manager - {0} (Shared Projects)', path.parse(project).name), canPickMany: true, matchOnDescription: true });
    if (!picked) return false;
    const add = picked.filter(p => !p.shared.referenced).map(p => p.shared.items);
    const remove = list.filter(s => s.referenced && !picked.some(p => same(p.shared.items, s.items))).map(s => s.items);
    return setSharedReferences(explorer, solution, project, add, remove);
  });
}
