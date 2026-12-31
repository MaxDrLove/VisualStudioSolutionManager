// Web site projects (solution entries of type {E24C65DC-7377-472B-9ABA-BC803B73C61A} pointing to a folder, without a
// project file), like Visual Studio: their content is the folder on disk, so New Item, Existing Item (copied), New Folder,
// Rename, Delete, moves and copies work directly on the files. "Add > Existing Web Site..." adds a folder to the solution.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Edit } from '../../core/SolutionParser';
import { websiteItemTemplates } from '../../core/SolutionTools';
import { applyEdit, askName, confirm, errorText } from '../../ui';
import { isUnder, same, SolutionExplorer, SolutionNode } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';
import { registerFeature } from '../registry';
import { askFileName, platformText } from './items';

export const isWebSiteNode = (node?: SolutionNode) => !!node && node.flags.includes('website') && ['project', 'folder', 'file'].includes(node.kind);

/** Project or folder node receiving new web site files, and its directory. */
function container(node: SolutionNode | undefined): { node: SolutionNode; directory: string } {
  const owner = node?.kind === 'file' ? node.parent : node;
  if (!owner || !isWebSiteNode(owner) || owner.kind === 'file' || !owner.directory)
    throw new Error(l10n.t('Select a web site or one of its folders.'));
  return { node: owner, directory: owner.directory };
}

/** Renames a file or folder so open editors follow it. */
async function renameOnDisk(from: string, to: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.renameFile(vscode.Uri.file(from), vscode.Uri.file(to), { overwrite: false });
  if (!await vscode.workspace.applyEdit(edit)) fs.renameSync(from, to);
}

/**
 * Copies (or moves) files and folders into a web site folder, as Visual Studio does for Existing Item, drag and drop
 * and paste: names already used in the destination are refused.
 */
export async function transferToWebSite(explorer: SolutionExplorer, owner: SolutionNode, paths: string[], mode: 'move' | 'copy'): Promise<number> {
  const { directory } = container(owner);
  const sources = paths.filter(file => fs.existsSync(file) && !same(path.dirname(file), directory));
  for (const file of sources) {
    if (same(file, directory) || isUnder(directory, file)) throw new Error(l10n.t('A folder cannot be moved into itself.'));
    if (fs.existsSync(path.join(directory, path.basename(file))))
      throw new Error(l10n.t('A file with the name "{0}" already exists.', path.basename(file)));
  }
  if (!sources.length) return 0;
  fs.mkdirSync(directory, { recursive: true });
  for (const file of sources) {
    const destination = path.join(directory, path.basename(file));
    if (mode === 'move') await renameOnDisk(file, destination);
    else fs.cpSync(file, destination, { recursive: true, errorOnExist: true, force: false });
  }
  explorer.refresh();
  return sources.length;
}

