// Helpers shared by the resource designers and windows: the project that owns a file, minimal document edits
// (undoable, line endings kept), encoding-aware writes of generated files and project item metadata updates.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Edit, Evaluation, ProjectFile } from '../../core/SolutionParser';
import { decodeResourceFile } from '../../core/ResourceScript';
import { l10n } from '../../core/l10n';
import { applyEdit } from '../../ui';
import { isUnder, same, SolutionExplorer } from '../../views/SolutionExplorer';

export interface Owner {
  solution: string;
  project: string;
  evaluation: Evaluation;
  /** The project item of the file (undefined when the project only contains the file's folder). */
  item?: ProjectFile;
}

/**
 * Finds the project that contains a file: the current solution first, the deepest project directory first, and a
 * project item for the file when possible (linked files are searched in every project as a last resort).
 */
export async function ownerOf(explorer: SolutionExplorer, file: string): Promise<Owner | undefined> {
  let solutions: string[];
  try {
    solutions = await explorer.solutions();
  } catch {
    return undefined;
  }
  if (explorer.current && solutions.includes(explorer.current)) solutions = [explorer.current, ...solutions.filter(s => s !== explorer.current)];
  const projects: { solution: string; path: string; containing: boolean }[] = [];
  for (const solution of solutions) {
    try {
      for (const project of (await explorer.info(solution)).projects) {
        if (project.exists && project.supported) projects.push({ solution, path: project.path, containing: isUnder(file, path.dirname(project.path)) });
      }
    } catch {
      // Unreadable solution: ignored.
    }
  }
  const containing = projects.filter(p => p.containing).sort((a, b) => path.dirname(b.path).length - path.dirname(a.path).length);
  let fallback: Owner | undefined;
  for (const project of containing.length ? containing : projects) {
    try {
      const evaluation = await explorer.evaluation(project.solution, project.path);
      const item = evaluation.files.find(f => same(f.path, file) && f.kind !== 'Folder');
      if (item) return { solution: project.solution, project: project.path, evaluation, item };
      if (project.containing) fallback ??= { solution: project.solution, project: project.path, evaluation };
    } catch {
      // Project that cannot be evaluated: ignored.
    }
  }
  return fallback;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Replaces the text of a document with the smallest edit (common prefix and suffix kept), so undo, cursor positions
 * and folding survive designer edits. Never splits a CRLF or a surrogate pair.
 */
export async function setDocumentText(document: vscode.TextDocument, text: string): Promise<void> {
  const old = document.getText();
  if (old === text) return;
  const max = Math.min(old.length, text.length);
  let start = 0;
  while (start < max && old.charCodeAt(start) === text.charCodeAt(start)) start++;
  while (start > 0 && (old[start - 1] === '\r' || isHigh(old.charCodeAt(start - 1)))) start--;
  let end = 0;
  while (end < max - start && old.charCodeAt(old.length - 1 - end) === text.charCodeAt(text.length - 1 - end)) end++;
  while (end > 0 && (isLow(old.charCodeAt(old.length - end)) ||
    old[old.length - end] === '\n' && (old[old.length - end - 1] === '\r' || text[text.length - end - 1] === '\r'))) end--;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(old.length - end)), text.slice(start, text.length - end));
  if (!await vscode.workspace.applyEdit(edit)) throw new Error(l10n.t('The document could not be edited.'));
}

type OpenWithEncoding = (uri: vscode.Uri, options: { encoding: string }) => Thenable<vscode.TextDocument>;

/**
 * Makes sure a saved document was decoded with the file's real encoding (UTF-16 BOM, UTF-8, or the ANSI code page of
 * a resource script): VS Code may guess another one, and saving would then corrupt the file. Returns the document
 * (VS Code reloads the same instance), unchanged when it is dirty or cannot be reopened.
 */
export async function ensureEncoding(document: vscode.TextDocument): Promise<vscode.TextDocument> {
  if (document.isDirty || document.uri.scheme !== 'file' || !fs.existsSync(document.uri.fsPath)) return document;
  const decoded = decodeResourceFile(fs.readFileSync(document.uri.fsPath));
  if (sameText(decoded.text, document.getText())) return document;
  try {
    return await (vscode.workspace.openTextDocument as unknown as OpenWithEncoding)(document.uri, { encoding: decoded.encoding });
  } catch {
    return document;
  }
}

