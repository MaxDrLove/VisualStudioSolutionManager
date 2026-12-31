// ResX designer (Visual Studio's Managed Resources Editor) for .resx files: strings grid (name, value, comment), other
// resources (images, icons, audio, files as ResXFileRef) with "Add Existing File" and previews, and the Access
// Modifier that selects the code generator (ResXFileCodeGenerator, PublicResXFileCodeGenerator or none) and writes
// the strongly typed Resources.Designer.cs / .vb like Visual Studio (regenerated when the .resx is saved).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { displayableImage, imageInfo } from '../../core/ResourceScript';
import {
  accessOf, addEntry, cultureOf, fileRefType, fileRefTypeFor, generateResourceClass, GeneratorOptions, nameWarning, propertyName, readResx,
  removeEntry, renameEntry, ResxEntry, resxGenerators, setEntry
} from '../../core/Resx';
import { Edit } from '../../core/SolutionParser';
import { applyEdit, checkSaved } from '../../ui';
import { isUnder, same, SolutionExplorer } from '../../views/SolutionExplorer';
import { WindowSpec } from '../../windows/Window';
import { dataUrl, eolOf, Owner, ownerOf, relativeFolder, setDocumentText, setItems, uniqueFile, writeGenerated } from './common';

export const resxViewType = 'drlove.resxEditor';

type Category = 'strings' | 'images' | 'icons' | 'audio' | 'files' | 'other';

interface EntryState {
  name: string;
  value: string;
  comment: string;
  category: Category;
  type: string;
  warning?: string;
  /** ResXFileRef: path relative to the .resx and whether the file exists. */
  path?: string;
  exists?: boolean;
  size?: number;
  preview?: string;
  dimensions?: string;
  excerpt?: string;
}

interface ResxState {
  file: string;
  name: string;
  project?: string;
  culture?: string;
  language?: string;
  access: 'internal' | 'public' | 'none';
  /** Whether a strongly typed class can be generated (C# or VB project, base culture). */
  generation: boolean;
  designer?: string;
  entries: EntryState[];
  error?: string;
}

const maxPreview = 2 * 1024 * 1024;
const byteArray = 'application/x-microsoft.net.object.bytearray.base64';

function categoryOf(entry: ResxEntry): Category {
  if (entry.kind === 'string') return 'strings';
  const type = (entry.kind === 'file' ? entry.fileRef!.type : entry.type ?? '').split(',')[0].trim();
  if (type === 'System.Drawing.Bitmap' || type === 'System.Drawing.Image') return 'images';
  if (type === 'System.Drawing.Icon') return 'icons';
  if (entry.kind === 'file') {
    if (type === 'System.IO.MemoryStream' || type === 'System.IO.UnmanagedMemoryStream') return 'audio';
    return 'files';
  }
  return 'other';
}

function preview(bytes: Uint8Array): { preview?: string; dimensions?: string } {
  const info = imageInfo(bytes);
  if (!info) return {};
  const dimensions = info.images.map(i => `${i.width} × ${i.height}${i.bits ? `, ${i.bits} bpp` : ''}`).join('; ');
  return { preview: dataUrl(displayableImage(bytes), info.mime), dimensions };
}

