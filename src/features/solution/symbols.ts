// Types and members of code files in Solution Explorer (Visual Studio 2019 and later): the symbols listed under a file
// follow the edits of its document, and their context menu finds all references, shows the call hierarchy and the base
// and derived types through VS Code's References view and the language extension.
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { CodeSymbol, SolutionExplorer } from '../../views/SolutionExplorer';
import { registerFeature, Target } from '../registry';

function symbolOf(target: Target | undefined): CodeSymbol {
  const symbol = target?.node?.symbol;
  if (!symbol) throw new Error(l10n.t('Select a type or member under a code file in Solution Explorer.'));
  return symbol;
}

// The References view finds references and calls from the position of the active editor.
async function openAt(symbol: CodeSymbol): Promise<void> {
  const start = symbol.selectionRange.start;
  await vscode.window.showTextDocument(vscode.Uri.file(symbol.file), { selection: new vscode.Range(start, start) });
}

export function registerCodeSymbols(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
    if (event.document.uri.scheme !== 'file' || !event.contentChanges.length) return;
    pending.add(event.document.uri.fsPath);
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const file of pending) explorer.symbolsChanged(file);
      pending.clear();
    }, 800);
  }), { dispose: () => clearTimeout(timer) });

  registerFeature(context, explorer, 'findAllReferences', async target => {
    await openAt(symbolOf(target));
    await vscode.commands.executeCommand('references-view.findReferences');
  }, false);
  registerFeature(context, explorer, 'viewCallHierarchy', async target => {
    await openAt(symbolOf(target));
    await vscode.commands.executeCommand('references-view.showCallHierarchy');
  }, false);
  const types = (command: string) => async (target: Target | undefined) => {
    const symbol = symbolOf(target);
    await vscode.commands.executeCommand(command, new vscode.Location(vscode.Uri.file(symbol.file), symbol.selectionRange.start));
  };
  registerFeature(context, explorer, 'showBaseTypes', types('references-view.showSupertypes'), false);
  registerFeature(context, explorer, 'showDerivedTypes', types('references-view.showSubtypes'), false);
  // F2 on a type or member: the rename refactoring of the language extension, references included.
  registerFeature(context, explorer, 'renameSymbol', async target => {
    await openAt(symbolOf(target));
    await vscode.commands.executeCommand('editor.action.rename');
  }, false);
}
