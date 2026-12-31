// Resource scripts (.rc + resource.h), like Visual Studio's Resource View and resource editors:
// - the designer (drlove.resourceEditor) lists the resources by type and language, edits String Tables (IDs and values
//   from resource.h, new IDs from _APS_NEXT_RESOURCE_VALUE) and Version Info (fixed info and StringFileInfo blocks),
//   previews icons, cursors, bitmaps, dialogs, menus and accelerators, and opens anything else at its source line;
// - the Resource View window lists the resources of every .rc file of a C++ project.
// The .rc document is the source of truth (undo, dirty state, save); resource.h is edited through its own document and
// saved with the .rc. Encodings (UTF-16 LE with BOM, UTF-8, ANSI code pages) and everything not edited are kept.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import {
  addString, addVersionBlock, decodeResourceFile, displayableImage, imageInfo, isConditional, languageId, languageKey, languageName,
  languageTags, numberValue, parseResourceHeader, parseResourceScript, RcLanguage, RcMenuItem, RcResource, removeString, removeVersionBlock,
  renameString, ResourceScript, setString, setSymbolValue, setVersionFixed, setVersionValue, symbolHeader, symbolValue, typeLabels
} from '../../core/ResourceScript';
import { Target } from '../registry';
import { isUnder, same, SolutionExplorer } from '../../views/SolutionExplorer';
import { editorKey, openWithDesigner } from '../../windows/editors';
import { Window, WindowSpec } from '../../windows/Window';
import { dataUrl, ensureEncoding, matchesDisk, openDocument, ownerOf, setDocumentText, showSource } from './common';

export const resourceViewType = 'drlove.resourceEditor';

/** Largest image shown in previews. */
const maxPreview = 4 * 1024 * 1024;

interface ResourceEntry {
  /** Stable key: type, id and language. */
  key: string;
  index: number;
  type: string;
  typeLabel: string;
  id: string;
  /** Numeric value of the id (resource.h or literal). */
  value?: number;
  language: string;
  languageName: string;
  line: number;
  conditional: boolean;
  file?: string;
  fileExists?: boolean;
  image?: { url?: string; format?: string; sizes: string[]; error?: string };
  dialog?: RcResource['dialog'];
  menu?: RcMenuItem[];
  accelerators?: RcResource['accelerators'];
  version?: {
    fixed: { name: string; value: string; editable: boolean }[];
    blocks: { name: string; label: string; editable: boolean; values: { key: string; value: string; editable: boolean; line: number }[] }[];
  };
  text?: string;
}

interface StringTableState {
  language: string;
  languageName: string;
  strings: { id: string; value?: number; symbol: boolean; caption: string; line: number; editable: boolean }[];
}

interface ResourceEditorState {
  file: string;
  name: string;
  project?: string;
  /** The document does not match the file (wrong encoding): read-only until it is reloaded. */
  readonly: boolean;
  header?: { file: string; name: string; exists: boolean };
  resources: ResourceEntry[];
  stringTables: StringTableState[];
  languages: { key: string; name: string }[];
  blockLanguages: { value: string; label: string }[];
  reveal?: string;
  error?: string;
}

/** Resource to select when a designer opens (Resource View), by file. */
const reveals = new Map<string, string>();

export const resourceKey = (r: RcResource) => `${r.type}:${r.id}:${languageKey(r.language)}`;

/** Text of a file: its open document (unsaved changes included) or the file decoded like rc.exe. */
function textOf(file: string): string | undefined {
  const document = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, file));
  if (document) return document.getText();
  return fs.existsSync(file) ? decodeResourceFile(fs.readFileSync(file)).text : undefined;
}

/** resource.h of a script (TEXTINCLUDE 1 or an #include like resource.h), next to the .rc file. */
export function headerOf(file: string, script: ResourceScript): string | undefined {
  const name = symbolHeader(script);
  return name ? path.resolve(path.dirname(file), name) : undefined;
}

function imageOf(file: string, type: string): ResourceEntry['image'] {
  try {
    const stat = fs.statSync(file);
    if (stat.size > maxPreview) return { sizes: [], error: l10n.t('The image is too large to preview.') };
    const bytes = fs.readFileSync(file);
    const info = imageInfo(bytes);
    if (!info) return { sizes: [], error: l10n.t('Unknown image format.') };
    const sizes = info.images.map(i => `${i.width}×${i.height}${i.bits ? `, ${i.bits} bpp` : ''}`);
    const mime = type === 'CURSOR' && info.format === 'cur' ? 'image/x-icon' : info.mime;
    return { url: dataUrl(displayableImage(bytes), mime), format: info.format.toUpperCase(), sizes };
  } catch (error) {
    return { sizes: [], error: error instanceof Error ? error.message : String(error) };
  }
}