function entryState(entry: ResxEntry, directory: string): EntryState {
  const category = categoryOf(entry);
  const state: EntryState = {
    name: entry.name, value: entry.value, comment: entry.comment, category,
    type: (entry.kind === 'file' ? entry.fileRef!.type : entry.type ?? 'System.String').split(',')[0].trim(),
    warning: nameWarning(entry.name) ? l10n.t('"{0}" is not a valid identifier: the generated property is named {1}.', entry.name, propertyName(entry.name)) : undefined
  };
  if (entry.kind === 'file') {
    state.path = entry.fileRef!.path;
    const file = path.resolve(directory, entry.fileRef!.path);
    try {
      const stat = fs.statSync(file);
      state.exists = stat.isFile();
      state.size = stat.size;
      if (state.exists && stat.size <= maxPreview) {
        const bytes = fs.readFileSync(file);
        if (category === 'images' || category === 'icons') Object.assign(state, preview(bytes));
        else if (category === 'files' && /^System\.String$/.test(state.type)) state.excerpt = bytes.toString('utf8').replace(/^\uFEFF/, '').slice(0, 2000);
      }
    } catch {
      state.exists = false;
    }
  } else if (entry.kind === 'object' && entry.mimetype === byteArray && (category === 'images' || category === 'icons')) {
    try {
      const bytes = Buffer.from(entry.value.replace(/\s+/g, ''), 'base64');
      state.size = bytes.length;
      Object.assign(state, preview(bytes));
    } catch {
      // Not an image: no preview.
    }
  }
  return state;
}

// ---- Code generation ----

interface Generation {
  language: 'cs' | 'vb';
  designer: string;
  options: Omit<GeneratorOptions, 'isPublic'>;
}

/** Valid identifier part for namespaces and manifest resource names (MSBuild's MakeValidEverettIdentifier, simplified). */
const identifierPart = (part: string) => {
  const result = part.replace(/[^\p{L}\p{N}_]/gu, '_');
  return /^\p{N}/u.test(result) ? `_${result}` : result;
};

/** How Visual Studio generates the class of a .resx: designer file, namespace, class and manifest resource names. */
function generationOf(owner: Owner | undefined, file: string): Generation | undefined {
  if (!owner || cultureOf(path.basename(file))) return undefined;
  const language = owner.evaluation.language;
  if (language !== 'cs' && language !== 'vb') return undefined;
  const name = path.basename(file, path.extname(file));
  const output = owner.item?.metadata?.LastGenOutput;
  const designer = path.join(path.dirname(file), output && !/[\\/]/.test(output) ? output : `${name}.Designer.${language}`);
  const root = (owner.evaluation.properties.RootNamespace ?? '').trim();
  const folder = relativeFolder(owner.project, file);
  const folders = folder ? folder.split(/[\\/]+/).filter(Boolean).map(identifierPart) : [];
  const my = language === 'vb' && /^my project$/i.test(folder) && /^resources$/i.test(name);
  const className = propertyName(name, language);
  if (language === 'cs') {
    return {
      language, designer,
      options: { language, className, namespace: [root, ...folders].filter(Boolean).join('.'), baseName: [root, ...folders, name].filter(Boolean).join('.') }
    };
  }
  return { language, designer, options: { language, className: my ? 'Resources' : className, namespace: '', baseName: [root, name].filter(Boolean).join('.'), myResources: my } };
}

/** Regenerates the Designer file of a .resx that has a code generator (on save). Returns whether it was written. */
export async function regenerateResx(explorer: SolutionExplorer, file: string, text: string): Promise<boolean> {
  const owner = await ownerOf(explorer, file);
  const access = accessOf(owner?.item?.metadata?.Generator);
  const generation = generationOf(owner, file);
  if (access === 'none' || !generation) return false;
  return writeGenerated(generation.designer, generateResourceClass(readResx(text),
    { ...generation.options, isPublic: access === 'public', eol: eolOf(generation.designer) }));
}

