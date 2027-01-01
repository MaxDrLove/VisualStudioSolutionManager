import * as path from 'node:path';
import * as vscode from 'vscode';
import { registerBuilds } from './builds';
import { DragAndDrop, registerCommands } from './commands';
import { setEvaluationCache, shutdown } from './core/SolutionParser';
import { registerFeatures } from './features';
import { registerFolderProjects } from './folders';
import { CppConfigurations, registerIntelliSense } from './intellisense';
import { registerLegacy } from './legacy';
import { registerManagers } from './managers';
import { registerStatusBar } from './statusBar';
import { registerTesting, TestExplorer } from './testing';
import { SolutionExplorer } from './views/SolutionExplorer';
import { FolderProjects } from './views/FolderProjects';
import { registerWindows } from './windows';
import { setting, affects, formerSettings, moveFormerState, offerSettingsRename, registerFormerCommands, renameSettings } from './renamed';

// Files whose changes alter the tree structure (solutions, projects, MSBuild imports, filters, vcpkg/launch settings).
const structural = /\.(slnx?|slnf|\w+proj|projitems|props|targets|filters)$|[\\/](vcpkg\.json|launchSettings\.json|Directory\.Packages\.props|global\.json)$/i;
// Build output and tool folders never trigger a refresh.
const ignored = /[\\/](node_modules|bin|obj|\.git|\.vs)([\\/]|$)/i;

export function activate(context: vscode.ExtensionContext): SolutionExplorer & {
  folderProjects: FolderProjects; intelliSense: CppConfigurations; testExplorer: TestExplorer; renamed: Renamed;
} {
  // State saved by Dr.Love Solution Manager (drlove.* keys) is read under the ms.* keys.
  moveFormerState(context.workspaceState);
  // Large solutions: the .NET helper keeps the MSBuild evaluations between sessions (ms.evaluationCache).
  const evaluationCache = () => setting<boolean>('evaluationCache', true) ? path.join(context.globalStorageUri.fsPath, 'evaluations') : undefined;
  setEvaluationCache(evaluationCache());
  const explorer = new SolutionExplorer(context.workspaceState, context.globalState);
  const view = vscode.window.createTreeView('msSolutionExplorer', {
    treeDataProvider: explorer, canSelectMany: true, showCollapseAll: true, dragAndDropController: new DragAndDrop(explorer)
  });
  explorer.view = view;
  context.subscriptions.push(explorer, view, { dispose: shutdown });
  // Selecting a node makes its solution the current one (default target of solution-level commands and context keys).
  view.onDidChangeSelection(event => {
    const node = event.selection[0];
    if (node?.solution && explorer.current !== node.solution) {
      explorer.current = node.solution;
      void explorer.updateContext();
    }
  }, undefined, context.subscriptions);
  // Restore hierarchy state: the expanded and collapsed nodes are remembered for the next sessions.
  view.onDidExpandElement(event => explorer.expandedChanged(event.element, true), undefined, context.subscriptions);
  view.onDidCollapseElement(event => explorer.expandedChanged(event.element, false), undefined, context.subscriptions);

  context.subscriptions.push(vscode.commands.registerCommand('ms.refresh', () => explorer.refresh()));
  // Opens the "Get Started" walkthrough contributed in package.json (id: <publisher>.<name>#<walkthrough id>).
  context.subscriptions.push(vscode.commands.registerCommand('ms.gettingStarted', () =>
    vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#gettingStarted`, false)));
  registerCommands(context, explorer);
  registerManagers(context, explorer);
  const builds = registerBuilds(context, explorer);
  registerWindows(context, explorer);
  registerStatusBar(context, explorer);
  registerFeatures(context, explorer, view);
  // Legacy .NET projects: packages.config to PackageReference migration.
  registerLegacy(context, explorer);
  // CMake, Meson, Ninja and Make projects of the workspace folders (Folder Projects view).
  const folderProjects = registerFolderProjects(context, explorer, builds);
  // C/C++ IntelliSense of Visual C++ and CMake projects through the C/C++ extension.
  const intelliSense = registerIntelliSense(context, explorer, folderProjects);
  // .NET tests of the solutions in the Testing view (Visual Studio's Test Explorer).
  const testExplorer = registerTesting(context, explorer, builds, folderProjects);

  // Track Active Item (ms.trackActiveItem): reveal the active editor's file in the tree, debounced.
  let tracking: NodeJS.Timeout | undefined;
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
    if (!editor || editor.document.uri.scheme !== 'file' || !view.visible ||
      !setting<boolean>('trackActiveItem', false)) return;
    clearTimeout(tracking);
    tracking = setTimeout(() => void explorer.reveal(editor.document.uri.fsPath).catch(() => undefined), 250);
  }));

  // Debounced refresh: any file created or deleted (so Show All Files stays accurate), but only content changes to structural files.
  let timer: NodeJS.Timeout | undefined;
  const schedule = (uri: vscode.Uri) => {
    if (ignored.test(uri.fsPath)) return;
    clearTimeout(timer);
    timer = setTimeout(() => explorer.refresh(), 400);
  };
  // The File System view also lists the build output and .vs folders: their files created or deleted redraw the tree
  // (without evaluating the projects again).
  let redraw: NodeJS.Timeout | undefined;
  const createdOrDeleted = (uri: vscode.Uri) => {
    if (!ignored.test(uri.fsPath)) return schedule(uri);
    if (!explorer.fileSystemView || /[\\/]\.git([\\/]|$)/i.test(uri.fsPath)) return;
    clearTimeout(redraw);
    redraw = setTimeout(() => explorer.redraw(), 1000);
  };
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  watcher.onDidChange(uri => {
    if (structural.test(uri.fsPath)) schedule(uri);
  }, undefined, context.subscriptions);
  watcher.onDidCreate(createdOrDeleted, undefined, context.subscriptions);
  watcher.onDidDelete(createdOrDeleted, undefined, context.subscriptions);
  context.subscriptions.push(watcher, { dispose: () => { clearTimeout(timer); clearTimeout(redraw); clearTimeout(tracking); } });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    // The helpers read the cache folder when they start: they start again with the new setting.
    if (affects(event, 'evaluationCache')) {
      setEvaluationCache(evaluationCache());
      shutdown();
    }
    if (affects(event)) explorer.refresh();
  }));
  // Former drlove.* command ids and settings (0.10.0 and earlier).
  registerFormerCommands(context);
  offerSettingsRename(context);
  void explorer.updateContext();
  const renamed = { setting, moveFormerState, formerSettings: () => formerSettings(context), renameSettings: () => renameSettings(context) };
  return Object.assign(explorer, { folderProjects, intelliSense, testExplorer, renamed });
}

/** Former drlove.* names, for the tests. */
type Renamed = {
  setting: typeof setting; moveFormerState: typeof moveFormerState; formerSettings: () => string[]; renameSettings: () => Promise<number>;
};

export function deactivate(): void {
  shutdown();
}
