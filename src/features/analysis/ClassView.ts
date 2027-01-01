// Class View (Visual Studio: View > Class View, Ctrl+Shift+C) and Object Browser (View > Object Browser, Ctrl+Alt+J) of
// the C# and Visual Basic projects of the current solution: the namespaces, types and members they declare, with their
// base and derived types, and the assemblies they reference. Symbols come from the compilation of the active
// configuration (classBrowser.ts, core/Features/Analysis/ClassView.cs): nothing is built or written.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { errorText } from '../../ui';
import { isUnloaded, SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { registerFeature } from '../registry';
import {
  AssemblyEntry, browsable, browseAssemblies, browseMembers, browseTypes, ClassViewResult, MemberEntry, NamespaceEntry, readClassView,
  SearchHit, searchSymbols, sourceAssembly, SymbolLocation, TypeEntry, TypeLink
} from './classBrowser';

/** Where the symbols of a node come from: a project, and its own assembly ('source') or a referenced one (path). */
interface Scope { solution: string; project: string; assembly: string }

const typeIcons: Record<string, string> = {
  class: 'symbol-class', record: 'symbol-class', interface: 'symbol-interface', struct: 'symbol-struct', recordStruct: 'symbol-struct',
  enum: 'symbol-enum', delegate: 'symbol-function', module: 'symbol-module'
};
const memberIcons: Record<string, string> = {
  constructor: 'symbol-constructor', destructor: 'symbol-method', method: 'symbol-method', operator: 'symbol-operator',
  property: 'symbol-property', indexer: 'symbol-property', field: 'symbol-field', constant: 'symbol-constant',
  enumMember: 'symbol-enum-member', event: 'symbol-event'
};

const languageOf = (project: string) => /\.vbproj$/i.test(project) ? 'vb' : 'csharp';
const projectName = (project: string) => path.basename(project, path.extname(project));
// Documentation as Markdown text: punctuation escaped, spaces kept (appendText makes them &nbsp;: long summaries would
// not wrap between words in the hover).
const markdownText = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|~<>&]/g, '\\$&').replace(/\r?\n/g, '\n\n');

function symbolTooltip(project: string, signature: string, summary: string | null, returns: string | null): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString();
  markdown.appendCodeblock(signature, languageOf(project));
  if (summary) markdown.appendMarkdown(markdownText(summary));
  if (returns) markdown.appendMarkdown(`\n\n${markdownText(l10n.t('Returns: {0}', returns))}`);
  return markdown;
}

