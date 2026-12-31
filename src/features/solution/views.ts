// Solution Explorer views, like Visual Studio's "New Solution Explorer View": up to three additional trees in the
// Solution Explorer container, each scoped to a solution, solution folder, project or folder, with its own Show All
// Files state. They share the model, commands, context menus and drag and drop with the main tree, and are reopened
// with the workspace.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { freeSlot, viewCount, ViewScope } from '../../core/SolutionTools';
import { DragAndDrop } from '../../commands';
import { same, SolutionExplorer, SolutionNode } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';
import { registerFeature } from '../registry';

const stateKey = 'drlove.views';
export const viewId = (slot: number) => `drloveSolutionExplorer${slot}`;

/** Scope of a new view opened on a node, or undefined when the node cannot be the root of a view. */
export function scopeOf(node: SolutionNode): ViewScope | undefined {
  switch (node.kind) {
    case 'solution': return { solution: node.solution, kind: 'solution', name: path.basename(node.solution) };
    case 'solutionFolder': return { solution: node.solution, kind: 'solutionFolder', name: node.name, folder: node.folder };
    case 'project': return { solution: node.solution, kind: 'project', name: node.name, project: node.project!.path };
    case 'folder': return node.project && node.logical
      ? { solution: node.solution, kind: 'folder', name: node.name, project: node.project.path, logical: node.logical } : undefined;
    default: return undefined;
  }
}

/** A secondary Solution Explorer: a tree rooted at its scope node. */
export class ScopedView implements vscode.TreeDataProvider<SolutionNode>, vscode.Disposable {
  readonly tree: vscode.TreeView<SolutionNode>;
  scope?: ViewScope;
  root?: SolutionNode;
  private readonly changed = new vscode.EventEmitter<SolutionNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(readonly slot: number, private readonly explorer: SolutionExplorer, private readonly owners: WeakMap<SolutionNode, ScopedView>) {
    this.tree = vscode.window.createTreeView(viewId(slot), {
      treeDataProvider: this, canSelectMany: true, showCollapseAll: true, dragAndDropController: new DragAndDrop(explorer)
    });
    this.subscriptions.push(this.tree, this.changed, explorer.track(this.tree), explorer.onDidChangeTreeData(() => this.refresh()));
  }

  get showAll(): boolean { return !!this.scope?.showAll; }

  refresh(): void {
    this.changed.fire(undefined);
  }

  getTreeItem(node: SolutionNode): vscode.TreeItem { return node; }

  getParent(node: SolutionNode): SolutionNode | undefined {
    // The root is rebuilt on each refresh: earlier instances of it are roots too.
    return node === this.root || (node.id !== undefined && node.id === this.root?.id) ? undefined : node.parent;
  }

  async getChildren(node?: SolutionNode): Promise<SolutionNode[]> {
    if (!this.scope) return [];
    const children = node ? await this.explorer.childrenOf(node, this.showAll) : await this.resolve();
    for (const child of children) this.owners.set(child, this);
    return children;
  }

  // Finds the scope node by walking the solution tree (solution folders, then the project, then its folders).
  private async resolve(): Promise<SolutionNode[]> {
    const scope = this.scope!;
    this.tree.title = scope.name;
    this.tree.description = path.basename(scope.solution);
    const solution = this.explorer.solutionNode(scope.solution, true);
    solution.id = `/view${this.slot}/solution:${scope.solution}`;
    let root: SolutionNode | undefined = solution;
    try {
      if (scope.kind !== 'solution') {
        const find = async (nodes: SolutionNode[], match: (n: SolutionNode) => boolean): Promise<SolutionNode | undefined> => {
          for (const node of nodes) if (match(node)) return node;
          for (const node of nodes)
            if (node.kind === 'solutionFolder') {
              const found = await find(await this.explorer.childrenOf(node, this.showAll), match);
              if (found) return found;
            }
          return undefined;
        };
        const top = await this.explorer.childrenOf(solution, this.showAll);
        root = scope.kind === 'solutionFolder' ? await find(top, n => n.kind === 'solutionFolder' && n.folder === scope.folder)
          : await find(top, n => (n.kind === 'project' || n.kind === 'unloaded') && same(n.project?.path, scope.project));
        if (root && scope.kind === 'folder') {
          let current: SolutionNode | undefined = root;
          const parts = scope.logical!.split('/');
          for (let index = 1; current && index <= parts.length; index++) {
            const logical = parts.slice(0, index).join('/').toLowerCase();
            const children: SolutionNode[] = current.kind === 'project' || current.kind === 'folder' ? await this.explorer.childrenOf(current, this.showAll) : [];
            current = children.find(n => n.kind === 'folder' && n.logical?.toLowerCase() === logical);
          }
          root = current;
        }
      }
    } catch {
      root = undefined;
    }
    this.root = root;
    if (!root) {
      this.tree.message = l10n.t('"{0}" was not found in {1}.', scope.name, path.basename(scope.solution));
      return [];
    }
    this.tree.message = undefined;
    if (root.collapsibleState !== vscode.TreeItemCollapsibleState.None) root.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
    return [root];
  }

