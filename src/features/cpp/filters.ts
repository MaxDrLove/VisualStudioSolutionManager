// Filters editor: the filter tree of a C++ project (.vcxproj.filters) with each filter's Extensions (file masks),
// UniqueIdentifier, ParseFiles and SourceControlFiles; New / Rename / Delete / Move filters, move files between
// filters and "Sort files by extension masks". Edits go through core/Features/Cpp/CppFilters.cs (format preserved).
import { sortByMasks } from '../../core/CppAnalysis';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { cppEdit, cppRead, lower, openFile, projectName, reveal } from './common';

export interface FilterInfo {
  name: string;
  uniqueIdentifier?: string | null;
  extensions?: string | null;
  parseFiles?: string | null;
  sourceControlFiles?: string | null;
}

export interface FiltersState {
  project: string;
  path: string;
  exists: boolean;
  filters: FilterInfo[];
  files: { path: string; type: string; filter: string | null }[];
}

export type FilterOperation =
  | { op: 'create'; name: string; extensions?: string }
  | { op: 'rename'; name: string; to: string }
  | { op: 'move'; name: string; parent: string | null }
  | { op: 'delete'; name: string }
  | { op: 'set'; name: string; field: 'Extensions' | 'UniqueIdentifier' | 'ParseFiles' | 'SourceControlFiles'; value: string | null }
  | { op: 'assign'; files: { path: string; filter: string | null }[] };

export async function openFiltersEditor(explorer: SolutionExplorer, solution: string, project: string, select?: string): Promise<Window | undefined> {
  const key = `cppFilters:${lower(project)}`;
  const existing = reveal(key);
  if (existing) {
    if (select) await existing.send({ select });
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const read = () => cppRead<FiltersState>(explorer, solution, 'cppFilters', project);
  const edit = (operations: FilterOperation[]) => cppEdit(explorer, solution, 'cppEditFilters', project, { operations }, [], l10n.t('Updating filters...'));
  const window = Window.open(key, l10n.t('Filters - {0}', name), explorer, {
    page: 'cppFilters',
    strings: {
      title: l10n.t('Filters - {0}', name), newFilter: l10n.t('New Filter...'), rename: l10n.t('Rename...'), delete: l10n.t('Delete'),
      moveTo: l10n.t('Move To...'), sort: l10n.t('Sort Files by Extension Masks'), refresh: l10n.t('Refresh'), open: l10n.t('Open'),
      root: l10n.t('(project root)'), noFile: l10n.t('The project has no .filters file yet: it is created with the first filter.'),
      filterName: l10n.t('Filter name'), parent: l10n.t('Parent filter'), newTitle: l10n.t('New Filter'), renameTitle: l10n.t('Rename Filter'),
      moveTitle: l10n.t('Move Filter'), move: l10n.t('Move'), create: l10n.t('Create'), invalidName: l10n.t('Invalid filter name.'),
      exists: l10n.t('The filter "{0}" already exists.', '{0}'), confirmDelete: l10n.t('Delete filter "{0}"?', '{0}'),
      deleteDetail: l10n.t('Its sub-filters are deleted too; its files stay in the project, at the root.'),
      name: l10n.t('Name'), extensions: l10n.t('Extensions'), uniqueIdentifier: l10n.t('Unique Identifier'), parseFiles: l10n.t('Parse Files'),
      sourceControlFiles: l10n.t('Source Control Files'), filter: l10n.t('Filter'), file: l10n.t('File'), itemType: l10n.t('Item Type'),
      filesSelected: l10n.t('{0} files selected', '{0}'), moveFiles: l10n.t('Move the selected files to'), properties: l10n.t('Properties'),
      extensionsHelp: l10n.t('File extensions (cpp;c;cxx) or masks (*.txt) of the files Visual Studio adds to this filter.'),
      identifierHelp: l10n.t('GUID identifying the filter.'), invalidGuid: l10n.t('Enter a GUID, for example {0}.', '{01234567-89ab-cdef-0123-456789abcdef}'),
      sorted: l10n.t('{0} file(s) moved to the filter matching their extension.', '{0}'), nothingToSort: l10n.t('Every file is already in a filter matching its extension.'),
      selectHint: l10n.t('Select a filter or files (Ctrl+click to select several files).'), files: l10n.t('Files ({0})', '{0}'),
      yes: l10n.t('Yes'), no: l10n.t('No'), default: l10n.t('(default)')
    },
    load: async () => ({ ...await read(), name }),
    actions: {
      edit: ({ operations }: { operations: FilterOperation[] }) => edit(operations),
      // Moves files whose filter does not match their extension to the first filter whose Extensions match.
      sort: async () => {
        const state = await read();
        const changes = sortByMasks(state.filters, state.files);
        if (changes.length) await edit([{ op: 'assign', files: changes.map(c => ({ path: c.path, filter: c.filter })) }]);
        return changes.length;
      },
      open: ({ file }: { file: string }) => openFile(file),
      refresh: () => explorer.refresh()
    },
    free: ['open', 'refresh']
  });
  if (select) {
    await window.idle().catch(() => undefined);
    await window.send({ select });
  }
  return window;
}