export class ClassProjectNode extends vscode.TreeItem {
  readonly parent = undefined;
  constructor(readonly solution: string, readonly project: string) {
    super(projectName(project), vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `classView\0${project}`;
    this.contextValue = 'classProject';
    this.iconPath = new vscode.ThemeIcon('project');
    this.tooltip = project;
  }

  get scope(): Scope { return { solution: this.solution, project: this.project, assembly: sourceAssembly }; }
}

/** Project References: the assemblies the project compiles against (framework, packages, projects). */
export class ClassReferencesNode extends vscode.TreeItem {
  constructor(readonly parent: ClassProjectNode) {
    super(l10n.t('Project References'), vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `${parent.id}\0references`;
    this.contextValue = 'classReferences';
    this.iconPath = new vscode.ThemeIcon('references');
  }
}

export class ClassAssemblyNode extends vscode.TreeItem {
  constructor(readonly parent: ClassReferencesNode, readonly assembly: AssemblyEntry) {
    super(assembly.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `${parent.id}\0${assembly.id}`;
    this.description = assembly.version ?? undefined;
    this.tooltip = assembly.path;
    this.contextValue = 'classAssembly';
    this.iconPath = new vscode.ThemeIcon('library');
  }

  get scope(): Scope {
    const project = this.parent.parent;
    return { solution: project.solution, project: project.project, assembly: this.assembly.id };
  }
}

export class ClassNamespaceNode extends vscode.TreeItem {
  constructor(readonly parent: ClassProjectNode | ClassAssemblyNode, readonly scope: Scope, readonly entry: NamespaceEntry) {
    super(entry.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `${parent.id}\0namespace\0${entry.name}`;
    this.contextValue = 'classNamespace';
    this.iconPath = new vscode.ThemeIcon('symbol-namespace');
  }
}

export class ClassTypeNode extends vscode.TreeItem {
  constructor(readonly parent: ClassProjectNode | ClassAssemblyNode | ClassNamespaceNode, readonly scope: Scope, readonly namespace: string,
    readonly entry: TypeEntry) {
    const expandable = entry.members === null || entry.members.length > 0 || entry.baseTypes.length > 0 || entry.derived.length > 0;
    super(entry.name, expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    this.id = `${parent.id}\0type\0${entry.id}`;
    this.contextValue = `classType${entry.location ? ' located' : ''}`;
    this.iconPath = new vscode.ThemeIcon(typeIcons[entry.kind] ?? 'symbol-class');
    this.tooltip = symbolTooltip(scope.project, entry.signature, entry.summary, null);
  }

  /** Namespace-qualified name (Lib.Shapes.Shape.Nested). */
  get fullName(): string { return this.namespace ? `${this.namespace}.${this.entry.name}` : this.entry.name; }
}

/** Base Types or Derived Types of a type. */
export class ClassLinksNode extends vscode.TreeItem {
  constructor(readonly parent: ClassTypeNode, readonly kind: 'base' | 'derived', readonly links: TypeLink[]) {
    super(kind === 'base' ? l10n.t('Base Types') : l10n.t('Derived Types'), vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `${parent.id}\0${kind}`;
    this.contextValue = 'classLinks';
    this.iconPath = new vscode.ThemeIcon(kind === 'base' ? 'type-hierarchy-super' : 'type-hierarchy-sub');
  }
}

export class ClassLinkNode extends vscode.TreeItem {
  constructor(readonly parent: ClassLinksNode, readonly link: TypeLink) {
    super(link.name, vscode.TreeItemCollapsibleState.None);
    this.id = `${parent.id}\0${link.id ?? link.name}`;
    const browsableLink = !!(link.id && link.assembly);
    this.contextValue = `classLink${link.location ? ' located' : ''}${browsableLink ? ' browsable' : ''}`;
    this.iconPath = new vscode.ThemeIcon('symbol-class');
    this.tooltip = link.location ? `${link.name}\n${link.location.file}:${link.location.line + 1}` : link.name;
    if (link.location) this.command = { command: 'ms.classViewGoToDefinition', title: l10n.t('Go To Definition'), arguments: [this] };
    else if (browsableLink) this.command = { command: 'ms.classViewBrowseDefinition', title: l10n.t('Browse Definition'), arguments: [this] };
  }
}

export class ClassMemberNode extends vscode.TreeItem {
  constructor(readonly parent: ClassTypeNode, readonly entry: MemberEntry) {
    super(entry.name, vscode.TreeItemCollapsibleState.None);
    this.id = `${parent.id}\0${entry.id}`;
    this.description = entry.type ?? undefined;
    this.contextValue = `classMember${entry.location ? ' located' : ''}`;
    this.iconPath = new vscode.ThemeIcon(memberIcons[entry.kind] ?? 'symbol-misc');
    this.tooltip = symbolTooltip(parent.scope.project, entry.signature, entry.summary, entry.returns);
    if (entry.location) this.command = { command: 'ms.classViewGoToDefinition', title: l10n.t('Go To Definition'), arguments: [this] };
  }
}

class ClassMessageNode extends vscode.TreeItem {
  constructor(readonly parent: ClassNode | undefined, message: string, tooltip?: string) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'classMessage';
    this.iconPath = new vscode.ThemeIcon('warning');
    this.tooltip = tooltip ?? message;
  }
}

export type ClassNode = ClassProjectNode | ClassReferencesNode | ClassAssemblyNode | ClassNamespaceNode | ClassTypeNode | ClassLinksNode |
  ClassLinkNode | ClassMemberNode | ClassMessageNode;

/** C# and Visual Basic projects of a solution that can be browsed without an approval (loaded, in the workspace). */
async function browsableProjects(explorer: SolutionExplorer, solution: string): Promise<string[]> {
  const info = await explorer.info(solution);
  const settings = explorer.settings(solution);
  return info.projects.filter(p => p.supported && p.exists && browsable(p.path) && !isUnloaded(settings, p) &&
    vscode.workspace.getWorkspaceFolder(vscode.Uri.file(p.path))).map(p => p.path)
    .sort((a, b) => projectName(a).localeCompare(projectName(b), undefined, { sensitivity: 'base' }));
}

const sourceFile = (file: string) => /\.(cs|vb)$/i.test(file);
const inFolder = (file: string, project: string) => file.toLowerCase().startsWith(path.dirname(project).toLowerCase() + path.sep);

export class ClassViewProvider implements vscode.TreeDataProvider<ClassNode> {
  private readonly changed = new vscode.EventEmitter<ClassNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  // Class View of each project and the files it was read from, until they change or the view is refreshed.
  private readonly views = new Map<string, { files: Set<string>; result: Promise<ClassViewResult> }>();
  // Projects read again with a design-time build (Refresh: changed references, restored packages).
  private readonly designTime = new Set<string>();
  // Project References: assemblies, namespaces and types, members of a type (they change with a design-time build only).
  private readonly references = new Map<string, Promise<unknown>>();
  private solution: string | undefined;

