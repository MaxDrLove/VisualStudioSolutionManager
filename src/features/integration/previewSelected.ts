// Preview Selected Items, like Visual Studio's Solution Explorer button: while it is on (setting
// ms.previewSelectedItems, check mark in the "..." menu of the view), the file selected in Solution Explorer, with the
// mouse or the arrow keys, opens in the preview tab and Solution Explorer keeps the focus; types and members open at
// their position.
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../../views/SolutionExplorer';

const previewable = ['file', 'solutionFile', 'extraFile', 'fsFile', 'symbol'];

/** Arguments of vscode.open that preview a node, or undefined when the node does not stand for a file to open. */
export function previewArguments(node: SolutionNode): [vscode.Uri, vscode.TextDocumentShowOptions] | undefined {
  if (!previewable.includes(node.kind) || node.flags.includes('missing')) return undefined;
  const open = node.command;
  if (open?.command !== 'vscode.open' || !(open.arguments?.[0] instanceof vscode.Uri)) return undefined;
  const options = (open.arguments[1] ?? {}) as vscode.TextDocumentShowOptions;
  return [open.arguments[0], { ...options, preview: true, preserveFocus: true }];
}

export function registerPreviewSelectedItems(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const enabled = () => vscode.workspace.getConfiguration('ms').get<boolean>('previewSelectedItems', false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    vscode.commands.registerCommand('ms.previewSelectedItems', () =>
      vscode.workspace.getConfiguration('ms').update('previewSelectedItems', !enabled(), vscode.ConfigurationTarget.Global)),
    // Holding an arrow key moves the selection quickly: only the item the selection stops on is opened.
    explorer.onDidChangeSelection(selection => {
      clearTimeout(timer);
      if (!enabled() || selection.length !== 1) return;
      const target = previewArguments(selection[0]);
      if (target) timer = setTimeout(() => void vscode.commands.executeCommand('vscode.open', ...target).then(undefined, () => undefined), 100);
    }),
    { dispose: () => clearTimeout(timer) });
}
