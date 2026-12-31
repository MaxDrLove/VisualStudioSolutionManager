import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { nest } from '../core/Nesting';
import { detectProjectFile, packagesConfigFile, ProjectType } from '../core/ProjectTypes';
import {
  Configuration, evaluateProject, Evaluation, parseSolution, ProjectFile, ProjectInfo, Reference, Settings, SolutionInfo, StartupEntry
} from '../core/SolutionParser';
import { l10n } from '../core/l10n';

export type Kind = 'solution' | 'solutionFolder' | 'solutionFile' | 'project' | 'unloaded' | 'folder' | 'file' | 'extraFile' |
  'dependencies' | 'group' | 'reference' | 'package' | 'issues' | 'error';

const icons: Partial<Record<Kind, string>> = {
  solution: 'library', solutionFolder: 'folder-library', folder: 'folder', dependencies: 'references',
  group: 'folder-library', package: 'package', unloaded: 'circle-slash', error: 'error', issues: 'warning', extraFile: 'file'
};
const projectIcons: Record<string, string> = {
  '.csproj': 'symbol-class', '.vcxproj': 'file-binary', '.fsproj': 'symbol-function', '.vbproj': 'symbol-module',
  '.shproj': 'symbol-namespace', '.esproj': 'symbol-event', '.sqlproj': 'database', '.wapproj': 'package', '.pyproj': 'symbol-misc'
};
const referenceIcons: Record<string, string> = {
  ProjectReference: 'project', PackageReference: 'package', FrameworkReference: 'library', Reference: 'symbol-namespace',
  COMReference: 'plug', Analyzer: 'beaker', SharedProject: 'symbol-namespace', Vcpkg: 'package', Solution: 'arrow-right'
};
// Labels of the groups under the Dependencies (.NET) / References (C++) node, keyed by reference kind.
export const groups: Record<string, string> = {
  ProjectReference: l10n.t('Projects'), PackageReference: l10n.t('Packages'), FrameworkReference: l10n.t('Frameworks'), Reference: l10n.t('Assemblies'),
  COMReference: 'COM', Analyzer: l10n.t('Analyzers'), SharedProject: l10n.t('Shared Projects'), Vcpkg: l10n.t('{0} Packages', 'vcpkg'),
  Solution: l10n.t('Build Dependencies')
};
const expandable: Kind[] = ['solution', 'solutionFolder', 'project', 'folder', 'dependencies', 'group'];

// Visual Studio style icons (media/icons/*.svg) for solutions and the main project types; other nodes use codicons.
const brandedIcons: Record<string, string> = {
  '.sln': 'solution', '.slnx': 'solution', '.slnf': 'solution',
  '.csproj': 'csharp', '.vbproj': 'vb', '.fsproj': 'fsharp', '.vcxproj': 'cpp', '.shproj': 'shared'
};
let extensionRoot: vscode.Uri | undefined;

function brandedIcon(file: string): vscode.Uri | undefined {
  const name = brandedIcons[path.extname(file).toLowerCase()];
  extensionRoot ??= vscode.extensions.getExtension('drlove.drlove-solution-manager')?.extensionUri;
  return name && extensionRoot ? vscode.Uri.joinPath(extensionRoot, 'media', 'icons', `${name}.svg`) : undefined;
}

export interface NodeOptions {
  project?: ProjectInfo;
  file?: string;
  folder?: string;
  logical?: string;
  reference?: Reference;
  item?: ProjectFile;
  evaluation?: Evaluation;
  flags?: string[];
  collapsible?: boolean;
}

