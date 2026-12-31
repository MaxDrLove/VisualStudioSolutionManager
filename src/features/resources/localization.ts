// Localization Manager: the strings of a base .resx (X.resx) side by side with its culture files (X.fr.resx,
// X.de-DE.resx...): missing and empty translations highlighted, cells edited in place (written to each culture file),
// Add Culture (creates X.<culture>.resx with the keys to translate), Remove Culture and per-culture completion.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { decodeResourceFile } from '../../core/ResourceScript';
import { cultureName, cultureOf, cultureResx, readResx, setEntry, setOrAddString } from '../../core/Resx';
import { Edit } from '../../core/SolutionParser';
import { applyEdit, checkSaved } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { openWithDesigner } from '../../windows/editors';
import { Window, WindowSpec } from '../../windows/Window';
import { editFile, ownerOf } from './common';
import { resxViewType } from './resx';

interface CultureState {
  culture: string;
  name: string;
  file: string;
  /** Value by key: undefined when the key is missing from the culture file. */
  values: Record<string, string>;
  translated: number;
  missing: number;
  empty: number;
  /** Keys of the culture file that the base file does not have. */
  extra: number;
  error?: string;
}

interface LocalizationState {
  file: string;
  name: string;
  keys: { name: string; value: string; comment: string }[];
  cultures: CultureState[];
  error?: string;
}

/** The base (neutral) file of a resource file: Strings.fr-FR.resx -> Strings.resx. */
export function baseResx(file: string): string {
  const culture = cultureOf(path.basename(file));
  return culture ? file.slice(0, file.length - '.resx'.length - culture.length - 1) + file.slice(-'.resx'.length) : file;
}

/** Culture files next to a base .resx, sorted by culture. */
export function cultureFiles(base: string): { culture: string; file: string }[] {
  const directory = path.dirname(base);
  const stem = path.basename(base, path.extname(base)).toLowerCase();
  let names: string[] = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  return names.flatMap(name => {
    const culture = cultureOf(name);
    return culture && name.slice(0, name.length - '.resx'.length - culture.length - 1).toLowerCase() === stem
      ? [{ culture, file: path.join(directory, name) }] : [];
  }).sort((a, b) => a.culture.localeCompare(b.culture));
}

/** Current text of a file: the open document (unsaved changes included) or the file on disk. */
function textOf(file: string): string {
  const document = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, file));
  return document ? document.getText() : decodeResourceFile(fs.readFileSync(file)).text;
}

/** Canonical culture name (fr-fr -> fr-FR), or undefined when it is not a valid culture. */
function canonicalCulture(value: string): string | undefined {
  try {
    const [culture] = Intl.getCanonicalLocales(value.trim());
    return culture && cultureOf(`x.${culture}.resx`) ? culture : undefined;
  } catch {
    return undefined;
  }
}

async function deleteFile(file: string): Promise<void> {
  try {
    await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
  } catch {
    await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: false });
  }
}

