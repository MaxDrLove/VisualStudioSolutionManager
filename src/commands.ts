import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { check, run as runCli } from './core/Cli';
import { findInFiles, SearchOptions } from './core/ContentSearch';
import { removePackage, removePort } from './core/Packages';
import { createSample, sdkFramework } from './core/Samples';
import { createCppProject, createSolution, Edit, evaluateProject, projectChoices, StartupEntry } from './core/SolutionParser';
import { deleteStartupProfile, readStartupProfiles, saveStartupProfile, StartupProfile, startupProfileFiles } from './core/StartupProfiles';
import { builtinItems, createFromTemplate, defaultItemName, identifier, listTemplates, namespaceFor, snapshot, Template, typescriptProject } from './core/Templates';
import { configurationLabel, isUnder, same, SolutionExplorer, SolutionNode } from './views/SolutionExplorer';
import { applyEdit, askName, confirm, currentSolution, errorText, need, nodeDirectory, projectFiles, register } from './ui';
import { forgetRecent, orderRecent, pinRecent } from './core/RecentSolutions';
import { openSolutionPropertyPages } from './windows/SolutionPropertyPages';
import { useWindows } from './windows/Window';
import { l10n } from './core/l10n';
import { moveDestination, solutionLevel } from './core/SolutionTools';
import { moveSource, moveToFolder, pickAndMove } from './features/solution/items';
import { createSharedProject, setSharedReferences } from './features/solution/shared';
import { isWebSiteNode, transferToWebSite } from './features/solution/website';
import { askTypeRename } from './features/integration/refactorings';

const projectExtensions = ['csproj', 'fsproj', 'vbproj', 'vcxproj', 'shproj', 'esproj', 'sqlproj', 'wapproj', 'pyproj', 'proj'];
const projectPattern = /\.(cs|fs|vb|vcx|sh|es|sql|wap|py)proj$/i;
// VS Code tags drags from this tree with `application/vnd.code.tree.<lowercased view id>`.
const internalMime = 'application/vnd.code.tree.mssolutionexplorer';
// Internal clipboard for Cut/Copy/Paste of tree nodes (the system clipboard only carries text).
let clipboard: { mode: 'copy' | 'cut'; nodes: SolutionNode[] } | undefined;
// Nodes of the current drag: VS Code only hands the dragged objects back for drops in the same tree, so drops into another
// Solution Explorer view (secondary views) use this.
let dragged: readonly SolutionNode[] | undefined;

// Recursively lists project files under a directory (depth- and count-limited), skipping build output and hidden folders.
export function findProjects(directory: string, limit = 500): string[] {
  const found: string[] = [];
  const walk = (current: string, depth: number) => {
    if (depth > 8 || found.length >= limit) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!['bin', 'obj', 'node_modules', '.git', '.vs', 'packages'].includes(entry.name) && !entry.name.startsWith('.')) walk(full, depth + 1);
      } else if (projectPattern.test(entry.name)) found.push(full);
    }
  };
  walk(directory, 0);
  return found.sort();
}

// Adds existing files picked or dropped onto a node: projects and items go to the solution; files go to a project.
// Files outside a .NET project's folder are copied into it (as Visual Studio does); C++ projects reference them in place.
async function addExisting(explorer: SolutionExplorer, target: SolutionNode, paths: string[]): Promise<void> {
  if (target.kind === 'solution' || target.kind === 'solutionFolder') {
    const projects = paths.filter(p => projectPattern.test(p));
    const items = paths.filter(p => !projectPattern.test(p) && fs.statSync(p).isFile());
    if (projects.length) await applyEdit(explorer, target.solution, { action: 'addProjects', files: projects, folder: target.folder }, projects);
    if (items.length) await applyEdit(explorer, target.solution, { action: 'addSolutionItems', files: items, folder: target.folder });
    return;
  }
  const owner = target.kind === 'file' && target.parent ? target.parent : target;
  if (!['project', 'folder'].includes(owner.kind) || !owner.project) throw new Error(l10n.t('Drop the files onto a project or a folder.'));
  // Web sites have no project file: files and folders are copied into the site folder.
  if (isWebSiteNode(owner)) {
    await transferToWebSite(explorer, owner, paths, 'copy');
    return;
  }
  const project = owner.project.path;
  const directory = owner.directory ?? path.dirname(project);
  const cpp = owner.language === 'cpp';
  const root = path.dirname(project);
  const outside = paths.filter(file => !cpp && !isUnder(file, root));
  const inside = paths.filter(file => !outside.includes(file)).flatMap(file =>
    fs.statSync(file).isDirectory() ? Array.from(snapshot(file)) : [file]);
  if (inside.length) {
    const edit: Edit = { action: 'includeFiles', project, files: inside };
    if (cpp && owner.kind === 'folder') edit.folder = owner.logical;
    await applyEdit(explorer, owner.solution, edit, inside);
  }
  if (outside.length) {
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true });
    await applyEdit(explorer, owner.solution, { action: 'copyFiles', project, files: outside, destination: directory }, outside);
  }
}

// Shared by paste and drag and drop. Projects, solution folders and solution items are moved within the solution file;
// files are moved or copied on disk and in the project files.
export async function moveOrCopy(explorer: SolutionExplorer, nodes: SolutionNode[], target: SolutionNode, mode: 'move' | 'copy'): Promise<void> {
  const solution = target.solution;
  if (nodes.some(n => !same(n.solution, solution))) throw new Error(l10n.t('Moving items between solutions is not supported.'));
  const sources = nodes.filter(n => solutionLevel(n.kind));
  if (sources.length) {
    // Projects, solution folders and solution items move between solution folders: onto the solution (root), a solution
    // folder, or next to a project or solution item.
    const destination = moveDestination(moveSource(target));
    if (destination === undefined) throw new Error(l10n.t('Drop projects onto the solution or a solution folder.'));
    if (mode === 'copy') throw new Error(sources.some(n => n.kind === 'project' || n.kind === 'unloaded')
      ? l10n.t('Projects can be moved, not copied.') : l10n.t('Solution folders and solution items can be moved, not copied.'));
    await moveToFolder(explorer, sources, destination);
    return;
  }
  const items = nodes.filter(n => ['file', 'folder', 'extraFile'].includes(n.kind));
  if (!items.length) throw new Error(l10n.t('Nothing to move.'));
  const owner = target.kind === 'file' && target.parent ? target.parent : target;
  if (!['project', 'folder'].includes(owner.kind) || !owner.project) throw new Error(l10n.t('Drop the files onto a project or a folder.'));
  // Web sites have no project file: their files are moved or copied on disk; web site files dropped onto a project are added to it.
  if (isWebSiteNode(owner) || items.some(isWebSiteNode)) {
    const paths = items.map(n => n.file).filter((f): f is string => !!f && fs.existsSync(f));
    if (!paths.length) throw new Error(l10n.t('None of the selected items exist on disk.'));
    if (isWebSiteNode(owner)) await transferToWebSite(explorer, owner, paths, mode);
    else await addExisting(explorer, owner, paths);
    return;
  }
  const source = items[0].project!.path;
  if (items.some(n => !same(n.project?.path, source))) throw new Error(l10n.t('Select items from the same project.'));
  const receiver = owner.project.path;
  const filter = owner.language === 'cpp' && owner.kind === 'folder' ? owner.logical : undefined;
  // Within a C++ project, filters are virtual folders: moving only reassigns the filter, files stay where they are on disk.
  if (owner.language === 'cpp' && same(source, receiver) && mode === 'move') {
    const { files } = projectFiles(items);
    await applyEdit(explorer, solution, { action: 'setFilter', project: source, files, folder: filter ?? '' });
    return;
  }
  if (items.some(n => n.item?.link)) throw new Error(l10n.t('Linked files cannot be moved: exclude them from the project, then add them again as links.'));
  const paths = items.map(n => n.file).filter((f): f is string => !!f && fs.existsSync(f));
  if (!paths.length) throw new Error(l10n.t('None of the selected items exist on disk.'));
  const destination = owner.directory!;
  if (!fs.existsSync(destination)) fs.mkdirSync(destination, { recursive: true });
  const action = mode === 'copy' ? 'copyFiles' : 'moveFiles';
  // Moves may rewrite references in any project, so every project file is checked before editing.
  await applyEdit(explorer, solution, {
    action, project: source, files: paths, destination, folder: filter, target: same(source, receiver) ? undefined : receiver
  }, [...paths, receiver], { allProjects: action === 'moveFiles' });
}

