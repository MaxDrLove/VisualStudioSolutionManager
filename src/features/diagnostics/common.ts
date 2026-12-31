// Helpers shared by the diagnostics windows: navigation to file:line and the helper requests of a solution.
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { invoke } from '../../core/SolutionParser';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { openWithDesigner } from '../../windows/editors';

/** Opens a file at a 1-based line and column (binary logs open in the log viewer). */
export async function openLocation(file: string | null | undefined, line?: number, column?: number): Promise<void> {
  if (!file) return;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) throw new Error(l10n.t('The file "{0}" cannot be found.', file));
  if (/\.binlog$/i.test(file)) return openWithDesigner(file, 'drlove.binlog');
  const position = new vscode.Position(Math.max(0, (line || 1) - 1), Math.max(0, (column || 1) - 1));
  await vscode.window.showTextDocument(vscode.Uri.file(file), { selection: new vscode.Range(position, position), preview: true });
}

/** Sends a diagnostics request for a solution with its settings (active configuration, unloaded projects). */
export function request<T>(explorer: SolutionExplorer, solution: string, action: string, fields: { project?: string; scope?: unknown; data?: unknown } = {}): Promise<T> {
  return invoke<T>(solution, { action, ...fields }, explorer.settings(solution));
}

export const downloadSdk = () => vscode.env.openExternal(vscode.Uri.parse('https://dotnet.microsoft.com/download/dotnet'));