export function registerWebSite(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  // Add > New Item...: Web Form (with its code-behind), HTML page, style sheet, class (in App_Code)...
  registerFeature(context, explorer, 'newWebSiteItem', async target => {
    const { node, directory } = container(target?.node);
    const choice = await vscode.window.showQuickPick(websiteItemTemplates().map(t => ({ label: t.label, description: t.description, template: t })),
      { title: l10n.t('Add New Item - {0}', node.project!.name), matchOnDescription: true });
    if (!choice) return undefined;
    const template = choice.template;
    const name = await askFileName(l10n.t('Name'), template);
    if (!name) return undefined;
    // Classes of a web site are compiled from App_Code (Visual Studio offers to place them there).
    const folder = template.folder && node.kind === 'project' ? path.join(directory, template.folder) : directory;
    const file = path.join(folder, name);
    const base = template.extension && name.toLowerCase().endsWith(template.extension.toLowerCase()) ? name.slice(0, -template.extension.length) : path.parse(name).name;
    const companion = template.companion ? path.join(folder, base + template.companion.extension) : undefined;
    for (const existing of [file, companion]) if (existing && fs.existsSync(existing)) throw new Error(l10n.t('A file with the name "{0}" already exists.', path.basename(existing)));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, platformText(template.content(base)), 'utf8');
    if (companion) fs.writeFileSync(companion, platformText(template.companion!.content(base)), 'utf8');
    explorer.refresh();
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
    return file;
  });

  // Add > Existing Item...: the files are copied into the web site folder.
  registerFeature(context, explorer, 'addWebSiteFile', async target => {
    const { node, directory } = container(target?.node);
    const files = await vscode.window.showOpenDialog({ defaultUri: vscode.Uri.file(directory), canSelectMany: true, openLabel: l10n.t('Add') });
    if (!files?.length) return 0;
    return transferToWebSite(explorer, node, files.map(f => f.fsPath), 'copy');
  });

  registerFeature(context, explorer, 'newWebSiteFolder', async target => {
    const { directory } = container(target?.node);
    const name = await askName(l10n.t('New Folder'), 'NewFolder');
    if (!name) return undefined;
    const folder = path.join(directory, name);
    if (fs.existsSync(folder)) throw new Error(l10n.t('A file or folder with the name "{0}" already exists.', name));
    fs.mkdirSync(folder, { recursive: true });
    explorer.refresh();
    return folder;
  });

  registerFeature(context, explorer, 'renameWebSiteItem', async target => {
    const node = target?.node;
    if (!node || !isWebSiteNode(node) || node.kind === 'project' || !node.file) throw new Error(l10n.t('Select a file or folder of a web site.'));
    const value = path.basename(node.file);
    const dot = node.kind === 'file' && value.indexOf('.') > 0 ? value.indexOf('.') : value.length;
    const name = await askName(l10n.t('Rename'), value, undefined, [0, dot]);
    if (!name || name === value) return undefined;
    const destination = path.join(path.dirname(node.file), name);
    if (!same(name, value) && fs.existsSync(destination)) throw new Error(l10n.t('A file or folder with the name "{0}" already exists.', name));
    await renameOnDisk(node.file, destination);
    explorer.refresh();
    return destination;
  });

  registerFeature(context, explorer, 'deleteWebSiteItem', async (target, nodes) => {
    const targets = (nodes.length ? nodes : target?.node ? [target.node] : []).filter(n => isWebSiteNode(n) && n.kind !== 'project' && n.file);
    if (!targets.length) throw new Error(l10n.t('Select a file or folder of a web site.'));
    if (!await confirm(targets.length > 1 ? l10n.t('Delete {0} items?', targets.length) : l10n.t('Delete "{0}"?', targets[0].name),
      l10n.t('The items will be moved to the Recycle Bin.'), l10n.t('Delete'))) return 0;
    const failures: string[] = [];
    for (const node of targets) {
      try {
        if (fs.existsSync(node.file!)) await vscode.workspace.fs.delete(vscode.Uri.file(node.file!), { recursive: true, useTrash: true });
      } catch (error) {
        failures.push(`${node.file}: ${errorText(error)}`);
      }
    }
    explorer.refresh();
    if (failures.length) throw new Error(`${l10n.t('These items could not be deleted:')}\n${failures.join('\n')}`);
    return targets.length;
  });

  // Add > Existing Web Site...: a folder becomes a web site project of the solution (or of a solution folder).
  registerFeature(context, explorer, 'addExistingWebSite', async target => {
    if (!target) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    const node = target.node;
    if (node && node.kind !== 'solution' && node.kind !== 'solutionFolder') throw new Error(l10n.t('Select the solution or a solution folder.'));
    const folders = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(path.dirname(target.solution)), canSelectFolders: true, canSelectFiles: false, openLabel: l10n.t('Open Web Site')
    });
    if (!folders?.[0]) return undefined;
    const result = await applyEdit<{ path: string; name: string }>(explorer, target.solution, { action: 'solution.addWebSite', data: {
      directory: folders[0].fsPath, folder: node?.kind === 'solutionFolder' ? node.folder : null
    } } as unknown as Edit);
    return result?.path;
  });
}