function blockLabel(name: string): string {
  const language = parseInt(name.slice(0, 4), 16);
  const codePage = parseInt(name.slice(4), 16);
  if (Number.isNaN(language)) return name;
  const languageText = languageName(language, vscode.env.language);
  return `${languageText} (${name})${Number.isNaN(codePage) ? '' : codePage === 1200 ? ' - Unicode' : ` - ${codePage}`}`;
}

/** The parsed script and resources of a .rc file, for the designer and Resource View. */
function describe(file: string, text: string, headerText: string | undefined, withDetails: boolean) {
  const script = parseResourceScript(text);
  const header = headerText !== undefined ? parseResourceHeader(headerText) : undefined;
  const directory = path.dirname(file);
  const locale = vscode.env.language;
  const resources: ResourceEntry[] = [];
  script.resources.forEach((r, index) => {
    if (r.type === 'STRINGTABLE') return;
    const language = languageKey(r.language);
    const entry: ResourceEntry = {
      key: resourceKey(r), index, type: r.type, typeLabel: typeLabels[r.type] ?? r.typeText, id: r.id, value: symbolValue(r.id, header),
      language, languageName: r.language ? (languageId(r.language) !== undefined ? languageName(languageId(r.language), locale) : `${r.language.primary}, ${r.language.sub}`) : '',
      line: r.line, conditional: isConditional(r.conditions)
    };
    if (r.file) {
      const full = path.resolve(directory, r.file);
      entry.file = r.file;
      entry.fileExists = fs.existsSync(full);
      if (withDetails && entry.fileExists && ['ICON', 'CURSOR', 'BITMAP', 'PNG'].includes(r.type)) entry.image = imageOf(full, r.type);
    }
    if (withDetails) {
      entry.dialog = r.dialog;
      entry.menu = r.menu;
      entry.accelerators = r.accelerators;
      if (r.version) {
        const info = r.version.blocks.find(b => b.name.toLowerCase() === 'stringfileinfo');
        entry.version = {
          fixed: r.version.fixed.map(f => ({ name: f.name, value: f.value, editable: f.editable })),
          blocks: (info?.blocks ?? []).map(b => ({
            name: b.name, label: blockLabel(b.name), editable: b.editable,
            values: b.values.map(v => ({ key: v.key, value: v.value.replace(/\\0$/, ''), editable: v.editable, line: v.line }))
          }))
        };
      }
      if (r.text !== undefined) entry.text = r.text;
    }
    resources.push(entry);
  });
  const tables = new Map<string, StringTableState>();
  for (const table of script.resources.filter(r => r.type === 'STRINGTABLE')) {
    const key = languageKey(table.language);
    let state = tables.get(key);
    if (!state) {
      const id = languageId(table.language);
      state = { language: key, languageName: table.language ? (id !== undefined ? languageName(id, locale) : `${table.language.primary}, ${table.language.sub}`) : '', strings: [] };
      tables.set(key, state);
    }
    for (const s of table.strings ?? []) {
      state.strings.push({
        id: s.id, value: symbolValue(s.id, header), symbol: numberValue(s.id) === undefined, caption: s.value, line: s.line,
        editable: s.editable && !isConditional(table.conditions)
      });
    }
  }
  for (const table of tables.values()) table.strings.sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity));
  return { script, header, resources, stringTables: [...tables.values()] };
}

function languageStatementOf(script: ResourceScript, key: string): RcLanguage | undefined {
  return script.resources.find(r => languageKey(r.language) === key)?.language ?? script.resources.find(r => r.language)?.language;
}

