import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Edit, editSolution, Settings } from './core/SolutionParser';
import { same, SolutionExplorer, SolutionNode } from './views/SolutionExplorer';
import { l10n } from './core/l10n';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type Handler = (node: SolutionNode | undefined, nodes: SolutionNode[]) => Promise<unknown> | unknown;

// Registers `ms.<name>`. Tree commands receive (node, selection); keybindings receive nothing and use the view selection.
// Exclusive commands are serialized through explorer.busy; thrown errors are shown as error toasts.
export function register(context: vscode.ExtensionContext, explorer: SolutionExplorer, name: string, handler: Handler, exclusive = true): void {
  context.subscriptions.push(vscode.commands.registerCommand(`ms.${name}`, async (arg?: unknown, all?: unknown) => {
    const selected = explorer.selection;
    const node = arg instanceof SolutionNode ? arg : arg === undefined ? selected[0] : undefined;
    const nodes = Array.isArray(all) && all.every(n => n instanceof SolutionNode) && all.length ? all as SolutionNode[]
      : arg === undefined ? [...selected] : node ? [node] : [];
    if (node?.solution) explorer.current = node.solution;
    if (exclusive && explorer.busy) return vscode.window.showWarningMessage(l10n.t('MS Solution Manager is already running an operation.'));
    if (exclusive) explorer.busy = true;
    try {
      return await handler(node, nodes);
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
    } finally {
      if (exclusive) explorer.busy = false;
    }
  }));
}

// Returns the target node, or throws when the command was invoked without a node of one of the expected kinds.
export function need(node: SolutionNode | undefined, ...kinds: string[]): SolutionNode {
  if (!node || kinds.length && !kinds.includes(node.kind)) throw new Error(l10n.t('Use the Solution Explorer context menu.'));
  return node;
}

// Directory a node lives in: the working directory of Open in Terminal and the developer shells, and the fallback of
// Reveal in File Explorer. Solution folders and solution items use the solution's directory.
export function nodeDirectory(node: SolutionNode): string {
  if (node.kind === 'fsFolder' && node.file) return node.file;
  if (node.kind === 'fsFile' && node.file) return path.dirname(node.file);
  if (node.kind === 'solution' || node.kind === 'solutionFolder' || !node.project) return path.dirname(node.solution);
  if (node.kind === 'project' || node.kind === 'unloaded') return path.dirname(node.project.path);
  if (node.kind === 'folder' && node.file && fs.existsSync(node.file)) return node.file;
  return node.file && fs.existsSync(path.dirname(node.file)) ? path.dirname(node.file) : path.dirname(node.project.path);
}

// Resolves the solution a command applies to: the node's solution, then the current one, then the only one, else asks.
export async function currentSolution(explorer: SolutionExplorer, node?: SolutionNode): Promise<string> {
  if (node?.solution) return node.solution;
  const list = await explorer.solutions();
  if (explorer.current && list.includes(explorer.current)) return explorer.current;
  if (list.length === 1) return list[0];
  if (!list.length) throw new Error(l10n.t('No solution found. Open or create a solution.'));
  const choice = await vscode.window.showQuickPick(list.map(file => ({ label: path.basename(file), description: file, file })),
    { title: l10n.t('Select Solution') });
  if (!choice) throw new Error(l10n.t('Operation cancelled.'));
  explorer.current = choice.file;
  return choice.file;
}

// Refuses to edit a file (or its .filters/.user companion) that has unsaved changes, so edits never clobber editor buffers.
export function checkSaved(files: Iterable<string>): void {
  const key = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;
  const paths = new Set(Array.from(files, key));
  const dirty = vscode.workspace.textDocuments.find(doc => doc.isDirty &&
    (paths.has(key(doc.uri.fsPath)) || paths.has(key(doc.uri.fsPath.replace(/\.(filters|user)$/i, '')))));
  if (dirty) throw new Error(l10n.t('Save {0} first.', dirty.uri.fsPath));
}

// Runs a core edit after checking write approval and unsaved changes for every affected file, then refreshes the tree.
// `allProjects` widens the check to every project, for edits that may rewrite references anywhere in the solution.
// `before` runs once the checks passed, before the edit (resolving to false cancels the edit).
// Resolves to undefined when the user declines approval or `before` cancels.
export async function applyEdit<T = { success: true; path?: string }>(explorer: SolutionExplorer, solution: string, edit: Edit,
  affected: Iterable<string> = [], options: { allProjects?: boolean; settings?: Settings; title?: string; before?: () => Promise<boolean | void> } = {}): Promise<T | undefined> {
  const settings = options.settings ?? explorer.settings(solution);
  const files = new Set<string>([solution, ...affected]);
  if (edit.project) files.add(edit.project);
  if (options.allProjects) {
    const info = await explorer.info(solution);
    for (const project of info.projects) files.add(project.path);
    if (info.filter) files.add(info.path);
  }
  for (const file of files) {
    if (!await explorer.approve(file)) return undefined;
  }
  checkSaved(files);
  if (options.before && await options.before() === false) return undefined;
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: options.title ?? l10n.t('Updating solution...') },
    () => editSolution<T>(solution, edit, settings));
  explorer.refresh();
  return result;
}

export async function confirm(message: string, detail: string, action: string): Promise<boolean> {
  return await vscode.window.showWarningMessage(message, { modal: true, detail }, action) === action;
}

export async function askName(title: string, value = '', prompt?: string, select?: [number, number]): Promise<string | undefined> {
  const name = await vscode.window.showInputBox({
    title, value, prompt, valueSelection: select,
    validateInput: text => !text.trim() ? l10n.t('A name is required.') : /[\\/:*?"<>|;%$@]/.test(text) ? l10n.t('Reserved characters are not allowed.') : undefined
  });
  return name?.trim() || undefined;
}

// Expands a selection (folders included) into the files it covers; all nodes must belong to the same project.
export function projectFiles(nodes: SolutionNode[]): { project: string; files: string[] } {
  const project = nodes[0]?.project?.path;
  if (!project || nodes.some(n => !same(n.project?.path, project))) throw new Error(l10n.t('Select items from the same project.'));
  const files = new Set<string>();
  for (const node of nodes) {
    if (node.kind === 'folder' && node.evaluation) {
      for (const item of node.evaluation.files)
        if (item.kind !== 'Folder' && (item.logicalPath.toLowerCase().startsWith(node.logical!.toLowerCase() + '/'))) files.add(item.path);
    } else if (node.file) files.add(node.file);
  }
  return { project, files: Array.from(files) };
}
