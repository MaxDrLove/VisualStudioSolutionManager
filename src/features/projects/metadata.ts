// Project Metadata Editor: all the metadata of the selected project items (files in the tree, several at once): the
// evaluated custom metadata with where each one is defined in the project file, and the read-only well-known
// metadata (FullPath, Filename, ModifiedTime...). Metadata are added, edited, renamed or removed on every checked
// item in one edit; the project file formatting is preserved.
import * as path from 'node:path';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { msbuildNameError } from '../../core/ProjectModel';
import { edit, openAt, ProjectContext, query, windowKey } from './common';
import { l10n } from '../../core/l10n';

interface MetadataInfo {
  file: string;
  items: {
    file: string; type: string; identity: string; imported: boolean; definingProject: string | null;
    evaluated: Record<string, string>; wellKnown: Record<string, string>;
    defined: { name: string; value: string; condition: string | null; operation: string; attribute: boolean; line: number }[];
  }[];
  missing: string[];
  reserved: string[];
  wellKnown: string[];
}

// Files shown by each metadata window (a command run on another selection replaces them).
const selections = new Map<string, { files: string[]; id: number }>();
let selectionId = 0;

export async function openItemMetadata(explorer: SolutionExplorer, context: ProjectContext, files: string[]): Promise<Window> {
  if (!files.length) throw new Error(l10n.t('Select one or more files of the project.'));
  const key = windowKey('itemMetadata', context);
  selections.set(key, { files, id: ++selectionId });
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    await existing.reload();
    return existing;
  }
  let reserved: string[] = [];
  return Window.open(key, l10n.t('Item Metadata — {0}', context.name), explorer, {
    page: 'itemMetadata',
    strings: {
      title: l10n.t('Item Metadata'), items: l10n.t('Items'), applyTo: l10n.t('Apply changes to the checked items.'),
      metadata: l10n.t('Metadata'), name: l10n.t('Name'), value: l10n.t('Value'), definedIn: l10n.t('Defined'),
      different: l10n.t('(different values)'), notSet: l10n.t('(not set)'), inProject: l10n.t('Project file, line {0}'),
      condition: l10n.t('if {0}'), inherited: l10n.t('Inherited (item definition, SDK or import)'), add: l10n.t('Add Metadata...'),
      edit: l10n.t('Edit...'), remove: l10n.t('Remove'), addTitle: l10n.t('Add metadata'), editTitle: l10n.t('Edit metadata {0}'),
      nameLabel: l10n.t('Name:'), valueLabel: l10n.t('Value:'), removeConfirm: l10n.t('Remove the metadata {0} from {1} item(s)?'),
      removeDetail: l10n.t('The value defined in the project file is removed; an inherited value may still apply.'),
      wellKnown: l10n.t('Well-known metadata (read-only)'), imported: l10n.t('Defined in {0}; changes are written to the project file.'),
      importedTag: l10n.t('Imported'),
      missing: l10n.t('Not project items: {0}'), noMetadata: l10n.t('No custom metadata.'), noItems: l10n.t('No item checked.'),
      invalidName: l10n.t('"{0}" is not a valid MSBuild name (letters, digits, _ and -; no leading digit).'),
      reservedName: l10n.t('"{0}" is a reserved or well-known metadata name and cannot be set.'), exists: l10n.t('"{0}" already exists.'),
      saved: l10n.t('Metadata {0} updated.'), removed: l10n.t('Metadata {0} removed.')
    },
    load: async () => {
      const selection = selections.get(key)!;
      const info = await query<MetadataInfo>(explorer, context, 'projectMetadata', { files: selection.files });
      reserved = [...info.reserved, ...info.wellKnown];
      const directory = path.dirname(context.project);
      return {
        ...info, name: context.name, selection: selection.id,
        items: info.items.map(item => ({ ...item, relative: path.relative(directory, item.file).replace(/\\/g, '/') })),
        missing: info.missing.map(file => path.relative(directory, file))
      };
    },
    actions: {
      set: async ({ items, name, value, previous }: { items: { file: string; type: string }[]; name: string; value: string | null; previous?: string }) => {
        if (!items?.length) throw new Error(l10n.t('No item checked.'));
        const problem = msbuildNameError(name ?? '', [], reserved);
        if (problem) throw new Error(problem);
        return edit(explorer, context, 'projectSetMetadata', { items, name: name.trim(), value, previous: previous || undefined });
      },
      open: async ({ line }: { line?: number }) => openAt(context.project, line),
      close: () => CLOSE
    },
    free: ['open', 'close']
  });
}