async function setAccess(explorer: SolutionExplorer, document: vscode.TextDocument, value: 'internal' | 'public' | 'none'): Promise<void> {
  const file = document.uri.fsPath;
  const owner = await ownerOf(explorer, file);
  if (!owner) throw new Error(l10n.t('The file is not part of a project.'));
  const generation = generationOf(owner, file);
  if (!generation) throw new Error(l10n.t('Code generation is not available for this file.'));
  const designer = generation.designer;
  if (value === 'none') {
    checkSaved([designer]);
    const compiled = owner.evaluation.files.some(f => f.kind === 'Compile' && same(f.path, designer));
    await setItems(explorer, owner.solution, owner.project, [
      { file, type: owner.item?.kind ?? 'EmbeddedResource', metadata: { Generator: null, LastGenOutput: null } },
      ...compiled ? [{ file: designer, type: 'Compile', forget: true }] : []
    ]);
    if (fs.existsSync(designer)) fs.rmSync(designer);
    explorer.refresh();
    return;
  }
  writeGenerated(designer, generateResourceClass(readResx(document.getText()),
    { ...generation.options, isPublic: value === 'public', eol: eolOf(designer) }));
  const generator = value === 'public' ? resxGenerators.public : generation.options.myResources ? resxGenerators.vbMy : resxGenerators.internal;
  await setItems(explorer, owner.solution, owner.project, [
    { file, type: owner.item?.kind ?? 'EmbeddedResource', metadata: { Generator: generator, LastGenOutput: path.basename(designer) }, ensure: true },
    { file: designer, type: 'Compile', metadata: { DesignTime: 'True', AutoGen: 'True', DependentUpon: path.basename(file) }, ensure: true }
  ]);
}

// ---- Designer ----

function checkName(entries: ResxEntry[], name: string, except?: string): void {
  if (!name.trim()) throw new Error(l10n.t('The resource name cannot be empty.'));
  if (entries.some(e => e.name !== except && e.name.toLowerCase() === name.toLowerCase())) throw new Error(l10n.t('The resource name "{0}" already exists.', name));
}

/** Resource name for a file added with "Add Existing File": its base name made valid and unique, like VS. */
function resourceName(entries: { name: string }[], file: string): string {
  const stem = identifierPart(path.basename(file, path.extname(file))) || 'Resource';
  for (let i = 0; ; i++) {
    const name = i ? `${stem}${i}` : stem;
    if (!entries.some(e => e.name.toLowerCase() === name.toLowerCase())) return name;
  }
}

const dialogFilters = (): Record<Exclude<Category, 'strings' | 'other'>, Record<string, string[]>> => ({
  images: { [l10n.t('Images')]: ['png', 'bmp', 'gif', 'jpg', 'jpeg', 'tif', 'tiff', 'emf', 'wmf'], [l10n.t('All Files')]: ['*'] },
  icons: { [l10n.t('Icons')]: ['ico'], [l10n.t('All Files')]: ['*'] },
  audio: { [l10n.t('Audio')]: ['wav'], [l10n.t('All Files')]: ['*'] },
  files: { [l10n.t('All Files')]: ['*'] }
});

/** Adds files as ResXFileRef resources; files outside the project are copied to its Resources folder like VS. */
async function addFiles(explorer: SolutionExplorer, document: vscode.TextDocument, category: Category): Promise<string[]> {
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: true, title: l10n.t('Add existing file to resources'),
    filters: dialogFilters()[category as keyof ReturnType<typeof dialogFilters>] ?? dialogFilters().files
  });
  if (!uris?.length) return [];
  const file = document.uri.fsPath;
  const owner = await ownerOf(explorer, file);
  const root = owner ? path.dirname(owner.project) : path.dirname(file);
  let text = document.getText();
  const names: string[] = [];
  const copies: string[] = [];
  for (const uri of uris) {
    let source = uri.fsPath;
    if (!isUnder(source, root)) {
      const target = uniqueFile(path.join(root, 'Resources'), path.basename(source, path.extname(source)), path.extname(source));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      copies.push(target);
      source = target;
    }
    const kind = fileRefTypeFor(path.extname(source));
    const name = resourceName(readResx(text), source);
    const value = [path.relative(path.dirname(file), source), kind.type, kind.encoding].filter(Boolean).join(';');
    text = addEntry(text, { name, value, type: fileRefType });
    names.push(name);
  }
  await setDocumentText(document, text);
  // SDK-style projects include the copies by default (None items); legacy projects list them explicitly, like VS.
  if (owner && copies.length && !owner.evaluation.sdkStyle && owner.evaluation.engine === 'msbuild') {
    await applyEdit(explorer, owner.solution, { action: 'includeFiles', project: owner.project, files: copies, item: 'None' } as Edit, [owner.project]);
  }
  return names;
}

