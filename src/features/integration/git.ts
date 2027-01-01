// Git submenu of Solution Explorer items, like Visual Studio's: Commit or Stash..., Undo Changes..., Stage, Unstage,
// Compare with Unmodified..., View History... and Annotate (Blame). Built on the API of VS Code's Git extension; the
// submenu shows while that extension has an open repository (ms.git context key).
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BlameLine, blameLabels, CommitFile, parseBlame, parseNameStatus, repositoryPath, uncommitted } from '../../core/Git';
import { l10n } from '../../core/l10n';
import { checkSaved, confirm, projectFiles } from '../../ui';
import { isUnloaded, projectRoot, SolutionExplorer, SolutionNode } from '../../views/SolutionExplorer';
import { registerFeature, Target } from '../registry';

// ---- Subset of the Git extension API, version 1 (extensions/git/src/api/git.d.ts in the VS Code repository) ----------
export interface GitChange { readonly uri: vscode.Uri; readonly originalUri: vscode.Uri; readonly renameUri?: vscode.Uri; readonly status: number }
export interface GitCommit { readonly hash: string; readonly message: string; readonly parents: string[]; readonly authorDate?: Date; readonly authorName?: string }
export interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly mergeChanges: GitChange[];
    readonly indexChanges: GitChange[];
    readonly workingTreeChanges: GitChange[];
    /** Untracked files when git.untrackedChanges is "separate" (VS Code 1.86+); otherwise they are working tree changes. */
    readonly untrackedChanges?: GitChange[];
    readonly onDidChange: vscode.Event<void>;
  };
  add(paths: string[]): Promise<void>;
  revert(paths: string[]): Promise<void>;
  clean(paths: string[]): Promise<void>;
  log(options?: { maxEntries?: number; path?: string }): Promise<GitCommit[]>;
}
export interface GitApi {
  readonly git: { readonly path: string };
  readonly repositories: GitRepository[];
  readonly onDidOpenRepository: vscode.Event<GitRepository>;
  readonly onDidCloseRepository: vscode.Event<GitRepository>;
  getRepository(uri: vscode.Uri): GitRepository | null;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}
interface GitExtension { readonly enabled: boolean; readonly onDidChangeEnablement: vscode.Event<boolean>; getAPI(version: 1): GitApi }

async function gitExtension(): Promise<GitExtension | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  try {
    return extension && (extension.isActive ? extension.exports : await extension.activate());
  } catch {
    return undefined;
  }
}

/** API of the Git extension, or undefined when it is disabled (git.enabled) or missing. */
export async function gitApi(): Promise<GitApi | undefined> {
  const extension = await gitExtension();
  return extension?.enabled ? extension.getAPI(1) : undefined;
}

// Status values of the Git extension API: files without a committed version.
const INDEX_ADDED = 1, UNTRACKED = 7, INTENT_TO_ADD = 9;

/** Key of a path in the change and filter sets (case-insensitive on Windows). */
export const pathKey = (file: string) => process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);

export interface PendingChange {
  repository: GitRepository;
  /** Path reported by Git. */
  file: string;
  staged: boolean;
  unstaged: boolean;
  /** New file: untracked or added to the index, without a committed version. */
  added: boolean;
}

/** Pending changes of the open repositories (merge, staged, unstaged and untracked), keyed by pathKey. */
export function pendingChanges(api: GitApi): Map<string, PendingChange> {
  const changes = new Map<string, PendingChange>();
  const record = (repository: GitRepository, change: GitChange, staged: boolean) => {
    const file = change.uri.fsPath;
    const entry = changes.get(pathKey(file)) ?? { repository, file, staged: false, unstaged: false, added: false };
    if (staged) entry.staged = true;
    else entry.unstaged = true;
    if ([INDEX_ADDED, UNTRACKED, INTENT_TO_ADD].includes(change.status)) entry.added = true;
    changes.set(pathKey(file), entry);
  };
  for (const repository of api.repositories) {
    const state = repository.state;
    for (const change of state.indexChanges) record(repository, change, true);
    for (const change of [...state.mergeChanges, ...state.workingTreeChanges, ...state.untrackedChanges ?? []]) record(repository, change, false);
  }
  return changes;
}

function run(git: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => execFile(git, args, { cwd, windowsHide: true, maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) =>
    error ? reject(new Error((stderr || error.message).trim())) : resolve(stdout)));
}

const fileKinds = ['file', 'solutionFile', 'extraFile', 'fsFile'];

/**
 * Files covered by the selected items: files (with their nested files), the items of folders and projects (the project
 * file included), the solution file, solution items and loaded projects of solutions, and the content of solution folders.
 */