  constructor(private readonly explorer: SolutionExplorer) {}

  dispose(): void {
    this.changed.dispose();
  }

  /** Reads every project again; `designTime`: with a design-time build (new files, changed references). */
  refresh(designTime = false): void {
    if (designTime) for (const project of this.views.keys()) this.designTime.add(project);
    this.views.clear();
    this.references.clear();
    this.changed.fire(undefined);
  }

  /** A C# or Visual Basic file was saved, created, deleted or renamed: the projects compiling it are read again. */
  sourcesChanged(files: string[]): void {
    let changed = false;
    for (const [project, entry] of this.views)
      if (files.some(file => entry.files.has(file.toLowerCase()) || inFolder(file, project))) {
        this.views.delete(project);
        changed = true;
      }
    if (changed) this.changed.fire(undefined);
  }

  /** The current solution changed. */
  solutionChanged(): void {
    if (this.solution === this.explorer.current) return;
    this.solution = this.explorer.current;
    this.designTime.clear();
    this.refresh();
  }

  getTreeItem(node: ClassNode): vscode.TreeItem { return node; }

  getParent(node: ClassNode): ClassNode | undefined { return node.parent; }

  async getChildren(node?: ClassNode): Promise<ClassNode[]> {
    try {
      if (!node) {
        const solution = this.solution = this.explorer.current;
        if (!solution) return [];
        return (await browsableProjects(this.explorer, solution)).map(project => new ClassProjectNode(solution, project));
      }
      if (node instanceof ClassProjectNode) {
        const result = await this.view(node);
        return [new ClassReferencesNode(node), ...this.namespaces(node, node.scope, result.namespaces),
          ...result.errors.map(error => new ClassMessageNode(node, error))];
      }
      if (node instanceof ClassReferencesNode) {
        const project = node.parent;
        const { assemblies, errors } = await this.cached(`assemblies\0${project.project}`,
          () => browseAssemblies(this.explorer, project.solution, project.project));
        return [...assemblies.filter(a => !a.source).map(a => new ClassAssemblyNode(node, a)), ...errors.map(e => new ClassMessageNode(node, e))];
      }
      if (node instanceof ClassAssemblyNode) {
        const scope = node.scope;
        const { namespaces } = await this.cached(`types\0${scope.project}\0${scope.assembly}`,
          () => browseTypes(this.explorer, scope.solution, scope.project, scope.assembly));
        return this.namespaces(node, scope, namespaces);
      }
      if (node instanceof ClassNamespaceNode) return node.entry.types.map(type => new ClassTypeNode(node, node.scope, node.entry.name, type));
      if (node instanceof ClassTypeNode) {
        const scope = node.scope;
        const members = node.entry.members ?? (await this.cached(`members\0${scope.project}\0${scope.assembly}\0${node.entry.id}`,
          () => browseMembers(this.explorer, scope.solution, scope.project, scope.assembly, node.entry.id))).members ?? [];
        return [
          ...node.entry.baseTypes.length ? [new ClassLinksNode(node, 'base', node.entry.baseTypes)] : [],
          ...node.entry.derived.length ? [new ClassLinksNode(node, 'derived', node.entry.derived)] : [],
          ...members.map(member => new ClassMemberNode(node, member))
        ];
      }
      if (node instanceof ClassLinksNode) return node.links.map(link => new ClassLinkNode(node, link));
      return [];
    } catch (error) {
      return [new ClassMessageNode(node, errorText(error))];
    }
  }

