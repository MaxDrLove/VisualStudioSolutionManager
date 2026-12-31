// Solution items and solution folders, like Visual Studio: "New Item..." on the solution or a solution folder (creates
// the file, next to the solution by default, and adds it as a solution item), renaming a solution item (file and
// solution entry) and moving projects, solution folders and solution items between solution folders.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Edit } from '../../core/SolutionParser';
import { defaultFileName, FileTemplate, MoveSource, planMove, solutionItemTemplates, solutionLevel } from '../../core/SolutionTools';
import { applyEdit, askName } from '../../ui';
import { same, SolutionExplorer, SolutionNode } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';
import { registerFeature } from '../registry';

/** Text with the platform's line endings (Visual Studio writes CRLF on Windows). */
export const platformText = (text: string) => process.platform === 'win32' ? text.replace(/\r?\n/g, '\r\n') : text;

/** Asks for a file name, preselecting the part before the extension; adds the template's extension when omitted. */
export async function askFileName(title: string, template: FileTemplate, value = defaultFileName(template)): Promise<string | undefined> {
  const dot = value.startsWith('.') ? value.length : value.indexOf('.') > 0 ? value.indexOf('.') : value.length;
  const name = await askName(title, value, undefined, [0, dot]);
  if (!name) return undefined;
  return template.extension && !name.toLowerCase().endsWith(template.extension.toLowerCase()) && !template.fixedName ? name + template.extension : name;
}

/** What a tree node is for a move between solution folders. */
export function moveSource(node: SolutionNode): MoveSource {
  return { kind: node.kind, folder: node.folder, file: node.file, project: node.project?.path, parent: node.project?.folder ?? null };
}

/** Parent solution folder of a solution folder path ("/A/B/" → "/A/"), null at the root. */
const parentFolder = (folder: string) => {
  const parts = folder.split('/').filter(Boolean);
  return parts.length > 1 ? `/${parts.slice(0, -1).join('/')}/` : null;
};

/** Whether a node already is in the destination folder (moving it there does nothing). */
export function alreadyIn(node: SolutionNode, destination: string | null): boolean {
  switch (node.kind) {
    case 'project': case 'unloaded': return (node.project?.folder ?? null) === destination;
    case 'solutionFolder': return parentFolder(node.folder!) === destination;
    case 'solutionFile': return node.folder === (destination ?? '/Solution Items/');
    default: return false;
  }
}

/** Moves projects, solution folders and solution items into a solution folder (null: the solution root). */
export async function moveToFolder(explorer: SolutionExplorer, nodes: readonly SolutionNode[], destination: string | null): Promise<boolean> {
  const sources = nodes.filter(n => solutionLevel(n.kind) && !alreadyIn(n, destination));
  if (!sources.length) return false;
  const solution = sources[0].solution;
  if (sources.some(n => !same(n.solution, solution))) throw new Error(l10n.t('Moving items between solutions is not supported.'));
  const plan = planMove(sources.map(moveSource), destination);
  await applyEdit(explorer, solution, { action: 'solution.move', data: plan } as unknown as Edit);
  return true;
}

/** Move to Solution Folder...: picks the destination (the moved folders and their subfolders are not offered). */
export async function pickAndMove(explorer: SolutionExplorer, nodes: readonly SolutionNode[]): Promise<boolean> {
  const sources = nodes.filter(n => solutionLevel(n.kind));
  if (!sources.length) throw new Error(l10n.t('Select projects, solution folders or solution items.'));
  const info = await explorer.info(sources[0].solution);
  const moved = sources.filter(n => n.kind === 'solutionFolder').map(n => n.folder!.toLowerCase());
  const choice = await vscode.window.showQuickPick([
    { label: l10n.t('Solution root'), folder: null as string | null },
    ...info.folders.filter(f => !moved.some(m => f.path.toLowerCase().startsWith(m))).map(f => ({ label: f.path, folder: f.path as string | null }))
  ], { title: l10n.t('Destination Folder') });
  if (!choice) return false;
  return moveToFolder(explorer, sources, choice.folder);
}