export function resourceEditor(explorer: SolutionExplorer) {
  return (document: vscode.TextDocument, panel: vscode.WebviewPanel): WindowSpec<ResourceEditorState> => {
    const file = document.uri.fsPath;
    let checked = false;
    let headerFile: string | undefined;
    // resource.h changes (its own editor, or designer edits) refresh the designer.
    const subscription = vscode.workspace.onDidChangeTextDocument(event => {
      if (headerFile && event.contentChanges.length && same(event.document.uri.fsPath, headerFile)) Window.all.get(editorKey(resourceViewType, document.uri))?.schedule();
    });
    panel.onDidDispose(() => subscription.dispose());

    const script = () => parseResourceScript(document.getText());
    const editable = () => {
      if (!matchesDisk(document)) throw new Error(l10n.t('The file was not decoded with its encoding: reopen it to edit it in the designer.'));
    };
    /** Applies an edit of the .rc text and of resource.h. */
    const apply = async (rc: string, header?: string) => {
      if (header !== undefined && headerFile) {
        const headerDocument = await openDocument(headerFile);
        if (headerDocument.getText() !== header) await setDocumentText(headerDocument, header);
      }
      await setDocumentText(document, rc);
    };
    const headerText = async () => headerFile && fs.existsSync(headerFile) ? (await openDocument(headerFile)).getText() : undefined;

    return {
      page: 'resourceEditor',
      strings: {
        resources: l10n.t('Resources'), stringTable: l10n.t('String Table'), version: l10n.t('Version'), id: l10n.t('ID'), value: l10n.t('Value'),
        caption: l10n.t('Caption'), newString: l10n.t('New String'), remove: l10n.t('Delete'), goToSource: l10n.t('Go to Source'),
        openHeader: l10n.t('Open resource.h'), header: l10n.t('Symbols: {0}'), noHeader: l10n.t('No symbol header (resource.h)'),
        project: l10n.t('Project: {0}'), noProject: l10n.t('Not part of a project'), language: l10n.t('Language'), neutral: l10n.t('Neutral'),
        readonly: l10n.t('The file was not decoded with its encoding: reopen it to edit it in the designer.'), reopen: l10n.t('Reopen with the right encoding'),
        conditional: l10n.t('Inside a conditional block (#if): edit it in the code editor.'), key: l10n.t('Key'),
        block: l10n.t('Block'), addBlock: l10n.t('New Version Block Info'), removeBlock: l10n.t('Delete Version Block Info'),
        blockLanguage: l10n.t('Language'), codePage: l10n.t('Code page'), unicode: l10n.t('Unicode (1200)'), addValue: l10n.t('Add Value'),
        valueName: l10n.t('Name'), removeValue: l10n.t('Remove Value'), fixedInfo: l10n.t('Fixed information'), file: l10n.t('File: {0}'),
        missingFile: l10n.t('The file {0} was not found.'), openFile: l10n.t('Open File'), controls: l10n.t('Controls'), type: l10n.t('Type'),
        text: l10n.t('Text'), position: l10n.t('Position'), style: l10n.t('Style'), key2: l10n.t('Key'), modifiers: l10n.t('Modifiers'),
        noResources: l10n.t('This resource script has no resources.'), select: l10n.t('Select a resource.'), invalidId: l10n.t('"{0}" is not a valid symbol name.'),
        duplicateId: l10n.t('The string table already contains the ID {0}.'), symbolValue: l10n.t('Value of {0}'), noStrings: l10n.t('The string table is empty.'),
        filter: l10n.t('Filter'), dialogFont: l10n.t('Font: {0} {1}pt'), menuSeparator: l10n.t('Separator'), sizes: l10n.t('Images: {0}'),
        empty: l10n.t('(empty)')
      },
      async load() {
        if (!checked) {
          checked = true;
          await ensureEncoding(document);
        }
        const name = path.basename(file);
        const owner = await ownerOf(explorer, file);
        const base = {
          file, name, project: owner ? path.basename(owner.project) : undefined, readonly: !matchesDisk(document),
          resources: [], stringTables: [], languages: [],
          blockLanguages: Object.entries(languageTags).filter(([, tag]) => tag).map(([id, tag]) => ({
            value: Number(id).toString(16).padStart(4, '0'), label: `${languageName(Number(id), vscode.env.language)} (${tag})`
          })).sort((a, b) => a.label.localeCompare(b.label))
        };
        try {
          const parsed = script();
          headerFile = headerOf(file, parsed);
          const described = describe(file, document.getText(), await headerText(), true);
          const languages = new Map<string, string>();
          for (const r of parsed.resources) {
            const key = languageKey(r.language);
            if (!languages.has(key)) {
              const id = languageId(r.language);
              languages.set(key, r.language ? (id !== undefined ? languageName(id, vscode.env.language) : `${r.language.primary}, ${r.language.sub}`) : '');
            }
          }
          const reveal = reveals.get(file.toLowerCase());
          reveals.delete(file.toLowerCase());
          return {
            ...base, resources: described.resources, stringTables: described.stringTables,
            languages: [...languages].map(([key, name]) => ({ key, name })), reveal,
            header: headerFile ? { file: headerFile, name: path.relative(path.dirname(file), headerFile), exists: fs.existsSync(headerFile) } : undefined
          };
        } catch (error) {
          return { ...base, error: error instanceof Error ? error.message : String(error) };
        }
      },
      actions: {
        reopen: async () => {
          if (document.isDirty) throw new Error(l10n.t('Save {0} first.', path.basename(file)));
          await ensureEncoding(document);
        },
        setString: async ({ language, id, value }: { language: string; id: string; value: string }) => {
          editable();
          await apply(setString(document.getText(), language, id, value));
        },
        addString: async ({ language, value, id }: { language: string; value?: string; id?: string }) => {
          editable();
          const parsed = script();
          const result = addString(document.getText(), await headerText(), language, value ?? '', languageStatementOf(parsed, language), id || undefined);
          await apply(result.rc, result.header);
          return result.id;
        },
        removeStrings: async ({ language, ids }: { language: string; ids: string[] }) => {
          editable();
          let rc = document.getText();
          let header = await headerText();
          for (const id of ids) ({ rc, header } = removeString(rc, header, language, id));
          await apply(rc, header);
        },
        renameString: async ({ language, id, newId }: { language: string; id: string; newId: string }) => {
          editable();
          const result = renameString(document.getText(), await headerText(), language, id, newId);
          await apply(result.rc, result.header);
        },
        setSymbolValue: async ({ language, id, value }: { language: string; id: string; value: string }) => {
          editable();
          const header = await headerText();
          if (header === undefined) throw new Error(l10n.t('No symbol header (resource.h)'));
          const number = numberValue(value);
          if (number === undefined) throw new Error(l10n.t('The value must be a number between 0 and 65535.'));
          await apply(document.getText(), setSymbolValue(document.getText(), header, language, id, number));
        },
        setVersionFixed: async ({ index, name, value }: { index: number; name: string; value: string }) => {
          editable();
          await apply(setVersionFixed(document.getText(), index, name, value));
        },
        setVersionValue: async ({ index, block, key, value }: { index: number; block: string; key: string; value: string | null }) => {
          editable();
          await apply(setVersionValue(document.getText(), index, block, key, value ?? undefined));
        },
        addVersionBlock: async ({ index, block }: { index: number; block: string }) => {
          editable();
          await apply(addVersionBlock(document.getText(), index, block));
        },
        removeVersionBlock: async ({ index, block }: { index: number; block: string }) => {
          editable();
          await apply(removeVersionBlock(document.getText(), index, block));
        },
        source: ({ line }: { line: number }) => showSource(file, Math.max(0, line - 1)),
        openHeader: () => headerFile && showSource(headerFile),
        openFile: ({ file: relative }: { file: string }) => vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.resolve(path.dirname(file), relative)))
      },
      free: ['reopen', 'setString', 'addString', 'removeStrings', 'renameString', 'setSymbolValue', 'setVersionFixed', 'setVersionValue',
        'addVersionBlock', 'removeVersionBlock', 'source', 'openHeader', 'openFile']
    };
  };
}