async function selectionFiles(explorer: SolutionExplorer, nodes: SolutionNode[]): Promise<string[]> {
  const files = new Set<string>();
  const addProject = async (solution: string, project: string) => {
    files.add(project);
    const evaluation = await explorer.evaluation(solution, project).catch(() => undefined);
    for (const item of evaluation?.files ?? []) if (item.kind !== 'Folder') files.add(item.path);
  };
  const visit = async (node: SolutionNode): Promise<void> => {
    if (fileKinds.includes(node.kind)) {
      if (node.file) files.add(node.file);
      for (const child of node.children) await visit(child);
    } else if (node.kind === 'folder' && node.evaluation && node.logical) {
      for (const file of projectFiles([node]).files) files.add(file);
    } else if (node.kind === 'project') {
      await addProject(node.solution, node.project!.path);
    } else if (node.kind === 'unloaded') {
      files.add(node.project!.path);
    } else if (node.kind === 'solutionFolder') {
      for (const child of node.children) await visit(child);
    } else if (node.kind === 'solution') {
      files.add(node.solution);
      const info = await explorer.info(node.solution);
      const settings = explorer.settings(node.solution);
      for (const folder of info.folders) for (const file of folder.files) files.add(file);
      for (const project of info.projects) {
        if (project.exists && !isUnloaded(settings, project)) await addProject(node.solution, project.path);
        else files.add(project.path);
      }
    }
  };
  for (const node of nodes) await visit(node);
  return [...files];
}

/** Line annotations of Annotate (Blame), per document, until the document is edited or closed or Annotate is run again. */
class Annotations implements vscode.Disposable {
  private readonly shown = new Map<string, { type: vscode.TextEditorDecorationType; options: vscode.DecorationOptions[] }>();
  private readonly subscriptions = [
    vscode.workspace.onDidChangeTextDocument(event => { if (event.contentChanges.length) this.hide(event.document.uri); }),
    vscode.workspace.onDidCloseTextDocument(document => this.hide(document.uri)),
    vscode.window.onDidChangeVisibleTextEditors(editors => this.apply(editors))
  ];

  has(uri: vscode.Uri): boolean {
    return this.shown.has(uri.toString());
  }

  /** Annotates the document and returns the label of each line (index 0 = line 1). */
  show(uri: vscode.Uri, lines: BlameLine[]): string[] {
    this.hide(uri);
    const labels = blameLabels(lines);
    const type = vscode.window.createTextEditorDecorationType({
      before: { color: new vscode.ThemeColor('editorLineNumber.foreground'), margin: '0 1.5em 0 0' }
    });
    const options = lines.map(entry => ({
      range: new vscode.Range(entry.line - 1, 0, entry.line - 1, 0),
      hoverMessage: entry.hash === uncommitted ? undefined : new vscode.MarkdownString().appendText(
        `${entry.hash.slice(0, 10)} — ${entry.summary}\n${entry.author}, ${new Date(entry.time * 1000).toLocaleString(vscode.env.language)}`),
      // A fixed width aligns the code of every line; unlabeled lines keep that width with a non-breaking space.
      renderOptions: { before: { contentText: labels[entry.line - 1] || '\u00a0', width: '34ch' } }
    }));
    this.shown.set(uri.toString(), { type, options });
    this.apply(vscode.window.visibleTextEditors);
    return labels;
  }

  hide(uri: vscode.Uri): boolean {
    const entry = this.shown.get(uri.toString());
    if (!entry) return false;
    this.shown.delete(uri.toString());
    entry.type.dispose();
    return true;
  }

  private apply(editors: readonly vscode.TextEditor[]): void {
    for (const editor of editors) {
      const entry = this.shown.get(editor.document.uri.toString());
      if (entry) editor.setDecorations(entry.type, entry.options);
    }
  }