/** Whether the document text matches the file on disk (line endings aside), i.e. it was decoded correctly. */
export function matchesDisk(document: vscode.TextDocument): boolean {
  if (document.isDirty || !fs.existsSync(document.uri.fsPath)) return true;
  return sameText(decodeResourceFile(fs.readFileSync(document.uri.fsPath)).text, document.getText());
}

const sameText = (a: string, b: string) => a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/** Opens a document with its real encoding (see ensureEncoding). */
export async function openDocument(file: string): Promise<vscode.TextDocument> {
  return ensureEncoding(await vscode.workspace.openTextDocument(vscode.Uri.file(file)));
}

/** Encodes text for a file: UTF-16 LE/BE (with BOM), UTF-8 with or without BOM. */
export function encodeText(text: string, encoding: string): Buffer {
  switch (encoding) {
    case 'utf16le':
      return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    case 'utf16be':
      return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
    case 'utf8':
      return Buffer.from(text, 'utf8');
    default:
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  }
}

/** End of line of an existing file (CRLF for new files, like Visual Studio's generators). */
export function eolOf(file: string): string {
  try {
    const text = decodeResourceFile(fs.readFileSync(file)).text;
    return /\r\n/.test(text) || !/\n/.test(text) ? '\r\n' : '\n';
  } catch {
    return '\r\n';
  }
}

/**
 * Writes a generated file (Designer.cs/.vb...) keeping its encoding (UTF-8 with BOM for new files and legacy code
 * pages, like the VS generators). Refuses to overwrite unsaved changes. Returns whether the file changed.
 */
export function writeGenerated(file: string, text: string): boolean {
  const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, file));
  if (open?.isDirty) throw new Error(l10n.t('Save {0} first.', file));
  let encoding = 'utf8bom';
  if (fs.existsSync(file)) {
    const decoded = decodeResourceFile(fs.readFileSync(file));
    if (decoded.text === text) return false;
    if (['utf16le', 'utf16be', 'utf8', 'utf8bom'].includes(decoded.encoding)) encoding = decoded.encoding;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodeText(text, encoding));
  return true;
}

/**
 * Edits a file through its TextDocument (so open editors, undo and dirty state stay consistent) and saves it unless it
 * had unsaved changes before.
 */
export async function editFile(file: string, transform: (text: string) => string, save = true): Promise<boolean> {
  const document = await openDocument(file);
  const dirty = document.isDirty;
  const text = transform(document.getText());
  if (text === document.getText()) return false;
  await setDocumentText(document, text);
  if (save && !dirty) await document.save();
  return true;
}

export interface ItemChange {
  file: string;
  type: string;
  /** Metadata to set (a value), or remove (null or ''). */
  metadata?: Record<string, string | null>;
  /** Adds an Include item when MSBuild does not include the file yet. */
  ensure?: boolean;
  /** Removes the items of the file. */
  forget?: boolean;
}

/** Updates the items of a project (core action resourceItems); throws when the user declines the edit. */
export async function setItems(explorer: SolutionExplorer, solution: string, project: string, items: ItemChange[]): Promise<void> {
  const edit = { action: 'resourceItems', project, data: { items } } as unknown as Edit;
  const result = await applyEdit(explorer, solution, edit, [project]);
  if (!result) throw new Error(l10n.t('Operation cancelled.'));
}

/** Opens a file in a text editor at a line (0-based), e.g. "Go to source" of a resource. */
export async function showSource(file: string, line = 0): Promise<void> {
  const document = await openDocument(file);
  const position = new vscode.Position(Math.min(line, Math.max(document.lineCount - 1, 0)), 0);
  await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position), preview: false });
}

/** Project-relative directory of a file with backslashes ('' at the project root or outside it). */
export function relativeFolder(project: string, file: string): string {
  const relative = path.relative(path.dirname(project), path.dirname(file));
  return relative.startsWith('..') || path.isAbsolute(relative) ? '' : relative;
}

/** A unique file name in a directory: name.ext, name1.ext, name2.ext... */
export function uniqueFile(directory: string, stem: string, extension: string): string {
  for (let i = 0; ; i++) {
    const file = path.join(directory, `${stem}${i ? i : ''}${extension}`);
    if (!fs.existsSync(file)) return file;
  }
}

/** Data URL of file bytes for previews in pages (img-src allows data:). */
export function dataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}