  // Namespaces of a project or an assembly; the types of the global namespace are listed directly under it.
  private namespaces(parent: ClassProjectNode | ClassAssemblyNode, scope: Scope, namespaces: NamespaceEntry[]): ClassNode[] {
    return namespaces.flatMap((entry): ClassNode[] => entry.name ? [new ClassNamespaceNode(parent, scope, entry)]
      : entry.types.map(type => new ClassTypeNode(parent, scope, '', type)));
  }

  /** Class View of a project (cached until its sources change). */
  view(node: ClassProjectNode): Promise<ClassViewResult> {
    let entry = this.views.get(node.project);
    if (!entry) {
      const files = new Set<string>();
      const designTime = this.designTime.delete(node.project);
      const result = readClassView(this.explorer, node.solution, node.project, designTime).then(view => {
        for (const namespace of view.namespaces) {
          for (const type of namespace.types) {
            if (type.location) files.add(type.location.file.toLowerCase());
            for (const member of type.members ?? []) if (member.location) files.add(member.location.file.toLowerCase());
          }
        }
        return view;
      });
      entry = { files, result };
      this.views.set(node.project, entry);
      const failed = entry;
      result.catch(() => { if (this.views.get(node.project) === failed) this.views.delete(node.project); });
    }
    return entry.result;
  }

  private cached<T>(key: string, read: () => Promise<T>): Promise<T> {
    let result = this.references.get(key) as Promise<T> | undefined;
    if (!result) {
      const created = result = read();
      this.references.set(key, created);
      created.catch(() => { if (this.references.get(key) === created) this.references.delete(key); });
    }
    return result;
  }
}

async function goTo(location: SymbolLocation): Promise<void> {
  const position = new vscode.Position(location.line, location.column);
  await vscode.window.showTextDocument(vscode.Uri.file(location.file), { selection: new vscode.Range(position, position), preview: true });
}

// The References view finds references from the position of the active editor (like Solution Explorer's code symbols).
async function findReferences(location: SymbolLocation): Promise<void> {
  await goTo(location);
  await vscode.commands.executeCommand('references-view.findReferences');
}

// ---- Object Browser -----------------------------------------------------------------------------------------------

/** What the Object Browser shows: a project (browse scope) and optionally an assembly, a type and a member of it. */
export interface BrowseRequest { solution: string; project: string; assembly?: string; type?: string; member?: string }

interface ObjectsType { id: string; name: string; kind: string; access: string }
interface ObjectsNamespace { name: string; types: ObjectsType[] }

export interface ObjectBrowserState {
  title: string;
  solution: string;
  project: string;
  language: 'cs' | 'vb';
  projects: { path: string; name: string }[];
  assemblies: AssemblyEntry[];
  errors: string[];
  /** Expanded assemblies (ids) and namespaces (`<assembly id>\0<namespace>`). */
  open: string[];
  /** Namespaces and types of the assemblies expanded so far. */
  namespaces: Record<string, ObjectsNamespace[]>;
  selected: { assembly: string; type: string } | null;
  /** Selected type, with its members. */
  type: (TypeEntry & { namespace: string; assembly: string }) | null;
  member: string | null;
  search: { text: string; hits: SearchHit[]; more: boolean } | null;
}

class ObjectBrowser {
  solution: string;
  project: string;
  private assemblies: AssemblyEntry[] | undefined;
  private errors: string[] = [];
  private readonly namespaces = new Map<string, ObjectsNamespace[]>();
  private readonly open = new Set<string>();
  private selected: { assembly: string; type: string } | undefined;
  private type: ObjectBrowserState['type'] | undefined;
  private member: string | undefined;
  private search: ObjectBrowserState['search'] | undefined;
  // Set when the project's sources change ('source': its assembly is read again on the next load) or on Refresh ('all':
  // a design-time build, then every assembly shown is read again).
  stale: 'source' | 'all' | undefined;
  private designTime = false;

  constructor(private readonly explorer: SolutionExplorer, request: BrowseRequest) {
    this.solution = request.solution;
    this.project = request.project;
  }

  /** Shows the request: another project resets the window, then the assembly, type and member are revealed and selected. */
  async navigate(request: BrowseRequest): Promise<void> {
    if (request.project.toLowerCase() !== this.project.toLowerCase() || request.solution !== this.solution) this.reset(request.solution, request.project);
    if (!request.assembly) return;
    this.search = undefined;
    if (request.type) await this.select(request.assembly, request.type, request.member);
    else await this.toggle(request.assembly, true);
  }

