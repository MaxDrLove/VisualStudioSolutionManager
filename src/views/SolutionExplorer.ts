import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { nest } from '../core/Nesting';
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
    const root = path.dirname(this.project.path);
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

export class SolutionExplorer implements vscode.TreeDataProvider<SolutionNode> {
  constructor(private readonly state: vscode.Memento) {}

  busy = false;
  /** True while a build runs (status bar Build/Cancel button). */
  building = false;
  showAll = false;
  scope?: SolutionNode;
  current?: string;
  view?: vscode.TreeView<SolutionNode>;
  private readonly changed = new vscode.EventEmitter<SolutionNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly stateChanged = new vscode.EventEmitter<void>();
  /** Fired when the current solution, its settings or the build state change (status bar, Properties view). */
  readonly onDidChangeState = this.stateChanged.event;
  private readonly opened = new Map<string, vscode.Uri>();
  private readonly approved = new Set<string>();
  private readonly evaluations = new Map<string, Promise<Evaluation>>();
  private readonly infos = new Map<string, Promise<SolutionInfo>>();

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

  evaluation(solution: string, project: string): Promise<Evaluation> {
    const key = `${solution}\0${project}\0${this.showAll}`;
    let result = this.evaluations.get(key);
    if (!result) {
      result = evaluateProject(solution, project, this.settings(solution), this.showAll);
      this.evaluations.set(key, result);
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
    if (!node) {
      if (this.scope) return [this.scope];
      const list = await this.solutions();
      void this.updateContext();
      return attach(undefined, list.map(file => {
        const root = new SolutionNode('solution', file, path.basename(file), { file, flags: [path.extname(file).slice(1).toLowerCase()] });
        const active = this.settings(file).active;
        root.description = active ? configurationLabel(active) : l10n.t('Default');
        if (root.collapsibleState !== undefined && list.length === 1) root.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
        return root;
      }));
    }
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
          const evaluation = await this.evaluation(node.solution, project.path);
          return attach(node, this.projectChildren(node, evaluation).sort(byName));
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
    for (const project of info.projects) {
      const unloaded = isUnloaded(settings, project);
      const loaded = project.exists && !unloaded;
      const language = ({ '.csproj': 'cs', '.vbproj': 'vb', '.fsproj': 'fs', '.vcxproj': 'cpp', '.shproj': 'shared' } as Record<string, string>)[
        path.extname(project.path).toLowerCase()] ?? 'other';
      const flags = [language, project.supported ? 'editable' : 'readonly'];
      const start = startup.find(s => same(s.project, project.path));
      if (start) flags.push('startup');
      if (unloaded) flags.push(project.filtered ? 'unloadedLocal' : 'outsideFilter');
      if (!project.exists) flags.push('missing');
      const node = new SolutionNode(loaded ? 'project' : 'unloaded', solution, project.name, { project, file: project.path, flags });
      if (!project.exists) node.description = l10n.t('Project not found');
      else if (unloaded) node.description = project.filtered ? l10n.t('Unloaded') : l10n.t('Outside filter (unloaded)');
      else node.description = [
        start ? (start.action === 'start' ? l10n.t('Startup') : l10n.t('Startup (without debugging)')) : '',
        !project.supported ? l10n.t('read-only') : '',
        configurationLabel(project.mapping), settings.frameworks?.[project.path],
        project.build ? '' : l10n.t('not built')
      ].filter(Boolean).join(' · ');
      if (start) node.iconPath = new vscode.ThemeIcon('debug-start');
      children(project.folder).push(node);
    }
    const sortTree = (nodes: SolutionNode[], parent: SolutionNode) => {
      attach(parent, nodes.sort(byName));
      for (const node of nodes) if (node.kind === 'solutionFolder') sortTree(node.children, node);
    };
    sortTree(roots, root);
    return roots;
  }

  // Project content: problems node, Dependencies/References, then folders (C++ filters) and files with VS-style nesting.
  private projectChildren(parent: SolutionNode, result: Evaluation): SolutionNode[] {
    const solution = parent.solution;
    const project = parent.project!;
    const projectDirectory = path.dirname(project.path);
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
    const dependencies = new SolutionNode('dependencies', solution, cpp ? l10n.t('References') : l10n.t('Dependencies'), { ...common, flags: [result.language] });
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
          ...result.engine === 'folder' ? ['readonly'] : []]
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
      if (result.engine === 'folder') flags.push('readonly');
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
    if (this.showAll && result.engine !== 'folder') {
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
    this.changed.dispose();
    this.stateChanged.dispose();
  }
}