/** Saves resource.h with its .rc file (like Visual Studio, which writes both). */
export async function saveHeaderWith(document: vscode.TextDocument): Promise<void> {
  try {
    const header = headerOf(document.uri.fsPath, parseResourceScript(document.getText()));
    const headerDocument = header ? vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, header)) : undefined;
    if (headerDocument?.isDirty) await headerDocument.save();
  } catch {
    // Unparsable script: nothing to save.
  }
}

/** Opens the resource designer of a .rc file, selecting a resource (Resource View). */
export async function openResource(file: string, key?: string): Promise<void> {
  if (key) reveals.set(file.toLowerCase(), key);
  await openWithDesigner(file, resourceViewType);
  if (key) Window.all.get(editorKey(resourceViewType, vscode.Uri.file(file)))?.schedule();
}

// ---- Resource View ----

interface ResourceViewState {
  project: string;
  files: {
    file: string;
    name: string;
    header?: string;
    error?: string;
    types: { type: string; label: string; resources: { key: string; id: string; language: string; line: number }[] }[];
  }[];
}

/** .rc files of a project (ResourceCompile items, else .rc files of the project folder). */
export function resourceScripts(files: { path: string; kind: string }[]): string[] {
  return files.filter(f => f.kind === 'ResourceCompile' || /\.rc$/i.test(f.path) && f.kind !== 'Folder').map(f => f.path)
    .filter((f, i, all) => all.findIndex(o => same(o, f)) === i);
}

