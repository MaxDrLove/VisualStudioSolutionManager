// "Folder Projects" view: the CMake, Meson, Ninja and Make projects of the workspace folders, like the Open Folder mode
// and CMake Targets View of Visual Studio. Each project shows its build system and configuration (or CMake preset);
// its targets come from the build system itself (CMake File API, meson introspect, ninja -t targets, makefile rules),
// and CMake targets list their source files.
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  CMakePreset, cmakeBuildDirectory, FolderAction, FolderProject, FolderSettings, FolderTarget, listTargets, readCMakeCache, readCMakePresets, TargetList,
  targetProgram, Tools
} from '../core/BuildSystems';
import { scanFolderProjects } from '../core/ProjectTypes';
import { l10n } from '../core/l10n';

export type FolderNodeKind = 'folderProject' | 'folderTarget' | 'folderFile' | 'folderInfo';

export class FolderNode extends vscode.TreeItem {
  constructor(readonly kind: FolderNodeKind, readonly project: FolderProject, label: string,
    collapsible = vscode.TreeItemCollapsibleState.None, readonly target?: FolderTarget) {
    super(label, collapsible);
  }
}

const key = (directory: string) => process.platform === 'win32' ? directory.toLowerCase() : directory;

const typeLabels = (): Record<string, string> => ({
  executable: l10n.t('Executable'), 'static-library': l10n.t('Static Library'), 'shared-library': l10n.t('Shared Library'),
  'module-library': l10n.t('Module Library'), 'object-library': l10n.t('Object Library'), 'interface-library': l10n.t('Interface Library'),
  utility: l10n.t('Utility'), phony: l10n.t('Phony Target'), file: l10n.t('File Target'), custom: l10n.t('Custom Target')
});
const typeIcons: Record<string, string> = {
  executable: 'file-binary', 'static-library': 'library', 'shared-library': 'library', 'module-library': 'library', 'object-library': 'library',
  'interface-library': 'library', utility: 'gear', phony: 'target', file: 'file', custom: 'gear'
};

