// IDE integration: Open in Visual Studio, the Git submenu (Commit or Stash, Undo Changes, Stage, Unstage, Compare with
// Unmodified, View History, Annotate), the Pending Changes and Open Files filters of Solution Explorer, and Attach to
// Process / Reattach to Process.
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { registerAttach } from './integration/attach';
import { registerGit } from './integration/git';
import { registerViewFilters } from './integration/viewFilters';
import { registerVisualStudio } from './integration/visualStudio';

export function registerIntegrationFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  registerVisualStudio(context, explorer);
  registerGit(context, explorer);
  registerViewFilters(context, explorer);
  registerAttach(context);
}