export function registerItems(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  // New Item... on the solution or a solution folder: the file is created next to the solution (or in a chosen
  // directory) and added to the solution folder ("Solution Items" from the solution node), then opened.
  registerFeature(context, explorer, 'newSolutionItem', async target => {
    const node = target?.node;
    if (!target || node && node.kind !== 'solution' && node.kind !== 'solutionFolder')
      throw new Error(l10n.t('Select the solution or a solution folder.'));
    const info = await explorer.info(target.solution);
    const template = await vscode.window.showQuickPick(solutionItemTemplates().map(t => ({ ...t, template: t })),
      { title: l10n.t('Add New Item'), matchOnDescription: true });
    if (!template) return undefined;
    const name = await askFileName(l10n.t('Name'), template.template);
    if (!name) return undefined;
    const solutionDirectory = path.dirname(info.path);
    const location = await vscode.window.showQuickPick([
      { label: `$(folder) ${solutionDirectory}`, description: l10n.t('Solution directory'), directory: solutionDirectory as string | undefined },
      { label: `$(folder-opened) ${l10n.t('Browse...')}`, description: '', directory: undefined }
    ], { title: l10n.t('Location') });
    if (!location) return undefined;
    let directory = location.directory;
    if (!directory) {
      const picked = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(solutionDirectory), canSelectFolders: true, canSelectFiles: false, openLabel: l10n.t('Select Folder')
      });
      if (!picked?.[0]) return undefined;
      directory = picked[0].fsPath;
    }
    const file = path.join(directory, name);
    if (fs.existsSync(file)) throw new Error(l10n.t('A file with the name "{0}" already exists.', name));
    const result = await applyEdit(explorer, target.solution, { action: 'solution.createItem', data: {
      file, folder: node?.kind === 'solutionFolder' ? node.folder : null, content: platformText(template.template.content(path.parse(name).name))
    } } as unknown as Edit);
    if (result) await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
    return result ? file : undefined;
  });

  // Rename (F2) of a solution item: the file is renamed on disk and in the solution.
  registerFeature(context, explorer, 'renameSolutionItem', async target => {
    const node = target?.node;
    if (!node || node.kind !== 'solutionFile' || !node.file) throw new Error(l10n.t('Select a solution item.'));
    if (!fs.existsSync(node.file)) throw new Error(l10n.t('The file was not found: {0}', node.file));
    const value = path.basename(node.file);
    const dot = value.lastIndexOf('.') > 0 ? value.lastIndexOf('.') : value.length;
    const name = await askName(l10n.t('Rename'), value, undefined, [0, dot]);
    if (!name || name === value) return undefined;
    if (!same(name, value) && fs.existsSync(path.join(path.dirname(node.file), name)))
      throw new Error(l10n.t('A file with the name "{0}" already exists.', name));
    // Editors of the renamed file are saved first, then follow the file.
    const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, node.file));
    if (open?.isDirty) await open.save();
    const result = await applyEdit<{ path: string }>(explorer, node.solution, { action: 'solution.renameItem', data: {
      file: node.file, folder: node.folder, name
    } } as unknown as Edit, [node.file]);
    if (result && open) {
      for (const tab of vscode.window.tabGroups.all.flatMap(g => g.tabs))
        if (tab.input instanceof vscode.TabInputText && same(tab.input.uri.fsPath, node.file)) await vscode.window.tabGroups.close(tab);
      await vscode.window.showTextDocument(vscode.Uri.file(result.path), { preview: false });
    }
    return result?.path;
  });

  // Move to Solution Folder... for any mix of projects, solution folders and solution items.
  registerFeature(context, explorer, 'moveToSolutionFolder', async (target, nodes) => {
    const list = nodes.length ? nodes : target?.node ? [target.node] : [];
    return pickAndMove(explorer, list);
  });
}
