// Shared plumbing of the services windows: project items and atomic edits through the helper (core/Features/ServiceFeatures.cs),
// package operations, the "MS — Services" output channel and tool runs that never log secret values.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { run, Result } from '../../core/Cli';
import { addPackage, removePackage } from '../../core/Packages';
import { Evaluation, evaluateProperties, invoke } from '../../core/SolutionParser';
import { checkSaved } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';

export interface ServiceItem {
  type: string;
  include: string;
  metadata: Record<string, string>;
  condition: string | null;
}

export interface ServiceChange {
  /** Project properties to set (null removes them). */
  properties?: Record<string, string | null>;
  /** Items to add or update (metadata null removes an entry) or remove. */
  items?: { type: string; include: string; metadata?: Record<string, string | null>; remove?: boolean }[];
  /** Files to create or replace, with a text or the file to copy. */
  files?: { path: string; text?: string; from?: string }[];
  /** Files or folders to delete. */
  deletes?: string[];
  /** Properties to set (null removes them) in other MSBuild files of the project, such as publish profiles. */
  fileProperties?: { path: string; properties: Record<string, string | null> }[];
}

export const projectName = (project: string) => path.basename(project, path.extname(project));
export const lower = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;

/** Items of the given types declared in the project file, and its SDK. */
export function serviceItems(solution: string, project: string, types: string[]): Promise<{ sdk: string | null; items: ServiceItem[] }> {
  return invoke(solution, { action: 'serviceItems', project, data: { types } });
}

/** Applies one transaction of property, item and file changes (undone as a whole on failure), then refreshes the tree. */
export async function applyChange(explorer: SolutionExplorer, solution: string, project: string, change: ServiceChange,
  title = l10n.t('Updating project...')): Promise<void> {
  const files = [project, ...(change.files ?? []).map(f => f.path), ...change.deletes ?? [], ...(change.fileProperties ?? []).map(f => f.path)];
  if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
  checkSaved(files);
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title },
    () => invoke(solution, { action: 'serviceApply', project, data: change }, explorer.settings(solution)));
  explorer.refresh();
}

/** Evaluated properties of the project (active configuration), including the extra ones asked for. */
export function properties(explorer: SolutionExplorer, solution: string, project: string, names: string[]): Promise<Evaluation> {
  return evaluateProperties(solution, project, explorer.settings(solution), names);
}

export function isWeb(sdk: string | null | undefined, evaluation?: Evaluation): boolean {
  return /Microsoft\.NET\.Sdk\.(Web|BlazorWebAssembly)\b/i.test(sdk ?? '') || evaluation?.properties.UsingMicrosoftNETSdkWeb?.toLowerCase() === 'true';
}

let channel: vscode.OutputChannel | undefined;

export function output(): vscode.OutputChannel {
  return channel ??= vscode.window.createOutputChannel('MS — Services');
}

export function disposeOutput(): void {
  channel?.dispose();
  channel = undefined;
}

/**
 * Runs a tool and logs the command line and its output to the Services channel. `hidden` values (passwords, secrets)
 * are replaced by *** in the log.
 */
export async function runLogged(file: string, args: string[], cwd: string, options: { hidden?: string[]; timeout?: number; env?: Record<string, string> } = {}): Promise<Result> {
  const mask = (text: string) => (options.hidden ?? []).filter(Boolean).reduce((value, secret) => value.split(secret).join('***'), text);
  const quote = (arg: string) => /[\s"&]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
  const log = output();
  log.appendLine(`> ${mask([file, ...args].map(quote).join(' '))}`);
  const result = await run(file, args, cwd, options.timeout ?? 600000, options.env);
  const text = mask(`${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`.trim());
  if (text) log.appendLine(text);
  log.appendLine(l10n.t('Exit code: {0}', result.code));
  return result;
}

/** Like runLogged, streaming the output lines to the channel (long builds and publishes). */
export function runStreaming(file: string, args: string[], cwd: string, onLine?: (line: string) => void): Promise<number> {
  const log = output();
  log.appendLine(`> ${[file, ...args].map(arg => /[\s"&]/.test(arg) ? `"${arg}"` : arg).join(' ')}`);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, windowsHide: true, env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
    let pending = '';
    const write = (chunk: Buffer) => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        log.appendLine(line);
        onLine?.(line);
      }
    };
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', reject);
    child.on('close', code => {
      if (pending) {
        log.appendLine(pending);
        onLine?.(pending);
      }
      log.appendLine(l10n.t('Exit code: {0}', code ?? -1));
      resolve(code ?? -1);
    });
  });
}