export function resxEditor(explorer: SolutionExplorer) {
  return (document: vscode.TextDocument): WindowSpec<ResxState> => {
    const file = document.uri.fsPath;
    const entries = () => readResx(document.getText());
    const edit = (transform: (text: string) => string) => setDocumentText(document, transform(document.getText()));
    return {
      page: 'resxEditor',
      strings: {
        strings: l10n.t('Strings'), images: l10n.t('Images'), icons: l10n.t('Icons'), audio: l10n.t('Audio'), files: l10n.t('Files'), other: l10n.t('Other'),
        name: l10n.t('Name'), value: l10n.t('Value'), comment: l10n.t('Comment'), type: l10n.t('Type'), path: l10n.t('File'), size: l10n.t('Size'),
        addString: l10n.t('Add String'), addFile: l10n.t('Add Existing File...'), remove: l10n.t('Remove Resource'), open: l10n.t('Open'),
        accessModifier: l10n.t('Access Modifier:'), internal: l10n.t('Internal'), friend: l10n.t('Friend'), public: l10n.t('Public'),
        noCodeGeneration: l10n.t('No code generation'), newName: l10n.t('Type a name to add a string'), filter: l10n.t('Filter resources'),
        empty: l10n.t('The resource name cannot be empty.'), duplicate: l10n.t('The resource name "{0}" already exists.'),
        missing: l10n.t('File not found'), bytes: l10n.t('{0} bytes'), noPreview: l10n.t('No preview available.'),
        project: l10n.t('Project: {0}'), culture: l10n.t('Culture: {0}'), noProject: l10n.t('Not part of a project'),
        generated: l10n.t('Generated class: {0}'), notGenerated: l10n.t('Code generation is not available for this file.'),
        noResources: l10n.t('No resources of this type.'), audioHint: l10n.t('Audio resources cannot be played in the designer.'),
        invalidFile: l10n.t('The file cannot be read as a .resx file: {0}')
      },
      async load() {
        const owner = await ownerOf(explorer, file);
        const generation = generationOf(owner, file);
        const base = {
          file, name: path.basename(file), project: owner ? path.basename(owner.project) : undefined, culture: cultureOf(path.basename(file)),
          language: owner?.evaluation.language, access: accessOf(owner?.item?.metadata?.Generator), generation: !!generation,
          designer: generation ? path.basename(generation.designer) : undefined
        };
        try {
          return { ...base, entries: entries().map(e => entryState(e, path.dirname(file))) };
        } catch (error) {
          return { ...base, entries: [], error: error instanceof Error ? error.message : String(error) };
        }
      },
      actions: {
        add: async ({ name, value, comment }: { name: string; value?: string; comment?: string }) => {
          checkName(entries(), name);
          await edit(text => addEntry(text, { name: name.trim(), value: value ?? '', comment: comment || undefined }));
        },
        remove: async ({ names }: { names: string[] }) => {
          await edit(text => names.reduce((result, name) => removeEntry(result, name), text));
        },
        rename: async ({ name, newName }: { name: string; newName: string }) => {
          checkName(entries(), newName, name);
          await edit(text => renameEntry(text, name, newName.trim()));
        },
        set: async ({ name, field, value }: { name: string; field: 'value' | 'comment'; value: string }) => {
          await edit(text => setEntry(text, name, field, value));
        },
        addFile: ({ category }: { category: Category }) => addFiles(explorer, document, category),
        access: ({ value }: { value: 'internal' | 'public' | 'none' }) => setAccess(explorer, document, value),
        open: async ({ name }: { name: string }) => {
          const entry = entries().find(e => e.name === name);
          if (entry?.fileRef) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.resolve(path.dirname(file), entry.fileRef.path)));
        }
      },
      free: ['add', 'remove', 'rename', 'set', 'open']
    };
  };
}