function viewSpec(explorer: SolutionExplorer, solution: string, project: string): WindowSpec<ResourceViewState> {
  return {
    page: 'resourceView',
    strings: {
      title: l10n.t('Resource View'), noScripts: l10n.t('This project has no resource script (.rc).'), stringTable: l10n.t('String Table'),
      open: l10n.t('Open'), goToSource: l10n.t('Go to Source'), openHeader: l10n.t('Open resource.h'), filter: l10n.t('Filter'),
      missing: l10n.t('The file {0} was not found.')
    },
    async load() {
      const evaluation = await explorer.evaluation(solution, project);
      const files = resourceScripts(evaluation.files).map(file => {
        const text = textOf(file);
        if (text === undefined) return { file, name: path.basename(file), types: [], error: l10n.t('The file {0} was not found.', path.basename(file)) };
        try {
          const script = parseResourceScript(text);
          const header = headerOf(file, script);
          const described = describe(file, text, header ? textOf(header) : undefined, false);
          const types = new Map<string, ResourceViewState['files'][number]['types'][number]>();
          const add = (type: string, label: string, resource: { key: string; id: string; language: string; line: number }) => {
            if (!types.has(type)) types.set(type, { type, label, resources: [] });
            types.get(type)!.resources.push(resource);
          };
          for (const r of described.resources) {
            add(r.type, r.typeLabel, { key: r.key, id: r.id, language: r.languageName, line: r.line });
          }
          for (const table of described.stringTables) {
            add('STRINGTABLE', typeLabels.STRINGTABLE, {
              key: `STRINGTABLE::${table.language}`, id: typeLabels.STRINGTABLE, language: table.languageName,
              line: script.resources.find(r => r.type === 'STRINGTABLE' && languageKey(r.language) === table.language)?.line ?? 1
            });
          }
          return {
            file, name: path.basename(file), header: header && fs.existsSync(header) ? header : undefined,
            types: [...types.values()].sort((a, b) => a.label.localeCompare(b.label))
          };
        } catch (error) {
          return { file, name: path.basename(file), types: [], error: error instanceof Error ? error.message : String(error) };
        }
      });
      return { project: path.basename(project), files };
    },
    actions: {
      open: ({ file, key }: { file: string; key?: string }) => openResource(file, key),
      source: ({ file, line }: { file: string; line: number }) => showSource(file, Math.max(0, line - 1))
    },
    free: ['open', 'source']
  };
}

/** Opens the Resource View of a C++ project (or of the project of a .rc file). */
export async function openResourceView(explorer: SolutionExplorer, target: Target | undefined): Promise<Window<ResourceViewState>> {
  let solution = target?.solution;
  let project = target?.project;
  if ((!project || !solution) && target?.file) {
    const owner = await ownerOf(explorer, target.file);
    solution = owner?.solution;
    project = owner?.project;
  }
  if (!solution || !project) throw new Error(l10n.t('Select a project in Solution Explorer.'));
  const key = `resourceView:${project.toLowerCase()}`;
  const existing = Window.all.has(key);
  const window = Window.open(key, l10n.t('Resource View - {0}', path.basename(project, path.extname(project))), explorer, viewSpec(explorer, solution, project));
  if (!existing && window.panel) {
    const directory = path.dirname(project);
    const related = (uri: vscode.Uri) => uri.scheme === 'file' && /\.(rc|h)$/i.test(uri.fsPath) && isUnder(uri.fsPath, directory);
    const subscriptions = [
      vscode.workspace.onDidChangeTextDocument(event => related(event.document.uri) && event.contentChanges.length && window.schedule()),
      vscode.workspace.onDidSaveTextDocument(document => related(document.uri) && window.schedule())
    ];
    window.panel.onDidDispose(() => subscriptions.forEach(s => s.dispose()));
  }
  return window;
}

/** "Open With Resource Editor" on a .rc file, or on a C++ project (its first resource script). */
export async function openResourceEditor(explorer: SolutionExplorer, target: Target | undefined): Promise<void> {
  let file = target?.file && /\.rc$/i.test(target.file) ? target.file : undefined;
  if (!file && target?.project && target.solution) {
    const scripts = resourceScripts((await explorer.evaluation(target.solution, target.project)).files).filter(f => fs.existsSync(f));
    if (scripts.length > 1) {
      const pick = await vscode.window.showQuickPick(scripts.map(s => ({ label: path.basename(s), description: s, file: s })), { placeHolder: l10n.t('Select a resource script') });
      file = pick?.file;
      if (!file) return;
    } else file = scripts[0];
  }
  if (!file) throw new Error(l10n.t('This project has no resource script (.rc).'));
  await openResource(file);
}
