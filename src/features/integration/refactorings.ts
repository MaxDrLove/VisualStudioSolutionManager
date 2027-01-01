// Code refactorings of Solution Explorer through the C# extension (its Roslyn language server), like Visual Studio:
// renaming a file named after the type it declares offers to rename the type and its references, and Sync Namespaces
// changes the namespaces of a project or folder to match the folder structure, references included.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { applyTextEdits, declaresPartialType, folderNamespace, isGeneratedCode, isIdentifier, namespaceDeclarations, typeDeclaration } from '../../core/CSharpSource';
import { l10n } from '../../core/l10n';
import { evaluateProperties } from '../../core/SolutionParser';
import { confirm, errorText, need, register } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { setting } from '../../renamed';

// Extensions providing the C# language service: Microsoft's C# extension, and its open-source build for VSCodium.
const csharpExtensions = ['ms-dotnettools.csharp', 'muhammad-sammy.csharp'];
const hasCSharpExtension = () => csharpExtensions.some(id => vscode.extensions.getExtension(id));
const key = (uri: vscode.Uri) => uri.toString();

/** Text of a file: its open document (unsaved changes included), else the file on disk (without opening a document). */
const currentText = (file: string) =>
  vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, file))?.getText() ?? fs.readFileSync(file, 'utf8');

/**
 * Applies the text changes of a workspace edit (file operations are left out: Solution Explorer renames and moves the
 * files itself) and saves the documents it changed, except those that already had unsaved changes, like VS Code's
 * refactorings (files.refactoring.autoSave). Returns the changed documents.
 */
async function applyAndSave(edit: vscode.WorkspaceEdit): Promise<vscode.Uri[]> {
  const changes = new vscode.WorkspaceEdit();
  for (const [uri, edits] of edit.entries()) changes.set(uri, edits);
  const dirty = new Set(vscode.workspace.textDocuments.filter(d => d.isDirty).map(d => key(d.uri)));
  if (!await vscode.workspace.applyEdit(changes)) throw new Error(l10n.t('The changes could not be applied.'));
  const changed = changes.entries().map(([uri]) => uri);
  for (const uri of changed) {
    const document = vscode.workspace.textDocuments.find(d => key(d.uri) === key(uri));
    if (document?.isDirty && !dirty.has(key(uri)) && !await document.save()) throw new Error(l10n.t('{0} could not be saved.', uri.fsPath));
  }
  return changed;
}

/** Renames the type declared in a file, and its references, with the rename provider of the language extension. */
async function renameType(file: string, oldName: string, newName: string): Promise<void> {
  try {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const offset = typeDeclaration(document.getText(), oldName);
    if (offset < 0) throw new Error(l10n.t('The declaration was not found.'));
    const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>('vscode.executeDocumentRenameProvider', document.uri, document.positionAt(offset), newName);
    if (!edit?.size) throw new Error(l10n.t('The language extension returned no changes.'));
    await applyAndSave(edit);
  } catch (error) {
    // The file is renamed anyway, as when the code element is not renamed.
    void vscode.window.showWarningMessage(l10n.t("The code element '{0}' was not renamed: {1}", oldName, errorText(error)));
  }
}

/**
 * Before a C# file is renamed (Engine.cs to Turbine.cs): when it declares a type named after it and the C# extension is
 * installed, Visual Studio's question whether to rename the type and its references too. Resolves to the rename to run
 * before the file is renamed (Yes), undefined (No, or nothing to rename) or null (Cancel: the file is not renamed).
 */
export async function askTypeRename(file: string, newName: string): Promise<(() => Promise<void>) | undefined | null> {
  const oldType = path.parse(file).name;
  const newType = path.parse(newName).name;
  if (path.extname(file).toLowerCase() !== '.cs' || path.extname(newName).toLowerCase() !== '.cs' || oldType === newType ||
    !isIdentifier(oldType) || !isIdentifier(newType) || !hasCSharpExtension() ||
    !setting<boolean>('promptForSymbolicRename', true)) return undefined;
  // The .NET helper refuses a destination that exists (case-only renames included on Windows): the type must not be
  // renamed for a file rename that is going to fail.
  if (fs.existsSync(path.join(path.dirname(file), newName)) || typeDeclaration(currentText(file), oldType) < 0) return undefined;
  const yes = l10n.t('Yes');
  const answer = await vscode.window.showWarningMessage(
    l10n.t("You are renaming a file. Would you also like to perform a rename in this project of all references to the code element '{0}'?", oldType),
    { modal: true }, yes, l10n.t('No'));
  if (!answer) return null;
  return answer === yes ? () => renameType(file, oldType, newType) : undefined;
}

interface Mismatch {
  file: string;
  /** Path of the file in the project (the folders of Solution Explorer). */
  logical: string;
  current: string;
  expected: string;
}

/** The namespace declaration of a text, if it has exactly one (none nested in another, like the IDE0130 rule). */
const singleNamespace = (text: string) => {
  const declarations = namespaceDeclarations(text);
  return declarations.length === 1 ? declarations[0] : undefined;
};

/** Namespaces compare like the IDE0130 rule: ignoring case (and the @ of escaped keywords). */
const sameNamespace = (a: string | undefined, b: string) => a?.replace(/@/g, '').toLowerCase() === b.replace(/@/g, '').toLowerCase();