  dispose(): void {
    this.explorer.untrack(this.tree);
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}

export class SolutionExplorerViews implements vscode.Disposable {
  readonly views: ScopedView[] = [];
  private readonly owners = new WeakMap<SolutionNode, ScopedView>();

  constructor(private readonly state: vscode.Memento, private readonly explorer: SolutionExplorer) {
    for (let slot = 1; slot <= viewCount; slot++) this.views.push(new ScopedView(slot, explorer, this.owners));
  }

  /** Reopens the views of the workspace. */
  async restore(): Promise<void> {
    const saved = this.state.get<Record<string, ViewScope>>(stateKey, {});
    for (const view of this.views) await this.apply(view, saved[view.slot]);
  }

  view(slot: number): ScopedView | undefined {
    return this.views.find(v => v.slot === slot);
  }

  /** Secondary view showing a node, if any. */
  ownerOf(node: SolutionNode): ScopedView | undefined {
    return this.owners.get(node);
  }

  /** Opens a new view scoped to `scope` in the first free slot. */
  async open(scope: ViewScope): Promise<ScopedView> {
    const slot = freeSlot(this.views.filter(v => v.scope).map(v => v.slot));
    if (!slot) throw new Error(l10n.t('All the Solution Explorer views are in use: close one first.'));
    const view = this.view(slot)!;
    await this.set(view, scope);
    try {
      await vscode.commands.executeCommand(`${viewId(slot)}.focus`);
    } catch {
      // The view is shown once VS Code processes the context key.
    }
    return view;
  }

  async set(view: ScopedView, scope: ViewScope | undefined): Promise<void> {
    const saved = { ...this.state.get<Record<string, ViewScope>>(stateKey, {}) };
    if (scope) saved[view.slot] = scope;
    else delete saved[view.slot];
    await this.state.update(stateKey, saved);
    await this.apply(view, scope);
  }

  private async apply(view: ScopedView, scope: ViewScope | undefined): Promise<void> {
    view.scope = scope;
    view.root = undefined;
    if (!scope) {
      this.explorer.untrack(view.tree);
      view.tree.title = l10n.t('Solution Explorer');
      view.tree.description = undefined;
      view.tree.message = undefined;
    } else {
      view.tree.title = scope.name;
      view.tree.description = path.basename(scope.solution);
    }
    await vscode.commands.executeCommand('setContext', `drlove.view${view.slot}`, !!scope);
    await vscode.commands.executeCommand('setContext', `drlove.view${view.slot}ShowAll`, !!scope?.showAll);
    view.refresh();
  }

  dispose(): void {
    for (const view of this.views) view.dispose();
  }
}

export function registerViews(context: vscode.ExtensionContext, explorer: SolutionExplorer): SolutionExplorerViews {
  const views = new SolutionExplorerViews(context.workspaceState, explorer);
  context.subscriptions.push(views);
  void views.restore();

  registerFeature(context, explorer, 'newSolutionExplorerView', async target => {
    const node = target?.node;
    const scope = node ? scopeOf(node) : target ? { solution: target.solution, kind: 'solution' as const, name: path.basename(target.solution) } : undefined;
    if (!scope) throw new Error(l10n.t('Select the solution, a solution folder, a project or a folder.'));
    // A view opened from a view showing all files shows all files too.
    const owner = node ? views.ownerOf(node) : undefined;
    scope.showAll = owner ? owner.showAll : explorer.showAll;
    return views.open(scope);
  }, false);

  // Scope to This inside a secondary view: the view is rescoped (the main tree keeps its own scope).
  registerFeature(context, explorer, 'scopeViewToThis', async target => {
    const node = target?.node;
    const view = node && views.ownerOf(node);
    const scope = node && scopeOf(node);
    if (!view || !scope) throw new Error(l10n.t('Select the solution, a solution folder, a project or a folder.'));
    await views.set(view, { ...scope, showAll: view.showAll });
    return view;
  }, false);

  for (const view of views.views) {
    const slot = view.slot;
    const showAll = (value: boolean) => async () => {
      if (view.scope) await views.set(view, { ...view.scope, showAll: value });
    };
    context.subscriptions.push(
      vscode.commands.registerCommand(`drlove.showAllFilesView${slot}`, showAll(true)),
      vscode.commands.registerCommand(`drlove.hideAllFilesView${slot}`, showAll(false)),
      vscode.commands.registerCommand(`drlove.closeView${slot}`, () => views.set(view, undefined)));
  }

  // Keyboard shortcuts of a secondary view: the command acts on that view's selection.
  context.subscriptions.push(vscode.commands.registerCommand('drlove.inView', async (args?: { view?: number; command?: string }) => {
    const view = args?.view ? views.view(args.view) : undefined;
    if (!view?.scope || !args?.command || !/^[A-Za-z]+$/.test(args.command)) return undefined;
    return explorer.within(view.tree, () => vscode.commands.executeCommand(`drlove.${args.command}`));
  }));
  return views;
}
