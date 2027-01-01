// IDE integration: Open in Visual Studio, the Developer Command Prompt and Developer PowerShell, Open With..., the Git
// submenu (Commit or Stash, Undo Changes, Stage, Unstage, Compare with
// Unmodified, View History, Annotate), the Pending Changes and Open Files filters of Solution Explorer, the Git status
// and problem badges of projects and solutions, Preview Selected Items, All-in-One Search, Attach to Process /
// Reattach to Process, Hot Reload (Start with Hot Reload, Apply Code Changes), the Diagnostic Tools window, dump files
// (Dump Summary, Create Dump File) and the C# refactorings of the C# extension (Sync Namespaces; the type rename offered
// by Rename File is in commands.ts).
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { registerAllInOneSearch } from './integration/allInOneSearch';
import { registerAttach } from './integration/attach';
import { registerDiagnosticTools } from './integration/diagnosticTools';
import { registerDumps } from './integration/dumps';
import { registerGit } from './integration/git';
import { registerGitDecorations } from './integration/gitDecorations';
import { registerHotReload } from './integration/hotReload';
import { registerOpenWith } from './integration/openWith';
import { registerPreviewSelectedItems } from './integration/previewSelected';
import { registerProblemDecorations } from './integration/problemDecorations';
import { registerRefactorings } from './integration/refactorings';
import { registerViewFilters } from './integration/viewFilters';
import { registerVisualStudio } from './integration/visualStudio';

export function registerIntegrationFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  registerVisualStudio(context, explorer);
  registerOpenWith(context, explorer);
  registerGit(context, explorer);
  registerViewFilters(context, explorer);
  registerProblemDecorations(context, explorer);
  registerGitDecorations(context, explorer);
  registerPreviewSelectedItems(context, explorer);
  registerAllInOneSearch(context, explorer);
  registerAttach(context);
  registerHotReload(context, explorer);
  registerDiagnosticTools(context, explorer);
  registerDumps(context, explorer);
  registerRefactorings(context, explorer);
}