  reset(solution: string, project: string): void {
    this.solution = solution;
    this.project = project;
    this.assemblies = undefined;
    this.errors = [];
    this.namespaces.clear();
    this.open.clear();
    this.selected = this.type = this.member = this.search = undefined;
  }

  private async loadAssemblies(): Promise<AssemblyEntry[]> {
    if (!this.assemblies) {
      const result = await browseAssemblies(this.explorer, this.solution, this.project, this.designTime);
      this.designTime = false;
      this.assemblies = result.assemblies;
      this.errors = result.errors;
      // The project's own assembly is expanded, like in Visual Studio.
      if (!this.open.size) this.open.add(sourceAssembly);
    }
    return this.assemblies;
  }

  private async loadNamespaces(assembly: string, reload = false): Promise<ObjectsNamespace[]> {
    let namespaces = reload ? undefined : this.namespaces.get(assembly);
    if (!namespaces) {
      const result = await browseTypes(this.explorer, this.solution, this.project, assembly);
      namespaces = result.namespaces.map(n => ({ name: n.name, types: n.types.map(t => ({ id: t.id, name: t.name, kind: t.kind, access: t.access })) }));
      this.namespaces.set(assembly, namespaces);
    }
    return namespaces;
  }

  /** Expands or collapses an assembly (its id) or a namespace (`<assembly>\0<namespace>`). */
  async toggle(key: string, expand?: boolean): Promise<void> {
    if (expand === false || expand === undefined && this.open.has(key)) {
      this.open.delete(key);
      return;
    }
    if (!key.includes('\0')) await this.loadNamespaces(key);
    this.open.add(key);
  }

  /** Selects a type (and one of its members), expanding its assembly and namespace. */
  async select(assembly: string, type: string, member?: string | null): Promise<void> {
    const namespaces = await this.loadNamespaces(assembly);
    const owner = namespaces.find(n => n.types.some(t => t.id === type));
    this.open.add(assembly);
    if (owner) this.open.add(`${assembly}\0${owner.name}`);
    const entry = await browseMembers(this.explorer, this.solution, this.project, assembly, type);
    this.selected = { assembly, type };
    this.type = { ...entry, namespace: owner?.name ?? '', assembly };
    this.member = member && entry.members?.some(m => m.id === member) ? member : undefined;
  }

  selectMember(id: string | null): void {
    this.member = id && this.type?.members?.some(m => m.id === id) ? id : undefined;
  }

  async find(text: string): Promise<void> {
    const query = text.trim();
    this.search = query ? { text: query, ...await searchSymbols(this.explorer, this.solution, this.project, query) } : undefined;
  }

  /** Refresh: a design-time build of the project, then everything shown is read again. */
  reload(): void {
    this.designTime = true;
    this.assemblies = undefined;
    this.stale = 'all';
  }

