// Errors and warnings of the Problems panel on the projects and solutions of Solution Explorer. VS Code decorates the
// files and folders itself (resourceUri), but a project or solution node stands for a project or solution file: its
// badge counts the errors (else the warnings) of the files under the project folder (each file counted for the
// innermost project), plus those reported on the project file; a solution adds up its projects.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { pathKey } from './git';

interface Counts { errors: number; warnings: number }

// Decorations by path key, with the file they were computed for (change events use its spelling).
const decorations = new Map<string, { file: string; value: vscode.FileDecoration }>();

/** Decoration of a project or solution file (tests). */
export function problemDecoration(file: string): vscode.FileDecoration | undefined {
  return decorations.get(pathKey(file))?.value;
}

function decoration(counts: Counts): vscode.FileDecoration | undefined {
  if (!counts.errors && !counts.warnings) return undefined;
  const badge = (count: number) => count > 9 ? '9+' : String(count);
  return new vscode.FileDecoration(counts.errors ? badge(counts.errors) : badge(counts.warnings),
    l10n.t('{0} errors, {1} warnings', counts.errors, counts.warnings),
    new vscode.ThemeColor(counts.errors ? 'list.errorForeground' : 'list.warningForeground'));
}

export function registerProblemDecorations(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const changed = new vscode.EventEmitter<vscode.Uri[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = async () => {
    const next = new Map<string, { file: string; value: vscode.FileDecoration }>();
    if (vscode.workspace.getConfiguration('problems').get<boolean>('decorations.enabled', true)) {
      const files = new Map<string, Counts>();
      for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
        if (uri.scheme !== 'file') continue;
        const errors = diagnostics.filter(d => d.severity === vscode.DiagnosticSeverity.Error).length;
        const warnings = diagnostics.filter(d => d.severity === vscode.DiagnosticSeverity.Warning).length;
        if (errors || warnings) files.set(pathKey(uri.fsPath), { errors, warnings });
      }
      for (const solution of files.size ? await explorer.solutions() : []) {
        const info = await explorer.info(solution).catch(() => undefined);
        if (!info) continue;
        const projects = info.projects.map(p => ({ path: p.path, file: pathKey(p.path), directory: pathKey(path.dirname(p.path)) + path.sep, counts: { errors: 0, warnings: 0 } }))
          .sort((a, b) => b.directory.length - a.directory.length);
        const total = { errors: 0, warnings: 0, ...files.get(pathKey(solution)) };
        for (const [file, counts] of files) {
          const owner = projects.find(p => file === p.file || file.startsWith(p.directory));
          if (!owner) continue;
          owner.counts.errors += counts.errors;
          owner.counts.warnings += counts.warnings;
          total.errors += counts.errors;
          total.warnings += counts.warnings;
        }
        for (const project of projects) {
          const value = decoration(project.counts);
          if (value) next.set(project.file, { file: project.path, value });
        }
        const value = decoration(total);
        if (value) next.set(pathKey(solution), { file: solution, value });
      }
    }
    const keys = new Set([...decorations.keys(), ...next.keys()]);
    const updated = [...keys].filter(key => decorations.get(key)?.value.badge !== next.get(key)?.value.badge ||
      decorations.get(key)?.value.tooltip !== next.get(key)?.value.tooltip).map(key => vscode.Uri.file((next.get(key) ?? decorations.get(key))!.file));
    decorations.clear();
    for (const [key, value] of next) decorations.set(key, value);
    if (updated.length) changed.fire(updated);
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void update().catch(() => undefined), 300);
  };
  context.subscriptions.push(changed, { dispose: () => clearTimeout(timer) },
    vscode.window.registerFileDecorationProvider({ onDidChangeFileDecorations: changed.event, provideFileDecoration: uri => decorations.get(pathKey(uri.fsPath))?.value }),
    vscode.languages.onDidChangeDiagnostics(schedule),
    explorer.onDidChangeTreeData(schedule),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('problems.decorations.enabled')) schedule(); }));
  schedule();
}