/**
 * Changes the namespace of a C# file to `expected` with the "Change namespace to '...'" refactoring of the C# extension,
 * which also updates the references (using directives) in the other files: the code action of the namespace declaration
 * whose edit gives the file that namespace. While the C# extension is still loading the project, the refactoring is not
 * offered yet: the request is repeated every second for up to `wait` milliseconds (`waiting` is called once then).
 * Returns the changed documents.
 */
async function changeNamespace(file: string, expected: string, wait: number, token: vscode.CancellationToken, waiting: () => void): Promise<vscode.Uri[]> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const deadline = Date.now() + wait;
  for (let attempt = 0; ; attempt++) {
    const text = document.getText();
    const declaration = singleNamespace(text);
    if (!declaration) throw new Error(l10n.t('The file must have one namespace declaration.'));
    // The refactoring is offered at the caret on the namespace name, not for a selection of it.
    const caret = document.positionAt(declaration.start);
    const actions = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[] | undefined>(
      'vscode.executeCodeActionProvider', document.uri, new vscode.Range(caret, caret), undefined, 100) ?? [];
    const result = (edit: vscode.WorkspaceEdit) => {
      const edits = edit.get(document.uri).map(e => ({ start: document.offsetAt(e.range.start), end: document.offsetAt(e.range.end), newText: e.newText }));
      return edits.length ? singleNamespace(applyTextEdits(text, edits))?.name : undefined;
    };
    const action = actions.find((a): a is vscode.CodeAction => 'edit' in a && a.edit instanceof vscode.WorkspaceEdit && sameNamespace(result(a.edit), expected));
    if (action) return applyAndSave(action.edit!);
    if (Date.now() >= deadline || token.isCancellationRequested)
      throw new Error(l10n.t("The C# extension offered no refactoring to change the namespace to '{0}'.", expected));
    if (attempt === 0) waiting();
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

export function registerRefactorings(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  // Sync Namespaces (C# project or folder): the namespace of each file changed to the one of its folder (RootNamespace
  // followed by the folders of the file in the project directory), references included, by the C# extension. Like the
  // IDE0130 rule Visual Studio uses, generated files, files outside the project directory, linked files, partial types and
  // files without exactly one namespace declaration are left alone, and namespaces differing only in case match.
  register(context, explorer, 'syncNamespaces', async node => {
    const target = need(node, 'project', 'folder');
    if (target.language !== 'cs') throw new Error(l10n.t('Sync Namespaces is available for C# projects.'));
    if (!hasCSharpExtension()) throw new Error(l10n.t('Sync Namespaces needs the C# extension (ms-dotnettools.csharp).'));
    const project = target.project!.path;
    const directory = path.dirname(project);
    const evaluation = await evaluateProperties(target.solution, project, explorer.settings(target.solution), ['RootNamespace']);
    const root = evaluation.properties.RootNamespace ?? '';
    const prefix = target.kind === 'folder' ? `${target.logical}/`.toLowerCase() : '';
    const mismatches: Mismatch[] = [];
    for (const item of evaluation.files) {
      const logical = item.logicalPath.split('/').filter(part => part && part !== '.').join('/');
      const relative = path.relative(directory, path.dirname(item.path));
      if (item.kind !== 'Compile' || !item.exists || item.link || !/\.cs$/i.test(item.path) || !logical.toLowerCase().startsWith(prefix) ||
        relative.startsWith('..') || path.isAbsolute(relative)) continue;
      const text = currentText(item.path);
      const declaration = singleNamespace(text);
      const expected = folderNamespace(root, relative.split(/[\\/]/).filter(Boolean));
      if (declaration && expected && !sameNamespace(declaration.name, expected) && !isGeneratedCode(item.path, text) && !declaresPartialType(text))
        mismatches.push({ file: item.path, logical, current: declaration.name, expected });
    }
    if (!mismatches.length) {
      void vscode.window.showInformationMessage(l10n.t('The namespaces of {0} already match the folder structure.', target.name));
      return;
    }
    const shown = mismatches.slice(0, 10).map(m => `${m.logical}: ${m.current} → ${m.expected}`);
    if (mismatches.length > shown.length) shown.push(l10n.t('...and {0} more', mismatches.length - shown.length));
    if (!await confirm(l10n.t('Change the namespace of {0} file(s) to match the folder structure?', mismatches.length),
      `${l10n.t('The references in the other files are updated by the C# extension.')}\n\n${shown.join('\n')}`, l10n.t('Sync Namespaces'))) return;
    const changed = new Set<string>();
    const failures: string[] = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Sync Namespaces'), cancellable: true }, async (progress, token) => {
      // The first file waits for the C# extension to load the project (it starts when a C# file is opened).
      let wait = 60000;
      for (const mismatch of mismatches) {
        if (token.isCancellationRequested) break;
        progress.report({ message: mismatch.logical, increment: 100 / mismatches.length });
        const waiting = () => progress.report({ message: l10n.t('Waiting for the C# extension to load {0}...', path.basename(project)) });
        try {
          for (const uri of await changeNamespace(mismatch.file, mismatch.expected, wait, token, waiting)) changed.add(key(uri));
        } catch (error) {
          failures.push(`${mismatch.logical}: ${errorText(error)}`);
        }
        wait = 0;
      }
    });
    const summary = l10n.t('Sync Namespaces changed {0} file(s).', changed.size);
    if (failures.length) void vscode.window.showWarningMessage(`${summary} ${l10n.t('Not changed: {0}', failures.join('; '))}`);
    else void vscode.window.showInformationMessage(summary);
  });
}
