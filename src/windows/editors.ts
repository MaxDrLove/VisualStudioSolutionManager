// Custom editors (designers) built on Window: the same page runtime (media/webview/window.js) renders a file instead
// of a dialog, like Visual Studio's ResX, Settings, Manifest, EditorConfig or ruleset designers.
// - Text formats use a CustomTextEditor: the TextDocument is the source of truth, so dirty state, save, undo/redo
//   and the text editor stay in sync. Actions edit the document (replaceDocument) and the window reloads after
//   every change of the document, whoever made it.
// - Binary or read-only formats (e.g. .binlog) use a CustomReadonlyEditor.
// Windows are registered in Window.all under `editor:<viewType>:<file path in lower case>` (tests use that key).
import * as vscode from 'vscode';
import { SolutionExplorer } from '../views/SolutionExplorer';
import { Window, WindowSpec } from './Window';

export const editorKey = (viewType: string, uri: vscode.Uri) => `editor:${viewType}:${uri.fsPath.toLowerCase()}`;

/**
 * Registers a designer for a text format. `viewType` must match a customEditors contribution (scripts/manifest/*.js).
 * `create` returns the window spec for one document; `load` typically parses document.getText().
 */
export function registerTextEditor<State>(context: vscode.ExtensionContext, explorer: SolutionExplorer, viewType: string,
  create: (document: vscode.TextDocument, panel: vscode.WebviewPanel) => WindowSpec<State>): void {
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(viewType, {
    resolveCustomTextEditor(document, panel) {
      const window = new Window<State>(editorKey(viewType, document.uri), panel.webview, create(document, panel), explorer, () => panel.dispose());
      window.panel = panel;
      const changes = vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document === document && event.contentChanges.length) window.schedule();
      });
      panel.onDidDispose(() => {
        changes.dispose();
        window.dispose();
      });
    }
  }, { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false }));
}

/** Registers a read-only designer (binary formats). `create` returns the window spec for one file. */
export function registerReadonlyEditor<State>(context: vscode.ExtensionContext, explorer: SolutionExplorer, viewType: string,
  create: (uri: vscode.Uri, panel: vscode.WebviewPanel) => WindowSpec<State>): void {
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(viewType, {
    openCustomDocument: uri => ({ uri, dispose: () => undefined }),
    resolveCustomEditor(document, panel) {
      const window = new Window<State>(editorKey(viewType, document.uri), panel.webview, create(document.uri, panel), explorer, () => panel.dispose());
      window.panel = panel;
      panel.onDidDispose(() => window.dispose());
    }
  } as vscode.CustomReadonlyEditorProvider, { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false }));
}

/**
 * Replaces the whole text of a document through a WorkspaceEdit (undoable, marks the document dirty, never touches
 * the file on disk directly). Unchanged text is skipped. Returns whether the edit was applied.
 */
export async function replaceDocument(document: vscode.TextDocument, text: string): Promise<boolean> {
  if (document.getText() === text) return true;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
  return vscode.workspace.applyEdit(edit);
}

/** Opens a file with a designer (`vscode.openWith`), e.g. from a Solution Explorer command. */
export async function openWithDesigner(file: string, viewType: string): Promise<void> {
  await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(file), viewType);
}
