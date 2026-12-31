// Shared plumbing of the "projects" windows: the project a window applies to, read-only calls to the .NET helper
// actions (core/Features/ProjectFeatures.cs) and project edits (approval, unsaved-changes check, tree refresh).
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke } from '../../core/SolutionParser';
import { checkSaved } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { needProject, Target } from '../registry';
import { l10n } from '../../core/l10n';

export interface ProjectContext {
  solution: string;
  project: string;
  /** Project name (file name without extension), used in window titles. */
  name: string;
}

/** The project of a command target, once the user approved evaluating it; undefined when declined. */
export async function projectContext(explorer: SolutionExplorer, target: Target | undefined): Promise<ProjectContext | undefined> {
  const { solution, project } = needProject(target);
  if (!await explorer.approve(project)) return undefined;
  return { solution, project, name: path.basename(project, path.extname(project)) };
}

/** Window key of a project window: one window per tool and project. */
export const windowKey = (tool: string, context: ProjectContext) => `${tool}:${context.project.toLowerCase()}`;

/** Read-only helper action on the project. */
export function query<T>(explorer: SolutionExplorer, context: ProjectContext, action: string, data: object = {}): Promise<T> {
  return invoke<T>(context.solution, { action, project: context.project, data }, explorer.settings(context.solution));
}

/** Project edit through a helper action: approval and unsaved-changes check of every affected file, then a tree refresh. */
export async function edit<T>(explorer: SolutionExplorer, context: ProjectContext, action: string, data: object, affected: string[] = []): Promise<T> {
  const files = [context.project, ...affected];
  for (const file of files) {
    if (!await explorer.approve(file)) throw new Error(l10n.t('Operation cancelled.'));
  }
  checkSaved(files);
  try {
    return await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: l10n.t('Updating project...') },
      () => invoke<T>(context.solution, { action, project: context.project, data }, explorer.settings(context.solution)));
  } finally {
    explorer.refresh();
  }
}

/** Opens a file at a 1-based line (project file declarations, global.json). */
export async function openAt(file: string, line?: number): Promise<void> {
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
  if (line && line > 0) {
    const position = new vscode.Position(line - 1, 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  }
}