export class FolderProjects implements vscode.TreeDataProvider<FolderNode> {
  private projects?: Promise<FolderProject[]>;
  private readonly lists = new Map<string, Promise<TargetList>>();
  private readonly changed = new vscode.EventEmitter<FolderNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly state: vscode.Memento, readonly tools: () => Promise<Tools>,
    /** Configure, Build, Rebuild, Clean or Test with the build output, the Problems panel and Cancel Build (src/folders.ts). */
    readonly execute: (project: FolderProject, action: FolderAction, target?: string) => Promise<boolean>) {}

  /** Folder projects of the workspace folders (scanned once, until rescan()). */
  all(): Promise<FolderProject[]> {
    this.projects ??= this.scan();
    return this.projects;
  }

  private async scan(): Promise<FolderProject[]> {
    const found: FolderProject[] = [];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme !== 'file') continue;
      for (const project of await scanFolderProjects(folder.uri.fsPath)) found.push({ ...project, directory: path.dirname(project.file) });
    }
    await vscode.commands.executeCommand('setContext', 'drlove.folderProjects', found.length > 0);
    return found;
  }

  /** Finds the projects again (build files created or deleted, workspace folders changed). */
  rescan(): void {
    this.projects = undefined;
    this.lists.clear();
    this.changed.fire(undefined);
    void this.all();
  }

  /** Lists the targets again (after a configure or a build, or a change of configuration or build file). */
  refresh(project?: FolderProject): void {
    if (project) this.lists.delete(key(project.directory));
    else this.lists.clear();
    this.changed.fire(undefined);
  }

  /** Configuration, preset and generator chosen for a project; drlove.cmakeGenerator applies to new CMake build folders. */
  settings(project: FolderProject): FolderSettings {
    const stored = this.state.get<FolderSettings>(`folder:${key(project.directory)}`, {});
    const generator = vscode.workspace.getConfiguration('drlove').get<string>('cmakeGenerator', '').trim();
    return { ...generator ? { generator } : {}, ...stored };
  }

  async configure(project: FolderProject, settings: FolderSettings): Promise<void> {
    await this.state.update(`folder:${key(project.directory)}`, settings);
    this.refresh(project);
  }

  presets(project: FolderProject): CMakePreset[] {
    return project.buildSystem === 'cmake' ? readCMakePresets(project.directory) : [];
  }

  preset(project: FolderProject): CMakePreset | undefined {
    const name = this.settings(project).preset;
    return name ? this.presets(project).find(preset => preset.name === name) : undefined;
  }

  targets(project: FolderProject): Promise<TargetList> {
    let result = this.lists.get(key(project.directory));
    if (!result) {
      result = this.tools().then(tools => listTargets(project, { tools, settings: this.settings(project), presets: this.presets(project) }));
      this.lists.set(key(project.directory), result);
      result.catch(() => this.lists.delete(key(project.directory)));
    }
    return result;
  }

  /** Name shown for a project: its folder relative to the workspace folder (the workspace folder's name at its root). */
  label(project: FolderProject): string {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.file));
    const relative = folder ? path.relative(folder.uri.fsPath, project.directory) : '';
    return relative ? relative.replace(/\\/g, '/') : folder?.name ?? path.basename(project.directory);
  }

  /** Configuration shown next to a project: CMake preset, or configuration of CMake and Meson projects. */
  configurationLabel(project: FolderProject): string | undefined {
    if (project.buildSystem !== 'cmake' && project.buildSystem !== 'meson') return undefined;
    const preset = this.preset(project);
    if (preset) return preset.displayName ?? preset.name;
    return this.settings(project).configuration ?? 'Debug';
  }

  getTreeItem(node: FolderNode): vscode.TreeItem {
    return node;
  }

  async getChildren(node?: FolderNode): Promise<FolderNode[]> {
    if (!node) {
      const projects = await this.all();
      return projects.map(project => this.projectNode(project, projects.length === 1));
    }
    if (node.kind === 'folderTarget') return (node.target?.sources ?? []).map(file => this.fileNode(node.project, file));
    if (node.kind !== 'folderProject') return [];
    let list: TargetList;
    try {
      list = await this.targets(node.project);
    } catch (error) {
      list = { configured: true, targets: [], problem: error instanceof Error ? error.message : String(error) };
    }
    const nodes = list.targets.map(target => this.targetNode(node.project, target));
    if (list.problem) nodes.unshift(this.infoNode(node.project, list.problem, 'warning'));
    if (!list.configured) nodes.unshift(this.infoNode(node.project, l10n.t('Not configured yet: Configure or Build lists the targets.'), 'info', 'drlove.folderConfigure'));
    else if (!list.targets.length && !list.problem) nodes.push(this.infoNode(node.project, l10n.t('No targets'), 'info'));
    return nodes;
  }

  private projectNode(project: FolderProject, expanded: boolean): FolderNode {
    const node = new FolderNode('folderProject', project, this.label(project),
      expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
    const configuration = this.configurationLabel(project);
    node.description = configuration ? `${project.name} · ${configuration}` : project.name;
    node.iconPath = new vscode.ThemeIcon('project');
    const flags: string[] = [project.buildSystem];
    if (project.buildSystem === 'cmake' || project.buildSystem === 'meson') flags.push('configurable');
    if (project.buildSystem === 'cmake') {
      if (this.presets(project).length) flags.push('presets');
      if (readCMakeCache(cmakeBuildDirectory(project, this.settings(project), this.preset(project)))) flags.push('configured');
    }
    node.contextValue = `folderProject ${flags.join(' ')}`;
    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.appendMarkdown(`**${this.label(project)}** — ${project.name}\n\n`);
    tooltip.appendMarkdown(`${l10n.t('Build file')}: \`${project.file}\`\n\n`);
    if (configuration) tooltip.appendMarkdown(`${l10n.t('Configuration')}: ${configuration}\n\n`);
    if (project.buildSystem === 'cmake') tooltip.appendMarkdown(`${l10n.t('Build folder')}: \`${cmakeBuildDirectory(project, this.settings(project), this.preset(project))}\``);
    node.tooltip = tooltip;
    node.id = `folder:${key(project.directory)}`;
    return node;
  }

  private targetNode(project: FolderProject, target: FolderTarget): FolderNode {
    const node = new FolderNode('folderTarget', project, target.name,
      target.sources?.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None, target);
    node.description = typeLabels()[target.type] ?? target.type;
    node.iconPath = new vscode.ThemeIcon(typeIcons[target.type] ?? 'symbol-misc');
    node.contextValue = `folderTarget ${target.type}${targetProgram(target) ? ' runnable' : ''}`;
    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.appendMarkdown(`**${target.name}** — ${node.description}\n\n`);
    for (const artifact of target.artifacts) tooltip.appendMarkdown(`- \`${artifact}\`\n`);
    node.tooltip = tooltip;
    node.id = `folder:${key(project.directory)}:target:${target.name}`;
    return node;
  }

  private fileNode(project: FolderProject, file: string): FolderNode {
    const node = new FolderNode('folderFile', project, path.basename(file));
    node.resourceUri = vscode.Uri.file(file);
    const relative = path.relative(project.directory, path.dirname(file));
    if (relative) node.description = relative.replace(/\\/g, '/');
    node.command = { command: 'vscode.open', title: l10n.t('Open File'), arguments: [vscode.Uri.file(file)] };
    node.contextValue = 'folderFile';
    return node;
  }

  private infoNode(project: FolderProject, message: string, icon: string, command?: string): FolderNode {
    const node = new FolderNode('folderInfo', project, message);
    node.iconPath = new vscode.ThemeIcon(icon);
    node.tooltip = message;
    node.contextValue = 'folderInfo';
    if (command) node.command = { command, title: message, arguments: [node] };
    return node;
  }
}
