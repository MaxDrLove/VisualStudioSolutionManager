// Shared plumbing of the C++ windows: requests to the .NET helper (core/Features/Cpp), approved edits of project
// files, window reuse and the C++ diagnostics shown in the Problems view.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke } from '../../core/SolutionParser';
import { CppDiagnostic } from '../../core/CppAnalysis';
import { checkSaved } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';

export const isCppProject = (project?: string) => !!project && /\.vcxproj$/i.test(project);

export const lower = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;

export const projectName = (project: string) => path.basename(project, path.extname(project));

/** Requires a C++ project target. */
export function needCpp(project: string | undefined): string {
  if (!project) throw new Error(l10n.t('Select a project in Solution Explorer.'));
  if (!isCppProject(project)) throw new Error(l10n.t('This command applies to C++ projects (.vcxproj).'));
  return project;
}

/** Read-only request to the .NET helper (evaluations run MSBuild: the project must be approved first). */
export async function cppRead<T>(explorer: SolutionExplorer, solution: string, action: string, project: string | undefined,
  data: Record<string, unknown> = {}): Promise<T> {
  return invoke<T>(solution, { action, project, data }, explorer.settings(solution));
}

/**
 * Edit request: every file it may write (the project, its .filters file and `files`) must be approved and saved,
 * then the tree refreshes. Throws "Operation cancelled." when the user declines.
 */
export async function cppEdit<T = { success: true; path?: string }>(explorer: SolutionExplorer, solution: string, action: string,
  project: string | undefined, data: Record<string, unknown>, files: string[] = [], title = l10n.t('Updating project...')): Promise<T> {
  const affected = [...project ? [project, `${project}.filters`] : [], ...files];
  for (const file of affected) {
    if (!await explorer.approve(file)) throw new Error(l10n.t('Operation cancelled.'));
  }
  checkSaved(affected);
  try {
    return await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title },
      () => invoke<T>(solution, { action, project, data }, explorer.settings(solution)));
  } finally {
    explorer.refresh();
  }
}

/** Reveals an open window with this key (returns it), or undefined when a new one must be opened. */
export function reveal(key: string): Window | undefined {
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  return undefined;
}

export async function openFile(file: string, line = 0): Promise<void> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const position = new vscode.Position(Math.max(0, line - 1), 0);
  await vscode.window.showTextDocument(document, { preview: false, selection: new vscode.Range(position, position) });
}

let collection: vscode.DiagnosticCollection | undefined;

/** "MS PCH" and "MS C++ modules" diagnostics in the Problems view, replaced per source (pch, modules) and project. */
export function initDiagnostics(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection('drlove-cpp');
  context.subscriptions.push(collection);
}

const published = new Map<string, Map<string, vscode.Diagnostic[]>>();

export function publish(source: 'pch' | 'modules', project: string, diagnostics: CppDiagnostic[]): void {
  if (!collection) return;
  const key = `${source}\0${lower(project)}`;
  const previous = published.get(key);
  const next = new Map<string, vscode.Diagnostic[]>();
  for (const item of diagnostics) {
    const severity = item.severity === 'error' ? vscode.DiagnosticSeverity.Error
      : item.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
    const line = Math.max(0, item.line - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, 0, line, 1000),
      item.configurations.length ? `${item.message} (${item.configurations.join(', ')})` : item.message, severity);
    diagnostic.code = item.code;
    diagnostic.source = source === 'pch' ? l10n.t('MS PCH') : l10n.t('MS C++ modules');
    const file = lower(item.file);
    next.set(file, [...next.get(file) ?? [], diagnostic]);
  }
  published.set(key, next);
  // Files keep the diagnostics of the other sources/projects.
  const files = new Set([...previous?.keys() ?? [], ...next.keys()]);
  const originals = new Map(diagnostics.map(d => [lower(d.file), d.file]));
  for (const file of files) {
    const all = [...published.values()].flatMap(map => map.get(file) ?? []);
    const uri = vscode.Uri.file(originals.get(file) ?? file);
    collection.set(uri, all.length ? all : undefined);
  }
}