function spec(explorer: SolutionExplorer, base: string): WindowSpec<LocalizationState> {
  const locale = vscode.env.language;
  const fileOf = (culture: string) => {
    const found = cultureFiles(base).find(c => c.culture.toLowerCase() === culture.toLowerCase());
    if (!found) throw new Error(l10n.t('The culture {0} was not found.', culture));
    return found.file;
  };
  return {
    page: 'localization',
    strings: {
      title: l10n.t('Localization Manager'), name: l10n.t('Name'), neutral: l10n.t('Neutral (default)'), comment: l10n.t('Comment'),
      addCulture: l10n.t('Add Culture...'), removeCulture: l10n.t('Remove Culture'), open: l10n.t('Open'), culture: l10n.t('Culture'),
      culturePlaceholder: l10n.t('Culture name, e.g. fr, de-DE'), invalidCulture: l10n.t('"{0}" is not a valid culture name.'),
      cultureExists: l10n.t('The culture {0} already exists.'), confirmRemove: l10n.t('Delete {0}?'),
      confirmDetail: l10n.t('The culture file is deleted and removed from the project.'), delete: l10n.t('Delete'),
      completion: l10n.t('{0} of {1} translated ({2}%)'), missingCount: l10n.t('{0} missing'), emptyCount: l10n.t('{0} empty'),
      extraCount: l10n.t('{0} not in the neutral file'), missing: l10n.t('Missing translation'), emptyValue: l10n.t('Empty translation'),
      onlyMissing: l10n.t('Show only incomplete rows'), filter: l10n.t('Filter resources'), noCultures: l10n.t('No culture files yet: use Add Culture.'),
      noStrings: l10n.t('The neutral file has no strings.')
    },
    async load() {
      const name = path.basename(base);
      let keys: LocalizationState['keys'];
      try {
        keys = readResx(textOf(base)).filter(e => e.kind === 'string').map(e => ({ name: e.name, value: e.value, comment: e.comment }));
      } catch (error) {
        return { file: base, name, keys: [], cultures: [], error: error instanceof Error ? error.message : String(error) };
      }
      const cultures = cultureFiles(base).map(({ culture, file }): CultureState => {
        const state: CultureState = { culture, name: cultureName(culture, locale), file, values: {}, translated: 0, missing: 0, empty: 0, extra: 0 };
        try {
          const entries = readResx(textOf(file));
          for (const entry of entries) if (entry.kind === 'string') state.values[entry.name] = entry.value;
          for (const key of keys) {
            const value = state.values[key.name];
            if (value === undefined) state.missing++;
            else if (!value.trim()) state.empty++;
            else state.translated++;
          }
          state.extra = entries.filter(e => e.kind === 'string' && !keys.some(k => k.name === e.name)).length;
        } catch (error) {
          state.error = error instanceof Error ? error.message : String(error);
        }
        return state;
      });
      return { file: base, name, keys, cultures };
    },
    actions: {
      set: async ({ culture, name, value }: { culture: string; name: string; value: string }) => {
        if (!culture) await editFile(base, text => setEntry(text, name, 'value', value));
        else {
          const comment = readResx(textOf(base)).find(e => e.name === name)?.comment;
          await editFile(fileOf(culture), text => setOrAddString(text, name, value, comment || undefined));
        }
      },
      addCulture: async ({ culture: value }: { culture: string }) => {
        const culture = canonicalCulture(value);
        if (!culture) throw new Error(l10n.t('"{0}" is not a valid culture name.', value));
        if (cultureFiles(base).some(c => c.culture.toLowerCase() === culture.toLowerCase())) throw new Error(l10n.t('The culture {0} already exists.', culture));
        const file = base.slice(0, -'.resx'.length) + `.${culture}.resx`;
        const content = cultureResx(textOf(base));
        const owner = await ownerOf(explorer, base);
        if (owner && owner.evaluation.engine === 'msbuild') {
          const created = await applyEdit(explorer, owner.solution, { action: 'createFile', project: owner.project, file, item: 'EmbeddedResource', value: content } as Edit,
            [owner.project]);
          if (!created) throw new Error(l10n.t('Operation cancelled.'));
        } else fs.writeFileSync(file, content);
        return culture;
      },
      removeCulture: async ({ culture }: { culture: string }) => {
        const file = fileOf(culture);
        checkSaved([file]);
        const owner = await ownerOf(explorer, file);
        if (owner?.item) {
          const done = await applyEdit(explorer, owner.solution, { action: 'forgetFiles', project: owner.project, files: [file] } as Edit, [owner.project]);
          if (!done) throw new Error(l10n.t('Operation cancelled.'));
        }
        await deleteFile(file);
        explorer.refresh();
      },
      open: ({ culture }: { culture: string }) => openWithDesigner(culture ? fileOf(culture) : base, resxViewType)
    },
    free: ['set', 'open']
  };
}

/** Opens (or reveals) the Localization Manager of a .resx file (a culture file opens its base file). */
export function openLocalization(explorer: SolutionExplorer, file: string): Window<LocalizationState> {
  if (path.extname(file).toLowerCase() !== '.resx') throw new Error(l10n.t('Select a .resx file.'));
  const base = baseResx(file);
  if (!fs.existsSync(base)) throw new Error(l10n.t('The file "{0}" was not found.', base));
  const key = `localization:${base.toLowerCase()}`;
  const existing = Window.all.has(key);
  const window = Window.open(key, l10n.t('Localization Manager - {0}', path.basename(base)), explorer, spec(explorer, base));
  if (!existing && window.panel) {
    const stem = path.basename(base, '.resx').toLowerCase();
    const related = (uri: vscode.Uri) => uri.scheme === 'file' && same(path.dirname(uri.fsPath), path.dirname(base)) &&
      path.basename(uri.fsPath).toLowerCase().startsWith(stem + '.') && uri.fsPath.toLowerCase().endsWith('.resx');
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(base)), '*.resx'));
    const subscriptions = [
      watcher,
      watcher.onDidCreate(uri => related(uri) && window.schedule()),
      watcher.onDidDelete(uri => related(uri) && window.schedule()),
      watcher.onDidChange(uri => related(uri) && window.schedule()),
      vscode.workspace.onDidChangeTextDocument(event => related(event.document.uri) && event.contentChanges.length && window.schedule())
    ];
    window.panel.onDidDispose(() => subscriptions.forEach(s => s.dispose()));
  }
  return window;
}
