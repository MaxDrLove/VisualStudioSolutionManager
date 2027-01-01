// Solution Explorer filters, like Visual Studio's filter button: Pending Changes Filter (files with Git changes), Open
// Files Filter (files open in editor tabs) and Errors Only Filter (files with errors in the Problems panel). The main tree
// then shows the matching files with the solutions, solution folders, projects and folders containing them, and follows
// the changes, tabs and problems while the filter is active.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { gitApi, pathKey, pendingChanges } from './git';

/** Files of the editor tabs: text editors, diff editors (modified side), designers (custom editors) and notebooks. */
export function openFiles(): Set<string> {
  const files = new Set<string>();
  for (const group of vscode.window.tabGroups.all)
    for (const tab of group.tabs) {
      const input = tab.input;
      const uri = input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook ? input.uri
        : input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff ? input.modified : undefined;
      if (uri?.scheme === 'file') files.add(pathKey(uri.fsPath));
    }
  return files;
}

/** Files with errors in the Problems panel (builds, language servers, analyzers...). */
export function filesWithErrors(): Set<string> {
  const files = new Set<string>();
  for (const [uri, diagnostics] of vscode.languages.getDiagnostics())
    if (uri.scheme === 'file' && diagnostics.some(d => d.severity === vscode.DiagnosticSeverity.Error)) files.add(pathKey(uri.fsPath));
  return files;
}

export function registerViewFilters(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  let files = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const watchers: vscode.Disposable[] = [];
  const stop = () => {
    watchers.splice(0).forEach(watcher => watcher.dispose());
    clearTimeout(timer);
  };
  context.subscriptions.push({ dispose: stop });

  // Recomputes the matching files after a burst of events; the tree is redrawn only when they changed.
  const schedule = (compute: () => Set<string>) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const next = compute();
      if (next.size === files.size && [...next].every(file => files.has(file))) return;
      files = next;
      explorer.redraw();
    }, 300);
  };
  const apply = (id: string, message: string, compute: () => Set<string>) => {
    files = compute();
    return explorer.setFilter({
      id, message, matches: file => files.has(pathKey(file)),
      contains: directory => {
        const prefix = pathKey(directory) + path.sep;
        for (const file of files) if (file.startsWith(prefix)) return true;
        return false;
      }
    });
  };
  const command = (name: string, run: () => Promise<unknown>) => context.subscriptions.push(vscode.commands.registerCommand(`ms.${name}`, async () => {
    try {
      return await run();
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }));

  // Each filter command toggles its filter, and replaces the other one.
  command('filterPendingChanges', async () => {
    stop();
    if (explorer.filter?.id === 'pending') return explorer.setFilter(undefined);
    const git = await gitApi();
    if (!git) throw new Error(l10n.t('Git is not available: enable the Git extension (git.enabled setting).'));
    const compute = () => new Set(pendingChanges(git).keys());
    const watch = (repository: { state: { onDidChange: vscode.Event<void> } }) => watchers.push(repository.state.onDidChange(() => schedule(compute)));
    git.repositories.forEach(watch);
    watchers.push(git.onDidOpenRepository(repository => {
      watch(repository);
      schedule(compute);
    }), git.onDidCloseRepository(() => schedule(compute)));
    return apply('pending', l10n.t('Pending Changes Filter: files with Git changes.'), compute);
  });

  command('filterOpenFiles', async () => {
    stop();
    if (explorer.filter?.id === 'open') return explorer.setFilter(undefined);
    watchers.push(vscode.window.tabGroups.onDidChangeTabs(() => schedule(openFiles)), vscode.window.tabGroups.onDidChangeTabGroups(() => schedule(openFiles)));
    return apply('open', l10n.t('Open Files Filter: files open in editors.'), openFiles);
  });

  command('filterErrors', async () => {
    stop();
    if (explorer.filter?.id === 'errors') return explorer.setFilter(undefined);
    watchers.push(vscode.languages.onDidChangeDiagnostics(() => schedule(filesWithErrors)));
    return apply('errors', l10n.t('Errors Only Filter: files with errors in the Problems panel.'), filesWithErrors);
  });

  command('clearFilter', async () => {
    stop();
    return explorer.setFilter(undefined);
  });
}