// Drag and drop inside the tree (internal MIME type) and drops of files from the OS or the VS Code Explorer (text/uri-list).
export class DragAndDrop implements vscode.TreeDragAndDropController<SolutionNode> {
  readonly dropMimeTypes = [internalMime, 'text/uri-list'];
  readonly dragMimeTypes = ['text/uri-list'];

  constructor(private readonly explorer: SolutionExplorer) {}

  handleDrag(source: readonly SolutionNode[], data: vscode.DataTransfer): void {
    dragged = source;
    // Nodes link to their parents: the item is not serializable as is (VS Code serializes it for drops into another view).
    data.set(internalMime, new vscode.DataTransferItem(Object.assign([...source], { toJSON: () => 'ms' })));
    const uris = source.filter(n => n.file && n.kind !== 'solution').map(n => vscode.Uri.file(n.file!).toString());
    if (uris.length) data.set('text/uri-list', new vscode.DataTransferItem(uris.join('\r\n')));
  }

  async handleDrop(target: SolutionNode | undefined, data: vscode.DataTransfer): Promise<void> {
    if (!target) return;
    if (this.explorer.busy) {
      void vscode.window.showWarningMessage(l10n.t('MS Solution Manager is already running an operation.'));
      return;
    }
    this.explorer.busy = true;
    try {
      const value = data.get(internalMime)?.value as unknown;
      const internal = Array.isArray(value) ? value as SolutionNode[] : value !== undefined && dragged ? [...dragged] : undefined;
      if (internal?.length) {
        const nodes = internal.filter(n => n !== target && !(n.kind === 'project' && n.parent === target));
        if (!nodes.length) return;
        const files = nodes.filter(n => ['file', 'folder', 'extraFile'].includes(n.kind));
        // Visual Studio copies between projects and moves inside a project.
        const owner = target.kind === 'file' && target.parent ? target.parent : target;
        const mode = files.length && !same(files[0].project?.path, owner.project?.path) ? 'copy' : 'move';
        await moveOrCopy(this.explorer, nodes, target, mode);
        return;
      }
      const text = await data.get('text/uri-list')?.asString();
      const paths = (text ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
        .map(line => vscode.Uri.parse(line)).filter(uri => uri.scheme === 'file').map(uri => uri.fsPath).filter(file => fs.existsSync(file));
      if (paths.length) await addExisting(this.explorer, target, paths);
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
    } finally {
      this.explorer.busy = false;
    }
  }
}

// Lists dotnet new templates of the given type, keeping only those available for the project's language.
async function pickTemplate(type: 'project' | 'item', cwd: string, language?: string): Promise<Template[]> {
  const templates = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Loading dotnet new templates...') },
    () => listTemplates(type, cwd));
  const wanted = language && ({ cs: 'C#', vb: 'VB', fs: 'F#' } as Record<string, string>)[language];
  return wanted ? templates.filter(t => !t.languages.length || t.languages.includes(wanted)) : templates;
}