  dispose(): void {
    for (const entry of this.shown.values()) entry.type.dispose();
    this.shown.clear();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}

export function registerGit(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const annotations = new Annotations();
  context.subscriptions.push(annotations);

  // ms.git: the Git extension is enabled and has an open repository (shows the Git submenu).
  let api: GitApi | undefined;
  const watched: vscode.Disposable[] = [];
  const updateContext = () => void vscode.commands.executeCommand('setContext', 'ms.git', !!api?.repositories.length);
  const connect = async () => {
    watched.splice(0).forEach(d => d.dispose());
    api = await gitApi();
    if (api) watched.push(api.onDidOpenRepository(updateContext), api.onDidCloseRepository(updateContext));
    updateContext();
  };
  context.subscriptions.push({ dispose: () => watched.forEach(d => d.dispose()) });
  void gitExtension().then(extension => {
    if (extension) context.subscriptions.push(extension.onDidChangeEnablement(() => void connect()));
    return connect();
  });

  const need = async (): Promise<GitApi> => {
    api ??= await gitApi();
    if (!api) throw new Error(l10n.t('Git is not available: enable the Git extension (git.enabled setting).'));
    return api;
  };

  // Items a command applies to: the selection, else the target's node, else its solution.
  const selected = (target: Target | undefined, nodes: SolutionNode[]): SolutionNode[] => {
    if (nodes.length) return nodes;
    if (target?.node) return [target.node];
    if (target?.solution) return [explorer.solutionNode(target.solution)];
    throw new Error(l10n.t('No solution found. Open or create a solution.'));
  };

  const changesOf = async (target: Target | undefined, nodes: SolutionNode[]) => {
    const git = await need();
    const pending = pendingChanges(git);
    const found = new Map<string, PendingChange>();
    const items = selected(target, nodes);
    for (const file of await selectionFiles(explorer, items)) {
      const change = pending.get(pathKey(file));
      if (change) found.set(pathKey(change.file), change);
    }
    // Folders of the File System view: the changes under them.
    for (const node of items)
      if (node.kind === 'fsFolder' && node.file) {
        const prefix = pathKey(node.file) + path.sep;
        for (const [key, change] of pending) if (key.startsWith(prefix)) found.set(key, change);
      }
    return [...found.values()];
  };

  const byRepository = (changes: PendingChange[]) => {
    const groups = new Map<GitRepository, string[]>();
    for (const change of changes) groups.set(change.repository, [...groups.get(change.repository) ?? [], change.file]);
    return groups;
  };

  // The single file a command shows: a file item, the project file of a project, the solution file of a solution.
  const fileOf = (target: Target | undefined): string => {
    const node = target?.node;
    if (node) {
      if (node.kind === 'project' || node.kind === 'unloaded') return node.project!.path;
      if (node.kind === 'solution') return node.solution;
      if (fileKinds.includes(node.kind) && node.file) return node.file;
      throw new Error(l10n.t('Select a file, a project or a solution.'));
    }
    if (target?.file ?? target?.solution) return (target.file ?? target.solution)!;
    throw new Error(l10n.t('No solution found. Open or create a solution.'));
  };

  const repositoryOf = (git: GitApi, file: string): GitRepository => {
    const repository = git.getRepository(vscode.Uri.file(file));
    if (!repository) throw new Error(l10n.t('{0} is not in a Git repository.', path.basename(file)));
    return repository;
  };

  // Commit or Stash...: the Source Control view (commit message, stash commands).
  registerFeature(context, explorer, 'gitCommit', () => vscode.commands.executeCommand('workbench.view.scm'), false);

  registerFeature(context, explorer, 'gitStage', async (target, nodes) => {
    const changes = (await changesOf(target, nodes)).filter(change => change.unstaged);
    if (!changes.length) return void vscode.window.showInformationMessage(l10n.t('There are no changes to stage.'));
    for (const [repository, files] of byRepository(changes)) await repository.add(files);
    return changes.length;
  });

  registerFeature(context, explorer, 'gitUnstage', async (target, nodes) => {
    const changes = (await changesOf(target, nodes)).filter(change => change.staged);
    if (!changes.length) return void vscode.window.showInformationMessage(l10n.t('There are no staged changes.'));
    for (const [repository, files] of byRepository(changes)) await repository.revert(files);
    return changes.length;
  });

  // Undo Changes...: staged and unstaged changes go back to the committed version; new files are deleted.
  registerFeature(context, explorer, 'gitUndo', async (target, nodes) => {
    const changes = await changesOf(target, nodes);
    if (!changes.length) return void vscode.window.showInformationMessage(l10n.t('There are no changes to undo.'));
    checkSaved(changes.map(change => change.file));
    const names = changes.map(change => path.basename(change.file));
    const added = changes.filter(change => change.added).map(change => path.basename(change.file));
    const detail = [names.slice(0, 15).join('\n') + (names.length > 15 ? '\n…' : ''),
      added.length ? l10n.t('These new files will be deleted: {0}.', added.join(', ')) : ''].filter(Boolean).join('\n\n');
    const message = changes.length === 1 ? l10n.t('Undo the changes to {0}?', names[0]) : l10n.t('Undo the changes to {0} files?', changes.length);
    if (!await confirm(message, detail, l10n.t('Undo Changes'))) return undefined;
    for (const [repository, files] of byRepository(changes.filter(change => change.staged))) await repository.revert(files);
    for (const [repository, files] of byRepository(changes)) await repository.clean(files);
    return changes.length;
  });

  // Compare with Unmodified...: the committed version (HEAD) against the file on disk.
  registerFeature(context, explorer, 'gitCompare', async target => {
    const git = await need();
    const file = fileOf(target);
    repositoryOf(git, file);
    if (pendingChanges(git).get(pathKey(file))?.added) throw new Error(l10n.t('{0} has no committed version.', path.basename(file)));
    const uri = vscode.Uri.file(file);
    await vscode.commands.executeCommand('vscode.diff', git.toGitUri(uri, 'HEAD'), uri, l10n.t('{0} (Unmodified ↔ Working Tree)', path.basename(file)));
  }, false);

  // Shows the version of `file` (repository-relative) changed by a commit: the diff with its first parent, or the file
  // alone when the commit added or deleted it.
  const showCommitFile = async (git: GitApi, root: string, commit: GitCommit, entry: CommitFile) => {
    const uri = vscode.Uri.file(path.join(root, ...entry.path.split('/')));
    const short = commit.hash.slice(0, 7);
    const name = path.posix.basename(entry.path);
    if (entry.status === 'A' || !commit.parents.length)
      return vscode.commands.executeCommand('vscode.open', git.toGitUri(uri, commit.hash));
    if (entry.status === 'D') return vscode.commands.executeCommand('vscode.open', git.toGitUri(uri, `${commit.hash}^`));
    const before = vscode.Uri.file(path.join(root, ...(entry.original ?? entry.path).split('/')));
    return vscode.commands.executeCommand('vscode.diff', git.toGitUri(before, `${commit.hash}^`), git.toGitUri(uri, commit.hash), `${name} (${short}^ ↔ ${short})`);
  };

  // Files changed by a commit under `scope` (repository-relative), against its first parent.
  const commitFiles = async (git: GitApi, root: string, commit: GitCommit, scope: string): Promise<CommitFile[]> => {
    const args = commit.parents.length ? ['diff', '--name-status', '-M', `${commit.hash}^`, commit.hash] : ['show', '--name-status', '--format=', commit.hash];
    return parseNameStatus(await run(git.git.path, [...args, '--', scope], root));
  };

  // View History...: the commits of a file (then its diff), or of the folder of a project, folder or solution (then the
  // files of the chosen commit).
  registerFeature(context, explorer, 'gitHistory', async target => {
    const git = await need();
    const node = target?.node;
    let scope: string;
    let single = false;
    if (node ? fileKinds.includes(node.kind) && !!node.file : !!target?.file) {
      scope = node?.file ?? target!.file!;
      single = true;
    } else if ((node?.kind === 'folder' || node?.kind === 'fsFolder') && node.file) scope = node.file;
    else if (node?.project && ['project', 'unloaded', 'folder'].includes(node.kind)) scope = projectRoot(node.project);
    else if (target?.solution) scope = path.dirname(target.solution);
    else throw new Error(l10n.t('No solution found. Open or create a solution.'));
    const repository = repositoryOf(git, scope);
    const root = repository.rootUri.fsPath;
    const relative = repositoryPath(root, scope);
    const commits = await repository.log({ maxEntries: 500, ...relative === '.' ? {} : { path: relative } });
    if (!commits.length) return void vscode.window.showInformationMessage(l10n.t('No commits found for {0}.', path.basename(scope)));
    const picked = await vscode.window.showQuickPick(commits.map(commit => ({
      label: `$(git-commit) ${commit.message.split('\n')[0]}`,
      description: [commit.hash.slice(0, 7), commit.authorName, commit.authorDate?.toLocaleDateString(vscode.env.language)].filter(Boolean).join(' · '),
      commit
    })), { title: l10n.t('History — {0}', path.basename(scope)), matchOnDescription: true });
    if (!picked) return undefined;
    const files = await commitFiles(git, root, picked.commit, relative);
    if (single) return showCommitFile(git, root, picked.commit, files[0] ?? { status: 'M', path: relative });
    if (!files.length) return void vscode.window.showInformationMessage(l10n.t('This commit has no file changes in {0}.', path.basename(scope)));
    const file = files.length === 1 ? { entry: files[0] } : await vscode.window.showQuickPick(files.map(entry => ({
      label: path.posix.basename(entry.path), description: `${entry.status} · ${path.posix.dirname(entry.path)}`, entry
    })), { title: `${picked.commit.hash.slice(0, 7)} — ${picked.commit.message.split('\n')[0]}`, matchOnDescription: true });
    return file ? showCommitFile(git, root, picked.commit, file.entry) : undefined;
  }, false);

  // Annotate (Blame): who last changed each line, shown before the lines of the file; run again to hide it.
  registerFeature(context, explorer, 'gitBlame', async target => {
    const git = await need();
    const file = fileOf(target);
    const root = repositoryOf(git, file).rootUri.fsPath;
    const uri = vscode.Uri.file(file);
    const editor = await vscode.window.showTextDocument(uri, { preview: false });
    if (annotations.hide(uri)) return [];
    if (editor.document.isDirty) throw new Error(l10n.t('Save {0} first.', path.basename(file)));
    const lines = parseBlame(await run(git.git.path, ['blame', '--line-porcelain', '--', repositoryPath(root, file)], root));
    return annotations.show(uri, lines);
  }, false);
}
