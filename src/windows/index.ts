// Registers the graphical windows: the docked Properties view (follows the Solution Explorer selection) and the
// commands that open property pages. The dialog commands themselves (Configuration Manager, NuGet...) choose
// between their window and quick pick versions with useWindows().
import * as vscode from 'vscode';
import { register } from '../ui';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { PropertiesView } from './PropertiesView';
import { openPropertyPages } from './PropertyPages';
import { openSolutionPropertyPages } from './SolutionPropertyPages';
import { initWindows } from './Window';
import { l10n } from '../core/l10n';

export function registerWindows(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): PropertiesView {
  initWindows(context);
  const properties = new PropertiesView(explorer);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider(PropertiesView.id, properties, { webviewOptions: { retainContextWhenHidden: true } }));
  explorer.onDidChangeSelection(selection => properties.select(selection[0]), undefined, context.subscriptions);

  const r = (name: string, handler: Parameters<typeof register>[3]) => register(context, explorer, name, handler, false);
  // F4: Properties window for the selected item.
  r('showProperties', node => properties.show(node ?? explorer.selection[0]));
  // Property Pages of a project, or of the solution (Startup Project, Project Dependencies, Configuration).
  r('propertyPages', async node => {
    const target = node ?? explorer.selection[0];
    if (target?.kind === 'project') await openPropertyPages(explorer, target.solution, target.project!.path, target.name);
    else if (target?.kind === 'solution' || !target) {
      const solution = target?.solution ?? explorer.current;
      if (!solution) throw new Error(l10n.t('No solution found. Open or create a solution.'));
      await openSolutionPropertyPages(explorer, solution, 'startup');
    } else throw new Error(l10n.t('This item has no property pages.'));
  });
  return properties;
}
