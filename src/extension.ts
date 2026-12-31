import * as vscode from 'vscode';
import { registerBuilds } from './builds';
import { DragAndDrop, registerCommands } from './commands';
import { shutdown } from './core/SolutionParser';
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

// Files whose changes alter the tree structure (solutions, projects, MSBuild imports, filters, vcpkg/launch settings).
const structural = /\.(slnx?|slnf|\w+proj|projitems|props|targets|filters)$|[\\/](vcpkg\.json|launchSettings\.json|Directory\.Packages\.props|global\.json)$/i;
// Build output and tool folders never trigger a refresh.
const ignored = /[\\/](node_modules|bin|obj|\.git|\.vs)([\\/]|$)/i;

export function activate(context: vscode.ExtensionContext): SolutionExplorer & {
  folderProjects: FolderProjects; intelliSense: CppConfigurations; testExplorer: TestExplorer;
} {
  const explorer = new SolutionExplorer(context.workspaceState);
  const view = vscode.window.createTreeView('drloveSolutionExplorer', {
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

  context.subscriptions.push(vscode.commands.registerCommand('drlove.refresh', () => explorer.refresh()));
  // Opens the "Get Started" walkthrough contributed in package.json (id: <publisher>.<name>#<walkthrough id>).
  context.subscriptions.push(vscode.commands.registerCommand('drlove.gettingStarted', () =>
    vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#gettingStarted`, false)));
  registerCommands(context, explorer);
  registerManagers(context, explorer);
  const builds = registerBuilds(context, explorer);
  registerWindows(context, explorer, view);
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

  // Track Active Item (drlove.trackActiveItem): reveal the active editor's file in the tree, debounced.
  let tracking: NodeJS.Timeout | undefined;
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
    if (!editor || editor.document.uri.scheme !== 'file' || !view.visible ||
      !vscode.workspace.getConfiguration('drlove').get<boolean>('trackActiveItem', false)) return;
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
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  watcher.onDidChange(uri => {
    if (structural.test(uri.fsPath)) schedule(uri);
  }, undefined, context.subscriptions);
  watcher.onDidCreate(schedule, undefined, context.subscriptions);
  watcher.onDidDelete(schedule, undefined, context.subscriptions);
  context.subscriptions.push(watcher, { dispose: () => { clearTimeout(timer); clearTimeout(tracking); } });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('drlove')) explorer.refresh();
  }));
  void explorer.updateContext();
  return Object.assign(explorer, { folderProjects, intelliSense, testExplorer });
}

export function deactivate(): void {
  shutdown();
}