export const same = (a?: string, b?: string) =>
  !!a && !!b && (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

export function isUnder(file: string, directory: string): boolean {
  const relative = path.relative(directory, file);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Web site project: the solution entry points to a folder (no project file). */
export const isWebsite = (project?: ProjectInfo) => !!(project as { website?: boolean } | undefined)?.website;

/** Directory of a project: the folder of its project file, or the folder itself for a web site. */
export const projectRoot = (project: ProjectInfo) =>
  isWebsite(project) ? project.path.replace(/[\\/]+$/, '') : path.dirname(project.path);

export class SolutionNode extends vscode.TreeItem {
  readonly children: SolutionNode[] = [];
  parent?: SolutionNode;
  readonly project?: ProjectInfo;
  readonly file?: string;
  readonly folder?: string;
  readonly logical?: string;
  readonly reference?: Reference;
  readonly item?: ProjectFile;
  readonly evaluation?: Evaluation;
  readonly flags: string[];

  constructor(readonly kind: Kind, readonly solution: string, readonly name: string, options: NodeOptions = {}) {
    const collapsible = options.collapsible ?? expandable.includes(kind);
    super(name, collapsible ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    Object.assign(this, { project: options.project, file: options.file, folder: options.folder, logical: options.logical,
      reference: options.reference, item: options.item, evaluation: options.evaluation });
    this.flags = options.flags ?? [];
    this.contextValue = [kind, ...this.flags].join(' ');
    const icon = kind === 'project' ? projectIcons[path.extname(options.project!.path).toLowerCase()] ?? 'project'
      : kind === 'reference' ? referenceIcons[options.reference?.kind ?? ''] ?? 'references' : icons[kind];
    const branded = (kind === 'solution' || kind === 'project') && options.file ? brandedIcon(options.file) : undefined;
    if (branded) this.iconPath = branded;
    else if (icon) this.iconPath = new vscode.ThemeIcon(icon);
    if (options.file) {
      this.resourceUri = vscode.Uri.file(options.file);
      this.tooltip = options.file;
      if (['file', 'solutionFile', 'extraFile'].includes(kind) && !this.flags.includes('missing'))
        this.command = { command: 'vscode.open', title: l10n.t('Open'), arguments: [this.resourceUri] };
    }
  }

  get language(): string {
    return ({ '.csproj': 'cs', '.vbproj': 'vb', '.fsproj': 'fs', '.vcxproj': 'cpp', '.shproj': 'shared' } as Record<string, string>)[
      path.extname(this.project?.path ?? '').toLowerCase()] ?? 'other';
  }

  // Physical directory receiving new files for this node.
  get directory(): string | undefined {
    if (!this.project) return undefined;
    const root = projectRoot(this.project);
    if (this.kind === 'project' || this.language === 'cpp') return root;
    if (this.kind === 'folder') return this.file;
    if (this.kind === 'file' || this.kind === 'extraFile') return this.file && path.dirname(this.file);
    return root;
  }
}

// Links nodes to their parent and gives them stable ids (needed by TreeView.reveal and to keep expansion state);
// duplicates within the same parent get a #n suffix.
function attach(parent: SolutionNode | undefined, nodes: SolutionNode[]): SolutionNode[] {
  const used = new Map<string, number>();
  for (const node of nodes) {
    node.parent = parent;
    let key = `${parent?.id ?? ''}/${node.kind}:${node.reference?.kind ?? ''}${node.file ?? node.folder ?? node.name}`;
    const count = used.get(key) ?? 0;
    used.set(key, count + 1);
    if (count) key += `#${count}`;
    node.id = key;
  }
  return nodes;
}

// Sort order like Visual Studio: problems, Dependencies, folders, then files and projects.
const rank = (node: SolutionNode) => node.kind === 'issues' ? -1 : node.kind === 'dependencies' ? 0
  : ['solutionFolder', 'folder', 'group'].includes(node.kind) ? 1 : 2;

function byName(a: SolutionNode, b: SolutionNode): number {
  return rank(a) - rank(b) || a.name.localeCompare(b.name, vscode.env.language, { numeric: true });
}

export function configurationLabel(active: Configuration): string {
  return `${active.configurationName} | ${active.platform}`;
}

export function startupEntries(settings: Settings): StartupEntry[] {
  const value = settings.startup as unknown;
  if (typeof value === 'string') return [{ project: value, action: 'start' }];
  return Array.isArray(value) ? value : [];
}

// A project is unloaded when the user unloaded it, or when it is outside the solution filter (.slnf) and was not loaded manually.
export function isUnloaded(settings: Settings, project: ProjectInfo): boolean {
  return !!settings.unloaded?.some(p => same(p, project.path)) ||
    !project.filtered && !settings.loaded?.some(p => same(p, project.path));
}

// Messages of the helper process failures (src/core/SolutionParser.ts), which are not project load failures.
const helperFailures = () => [l10n.t('.NET helper process stopped.'), l10n.t('The .NET helper process did not respond in time.'),
  l10n.t('.NET helper process stopped ({0}).', '\0').split('\0')[0]];

/** Filter of the main tree (Pending Changes, Open Files): only matching files and the items containing them are shown. */
export interface TreeFilter {
  /** Value of the drlove.treeFilter context key; also prefixes the node ids, so filtered trees keep their own expansion state. */
  id: string;
  /** Shown at the top of the tree while the filter is active. */
  message: string;
  matches(file: string): boolean;
}

export class SolutionExplorer implements vscode.TreeDataProvider<SolutionNode> {
  constructor(private readonly state: vscode.Memento) {}

  busy = false;
  /** True while a build runs (status bar Build/Cancel button). */
  building = false;
  showAll = false;
  scope?: SolutionNode;
  current?: string;
  private main?: vscode.TreeView<SolutionNode>;
  private active?: vscode.TreeView<SolutionNode>;
  private readonly tracked: vscode.Disposable[] = [];
  private readonly selectionChanged = new vscode.EventEmitter<readonly SolutionNode[]>();
  /** Fired when the selection changes in the main tree or in a secondary Solution Explorer view. */
  readonly onDidChangeSelection = this.selectionChanged.event;
  // Projects whose evaluation failed ("(load failed)" until reloaded), keyed by solution and project.
  private readonly failures = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<SolutionNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly stateChanged = new vscode.EventEmitter<void>();
  /** Fired when the current solution, its settings or the build state change (status bar, Properties view). */
  readonly onDidChangeState = this.stateChanged.event;
  private readonly opened = new Map<string, vscode.Uri>();
  private readonly approved = new Set<string>();
  private readonly evaluations = new Map<string, Promise<Evaluation>>();
  private readonly infos = new Map<string, Promise<SolutionInfo>>();
  // Technology of each project file, cached until the file changes (project tooltips).
  private readonly types = new Map<string, { stamp: number; type: ProjectType }>();
  // Last selection reported by each tracked tree (see `selection`).
  private readonly selections = new WeakMap<vscode.TreeView<SolutionNode>, readonly SolutionNode[]>();

  /** Main Solution Explorer tree. */
  get view(): vscode.TreeView<SolutionNode> | undefined { return this.main; }
  set view(view: vscode.TreeView<SolutionNode> | undefined) {
    this.main = view;
    if (view) this.tracked.push(this.track(view));
  }

  /** Follows the selection of a tree showing these nodes (the Properties window shows the node selected last). */
  track(view: vscode.TreeView<SolutionNode>): vscode.Disposable {
    return view.onDidChangeSelection(event => {
      this.selections.set(view, event.selection);
      this.selectionChanged.fire(event.selection);
    });
  }

  /**
   * Runs a command with the selection of a secondary Solution Explorer view: commands invoked without a node
   * (keyboard shortcuts) act on `view` instead of the main tree until `run` completes.
   */
  async within<T>(view: vscode.TreeView<SolutionNode>, run: () => Thenable<T> | T): Promise<T> {
    const previous = this.active;
    this.active = view;
    try {
      return await run();
    } finally {
      this.active = previous;
    }
  }

  /** Forgets a closed secondary view. */
  untrack(view: vscode.TreeView<SolutionNode>): void {
    if (this.active === view) this.active = undefined;
  }

  /** Selection that commands invoked without a node act on: the main tree, or the secondary view of `within`. */
  get selection(): readonly SolutionNode[] {
    const view = this.active ?? this.main;
    if (!view) return [];
    if (view.selection.length) return view.selection;
    // A full refresh empties TreeView.selection until the tree has fetched the selected nodes again (nodes have stable
    // ids), without a selection event: meanwhile, use the selection last reported, minus the items gone from disk.
    return (this.selections.get(view) ?? []).filter(node => !node.file || node.flags.includes('missing') || fs.existsSync(node.file));
  }

  /** "Hide Unloaded Projects": unloaded and unavailable projects are not shown (workspace setting). */
  get hideUnloaded(): boolean { return this.state.get<boolean>('drlove.hideUnloaded', false); }
  async setHideUnloaded(value: boolean): Promise<void> {
    await this.state.update('drlove.hideUnloaded', value);
    this.refresh();
  }

  private treeFilter?: TreeFilter;
  /** Active filter of the main tree, if any. */
  get filter(): TreeFilter | undefined { return this.treeFilter; }
  /** Filters the main tree (secondary Solution Explorer views are not filtered), or shows everything again. */
  async setFilter(filter: TreeFilter | undefined): Promise<void> {
    this.treeFilter = filter;
    if (this.main) this.main.message = filter?.message;
    await vscode.commands.executeCommand('setContext', 'drlove.treeFilter', filter?.id ?? '');
    this.changed.fire(undefined);
  }

  /** Redraws the tree from the loaded solutions and evaluations (e.g. the files matching the filter changed). */
  redraw(): void {
    this.changed.fire(undefined);
  }

  /** Error of a project that failed to load, if any. */
  failure(solution: string, project: string): string | undefined {
    return this.failures.get(this.failureKey(solution, project));
  }

  /** Reload of an unavailable project: forgets its load failure and evaluates it again. */
  retry(solution: string, project: string): void {
    this.failures.delete(this.failureKey(solution, project));
    this.refresh();
  }

  private failureKey(solution: string, project: string): string {
    return `${solution}\0${project}`.toLowerCase();
  }

  // Records the result of a project evaluation; the tree is rebuilt when the project starts or stops failing.
  private loadResult(solution: string, project: string, error?: unknown): void {
    const key = this.failureKey(solution, project);
    const message = error === undefined ? undefined : (error instanceof Error ? error.message : String(error)).trim() || l10n.t('Unknown error');
    if (this.failures.get(key) === message) return;
    if (message === undefined) this.failures.delete(key);
    else this.failures.set(key, message);
    setTimeout(() => this.changed.fire(undefined), 0);
  }

  settings(solution: string): Settings {
    const settings = { ...this.state.get<Settings>(`solution:${solution}`, {}) };
    settings.startup = startupEntries(settings);
    return settings;
  }

  async configure(solution: string, settings: Settings): Promise<void> {
    await this.state.update(`solution:${solution}`, settings);
    this.refresh();
  }

  async projectChanged(solution: string, from: string, to?: string): Promise<void> {
    const settings = this.settings(solution);
    const frameworks = { ...settings.frameworks };
    const profiles = { ...settings.profiles };
    if (to && frameworks[from]) frameworks[to] = frameworks[from];
    if (to && profiles[from]) profiles[to] = profiles[from];
    delete frameworks[from];
    delete profiles[from];
    const rename = (list?: string[]) => list?.flatMap(p => same(p, from) ? to ? [to] : [] : [p]);
    const startup = (settings.startup ?? []).flatMap(entry => same(entry.project, from) ? to ? [{ ...entry, project: to }] : [] : [entry]);
    await this.configure(solution, { ...settings, frameworks, profiles, startup, unloaded: rename(settings.unloaded), loaded: rename(settings.loaded) });
  }

  setSolution(uri: vscode.Uri): void {
    this.opened.set(uri.fsPath, uri);
    this.current = uri.fsPath;
    this.refresh();
  }

  refresh(): void {
    this.evaluations.clear();
    this.infos.clear();
    this.changed.fire(undefined);
    void this.updateContext();
  }

  async updateContext(): Promise<void> {
    const solution = this.current;
    await vscode.commands.executeCommand('setContext', 'drlove.startupDefined', !!solution && !!this.settings(solution).startup?.length);
    await vscode.commands.executeCommand('setContext', 'drlove.solutionLoaded', !!solution);
    await vscode.commands.executeCommand('setContext', 'drlove.showAll', this.showAll);
    await vscode.commands.executeCommand('setContext', 'drlove.scoped', !!this.scope);
    await vscode.commands.executeCommand('setContext', 'drlove.hideUnloaded', this.hideUnloaded);
    this.stateChanged.fire();
  }

  async setBuilding(value: boolean): Promise<void> {
    this.building = value;
    await vscode.commands.executeCommand('setContext', 'drlove.building', value);
    this.stateChanged.fire();
  }

  // Evaluating a project runs MSBuild code: files outside the workspace need explicit approval (once per session).
  async approve(file: string): Promise<boolean> {
    if (!vscode.workspace.isTrusted) throw new Error(l10n.t('This workspace is not trusted.'));
    if (vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file)) || this.approved.has(file)) return true;
    const choice = await vscode.window.showWarningMessage(
      l10n.t('File outside the workspace: {0}', file),
      { modal: true, detail: l10n.t('MSBuild can run code. Only allow files you trust for this session.') },
      l10n.t('Allow')
    );
    if (!choice) return false;
    this.approved.add(file);
    return true;
  }

  info(solution: string): Promise<SolutionInfo> {
    let result = this.infos.get(solution);
    if (!result) {
      result = parseSolution(solution, this.settings(solution));
      this.infos.set(solution, result);
      result.catch(() => this.infos.delete(solution));
    }
    return result;
  }

  evaluation(solution: string, project: string, showAll = this.showAll): Promise<Evaluation> {
    const key = `${solution}\0${project}\0${showAll}`;
    let result = this.evaluations.get(key);
    if (!result) {
      const pending = evaluateProject(solution, project, this.settings(solution), showAll);
      result = pending;
      this.evaluations.set(key, pending);
      // Load failures (invalid project file, missing SDK...) show the project as "(load failed)"; failures of the
      // helper process itself do not. An evaluation started before a refresh may have read an older project file:
      // its result is ignored, so that it cannot undo a reload.
      const current = () => this.evaluations.get(key) === pending;
      pending.then(() => { if (current()) this.loadResult(solution, project); }, error => {
        const message = error instanceof Error ? error.message : String(error);
        if (current() && !helperFailures().some(prefix => message.startsWith(prefix))) this.loadResult(solution, project, error);
      });
    }
    return result;
  }

  async solutions(): Promise<string[]> {
    const found = await vscode.workspace.findFiles('**/*.{sln,slnx,slnf,SLN,SLNX,SLNF}', '**/{node_modules,bin,obj,.git,.vs}/**');
    const all = new Map(this.opened);
    for (const uri of found) all.set(uri.fsPath, uri);
    const list = Array.from(all.keys()).sort();
    if (!this.current || !list.includes(this.current)) this.current = list[0];
    return list;
  }

  getTreeItem(node: SolutionNode): vscode.TreeItem { return node; }

  getParent(node: SolutionNode): SolutionNode | undefined {
    return node === this.scope ? undefined : node.parent;
  }

  async getChildren(node?: SolutionNode): Promise<SolutionNode[]> {
    const filter = this.treeFilter;
    if (!node) {
      if (this.scope) return [this.scope];
      const list = await this.solutions();
      void this.updateContext();
      const roots = attach(undefined, list.map(file => this.solutionNode(file, list.length === 1 || !!filter)));
      if (filter) for (const root of roots) root.id = `${filter.id}:${root.id}`;
      return roots;
    }
    const children = await this.childrenOf(node, this.showAll);
    if (!filter) return children;
    const kept: SolutionNode[] = [];
    for (const child of children) if (await this.matches(filter, child)) kept.push(child);
    // Like Visual Studio, a filtered tree is fully expanded down to the matching files.
    for (const child of kept)
      if (child.collapsibleState === vscode.TreeItemCollapsibleState.Collapsed && (child.kind !== 'file' || child.children.some(c => filter.matches(c.file ?? ''))))
        child.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
    return kept;
  }

  // Whether a node stays in the filtered tree: a matching file, or an item containing one. Projects are matched through
  // their evaluated items (workspace projects only: others are evaluated after approval, when expanded).
  private async matches(filter: TreeFilter, node: SolutionNode): Promise<boolean> {
    switch (node.kind) {
      case 'file': case 'solutionFile': case 'extraFile':
        if (node.file && filter.matches(node.file)) return true;
        break;
      case 'folder': case 'solutionFolder':
        break;
      case 'project': {
        const project = node.project!;
        if (filter.matches(project.path)) return true;
        if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.path))) return false;
        const evaluation = await this.evaluation(node.solution, project.path).catch(() => undefined);
        return !!evaluation?.files.some(item => item.kind !== 'Folder' && filter.matches(item.path));
      }
      case 'unloaded':
        return filter.matches(node.project!.path);
      default:
        return false;
    }
    for (const child of node.children) if (await this.matches(filter, child)) return true;
    return false;
  }

  /** Root node of a solution (expanded when it is the only one). */
  solutionNode(file: string, expanded = false): SolutionNode {
    const root = new SolutionNode('solution', file, path.basename(file), { file, flags: [path.extname(file).slice(1).toLowerCase()] });
    const active = this.settings(file).active;
    root.description = active ? configurationLabel(active) : l10n.t('Default');
    if (root.collapsibleState !== undefined && expanded) root.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
    return root;
  }

  /** Children of a node, with or without the files that are not part of the projects (Show All Files of each view). */
  async childrenOf(node: SolutionNode, showAll: boolean): Promise<SolutionNode[]> {
    try {
      switch (node.kind) {
        case 'solution': {
          const settings = this.settings(node.solution);
          const info = await this.info(node.solution);
          node.tooltip = [node.solution, info.filter ? l10n.t('Solution filter of {0}', info.path) : '', info.buildTypes.join(', '),
            info.platforms.join(', ')].filter(Boolean).join('\n');
          const children = this.solutionChildren(node, info, settings);
          this.prefetch(node.solution, info, settings);
          return children;
        }
        case 'project': {
          const project = node.project!;
          if (!await this.approve(project.path)) return attach(node, [new SolutionNode('error', node.solution, l10n.t('Project evaluation not allowed'))]);
          const evaluation = await this.evaluation(node.solution, project.path, showAll);
          return attach(node, this.projectChildren(node, evaluation, showAll).sort(byName));
        }
        case 'package': {
          const evaluation = node.evaluation!;
          const entry = evaluation.packages.find(p => p.name.toLowerCase() === node.name.toLowerCase());
          return attach(node, (entry?.dependencies ?? []).map(name => this.packageNode(node, name, evaluation)).sort(byName));
        }
        default:
          return attach(node, node.children.sort(byName));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = new SolutionNode('error', node.solution, l10n.t('Unable to load: {0}', message.split('\n')[0]));
      failed.tooltip = message;
      return attach(node, [failed]);
    }
  }

  // Evaluates loaded workspace projects in the background so expanding them is instant.
  private prefetch(solution: string, info: SolutionInfo, settings: Settings): void {
    if (!vscode.workspace.getConfiguration('drlove').get<boolean>('prefetch', true)) return;
    for (const project of info.projects) {
      if (!project.exists || isUnloaded(settings, project) || !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.path))) continue;
      this.evaluation(solution, project.path).catch(() => undefined);
    }
  }

  // Transitive package node, built from the resolved package graph (project.assets.json).
  private packageNode(parent: SolutionNode, name: string, evaluation: Evaluation): SolutionNode {
    const entry = evaluation.packages.find(p => p.name.toLowerCase() === name.toLowerCase());
    const reference: Reference = { kind: 'PackageReference', name, path: null, version: entry?.version ?? null, exists: !!entry, implicit: false };
    const node = new SolutionNode('package', parent.solution, entry?.name ?? name, {
      project: parent.project, reference, evaluation, collapsible: !!entry?.dependencies.length, flags: ['transitive', evaluation.language]
    });
    node.description = entry ? entry.type === 'project' ? l10n.t('{0} · project', entry.version) : entry.version : l10n.t('unresolved');
    return node;
  }

  // Technology of a project for its tooltip, like "C# (.NET SDK) · Microsoft.NET.Sdk.Web", followed by why support is
  // partial or missing (e.g. setup projects, Xamarin). Undefined when the file or folder cannot be read.
  private technology(project: ProjectInfo, website: boolean): string | undefined {
    let stamp: number;
    try { stamp = fs.statSync(project.path).mtimeMs; } catch { return undefined; }
    let type = this.types.get(project.path)?.stamp === stamp ? this.types.get(project.path)!.type : undefined;
    if (!type) {
      type = detectProjectFile(project.path, website ? { typeGuid: 'E24C65DC-7377-472B-9ABA-BC803B73C61A' } : {});
      this.types.set(project.path, { stamp, type });
    }
    return [type.sdk ? `${type.name} · ${type.sdk}` : type.name, type.reason].filter(Boolean).join('\n');
  }

  private solutionChildren(root: SolutionNode, info: SolutionInfo, settings: Settings): SolutionNode[] {
    const solution = root.solution;
    const roots: SolutionNode[] = [];
    const folders = new Map<string, SolutionNode>();
    for (const folder of info.folders) {
      const node = new SolutionNode('solutionFolder', solution, folder.name, { folder: folder.path });
      folders.set(folder.path, node);
      for (const file of folder.files) {
        const item = new SolutionNode('solutionFile', solution, path.basename(file), {
          file, folder: folder.path, flags: fs.existsSync(file) ? [] : ['missing']
        });
        if (!fs.existsSync(file)) {
          item.description = l10n.t('Not found');
          item.iconPath = new vscode.ThemeIcon('warning');
        }
        node.children.push(item);
      }
    }
    const children = (folder: string | null) => folder ? folders.get(folder)!.children : roots;
    for (const folder of info.folders) children(folder.parent).push(folders.get(folder.path)!);
    const startup = settings.startup ?? [];
    const hide = this.hideUnloaded;
    const hidden = new Set<SolutionNode>();
    for (const project of info.projects) {
      const unloaded = isUnloaded(settings, project);
      const failure = project.exists && !unloaded ? this.failure(solution, project.path) : undefined;
      const loaded = project.exists && !unloaded && failure === undefined;
      const website = isWebsite(project);
      const language = ({ '.csproj': 'cs', '.vbproj': 'vb', '.fsproj': 'fs', '.vcxproj': 'cpp', '.shproj': 'shared' } as Record<string, string>)[
        path.extname(project.path).toLowerCase()] ?? 'other';
      const flags = [language, project.supported ? 'editable' : 'readonly'];
      const start = startup.find(s => same(s.project, project.path));
      if (start) flags.push('startup');
      if (unloaded) flags.push(project.filtered ? 'unloadedLocal' : 'outsideFilter');
      if (!project.exists) flags.push('missing');
      if (!project.exists || failure !== undefined) flags.push('unavailable');
      if (failure !== undefined) flags.push('loadFailed');
      if (website) flags.push('website');
      if (info.filter) flags.push('inFilter');
      const node = new SolutionNode(loaded ? 'project' : 'unloaded', solution, project.name, {
        project, file: project.path, flags, collapsible: loaded || !project.exists && !unloaded || failure !== undefined
      });
      const technology = project.exists ? this.technology(project, website) : undefined;
      if (technology) node.tooltip = `${project.path}\n${technology}`;
      // Unavailable projects show the reason like Visual Studio: "(unavailable)" / "(load failed)" and an error child.
      if (!project.exists) {
        node.description = l10n.t('(unavailable)');
        node.tooltip = l10n.t('The project file was not found: {0}', project.path);
        node.iconPath = new vscode.ThemeIcon('warning');
        if (!unloaded) node.children.push(new SolutionNode('error', solution, l10n.t('The project file was not found: {0}', project.path)));
      } else if (failure !== undefined) {
        node.description = l10n.t('(load failed)');
        node.tooltip = [project.path, technology, failure].filter(Boolean).join('\n');
        node.iconPath = new vscode.ThemeIcon('warning');
        const error = new SolutionNode('error', solution, failure.split('\n')[0]);
        error.tooltip = failure;
        node.children.push(error);
      } else if (unloaded) node.description = project.filtered ? l10n.t('Unloaded') : l10n.t('Outside filter (unloaded)');
      else node.description = [
        start ? (start.action === 'start' ? l10n.t('Startup') : l10n.t('Startup (without debugging)')) : '',
        !project.supported && !website ? l10n.t('read-only') : '',
        website ? l10n.t('Web Site') : '',
        configurationLabel(project.mapping), settings.frameworks?.[project.path],
        project.build ? '' : l10n.t('not built')
      ].filter(Boolean).join(' · ');
      if (start) node.iconPath = new vscode.ThemeIcon('debug-start');
      else if (website && loaded) node.iconPath = new vscode.ThemeIcon('globe');
      if (hide && !loaded) hidden.add(node);
      else children(project.folder).push(node);
    }
    // Hide Unloaded Projects also hides the solution folders it leaves empty.
    if (hidden.size) {
      const parents = new Map(info.folders.map(f => [f.path, f.parent]));
      const emptied = new Set<string>();
      for (const node of hidden)
        for (let folder = node.project!.folder; folder; folder = parents.get(folder) ?? null) emptied.add(folder);
      const prune = (nodes: SolutionNode[]): SolutionNode[] => nodes.filter(node => {
        if (node.kind !== 'solutionFolder') return true;
        node.children.splice(0, node.children.length, ...prune(node.children));
        return node.children.length > 0 || !emptied.has(node.folder!);
      });
      roots.splice(0, roots.length, ...prune(roots));
    }
    const sortTree = (nodes: SolutionNode[], parent: SolutionNode) => {
      attach(parent, nodes.sort(byName));
      for (const node of nodes) if (node.kind === 'solutionFolder') sortTree(node.children, node);
    };
    sortTree(roots, root);
    return roots;
  }

  // Project content: problems node, Dependencies/References, then folders (C++ filters) and files with VS-style nesting.
  private projectChildren(parent: SolutionNode, result: Evaluation, showAll = this.showAll): SolutionNode[] {
    const solution = parent.solution;
    const project = parent.project!;
    const projectDirectory = projectRoot(project);
    // Web site items are plain files and folders on disk (edited by the web site commands, not through a project file).
    const site = isWebsite(project) ? ['website'] : [];
    const cpp = result.language === 'cpp';
    const common = { project, evaluation: result };
    const roots: SolutionNode[] = [];
    if (result.issues.length) {
      const issues = new SolutionNode('issues', solution, result.issues.length === 1
        ? l10n.t('{0} problem detected', result.issues.length) : l10n.t('{0} problems detected', result.issues.length), common);
      issues.tooltip = result.issues.map(i => i.severity === 'error' ? l10n.t('Error: {0}', i.message) : l10n.t('Warning: {0}', i.message)).join('\n');
      issues.command = { command: 'drlove.analyze', title: l10n.t('Analyze'), arguments: [parent] };
      roots.push(issues);
    }
    // packages.config projects: Visual Studio offers the PackageReference migration on References and on the file.
    const packagesConfig = result.engine === 'folder' ? undefined : packagesConfigFile(project.path);
    const dependencies = new SolutionNode('dependencies', solution, cpp ? l10n.t('References') : l10n.t('Dependencies'), {
      ...common, flags: [result.language, ...packagesConfig ? ['packagesConfig'] : []]
    });
    dependencies.description = [result.configuration, result.platform, result.targetFramework].filter(Boolean).join(' · ');
    const grouped = new Map<string, SolutionNode>();
    const group = (kind: string) => {
      let node = grouped.get(kind);
      if (!node) {
        node = new SolutionNode('group', solution, groups[kind] ?? kind, { ...common, flags: [kind, result.language] });
        grouped.set(kind, node);
        dependencies.children.push(node);
      }
      return node;
    };
    for (const reference of result.references) {
      const transitive = reference.kind === 'PackageReference' && !!result.packages.find(p => p.name.toLowerCase() === reference.name.toLowerCase())?.dependencies.length;
      const label = reference.kind === 'ProjectReference' ? path.basename(reference.name, path.extname(reference.name)) : reference.name;
      const node = new SolutionNode(reference.kind === 'PackageReference' ? 'package' : 'reference', solution, label, {
        ...common, reference, file: reference.path ?? undefined, collapsible: transitive,
        flags: [reference.kind, result.language, reference.implicit ? 'implicit' : 'explicit', reference.exists ? 'present' : 'broken',
          ...reference.path ? ['hasFile'] : []]
      });
      if (reference.kind === 'PackageReference') node.iconPath = new vscode.ThemeIcon('package');
      const resolved = result.packages.find(p => p.name.toLowerCase() === reference.name.toLowerCase())?.version;
      node.description = [reference.version && resolved && resolved !== reference.version ? `${reference.version} → ${resolved}` : reference.version ?? resolved,
        reference.implicit ? l10n.t('implicit') : '', reference.exists ? '' : l10n.t('not found')].filter(Boolean).join(' · ');
      if (!reference.exists) node.iconPath = new vscode.ThemeIcon('warning');
      node.command = undefined;
      group(reference.kind).children.push(node);
    }
    for (const port of result.vcpkgDependencies) {
      const reference: Reference = { kind: 'Vcpkg', name: port, path: result.vcpkg, version: null, exists: true, implicit: false };
      group('Vcpkg').children.push(new SolutionNode('reference', solution, port, { ...common, reference, flags: ['Vcpkg', result.language] }));
    }
    for (const file of project.dependencies) {
      const reference: Reference = { kind: 'Solution', name: path.basename(file, path.extname(file)), path: file, version: null, exists: true, implicit: false };
      const node = new SolutionNode('reference', solution, reference.name, { ...common, reference, file, flags: ['Solution', result.language, 'hasFile'] });
      node.description = l10n.t('Solution build dependency');
      group('Solution').children.push(node);
    }
    if (dependencies.children.length || result.engine !== 'folder') roots.push(dependencies);

    const folders = new Map<string, SolutionNode>();
    const folderNode = (logical: string): SolutionNode[] => {
      if (!logical) return roots;
      const existing = folders.get(logical.toLowerCase());
      if (existing) return existing.children;
      const parentChildren = folderNode(logical.includes('/') ? logical.slice(0, logical.lastIndexOf('/')) : '');
      const name = logical.split('/').pop()!;
      const directory = cpp ? undefined : path.join(projectDirectory, ...logical.split('/'));
      const node = new SolutionNode('folder', solution, name, {
        ...common, file: directory, logical, folder: logical,
        flags: [cpp ? 'filter' : 'physical', result.language, ...directory && !fs.existsSync(directory) ? ['virtual'] : [],
          ...result.engine === 'folder' ? ['readonly'] : [], ...site]
      });
      node.command = undefined;
      node.iconPath = new vscode.ThemeIcon(cpp ? 'filter' : 'folder');
      folders.set(logical.toLowerCase(), node);
      parentChildren.push(node);
      return node.children;
    };
    for (const filter of result.filters) folderNode(filter);
    const seen = new Set<string>();
    const fileNodes = new Map<SolutionNode[], SolutionNode[]>();
    for (const item of result.files) {
      const parts = item.logicalPath.split('/').filter(part => part && part !== '.');
      if (item.kind === 'Folder') {
        folderNode(parts.join('/'));
        continue;
      }
      const name = parts.pop()!;
      const identity = `${item.logicalPath}\0${item.path}`.toLowerCase();
      if (!name || seen.has(identity)) continue;
      seen.add(identity);
      const target = folderNode(parts.join('/'));
      const flags = [result.language, item.kind, item.link ? 'link' : 'local', item.exists ? 'present' : 'missing'];
      if (result.engine === 'folder') flags.push('readonly', ...site);
      if (packagesConfig && same(item.path, packagesConfig)) flags.push('packagesConfig');
      const node = new SolutionNode('file', solution, name, { ...common, file: item.path, item, logical: item.logicalPath, flags });
      node.tooltip = `${item.path}\n${item.link ? l10n.t('{0} (link)', item.kind) : item.kind}`;
      if (item.link) node.description = l10n.t('link');
      if (!item.exists) {
        node.description = l10n.t('not found');
        node.iconPath = new vscode.ThemeIcon('warning');
      }
      if (cpp && item.metadata.ExcludedFromBuild?.toLowerCase() === 'true') node.description = l10n.t('excluded from build');
      fileNodes.set(target, [...fileNodes.get(target) ?? [], node]);
      target.push(node);
    }
    if (showAll && result.engine !== 'folder') {
      for (const relative of result.extra) {
        const parts = relative.split('/');
        const name = parts.pop()!;
        const target = cpp ? roots : folderNode(parts.join('/'));
        const node = new SolutionNode('extraFile', solution, name, {
          ...common, file: path.join(projectDirectory, ...relative.split('/')), flags: [result.language]
        });
        node.description = l10n.t('not included');
        target.push(node);
      }
    }
    if (vscode.workspace.getConfiguration('drlove').get<boolean>('fileNesting', true)) {
      for (const [container, nodes] of fileNodes) {
        const parents = nest(nodes, n => n.name, n => n.item?.metadata.DependentUpon);
        for (const [child, owner] of parents) {
          container.splice(container.indexOf(child), 1);
          owner.children.push(child);
          owner.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
        }
      }
    }
    return roots;
  }

  // Finds the node of a file (Sync with Active Document), expanding only projects that contain it.
  async locate(file: string): Promise<SolutionNode | undefined> {
    const search = async (node: SolutionNode): Promise<SolutionNode | undefined> => {
      if (['file', 'solutionFile', 'extraFile', 'project'].includes(node.kind) && same(node.file, file)) return node;
      if (node.kind === 'project') {
        const evaluation = await this.evaluation(node.solution, node.project!.path).catch(() => undefined);
        if (!evaluation || !evaluation.files.some(f => same(f.path, file)) && !(this.showAll && isUnder(file, path.dirname(node.project!.path))))
          return undefined;
      } else if (!['solution', 'solutionFolder', 'folder', 'file'].includes(node.kind)) return undefined;
      for (const child of await this.getChildren(node)) {
        const found = await search(child);
        if (found) return found;
      }
      return undefined;
    };
    for (const root of await this.getChildren()) {
      const found = await search(root);
      if (found) return found;
    }
    return undefined;
  }

  async reveal(file: string, focus = false): Promise<boolean> {
    const node = await this.locate(file);
    if (!node || !this.view) return false;
    await this.view.reveal(node, { select: true, focus, expand: false });
    return true;
  }

  dispose(): void {
    for (const disposable of this.tracked) disposable.dispose();
    this.selectionChanged.dispose();
    this.changed.dispose();
    this.stateChanged.dispose();
  }
}
