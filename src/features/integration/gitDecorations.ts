// Git status of projects and solutions in Solution Explorer. VS Code's Git extension decorates the files and, through
// their parent folders, the physical folders; a project or solution node stands for a project or solution file, so it
// gets the status of the files it contains here: the letter of the most important change (conflict "!", modified "M",
// deleted "D", renamed "R", added "A", untracked "U") in the Git color, with the counts in the tooltip. Files count for
// the innermost project whose folder contains them; a solution adds up its projects and solution items. When the
// project or solution file is changed itself, the Git extension's decoration of that file is shown instead.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { GitCategory, gitCategory, gitCategoryOrder, GitCounts, gitSummary } from '../../core/Git';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { GitApi, gitApi, GitRepository, pathKey } from './git';

const decorations = new Map<string, { file: string; value: vscode.FileDecoration }>();

/** Git decoration of a project or solution file (tests). */
export function gitDecoration(file: string): vscode.FileDecoration | undefined {
  return decorations.get(pathKey(file))?.value;
}

/** Category of every changed file of the open repositories (the most important one when a file has several). */
function changedFiles(api: GitApi): Map<string, GitCategory> {
  const files = new Map<string, GitCategory>();
  const rank = (category: GitCategory) => gitCategoryOrder.indexOf(category);
  for (const repository of api.repositories) {
    const state = repository.state;
    for (const change of [...state.mergeChanges, ...state.indexChanges, ...state.workingTreeChanges, ...state.untrackedChanges ?? []]) {
      const category = gitCategory(change.status);
      if (!category) continue;
      const key = pathKey(change.uri.fsPath);
      const current = files.get(key);
      if (!current || rank(category) < rank(current)) files.set(key, category);
    }
  }
  return files;
}

export function registerGitDecorations(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const changed = new vscode.EventEmitter<vscode.Uri[]>();
  let api: GitApi | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watched = new Map<GitRepository, vscode.Disposable>();
  const update = async () => {
    const next = new Map<string, { file: string; value: vscode.FileDecoration }>();
    const enabled = vscode.workspace.getConfiguration('git').get<boolean>('decorations.enabled', true);
    const files = api && enabled ? changedFiles(api) : new Map<string, GitCategory>();
    for (const solution of files.size ? await explorer.solutions() : []) {
      const info = await explorer.info(solution).catch(() => undefined);
      if (!info) continue;
      const projects = info.projects.map(p => ({ path: p.path, file: pathKey(p.path), directory: pathKey(path.dirname(p.path)) + path.sep, counts: {} as GitCounts }))
        .sort((a, b) => b.directory.length - a.directory.length);
      const total: GitCounts = {};
      const add = (counts: GitCounts, category: GitCategory) => { counts[category] = (counts[category] ?? 0) + 1; };
      const items = new Set(info.folders.flatMap(folder => folder.files.map(pathKey)));
      for (const [file, category] of files) {
        const owner = projects.find(p => file === p.file || file.startsWith(p.directory));
        if (owner) add(owner.counts, category);
        if (owner || items.has(file) || file === pathKey(solution)) add(total, category);
      }
      const decorate = (file: string, counts: GitCounts) => {
        const summary = gitSummary(counts);
        // A changed project or solution file has the Git extension's own decoration.
        if (summary && !files.has(pathKey(file)))
          next.set(pathKey(file), { file, value: new vscode.FileDecoration(summary.letter, summary.text, new vscode.ThemeColor(summary.color)) });
      };
      for (const project of projects) decorate(project.path, project.counts);
      decorate(solution, total);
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
  const watch = (repository: GitRepository) => {
    if (!watched.has(repository)) watched.set(repository, repository.state.onDidChange(schedule));
  };
  const subscriptions: vscode.Disposable[] = [];
  context.subscriptions.push(changed, { dispose: () => { clearTimeout(timer); watched.forEach(d => d.dispose()); subscriptions.forEach(d => d.dispose()); } },
    vscode.window.registerFileDecorationProvider({ onDidChangeFileDecorations: changed.event, provideFileDecoration: uri => decorations.get(pathKey(uri.fsPath))?.value }),
    explorer.onDidChangeTreeData(schedule),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('git.decorations.enabled')) schedule(); }));
  // (Re)connects to the Git extension: at startup and when it is enabled or disabled (git.enabled).
  const connect = async () => {
    subscriptions.splice(0).forEach(d => d.dispose());
    watched.forEach(d => d.dispose());
    watched.clear();
    api = await gitApi();
    if (api) {
      api.repositories.forEach(watch);
      subscriptions.push(api.onDidOpenRepository(repository => { watch(repository); schedule(); }),
        api.onDidCloseRepository(repository => { watched.get(repository)?.dispose(); watched.delete(repository); schedule(); }));
    }
    schedule();
  };
  void connect().then(() => {
    const extension = vscode.extensions.getExtension<{ onDidChangeEnablement?: vscode.Event<boolean> }>('vscode.git');
    const enablement = extension?.isActive ? extension.exports?.onDidChangeEnablement : undefined;
    if (enablement) context.subscriptions.push(enablement(() => void connect()));
  });
}