/** Last lines of a failed tool run, for error messages. */
export function failure(result: Result, tool: string): Error {
  const text = (result.stderr.trim() || result.stdout.trim()).split(/\r?\n/).slice(-12).join('\n');
  return new Error(`${tool}: ${text || l10n.t('exit code {0}', result.code)}`);
}

/** Package references declared in the project file. */
export async function referencedPackages(solution: string, project: string): Promise<string[]> {
  return (await serviceItems(solution, project, ['PackageReference'])).items.map(i => i.include);
}

/** Adds the missing packages with `dotnet add package` (latest compatible version), logging to the Services channel. */
export async function addPackages(explorer: SolutionExplorer, solution: string, project: string, ids: string[]): Promise<string[]> {
  const present = new Set((await referencedPackages(solution, project)).map(id => id.toLowerCase()));
  const missing = ids.filter(id => !present.has(id.toLowerCase()));
  if (!missing.length) return [];
  if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
  checkSaved([project]);
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Adding NuGet packages...') }, async progress => {
    for (const id of missing) {
      progress.report({ message: id });
      output().appendLine(`> dotnet add package ${id}`);
      output().appendLine((await addPackage(project, id)).trim());
    }
  });
  explorer.refresh();
  return missing;
}

/** Removes the packages referenced by the project among `ids`. */
export async function removePackages(explorer: SolutionExplorer, solution: string, project: string, ids: string[]): Promise<void> {
  const present = new Set((await referencedPackages(solution, project)).map(id => id.toLowerCase()));
  const found = ids.filter(id => present.has(id.toLowerCase()));
  if (!found.length) return;
  if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
  checkSaved([project]);
  for (const id of found) {
    output().appendLine(`> dotnet remove package ${id}`);
    output().appendLine((await removePackage(project, id)).trim());
  }
  explorer.refresh();
}

/** Downloads a text document (specifications, WSDL, .proto files). */
export async function download(url: string): Promise<string> {
  const response = await fetch(url, { headers: { Accept: 'application/json, application/yaml, text/yaml, application/xml, text/xml, */*' } });
  if (!response.ok) throw new Error(l10n.t('{0} returned {1} {2}.', url, response.status, response.statusText));
  return await response.text();
}

/** Reads a local file or downloads a URL. */
export async function readSource(source: string): Promise<string> {
  if (/^https?:\/\//i.test(source)) return download(source);
  if (!fs.existsSync(source)) throw new Error(l10n.t('The file "{0}" was not found.', source));
  return fs.readFileSync(source, 'utf8');
}

/** Project-relative path with backslashes, as MSBuild items are written by Visual Studio. */
export function itemPath(project: string, file: string): string {
  return path.relative(path.dirname(project), file).replace(/\//g, '\\');
}

/** Opens a file in an editor. */
export async function openFile(file: string): Promise<void> {
  await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
}

/** Asks for a file (Browse... buttons). */
export async function pickFile(title: string, filters?: Record<string, string[]>, save = false, defaultPath?: string): Promise<string | undefined> {
  if (save) return (await vscode.window.showSaveDialog({ title, filters, defaultUri: defaultPath ? vscode.Uri.file(defaultPath) : undefined }))?.fsPath;
  const picked = await vscode.window.showOpenDialog({ title, filters, canSelectMany: false, defaultUri: defaultPath ? vscode.Uri.file(defaultPath) : undefined });
  return picked?.[0]?.fsPath;
}