export function registerCommands(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const setPaste = () => vscode.commands.executeCommand('setContext', 'ms.canPaste', !!clipboard?.nodes.length);

  // ===== Solutions =====
  r('openSolution', async () => {
    const files = await vscode.window.showOpenDialog({
      canSelectMany: false, filters: { [l10n.t('Visual Studio Solutions')]: ['sln', 'slnx', 'slnf'] }, openLabel: l10n.t('Open Solution')
    });
    if (files?.[0]) explorer.setSolution(files[0]);
  }, false);

  r('newSolution', async () => {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const file = await vscode.window.showSaveDialog({
      defaultUri: folder && vscode.Uri.joinPath(folder, `${path.basename(folder.fsPath)}.slnx`),
      filters: { [l10n.t('XML Solution (.slnx)')]: ['slnx'], [l10n.t('Classic Solution (.sln)')]: ['sln'] }, saveLabel: l10n.t('Create Solution')
    });
    if (!file) return;
    if (fs.existsSync(file.fsPath)) throw new Error(l10n.t('This file already exists.'));
    await createSolution(file.fsPath);
    explorer.setSolution(file);
  });

  // New Sample Solution: a copy of samples/Showcase (C#, Visual Basic, F#, shared project, web, WinForms, WPF, MSTest and
  // C++ projects with the edge cases of each) in a new folder, its .NET set to the installed SDK, opened in Solution
  // Explorer: the whole .sln on Windows, the .slnf filter of the cross-platform projects elsewhere.
  r('newSampleSolution', async () => {
    const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
    const location = await vscode.window.showInputBox({
      title: l10n.t('Sample Solution Location'), value: path.join(base, 'Showcase'),
      validateInput: value => fs.existsSync(value) && fs.readdirSync(value).length ? l10n.t('This folder already exists and is not empty.') : undefined
    });
    if (!location) return;
    // The SDK chosen in the destination (global.json), else the default one; without dotnet the sample keeps its .NET.
    let cwd = path.dirname(location);
    while (!fs.existsSync(cwd) && path.dirname(cwd) !== cwd) cwd = path.dirname(cwd);
    const version = await check('dotnet', ['--version'], cwd).catch(() => '');
    const file = createSample(context.asAbsolutePath(path.join('samples', 'Showcase')), location,
      { framework: sdkFramework(version), windows: process.platform === 'win32' });
    explorer.setSolution(vscode.Uri.file(file));
  });

  r('migrateSolution', async node => {
    const target = need(node, 'solution');
    if (!/\.sln$/i.test(target.solution)) throw new Error(l10n.t('Only .sln solutions can be migrated to .slnx.'));
    const destination = target.solution.replace(/\.sln$/i, '.slnx');
    if (fs.existsSync(destination)) throw new Error(l10n.t('This file already exists: {0}', destination));
    if (!await confirm(l10n.t('Create a .slnx copy of this solution?'), l10n.t('The .sln file is kept. Opening the .slnx requires Visual Studio 17.13 or later.'), l10n.t('Migrate'))) return;
    const result = await applyEdit<{ path: string }>(explorer, target.solution, { action: 'migrate', destination });
    if (result) explorer.setSolution(vscode.Uri.file(result.path));
  });

  r('saveSolutionFilter', async node => {
    const solution = await currentSolution(explorer, node);
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    // Pre-select the projects currently loaded: those in the active filter or loaded on top of it, minus unloaded ones.
    const picked = await vscode.window.showQuickPick(info.projects.map(p => ({
      label: p.name, description: path.relative(path.dirname(info.path), p.path), project: p.path,
      picked: !settings.unloaded?.some(u => same(u, p.path)) && (p.filtered || !!settings.loaded?.some(l => same(l, p.path)))
    })), { title: l10n.t('Solution Filter Projects'), canPickMany: true });
    if (!picked?.length) return;
    const file = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(info.path.replace(/\.slnx?$/i, '.slnf')), filters: { [l10n.t('Solution Filter')]: ['slnf'] }, saveLabel: l10n.t('Save Filter')
    });
    if (!file) return;
    const result = await applyEdit<{ path: string }>(explorer, solution, { action: 'saveFilter', destination: file.fsPath, projects: picked.map(p => p.project) });
    if (result) explorer.setSolution(vscode.Uri.file(result.path));
  });

  // Save Solution As: a .sln or .slnx copy anywhere (its project and solution item paths rebased on its folder), which
  // becomes the current solution with the settings of the original. The original solution file is not changed.
  r('saveSolutionAs', async node => {
    const solution = await currentSolution(explorer, node);
    if (/\.slnf$/i.test(solution)) throw new Error(l10n.t('A solution filter cannot be saved as a solution: open its solution first.'));
    const sln = { [l10n.t('Classic Solution (.sln)')]: ['sln'] };
    const slnx = { [l10n.t('XML Solution (.slnx)')]: ['slnx'] };
    const file = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(solution), title: l10n.t('Save Solution As'), saveLabel: l10n.t('Save Solution'),
      filters: /\.sln$/i.test(solution) ? { ...sln, ...slnx } : { ...slnx, ...sln }
    });
    if (!file) return;
    if (same(file.fsPath, solution)) throw new Error(l10n.t('Choose another file: the copy cannot replace the solution itself.'));
    const result = await applyEdit<{ path: string }>(explorer, solution, { action: 'saveAs', destination: file.fsPath }, [],
      { title: l10n.t('Saving solution...') });
    if (!result) return;
    await explorer.inheritSettings(solution, result.path);
    explorer.setSolution(vscode.Uri.file(result.path));
  });

  // Close Solution: the solution leaves Solution Explorer (it is not deleted) until it is opened again.
  r('closeSolution', async node => {
    await explorer.close(await currentSolution(explorer, node));
  });

  // Reload Solution: the solution file and all its projects are read again, including the projects that failed to load.
  r('reloadSolution', async node => {
    await explorer.reload(await currentSolution(explorer, node));
  }, false);

  // Recent Solutions (File > Recent Projects and Solutions): pinned solutions first, then the most recent ones; the
  // buttons of an entry pin or unpin it and remove it from the list. Solutions that no longer exist are marked.
  r('recentSolutions', async () => {
    if (!explorer.recent.length) {
      void vscode.window.showInformationMessage(l10n.t('No recent solutions.'));
      return;
    }
    type Item = vscode.QuickPickItem & { file: string };
    const pin = { iconPath: new vscode.ThemeIcon('pin'), tooltip: l10n.t('Pin') };
    const unpin = { iconPath: new vscode.ThemeIcon('pinned'), tooltip: l10n.t('Unpin') };
    const remove = { iconPath: new vscode.ThemeIcon('close'), tooltip: l10n.t('Remove from List') };
    const quickPick = vscode.window.createQuickPick<Item>();
    quickPick.title = l10n.t('Recent Solutions');
    quickPick.placeholder = l10n.t('Select a solution to open');
    quickPick.matchOnDescription = true;
    const fill = () => {
      const list = orderRecent(explorer.recent);
      quickPick.items = list.flatMap((entry, index): Item[] => [
        ...index === 0 || !entry.pinned !== !list[index - 1].pinned
          ? [{ label: entry.pinned ? l10n.t('Pinned') : l10n.t('Recent'), kind: vscode.QuickPickItemKind.Separator, file: '' }] : [],
        {
          label: path.basename(entry.path), description: path.dirname(entry.path), file: entry.path, buttons: [entry.pinned ? unpin : pin, remove],
          iconPath: new vscode.ThemeIcon(entry.pinned ? 'pinned' : 'file'), detail: fs.existsSync(entry.path) ? undefined : l10n.t('Not found')
        }
      ]);
    };
    fill();
    quickPick.onDidTriggerItemButton(async event => {
      const file = event.item.file;
      await explorer.setRecent(event.button === remove ? forgetRecent(explorer.recent, file) : pinRecent(explorer.recent, file, event.button === pin));
      fill();
    });
    const choice = await new Promise<Item | undefined>(resolve => {
      quickPick.onDidAccept(() => {
        resolve(quickPick.selectedItems[0]);
        quickPick.hide();
      });
      quickPick.onDidHide(() => resolve(undefined));
      quickPick.show();
    });
    quickPick.dispose();
    if (!choice) return;
    if (!fs.existsSync(choice.file)) {
      if (await confirm(l10n.t('{0} no longer exists. Remove it from the list?', choice.file), '', l10n.t('Remove')))
        await explorer.setRecent(forgetRecent(explorer.recent, choice.file));
      return;
    }
    explorer.setSolution(vscode.Uri.file(choice.file));
  }, false);

  // ===== Configuration and startup =====
  r('selectConfiguration', async node => {
    const solution = await currentSolution(explorer, node);
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const active = settings.active ?? info.active;
    const choices = info.buildTypes.flatMap(configurationName => info.platforms.map(platform => {
      const value = { configurationName, platform };
      const label = configurationLabel(value);
      return { label, value, description: label === configurationLabel(active) ? l10n.t('Current') : '' };
    }));
    if (!choices.length) throw new Error(l10n.t('No configurations are declared in this solution.'));
    const choice = await vscode.window.showQuickPick(choices, { title: l10n.t('Active Solution Configuration — {0}', path.basename(solution)) });
    if (choice) await explorer.configure(solution, { ...settings, active: choice.value });
  });

  r('selectFramework', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    const settings = explorer.settings(target.solution);
    if (!await explorer.approve(project)) return;
    const { targetFrameworks } = await projectChoices(target.solution, project, settings);
    // Stored per project in the solution's workspace state (not in the project file); an empty value means the first framework.
    const choice = await vscode.window.showQuickPick([{ label: l10n.t('Automatic (first framework)'), value: '' },
      ...targetFrameworks.map(value => ({ label: value, value }))], { title: l10n.t('{0} — Target framework for the tree and project commands', target.name) });
    if (!choice) return;
    const frameworks = { ...settings.frameworks };
    if (choice.value) frameworks[project] = choice.value;
    else delete frameworks[project];
    await explorer.configure(target.solution, { ...settings, frameworks });
  });

  r('setStartup', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    const settings = explorer.settings(target.solution);
    const startup = settings.startup ?? [];
    // Set as Startup Project toggles: applied to the sole startup project, it clears the startup selection.
    if (startup.length === 1 && same(startup[0].project, project)) {
      await explorer.configure(target.solution, { ...settings, startup: [] });
      return;
    }
    if (!await explorer.approve(project)) return;
    const result = await evaluateProject(target.solution, project, settings);
    if (!result.executable) throw new Error(l10n.t('The startup project must produce an executable.'));
    await explorer.configure(target.solution, { ...settings, startup: [{ project, action: 'start' }] });
  });

  r('setStartupProjects', async node => {
    const solution = await currentSolution(explorer, node);
    if (useWindows()) {
      await openSolutionPropertyPages(explorer, solution, 'startup');
      return;
    }
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const current = settings.startup ?? [];
    const picked = await vscode.window.showQuickPick(info.projects.filter(p => p.exists && p.supported).map(p => ({
      label: p.name, description: p.path, project: p.path, picked: current.some(s => same(s.project, p.path))
    })), { title: l10n.t('Multiple Startup Projects'), canPickMany: true, placeHolder: l10n.t('Projects started by F5 / Ctrl+F5') });
    if (!picked) return;
    const startup = [];
    for (const choice of picked) {
      if (!await explorer.approve(choice.project)) return;
      const result = await evaluateProject(solution, choice.project, settings);
      if (!result.executable) throw new Error(l10n.t('{0} does not produce an executable.', choice.label));
      const previous = current.find(s => same(s.project, choice.project))?.action ?? 'start';
      // A single startup project keeps its previous action; with several, ask for each one as Visual Studio does.
      const action = picked.length === 1 ? previous : (await vscode.window.showQuickPick([
        { label: l10n.t('Start'), value: 'start' as const, description: previous === 'start' ? l10n.t('Current') : '' },
        { label: l10n.t('Start Without Debugging'), value: 'run' as const, description: previous === 'run' ? l10n.t('Current') : '' }
      ], { title: l10n.t('Action for {0}', choice.label) }))?.value;
      if (!action) return;
      startup.push({ project: choice.project, action });
    }
    await explorer.configure(solution, { ...settings, startup });
  });

  // Multi-project launch profiles, shared with Visual Studio (<solution>.slnLaunch, or .slnLaunch.user for this user only):
  // a profile becomes the startup projects (with the launch profile of each project); the current startup projects are
  // saved as a profile; a profile can be deleted.
  r('startupProfiles', async node => {
    const solution = await currentSolution(explorer, node);
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const profiles = readStartupProfiles(solution);
    const files = startupProfileFiles(solution);
    const resolve = (file: string) => info.projects.find(p => same(p.path, file))?.path ?? file;
    const describe = (entries: StartupEntry[]) => entries.map(entry => `${path.basename(entry.project, path.extname(entry.project))} (${
      entry.action === 'start' ? l10n.t('Start') : l10n.t('Start Without Debugging')})`).join(', ');
    const current = settings.startup ?? [];
    const isCurrent = (profile: StartupProfile) => profile.entries.length === current.length &&
      profile.entries.every((entry, index) => same(entry.project, current[index].project) && entry.action === current[index].action);
    const kind = (profile: StartupProfile) => profile.shared ? l10n.t('Shared') : l10n.t('Only for Me');
    type Choice = vscode.QuickPickItem & { profile?: StartupProfile; action?: 'save' | 'delete' };
    const picked = await vscode.window.showQuickPick<Choice>([
      ...profiles.map(profile => ({ label: profile.name, description: [kind(profile), isCurrent(profile) ? l10n.t('Current') : ''].filter(Boolean).join(' · '),
        detail: describe(profile.entries), profile })),
      { label: `$(save) ${l10n.t('Save Startup Projects as Profile...')}`, detail: describe(current), action: 'save' },
      ...profiles.length ? [{ label: `$(trash) ${l10n.t('Delete Profile...')}`, action: 'delete' as const }] : []
    ], { title: l10n.t('Multi-Project Launch Profiles — {0}', path.basename(solution)) });
    if (!picked) return;
    if (picked.profile) {
      const missing = picked.profile.entries.find(entry => !info.projects.some(p => same(p.path, entry.project)));
      if (missing) throw new Error(l10n.t('Startup project is not in the solution: {0}', missing.project));
      const targets = Object.fromEntries(Object.entries(picked.profile.targets).map(([project, target]) => [resolve(project), target]));
      await explorer.configure(solution, {
        ...settings, startup: picked.profile.entries.map(entry => ({ ...entry, project: resolve(entry.project) })), profiles: { ...settings.profiles, ...targets }
      });
      return;
    }
    if (picked.action === 'delete') {
      const choice = await vscode.window.showQuickPick(profiles.map(profile => ({ label: profile.name, description: kind(profile), profile })),
        { title: l10n.t('Delete Profile') });
      if (!choice || !await confirm(l10n.t('Delete the launch profile "{0}"?', choice.label),
        path.basename(choice.profile.shared ? files.shared : files.user), l10n.t('Delete'))) return;
      deleteStartupProfile(solution, choice.profile.name, choice.profile.shared);
      return;
    }
    if (!current.length) throw new Error(l10n.t('Configure the startup projects first.'));
    const name = (await vscode.window.showInputBox({
      title: l10n.t('Save Startup Projects as Profile'), prompt: l10n.t('Profile name'), value: profiles.find(isCurrent)?.name ?? l10n.t('Profile 1'),
      validateInput: value => value.trim() ? undefined : l10n.t('Enter a name.')
    }))?.trim();
    if (!name) return;
    const share = await vscode.window.showQuickPick([
      { label: l10n.t('Share Profile'), description: path.basename(files.shared), detail: l10n.t('Saved next to the solution, for source control.'), shared: true },
      { label: l10n.t('Only for Me'), description: path.basename(files.user), detail: l10n.t('Saved for this user only.'), shared: false }
    ], { title: l10n.t('Save Startup Projects as Profile') });
    if (!share) return;
    const targets = Object.fromEntries(current.flatMap(entry => settings.profiles?.[entry.project] ? [[entry.project, settings.profiles[entry.project]]] : []));
    const file = saveStartupProfile(solution, { name, shared: share.shared, entries: current, targets });
    vscode.window.setStatusBarMessage(l10n.t('Launch profile "{0}" saved in {1}.', name, path.basename(file)), 5000);
  }, false);

  r('mapProject', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    if (!await explorer.approve(project)) return;
    const settings = explorer.settings(target.solution);
    const info = await explorer.info(target.solution);
    const { choices } = await projectChoices(target.solution, project, settings);
    const selected = await vscode.window.showQuickPick(choices.map(mapping => ({ label: configurationLabel(mapping), mapping })), {
      title: l10n.t('{0} — Project configuration to use for {1}', target.name, configurationLabel(info.active))
    });
    if (!selected) return;
    if (!await confirm(l10n.t('Map {0} to {1} for {2}?', configurationLabel(info.active), selected.label, target.name),
      l10n.t('This mapping is saved in the solution file and shared with Visual Studio.'), l10n.t('Save'))) return;
    await applyEdit(explorer, target.solution, { action: 'mapProject', project, mapping: selected.mapping });
  });

  // ===== Projects =====
  r('addProject', async node => {
    const target = need(node, 'solution', 'solutionFolder');
    const files = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(path.dirname(target.solution)), canSelectMany: true,
      filters: { [l10n.t('Visual Studio Projects')]: projectExtensions }, openLabel: l10n.t('Add')
    });
    if (files?.length) await addExisting(explorer, target, files.map(f => f.fsPath));
  });

  r('importProjects', async node => {
    const target = need(node, 'solution', 'solutionFolder');
    const folders = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(path.dirname(target.solution)), canSelectFolders: true, canSelectFiles: false, openLabel: l10n.t('Scan Folder')
    });
    if (!folders?.[0]) return;
    const info = await explorer.info(target.solution);
    const candidates = findProjects(folders[0].fsPath).filter(file => !info.projects.some(p => same(p.path, file)));
    if (!candidates.length) throw new Error(l10n.t('No new projects found in this folder.'));
    const picked = await vscode.window.showQuickPick(candidates.map(file => ({
      label: path.basename(file), description: path.relative(path.dirname(target.solution), file), file, picked: true
    })), { title: l10n.t('Import Existing Projects'), canPickMany: true });
    if (!picked?.length) return;
    await applyEdit(explorer, target.solution, { action: 'addProjects', files: picked.map(p => p.file), folder: target.folder },
      picked.map(p => p.file));
  });

  // New Project: C++ projects are generated by the core (no dotnet new templates exist for vcxproj); .NET ones use dotnet new.
  // A CMake project is not part of the solution (like in Visual Studio): New CMake Project creates it in Folder Projects.
  // A TypeScript project (.esproj, Visual Studio JavaScript SDK) is written from its built-in template.
  r('newProject', async node => {
    const target = node && (node.kind === 'solution' || node.kind === 'solutionFolder') ? node : undefined;
    const solution = await currentSolution(explorer, target);
    const solutionDirectory = path.dirname(solution);
    const cppKinds = [
      { label: l10n.t('C++ Console App'), kind: 'console' }, { label: l10n.t('C++ Windows Desktop Application'), kind: 'windows' },
      { label: l10n.t('C++ Dynamic-Link Library (DLL)'), kind: 'dll' }, { label: l10n.t('C++ Static Library'), kind: 'static' },
      { label: l10n.t('C++ Native Unit Test Project'), kind: 'test' }, { label: l10n.t('C++ Empty Project'), kind: 'empty' }
    ];
    const templates = await pickTemplate('project', solutionDirectory);
    type Choice = vscode.QuickPickItem & { template?: Template; cpp?: string; shared?: boolean; cmake?: boolean; typescript?: boolean };
    const choice = await vscode.window.showQuickPick<Choice>([
      { label: l10n.t('C++ (MSBuild / Visual Studio)'), kind: vscode.QuickPickItemKind.Separator },
      ...cppKinds.map(k => ({ label: `$(file-code) ${k.label}`, description: 'vcxproj', cpp: k.kind })),
      { label: l10n.t('CMake (Open Folder)'), kind: vscode.QuickPickItemKind.Separator },
      { label: `$(file-code) ${l10n.t('CMake Project')}`, description: 'CMakeLists.txt · CMakePresets.json',
        detail: l10n.t('C++ program, library and CTest test with the presets of Visual Studio, in Folder Projects'), cmake: true },
      { label: l10n.t('JavaScript / TypeScript'), kind: vscode.QuickPickItemKind.Separator },
      { label: `$(file-code) ${l10n.t('TypeScript Project')}`, description: 'esproj · TypeScript',
        detail: l10n.t('Node.js program and its test, built with npm by the Visual Studio JavaScript SDK'), typescript: true },
      { label: l10n.t('.NET (dotnet new)'), kind: vscode.QuickPickItemKind.Separator },
      { label: `$(file-code) ${l10n.t('Shared Project')}`, description: 'shproj · C#', detail: l10n.t('Code shared by the projects that reference it'), shared: true },
      ...templates.map(t => ({ label: t.name, description: `${t.shortName} · ${t.languages.join(', ')}`, detail: t.tags, template: t }))
    ], { title: l10n.t('New Project'), matchOnDescription: true, matchOnDetail: true });
    if (!choice || !choice.template && !choice.cpp && !choice.shared && !choice.cmake && !choice.typescript) return;
    if (choice.cmake) {
      await vscode.commands.executeCommand('ms.newCMakeProject', solutionDirectory);
      return;
    }
    let language: string | undefined;
    if (choice.template && choice.template.languages.length > 1) {
      const picked = await vscode.window.showQuickPick(choice.template.languages.map(l => ({
        label: l, description: l === choice.template!.defaultLanguage ? l10n.t('Default') : ''
      })), { title: l10n.t('Language') });
      if (!picked) return;
      language = picked.label;
    }
    const name = await askName(l10n.t('Project Name'), choice.cpp ? 'Project1' : 'Project1');
    if (!name) return;
    const location = await vscode.window.showInputBox({ title: l10n.t('Project Location'), value: path.join(solutionDirectory, name),
      validateInput: value => fs.existsSync(value) && fs.readdirSync(value).length ? l10n.t('This folder already exists and is not empty.') : undefined });
    if (!location) return;
    let file: string;
    if (choice.shared) {
      // The core writes the .shproj and .projitems of Visual Studio's Shared Project template and adds the project.
      const created = await createSharedProject(explorer, solution, path.join(location, `${name}.shproj`), target?.folder);
      if (created) await vscode.window.showTextDocument(vscode.Uri.file(created.items), { preview: true });
      return;
    }
    if (choice.cpp) {
      const info = await explorer.info(solution);
      // Map solution platforms to C++ platform names: x86 is Win32 in vcxproj, and Any CPU has no C++ equivalent (use x64).
      const platforms = Array.from(new Set(info.platforms.map(p => /^(x86|win32)$/i.test(p) ? 'Win32' : /any ?cpu/i.test(p) ? 'x64' : p)));
      const created = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Creating {0}...', name) },
        () => createCppProject(solution, path.join(location, `${name}.vcxproj`), choice.cpp!, platforms.length ? platforms : undefined));
      file = created.path;
    } else if (choice.typescript) {
      for (const [relative, content] of Object.entries(typescriptProject(name))) {
        const target = path.join(location, ...relative.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
      }
      file = path.join(location, `${name}.esproj`);
    } else {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `dotnet new ${choice.template!.shortName}...` },
        () => createFromTemplate(choice.template!.shortName, name, location, { language }));
      const projects = findProjects(location, 5);
      if (!projects.length) throw new Error(l10n.t('The template did not create a project file.'));
      file = projects[0];
    }
    await applyEdit(explorer, solution, { action: 'addProjects', files: [file], folder: target?.folder }, [file]);
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
  });

  r('moveProject', async (node, nodes) => {
    const target = need(node, 'project', 'unloaded');
    // Several projects, solution folders or solution items selected: they move together.
    if (nodes.filter(n => solutionLevel(n.kind)).length > 1) {
      await pickAndMove(explorer, nodes);
      return;
    }
    const info = await explorer.info(target.solution);
    const choice = await vscode.window.showQuickPick([{ label: l10n.t('Solution root'), folder: undefined as string | undefined },
      ...info.folders.map(f => ({ label: f.path, folder: f.path as string | undefined }))], { title: l10n.t('Destination Folder') });
    if (!choice) return;
    await applyEdit(explorer, target.solution, { action: 'moveProject', project: target.project!.path, folder: choice.folder });
  });

  r('removeProject', async (node, nodes) => {
    const targets = nodes.filter(n => n.kind === 'project' || n.kind === 'unloaded');
    if (!targets.length) need(node, 'project', 'unloaded');
    if (!await confirm(targets.length > 1 ? l10n.t('Remove {0} projects from the solution?', targets.length) : l10n.t('Remove "{0}" from the solution?', targets[0].name),
      l10n.t('Files are kept on disk. References from other projects are not changed.'), l10n.t('Remove'))) return;
    for (const target of targets) {
      await applyEdit(explorer, target.solution, { action: 'removeProject', project: target.project!.path });
      await explorer.projectChanged(target.solution, target.project!.path);
    }
  });

  r('renameProject', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    const value = path.basename(project);
    const name = await askName(l10n.t('Rename Project'), value,
      l10n.t('Keep the extension. Only literal references in this solution are updated.'), [0, path.parse(value).name.length]);
    if (!name || name === value) return;
    await applyEdit(explorer, target.solution, { action: 'renameProject', project, name }, [], { allProjects: true });
    await explorer.projectChanged(target.solution, project, path.join(path.dirname(project), name));
  });

  // Unload/Reload Project only change workspace state: `unloaded` lists unloaded projects,
  // `loaded` lists projects loaded on top of a solution filter (.slnf).
  const setLoaded = async (nodes: SolutionNode[], load: boolean) => {
    const targets = nodes.filter(n => n.project && (n.kind === 'project' || n.kind === 'unloaded'));
    if (!targets.length) throw new Error(l10n.t('Select a project.'));
    const solution = targets[0].solution;
    const settings = explorer.settings(solution);
    let unloaded = [...settings.unloaded ?? []];
    let loaded = [...settings.loaded ?? []];
    for (const target of targets) {
      const project = target.project!;
      unloaded = unloaded.filter(p => !same(p, project.path));
      loaded = loaded.filter(p => !same(p, project.path));
      if (!load) unloaded.push(project.path);
      else if (!project.filtered) loaded.push(project.path);
    }
    await explorer.configure(solution, { ...settings, unloaded, loaded });
  };
  r('unloadProject', (_, nodes) => setLoaded(nodes, false));
  r('reloadProject', (_, nodes) => setLoaded(nodes, true));

  // ===== Solution folders and items =====
  r('newSolutionFolder', async node => {
    const target = need(node, 'solution', 'solutionFolder');
    const name = await askName(l10n.t('New Solution Folder'), 'New Folder');
    if (name) await applyEdit(explorer, target.solution, { action: 'addFolder', folder: target.folder, name });
  });

  r('renameSolutionFolder', async node => {
    const target = need(node, 'solutionFolder');
    const name = await askName(l10n.t('Rename Solution Folder'), target.name);
    if (name && name !== target.name) await applyEdit(explorer, target.solution, { action: 'renameFolder', folder: target.folder, name });
  });

  r('removeSolutionFolder', async node => {
    const target = need(node, 'solutionFolder');
    if (!await confirm(l10n.t('Remove folder "{0}"?', target.name),
      l10n.t('The projects and subfolders it contains will be removed from the solution. No files will be deleted from disk.'), l10n.t('Remove'))) return;
    await applyEdit(explorer, target.solution, { action: 'removeFolder', folder: target.folder });
  });

  r('addSolutionItem', async node => {
    const target = need(node, 'solution', 'solutionFolder');
    const files = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(path.dirname(target.solution)), canSelectMany: true, openLabel: l10n.t('Add to Solution')
    });
    if (files?.length) await applyEdit(explorer, target.solution, { action: 'addSolutionItems', folder: target.folder, files: files.map(f => f.fsPath) });
  });

  r('removeSolutionItem', async (node, nodes) => {
    const targets = nodes.filter(n => n.kind === 'solutionFile');
    if (!targets.length) need(node, 'solutionFile');
    if (!await confirm(l10n.t('Remove {0} item(s) from the solution?', targets.length), l10n.t('The files will remain on disk.'), l10n.t('Remove'))) return;
    for (const target of targets)
      await applyEdit(explorer, target.solution, { action: 'removeSolutionItem', folder: target.folder, file: target.file });
  });

  // ===== Files and folders =====
  // Add New Item: built-in templates first (the only option for C++), with dotnet new item templates on demand.
  r('newItem', async node => {
    const target = need(node, 'project', 'folder');
    const owner = target;
    const project = owner.project!.path;
    if (!await explorer.approve(project)) return;
    const evaluation = await explorer.evaluation(owner.solution, project);
    if (evaluation.engine === 'folder') throw new Error(l10n.t('This project type is read-only.'));
    const language = evaluation.language;
    const directory = owner.directory!;
    type Choice = vscode.QuickPickItem & { builtin?: ReturnType<typeof builtinItems>[number]; template?: Template; more?: boolean };
    const items: Choice[] = builtinItems(language).map(t => ({ label: t.label, description: t.description, builtin: t }));
    if (language !== 'cpp') items.push({ label: `$(list-unordered) ${l10n.t('dotnet new Templates...')}`, more: true, alwaysShow: true });
    let choice = await vscode.window.showQuickPick(items, { title: l10n.t('Add New Item'), matchOnDescription: true });
    if (choice?.more) {
      // dotnet new only offers class, interface, enum... for restored projects (project-capability constraints),
      // so restore first when project.assets.json is missing.
      const assets = evaluation.properties.ProjectAssetsFile;
      if (assets && !fs.existsSync(assets))
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Restoring {0}...', path.basename(project)) },
          () => runCli('dotnet', ['restore', project], path.dirname(project), 600000));
      const templates = await pickTemplate('item', fs.existsSync(directory) ? directory : path.dirname(project), language);
      choice = await vscode.window.showQuickPick<Choice>(templates.map(t => ({ label: t.name, description: t.shortName, detail: t.tags, template: t })),
        { title: l10n.t('dotnet new Item Templates'), matchOnDescription: true });
    }
    if (!choice || !choice.builtin && !choice.template) return;
    // Default name like VS: first word of the template label + "1" (e.g. Class1.cs).
    const defaults = choice.builtin?.extension ? defaultItemName(choice.builtin) : 'Item1';
    const name = await askName(l10n.t('Item Name'), defaults, undefined, [0, path.parse(defaults).name.length]);
    if (!name) return;
    const filter = language === 'cpp' && owner.kind === 'folder' ? owner.logical : undefined;
    if (choice.builtin) {
      const template = choice.builtin;
      const file = path.join(directory, path.extname(name) ? name : name + template.extension);
      if (fs.existsSync(file)) throw new Error(l10n.t('This file already exists: {0}', file));
      const stem = identifier(path.parse(file).name);
      const namespace = namespaceFor(evaluation.properties.RootNamespace ?? path.parse(project).name, path.dirname(project), directory);
      await applyEdit(explorer, owner.solution, {
        action: 'createFile', project, file, value: template.content(namespace, stem), item: template.type, folder: filter
      });
      if (template.companion) {
        const companion = file.slice(0, -path.extname(file).length) + template.companion.extension;
        if (!fs.existsSync(companion))
          await applyEdit(explorer, owner.solution, {
            action: 'createFile', project, file: companion, value: template.companion.content(namespace, stem), folder: filter
          });
      }
      await vscode.window.showTextDocument(vscode.Uri.file(file));
      return;
    }
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true });
    const before = snapshot(directory);
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `dotnet new ${choice.template!.shortName}...` },
      () => createFromTemplate(choice!.template!.shortName, path.parse(name).name, directory, { language, project }));
    const created = Array.from(snapshot(directory)).filter(file => !before.has(file));
    if (!created.length) throw new Error(l10n.t('The template did not create any files.'));
    // Templates may add files that SDK-style globs already include; only explicitly include the others.
    const fresh = await evaluateProject(owner.solution, project, explorer.settings(owner.solution));
    const pending = created.filter(file => !fresh.files.some(f => same(f.path, file)));
    if (pending.length) await applyEdit(explorer, owner.solution, { action: 'includeFiles', project, files: pending, folder: filter }, pending);
    else explorer.refresh();
    await vscode.window.showTextDocument(vscode.Uri.file(created[0]));
  });

  r('addFile', async node => {
    const target = need(node, 'project', 'folder');
    const project = target.project!.path;
    const directory = target.directory ?? path.dirname(project);
    const files = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(fs.existsSync(directory) ? directory : path.dirname(project)), canSelectMany: true, openLabel: l10n.t('Add')
    });
    if (files?.length) await addExisting(explorer, target, files.map(f => f.fsPath));
  });

  r('addLink', async node => {
    const target = need(node, 'project', 'folder');
    const project = target.project!.path;
    const files = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(path.dirname(target.solution)), canSelectMany: true, openLabel: l10n.t('Add as Link')
    });
    if (!files?.length) return;
    const paths = files.map(f => f.fsPath);
    // C++ items reference files by path anyway (placed in the selected filter); .NET items need Link metadata to show under the folder.
    const edit: Edit = target.language === 'cpp'
      ? { action: 'includeFiles', project, files: paths, folder: target.kind === 'folder' ? target.logical : undefined }
      : { action: 'includeFiles', project, files: paths, link: target.kind === 'folder' ? target.logical! : '' };
    await applyEdit(explorer, target.solution, edit, paths);
  });

  r('includeInProject', async (node, nodes) => {
    const targets = nodes.filter(n => n.kind === 'extraFile');
    if (!targets.length) need(node, 'extraFile');
    const { project, files } = projectFiles(targets);
    await applyEdit(explorer, targets[0].solution, { action: 'includeFiles', project, files }, files);
  });

  r('removeFile', async (node, nodes) => {
    const targets = nodes.filter(n => n.kind === 'file' || n.kind === 'folder');
    if (!targets.length) need(node, 'file', 'folder');
    const { project, files } = projectFiles(targets);
    if (!files.length) throw new Error(l10n.t('No files to exclude.'));
    if (!await confirm(l10n.t('Exclude {0} file(s) from the project?', files.length),
      l10n.t('Files are kept on disk. Exclusions apply to all configurations.'), l10n.t('Exclude'))) return;
    await applyEdit(explorer, targets[0].solution, { action: 'removeFile', project, files }, files);
  });

  r('renameFile', async node => {
    const target = need(node, 'file');
    const file = target.file!;
    const value = path.basename(file);
    const name = await askName(l10n.t('Rename File'), value,
      l10n.t('Keep the extension. Only literal references in this solution are updated.'), [0, path.parse(value).name.length]);
    if (!name || name === value) return;
    // A C# file named after its type: Visual Studio's offer to rename the type and its references first.
    const before = async () => {
      const renameType = await askTypeRename(file, name);
      if (renameType === null) return false;
      await renameType?.();
    };
    await applyEdit(explorer, target.solution, { action: 'renameFile', project: target.project!.path, file, name }, [file], { allProjects: true, before });
  });

  r('newFolder', async node => {
    const target = need(node, 'project', 'folder');
    const project = target.project!.path;
    const cpp = target.language === 'cpp';
    // C++ folders are filters (virtual, stored in .vcxproj.filters); .NET folders are real directories.
    const name = await askName(cpp ? l10n.t('New Filter') : l10n.t('New Folder'), cpp ? 'New Filter' : 'NewFolder');
    if (!name) return;
    if (cpp)
      await applyEdit(explorer, target.solution, { action: 'createFilter', project, name, folder: target.kind === 'folder' ? target.logical : undefined });
    else {
      const parent = target.directory!;
      if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
      await applyEdit(explorer, target.solution, { action: 'createFolder', project, destination: path.join(parent, name) });
    }
  });

  r('renameFolder', async node => {
    const target = need(node, 'folder');
    const project = target.project!.path;
    const name = await askName(target.language === 'cpp' ? l10n.t('Rename Filter') : l10n.t('Rename Folder'), target.name);
    if (!name || name === target.name) return;
    if (target.language === 'cpp')
      await applyEdit(explorer, target.solution, { action: 'renameFilter', project, folder: target.logical, name });
    else
      await applyEdit(explorer, target.solution, { action: 'renameDirectory', project, file: target.file, name }, [], { allProjects: true });
  });

  r('removeFilter', async node => {
    const target = need(node, 'folder');
    if (!await confirm(l10n.t('Remove filter "{0}"?', target.name), l10n.t('Its files stay in the project and on disk, at the project root.'), l10n.t('Remove')))
      return;
    await applyEdit(explorer, target.solution, { action: 'removeFilter', project: target.project!.path, folder: target.logical });
  });

  r('deleteItem', async (node, nodes) => {
    const targets = nodes.filter(n => ['file', 'folder', 'extraFile'].includes(n.kind) && n.file);
    if (!targets.length) need(node, 'file', 'folder', 'extraFile');
    const project = targets[0].project!.path;
    if (targets.some(n => !same(n.project?.path, project))) throw new Error(l10n.t('Select items from the same project.'));
    if (targets.some(n => n.item?.link)) throw new Error(l10n.t('A linked file is not located in the project folder: use Exclude From Project.'));
    const paths = targets.map(n => n.file!);
    for (const file of paths) if (!isUnder(file, path.dirname(project))) throw new Error(l10n.t('Only items inside the project folder can be deleted: {0}', file));
    if (!await confirm(paths.length > 1 ? l10n.t('Delete {0} items?', paths.length) : l10n.t('Delete "{0}"?', targets[0].name),
      l10n.t('The items will be moved to the Recycle Bin and removed from the project.'), l10n.t('Delete'))) return;
    // Remove the project entries first, then send the files to the trash; failures are reported together at the end.
    const included = targets.filter(n => n.kind !== 'extraFile').map(n => n.file!);
    if (included.length) await applyEdit(explorer, targets[0].solution, { action: 'forgetFiles', project, files: included }, paths);
    const failures: string[] = [];
    for (const file of paths) {
      try {
        if (fs.existsSync(file)) await vscode.workspace.fs.delete(vscode.Uri.file(file), { recursive: true, useTrash: true });
      } catch (error) {
        failures.push(`${file}: ${errorText(error)}`);
      }
    }
    explorer.refresh();
    if (failures.length) throw new Error(`${l10n.t('References removed, but these items could not be deleted:')}\n${failures.join('\n')}`);
  });

  // ===== References =====
  r('addReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    const project = target.project!.path;
    const info = await explorer.info(target.solution);
    const evaluation = await explorer.evaluation(target.solution, project);
    const choices = info.projects.filter(p => !same(p.path, project) && p.supported && p.exists &&
      !evaluation.references.some(ref => ref.kind === 'ProjectReference' && same(ref.path ?? '', p.path)))
      .map(p => ({ label: p.name, description: p.path }));
    if (!choices.length) throw new Error(l10n.t('No other projects are available in this solution.'));
    const picked = await vscode.window.showQuickPick(choices, { title: l10n.t('Add Project References'), canPickMany: true });
    for (const choice of picked ?? [])
      await applyEdit(explorer, target.solution, { action: 'addReference', project, file: choice.description }, [choice.description], { allProjects: true });
  });

  // Transitive and implicit references cannot be removed. Each kind lives in a different place: NuGet packages
  // (dotnet remove package), vcpkg ports (vcpkg.json), build dependencies (solution file), others (project file via the core).
  r('removeReference', async (node, nodes) => {
    const targets = nodes.filter(n => n.reference && !n.flags.includes('transitive') && !n.flags.includes('implicit'));
    if (!targets.length) throw new Error(l10n.t('Select an explicit reference.'));
    if (!await confirm(l10n.t('Remove {0} reference(s)?', targets.length), targets.map(t => t.name).join(', '), l10n.t('Remove'))) return;
    for (const target of targets) {
      const reference = target.reference!;
      const project = target.project!.path;
      const solution = target.solution;
      if (reference.kind === 'PackageReference') {
        if (!await explorer.approve(project)) return;
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Uninstalling {0}...', reference.name) },
          () => removePackage(project, reference.name));
      } else if (reference.kind === 'Vcpkg') {
        removePort(reference.path!, reference.name);
      } else if (reference.kind === 'Solution') {
        const info = await explorer.info(solution);
        const entry = info.projects.find(p => same(p.path, project))!;
        await applyEdit(explorer, solution, {
          action: 'setDependencies', project, projects: entry.dependencies.filter(d => !same(d, reference.path!))
        });
      } else if (reference.kind === 'SharedProject') {
        // Removes <Import Project="...projitems" Label="Shared" /> from the project.
        await setSharedReferences(explorer, solution, project, [], [reference.path!]);
      } else {
        await applyEdit(explorer, solution, {
          action: 'removeReference', project, kind: reference.kind,
          file: reference.kind === 'ProjectReference' || reference.kind === 'Analyzer' ? reference.path ?? undefined : undefined,
          name: reference.name
        });
      }
    }
    explorer.refresh();
  });

  // ===== Navigation =====
  r('openDefinition', async node => {
    const target = need(node);
    const file = target.kind === 'project' || target.kind === 'unloaded' ? target.project!.path : target.file;
    if (!file) throw new Error(l10n.t('No file is associated with this item.'));
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
  }, false);

  r('openToSide', async node => {
    const target = need(node);
    if (!target.file) throw new Error(l10n.t('No file is associated with this item.'));
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(target.file), { viewColumn: vscode.ViewColumn.Beside });
  }, false);

  r('scopeToThis', node => {
    explorer.scopeTo(need(node, 'solution', 'solutionFolder', 'project', 'folder', 'fsFolder'));
  }, false);
  r('clearScope', () => {
    explorer.scopeTo(undefined);
  }, false);
  r('scopeBack', () => explorer.scopeHistory(-1), false);
  r('scopeForward', () => explorer.scopeHistory(1), false);
  r('showAllFiles', () => {
    explorer.showAll = true;
    explorer.refresh();
  }, false);
  r('hideAllFiles', () => {
    explorer.showAll = false;
    explorer.refresh();
  }, false);
  // Switch Views, like Visual Studio 2026: the File System view and back to the solution view.
  r('fileSystemView', () => explorer.setFileSystemView(true), false);
  r('solutionView', () => explorer.setFileSystemView(false), false);

  // Directory a node lives in: the terminal's working directory and the fallback for Open Folder in File Explorer.
  const location = nodeDirectory;

  r('openInTerminal', node => {
    const target = need(node);
    vscode.window.createTerminal({ name: target.name, cwd: location(target) }).show();
  }, false);

  r('revealInOS', async node => {
    const target = need(node);
    const file = target.file && fs.existsSync(target.file) ? target.file : location(target);
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
  }, false);

  const paths = (node: SolutionNode | undefined, nodes: SolutionNode[]) => (nodes.length ? nodes : [need(node)])
    .map(n => n.kind === 'project' || n.kind === 'unloaded' ? n.project!.path : n.file ?? n.solution);
  r('copyPath', async (node, nodes) => {
    await vscode.env.clipboard.writeText(paths(node, nodes).join('\n'));
  }, false);
  r('copyRelativePath', async (node, nodes) => {
    await vscode.env.clipboard.writeText(paths(node, nodes).map(file => {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file));
      return folder ? path.relative(folder.uri.fsPath, file) : file;
    }).join('\n'));
  }, false);

  r('syncWithActiveDocument', async () => {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.scheme !== 'file') throw new Error(l10n.t('No active document.'));
    if (!await explorer.reveal(editor.document.uri.fsPath, true))
      throw new Error(l10n.t('This file does not belong to any loaded project.'));
  }, false);

  // Search Solution Explorer: the list fills progressively (solution items, then each project followed by its files once
  // evaluated; unloaded projects and projects outside the workspace are not scanned) and scanning stops once the picker closes.
  // "Search Within File Contents" (title button, remembered per workspace) lists the lines of those files containing the
  // typed text instead; accepting a line opens the file at that line.
  r('search', async () => {
    type Item = vscode.QuickPickItem & { file: string; line?: number; column?: number; length?: number };
    const quickPick = vscode.window.createQuickPick<Item>();
    quickPick.matchOnDescription = true;
    quickPick.busy = true;
    const items: Item[] = [];
    let gathering = true;
    let contents = context.workspaceState.get<boolean>('ms.searchContents', false);
    // Match Case, Match Whole Word and Use Regular Expressions (file contents), remembered per workspace.
    const options = { ...context.workspaceState.get<SearchOptions>('ms.searchOptions', {}) };
    const optionButtons: (vscode.QuickInputButton & { option: keyof SearchOptions; label: string })[] = [
      { option: 'matchCase', iconPath: new vscode.ThemeIcon('case-sensitive'), label: l10n.t('Match Case'), tooltip: '' },
      { option: 'wholeWord', iconPath: new vscode.ThemeIcon('whole-word'), label: l10n.t('Match Whole Word'), tooltip: '' },
      { option: 'regex', iconPath: new vscode.ThemeIcon('regex'), label: l10n.t('Use Regular Expressions'), tooltip: '' }
    ];
    let generation = 0;
    const closed = new Promise<void>(resolve => quickPick.onDidHide(() => resolve()));
    let hidden = false;
    quickPick.onDidHide(() => { hidden = true; });
    // Content mode: searches the files listed so far, again once the list is complete or the text changes.
    const searchContents = async () => {
      const current = ++generation;
      const text = quickPick.value;
      if (text.trim().length < 2) {
        quickPick.items = [];
        quickPick.busy = gathering;
        return;
      }
      quickPick.busy = true;
      const files = [...new Set(items.filter(item => !/\.(sln|slnx|slnf)$/i.test(item.file)).map(item => item.file))];
      let matches: Awaited<ReturnType<typeof findInFiles>>;
      try {
        matches = await findInFiles(files, text, { ...options, cancelled: () => hidden || current !== generation });
      } catch (error) {
        quickPick.items = [{ label: `$(error) ${l10n.t('Invalid regular expression: {0}', errorText(error))}`, alwaysShow: true, file: '' }];
        quickPick.busy = gathering;
        return;
      }
      if (hidden || current !== generation) return;
      const owners = new Map(items.map(item => [item.file, item.description]));
      quickPick.items = matches.map(match => ({
        label: match.text.trim().slice(0, 200) || path.basename(match.file),
        description: `${path.basename(match.file)}:${match.line}${owners.get(match.file) ? ` · ${owners.get(match.file)}` : ''}`,
        alwaysShow: true, file: match.file, line: match.line, column: match.column, length: match.length
      }));
      quickPick.busy = gathering;
    };
    const update = () => {
      const active = optionButtons.filter(button => options[button.option]).map(button => button.label);
      quickPick.title = contents ? active.length ? l10n.t('Search Solution Explorer: File Contents ({0})', active.join(', '))
        : l10n.t('Search Solution Explorer: File Contents') : l10n.t('Search Solution Explorer');
      quickPick.placeholder = contents ? l10n.t('Text to find in the files of the solution') : l10n.t('File, project, or solution item name');
      quickPick.buttons = [contents ? { iconPath: new vscode.ThemeIcon('list-flat'), tooltip: l10n.t('Search File Names') }
        : { iconPath: new vscode.ThemeIcon('file-text'), tooltip: l10n.t('Search Within File Contents') },
      ...contents ? optionButtons.map(button => ({ ...button, tooltip: `${button.label}: ${options[button.option] ? l10n.t('On') : l10n.t('Off')}` })) : []];
      if (contents) void searchContents();
      else {
        generation++;
        quickPick.items = items;
        quickPick.busy = gathering;
      }
    };
    quickPick.onDidTriggerButton(button => {
      const option = (button as Partial<typeof optionButtons[number]>).option;
      if (option) {
        options[option] = !options[option];
        void context.workspaceState.update('ms.searchOptions', options);
      } else {
        contents = !contents;
        void context.workspaceState.update('ms.searchContents', contents);
      }
      update();
    });
    let timer: NodeJS.Timeout | undefined;
    quickPick.onDidChangeValue(() => {
      if (!contents) return;
      clearTimeout(timer);
      timer = setTimeout(() => void searchContents(), 250);
    });
    quickPick.onDidAccept(async () => {
      const choice = quickPick.selectedItems[0];
      quickPick.hide();
      if (!choice?.file) return;
      if (choice.line !== undefined) {
        const start = new vscode.Position(choice.line - 1, choice.column ?? 0);
        await vscode.window.showTextDocument(vscode.Uri.file(choice.file), { selection: new vscode.Range(start, start.translate(0, choice.length ?? 0)) });
      } else if (fs.existsSync(choice.file) && fs.statSync(choice.file).isFile() && !/\.(sln|slnx|slnf)$/i.test(choice.file) && !projectPattern.test(choice.file))
        await vscode.window.showTextDocument(vscode.Uri.file(choice.file), { preview: true });
      await explorer.reveal(choice.file, true);
    });
    update();
    quickPick.show();
    for (const solution of await explorer.solutions()) {
      const info = await explorer.info(solution).catch(() => undefined);
      if (!info || hidden) continue;
      const settings = explorer.settings(solution);
      for (const folder of info.folders)
        for (const file of folder.files)
          items.push({ label: path.basename(file), description: `${path.basename(solution)} · ${folder.path}`, file });
      for (const project of info.projects) {
        items.push({ label: `$(project) ${project.name}`, description: path.basename(solution), file: project.path });
        if (hidden || !project.exists || settings.unloaded?.some(p => same(p, project.path)) ||
          !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.path))) continue;
        const evaluation = await explorer.evaluation(solution, project.path).catch(() => undefined);
        for (const item of evaluation?.files ?? []) {
          if (item.kind === 'Folder') continue;
          const folder = path.posix.dirname(item.logicalPath);
          items.push({ label: path.posix.basename(item.logicalPath), description: `${project.name}${folder === '.' ? '' : ` · ${folder}`}`, file: item.path });
        }
        if (!contents) quickPick.items = items;
      }
    }
    gathering = false;
    update();
    await closed;
    clearTimeout(timer);
    quickPick.dispose();
  }, false);

  // ===== Dispatchers for F2 and Delete =====
  r('rename', async node => {
    const target = need(node);
    const command = isWebSiteNode(target) && target.kind !== 'project' ? 'renameWebSiteItem' : ({
      project: 'renameProject', file: 'renameFile', folder: 'renameFolder', solutionFolder: 'renameSolutionFolder', solutionFile: 'renameSolutionItem',
      symbol: 'renameSymbol'
    } as Record<string, string>)[target.kind];
    if (!command) throw new Error(l10n.t('This item cannot be renamed.'));
    await vscode.commands.executeCommand(`ms.${command}`, target);
  }, false);

  r('delete', async (node, nodes) => {
    const target = need(node);
    const command = isWebSiteNode(target) && target.kind !== 'project' ? 'deleteWebSiteItem' : ({
      project: 'removeProject', unloaded: 'removeProject', file: 'deleteItem', folder: target.language === 'cpp' ? 'removeFilter' : 'deleteItem',
      extraFile: 'deleteItem', solutionFolder: 'removeSolutionFolder', solutionFile: 'removeSolutionItem', reference: 'removeReference', package: 'removeReference'
    } as Record<string, string>)[target.kind];
    if (!command) throw new Error(l10n.t('This item cannot be deleted.'));
    await vscode.commands.executeCommand(`ms.${command}`, target, nodes.filter(n => n.kind === target.kind));
  }, false);

  // Add New Item (Ctrl+Shift+A) and Add Existing Item (Shift+Alt+A), like Visual Studio: they add to the selected project
  // or folder (the folder or project of a selected file, member or reference), to the solution or a solution folder as
  // solution items, or, from the editor ("activeEditor" argument), to the folder of the active document.
  const itemTarget = async (node: SolutionNode | undefined): Promise<SolutionNode> => {
    let target = node;
    // The active document and the items of the File System view: their item in the solution view.
    if (!target || target.kind === 'fsFile' || target.kind === 'fsFolder') {
      const document = vscode.window.activeTextEditor?.document;
      const file = target ? target.file : document?.uri.scheme === 'file' ? document.uri.fsPath : undefined;
      target = file ? await explorer.locate(file, false) : undefined;
    }
    while (target && !['project', 'folder', 'solution', 'solutionFolder'].includes(target.kind)) target = target.parent;
    if (!target) throw new Error(l10n.t('Select a project, a folder or the solution in Solution Explorer.'));
    return target;
  };
  r('addNewItem', async node => {
    const target = await itemTarget(node);
    const command = target.kind === 'solution' || target.kind === 'solutionFolder' ? 'newSolutionItem'
      : isWebSiteNode(target) ? 'newWebSiteItem' : 'newItem';
    await vscode.commands.executeCommand(`ms.${command}`, target);
  }, false);
  r('addExistingItem', async node => {
    const target = await itemTarget(node);
    const command = target.kind === 'solution' || target.kind === 'solutionFolder' ? 'addSolutionItem'
      : isWebSiteNode(target) ? 'addWebSiteFile' : 'addFile';
    await vscode.commands.executeCommand(`ms.${command}`, target);
  }, false);

  // Alt+Enter, like Visual Studio: Property Pages for projects and solutions, the Properties window for other items
  // (with ms.dialogStyle = "quickPick": the quick pick property editors and the Configuration Manager).
  r('properties', async node => {
    const target = need(node);
    if (useWindows()) {
      await vscode.commands.executeCommand(['project', 'solution'].includes(target.kind) ? 'ms.propertyPages' : 'ms.showProperties', target);
      return;
    }
    const command = target.kind === 'file' ? 'fileProperties' : target.kind === 'project' ? 'projectProperties'
      : target.kind === 'solution' ? 'configurationManager' : undefined;
    if (!command) throw new Error(l10n.t('This item has no property pages.'));
    await vscode.commands.executeCommand(`ms.${command}`, target);
  }, false);

  // ===== Clipboard =====
  // Cut/Copy only remember the nodes; the ms.canPaste context key enables Paste. Cut is cleared once pasted.
  r('copy', async (node, nodes) => {
    const targets = (nodes.length ? nodes : [need(node)]).filter(n => ['file', 'folder', 'extraFile'].includes(n.kind));
    if (!targets.length) throw new Error(l10n.t('Only files and folders can be copied.'));
    clipboard = { mode: 'copy', nodes: targets };
    await setPaste();
  }, false);
  r('cut', async (node, nodes) => {
    const targets = (nodes.length ? nodes : [need(node)]).filter(n => ['file', 'folder', 'extraFile', 'project', 'unloaded', 'solutionFolder', 'solutionFile'].includes(n.kind));
    if (!targets.length) throw new Error(l10n.t('The selection cannot be moved.'));
    clipboard = { mode: 'cut', nodes: targets };
    await setPaste();
  }, false);
  r('paste', async node => {
    const target = need(node);
    if (!clipboard?.nodes.length) throw new Error(l10n.t('The Solution Explorer clipboard is empty.'));
    const { mode, nodes } = clipboard;
    await moveOrCopy(explorer, nodes, target, mode === 'cut' ? 'move' : 'copy');
    if (mode === 'cut') {
      clipboard = undefined;
      await setPaste();
    }
  });
}