  async state(): Promise<ObjectBrowserState> {
    const assemblies = await this.loadAssemblies();
    const stale = this.stale;
    this.stale = undefined;
    // Assemblies no longer referenced are dropped; the expanded ones are read (again, when they changed).
    for (const key of [...this.open].filter(key => !key.includes('\0')))
      if (!assemblies.some(a => a.id === key)) this.open.delete(key);
    for (const key of [...this.namespaces.keys()]) if (!assemblies.some(a => a.id === key)) this.namespaces.delete(key);
    for (const key of this.open)
      if (!key.includes('\0')) await this.loadNamespaces(key, stale === 'all' || stale === 'source' && key === sourceAssembly);
    if (stale) {
      if (this.selected && (stale === 'all' || this.selected.assembly === sourceAssembly)) {
        try {
          await this.select(this.selected.assembly, this.selected.type, this.member);
        } catch {
          this.selected = this.type = this.member = undefined;
        }
      }
      if (this.search) await this.find(this.search.text);
    }
    const projects = await browsableProjects(this.explorer, this.solution);
    if (!projects.some(p => p.toLowerCase() === this.project.toLowerCase())) projects.unshift(this.project);
    return {
      title: l10n.t('Object Browser'), solution: this.solution, project: this.project, language: /\.vbproj$/i.test(this.project) ? 'vb' : 'cs',
      projects: projects.map(p => ({ path: p, name: projectName(p) })), assemblies, errors: this.errors, open: [...this.open],
      namespaces: Object.fromEntries(this.namespaces), selected: this.selected ?? null, type: this.type ?? null, member: this.member ?? null,
      search: this.search ?? null
    };
  }
}

let browser: ObjectBrowser | undefined;
const browserKey = 'objectBrowser';

/** Opens the Object Browser (one window, like Visual Studio's) on a project, or shows the request in the open window. */
export async function openObjectBrowser(explorer: SolutionExplorer, request: BrowseRequest): Promise<Window<ObjectBrowserState> | undefined> {
  if (!await explorer.approve(request.project)) return undefined;
  const existing = Window.all.get(browserKey) as Window<ObjectBrowserState> | undefined;
  if (existing && browser) {
    await browser.navigate(request);
    await existing.reload();
    existing.panel?.reveal();
    return existing;
  }
  const controller = browser = new ObjectBrowser(explorer, request);
  await controller.navigate(request).catch(() => undefined);
  const window = Window.open<ObjectBrowserState>(browserKey, l10n.t('Object Browser'), explorer, {
    page: 'objectBrowser',
    strings: {
      browse: l10n.t('Browse:'), search: l10n.t('Search'), searchPlaceholder: l10n.t('Search types and members'), clear: l10n.t('Clear Search'),
      refresh: l10n.t('Refresh'), members: l10n.t('Members'), noMembers: l10n.t('This type has no members.'),
      selectType: l10n.t('Select a type to see its members.'), memberOf: l10n.t('Member of {0}'), returns: l10n.t('Returns:'),
      baseTypes: l10n.t('Base Types'), derivedTypes: l10n.t('Derived Types'), goToDefinition: l10n.t('Go To Definition'),
      findReferences: l10n.t('Find All References'), copyName: l10n.t('Copy Full Name'), results: l10n.t('{0} results for "{1}"'),
      more: l10n.t('Only the first {0} results are shown: refine the search.'), noResults: l10n.t('No type or member matches "{0}".'),
      project: l10n.t('Project'), assemblyCount: l10n.t('{0} referenced assemblies'), loadErrors: l10n.t('Load errors: {0}'),
      globalNamespace: '{ }', objects: l10n.t('Objects'), readOnly: l10n.t('Symbols of the active configuration; nothing is built.')
    },
    load: () => controller.state(),
    actions: {
      project: async ({ project }: { project: string }) => {
        if (!await explorer.approve(project)) return;
        controller.reset(controller.solution, project);
      },
      toggle: ({ key }: { key: string }) => controller.toggle(key),
      select: ({ assembly, type, member }: { assembly: string; type: string; member?: string }) => controller.select(assembly, type, member),
      member: ({ id }: { id: string | null }) => controller.selectMember(id),
      search: ({ text }: { text: string }) => controller.find(text),
      clearSearch: () => controller.find(''),
      goTo: (location: SymbolLocation) => goTo(location),
      findReferences: (location: SymbolLocation) => findReferences(location),
      copy: ({ text }: { text: string }) => vscode.env.clipboard.writeText(text),
      refresh: () => controller.reload(),
      close: () => CLOSE
    },
    free: ['project', 'toggle', 'select', 'member', 'search', 'clearSearch', 'goTo', 'findReferences', 'copy', 'refresh', 'close']
  });
  window.panel?.onDidDispose(() => { if (browser === controller) browser = undefined; });
  return window;
}

/** The Class View tree and the Object Browser in this session (host tests). */
export const classViewState: { provider?: ClassViewProvider; view?: vscode.TreeView<ClassNode> } = {};

/** Project, assembly, type and member of a Class View node, for the Object Browser. */
function browseRequest(node: ClassNode): BrowseRequest | undefined {
  if (node instanceof ClassProjectNode) return { solution: node.solution, project: node.project };
  if (node instanceof ClassAssemblyNode) return { ...node.scope };
  if (node instanceof ClassTypeNode) return { ...node.scope, type: node.entry.id };
  if (node instanceof ClassMemberNode) return { ...node.parent.scope, type: node.parent.entry.id, member: node.entry.id };
  if (node instanceof ClassLinkNode && node.link.id && node.link.assembly)
    return { ...node.parent.parent.scope, assembly: node.link.assembly, type: node.link.id };
  return undefined;
}

function fullName(node: ClassNode): string | undefined {
  if (node instanceof ClassTypeNode) return node.fullName;
  if (node instanceof ClassMemberNode) return `${node.parent.fullName}.${node.entry.name}`;
  if (node instanceof ClassLinkNode) return node.link.name;
  if (node instanceof ClassNamespaceNode) return node.entry.name;
  if (node instanceof ClassAssemblyNode) return node.assembly.name;
  if (node instanceof ClassProjectNode) return projectName(node.project);
  return undefined;
}

const locationOf = (node: ClassNode) =>
  node instanceof ClassTypeNode || node instanceof ClassMemberNode ? node.entry.location : node instanceof ClassLinkNode ? node.link.location : null;

export function registerClassView(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const provider = new ClassViewProvider(explorer);
  const view = vscode.window.createTreeView('msClassView', { treeDataProvider: provider, showCollapseAll: true });
  Object.assign(classViewState, { provider, view });
  const selected = (node: ClassNode | undefined) => {
    const target = node ?? view.selection[0];
    if (!target) throw new Error(l10n.t('Select a type or member in Class View.'));
    return target;
  };
  const command = (name: string, run: (node: ClassNode | undefined) => unknown) =>
    vscode.commands.registerCommand(`ms.${name}`, async (node?: ClassNode) => {
      try {
        return await run(node);
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    });
  const changedFiles = (files: readonly vscode.Uri[]) => {
    const sources = files.map(uri => uri.fsPath).filter(sourceFile);
    if (sources.length) provider.sourcesChanged(sources);
    if (sources.length && browser && sources.some(file => inFolder(file, browser!.project))) {
      browser.stale ??= 'source';
      Window.all.get(browserKey)?.schedule();
    }
  };
  context.subscriptions.push(view, provider,
    explorer.onDidChangeState(() => provider.solutionChanged()),
    explorer.onDidChangeTreeData(node => { if (!node) provider.refresh(); }),
    vscode.workspace.onDidSaveTextDocument(document => changedFiles([document.uri])),
    vscode.workspace.onDidCreateFiles(event => changedFiles(event.files)),
    vscode.workspace.onDidDeleteFiles(event => changedFiles(event.files)),
    vscode.workspace.onDidRenameFiles(event => changedFiles(event.files.flatMap(f => [f.oldUri, f.newUri]))),
    // The view shows once a solution is known (ms.solutionLoaded), even when Solution Explorer was never shown.
    command('classView', async () => {
      if (!explorer.current) await explorer.solutions();
      await explorer.updateContext();
      await vscode.commands.executeCommand('msClassView.focus');
    }),
    command('refreshClassView', () => provider.refresh(true)),
    command('classViewGoToDefinition', async node => {
      const location = locationOf(selected(node));
      if (!location) throw new Error(l10n.t('The source of this symbol is not in the solution.'));
      await goTo(location);
    }),
    command('classViewFindReferences', async node => {
      const location = locationOf(selected(node));
      if (!location) throw new Error(l10n.t('The source of this symbol is not in the solution.'));
      await findReferences(location);
    }),
    command('classViewBrowseDefinition', async node => {
      const request = browseRequest(selected(node));
      if (!request) throw new Error(l10n.t('Select a type or member in Class View.'));
      await openObjectBrowser(explorer, request);
    }),
    command('classViewCopyName', async node => {
      const name = fullName(selected(node));
      if (name) await vscode.env.clipboard.writeText(name);
    }));

  // Object Browser: the project of the Solution Explorer selection (or of a target), else the one picked among the
  // C# and Visual Basic projects of the solution. A target can also name an assembly, a type and a member.
  registerFeature(context, explorer, 'objectBrowser', async target => {
    if (!target?.solution) throw new Error(l10n.t('Open a solution first.'));
    const request = target as Partial<BrowseRequest> & { solution: string };
    let project = target.project && browsable(target.project) ? target.project : undefined;
    if (!project) {
      const projects = await browsableProjects(explorer, target.solution);
      if (!projects.length) throw new Error(l10n.t('This solution has no C# or Visual Basic project to browse.'));
      project = projects.length === 1 ? projects[0] : (await vscode.window.showQuickPick(projects.map(p => ({ label: projectName(p), description: p, project: p })),
        { title: l10n.t('Object Browser'), placeHolder: l10n.t('Select the project to browse') }))?.project;
    }
    if (!project) return undefined;
    return openObjectBrowser(explorer, { solution: target.solution, project, assembly: request.assembly, type: request.type, member: request.member });
  }, false);
}
