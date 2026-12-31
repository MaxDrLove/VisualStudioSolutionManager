// Item Types editor: every project item grouped by item type (Compile, Content, EmbeddedResource, None, Page,
// ClCompile, ClInclude...) with search and type filters; the type of one or several items is changed in one edit, items
// are excluded or (with "Show all files") included. The "Custom Build Actions" tab declares and removes custom item
// types (<AvailableItemName Include="X" />), which then appear in every Build Action list.
import * as vscode from 'vscode';
import { applyEdit } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { msbuildNameError } from '../../core/ProjectModel';
import { edit, ProjectContext, query, windowKey } from './common';
import { l10n } from '../../core/l10n';

interface ItemTypesInfo {
  file: string;
  language: string;
  items: { type: string; path: string; logical: string; imported: boolean; exists: boolean; link: boolean; definedIn: string | null }[];
  types: { name: string; source: 'custom' | 'known' | 'available'; count: number }[];
  declared: string[];
  fileTypes: string[];
  extra: string[];
  engine: string;
}

// Types that cannot be used as Build Actions (MSBuild/SDK infrastructure items).
const reserved = ['AvailableItemName', 'ProjectCapability', 'PropertyPageSchema', 'Folder', 'Using', 'ProjectConfiguration',
  'SupportedTargetFramework', 'KnownFrameworkReference', 'Reference', 'ProjectReference', 'PackageReference', 'COMReference', 'FrameworkReference'];

const requests = new Map<string, { tab: string; id: number }>();
let requestId = 0;

export async function openItemTypes(explorer: SolutionExplorer, context: ProjectContext, tab: 'items' | 'buildActions'): Promise<Window> {
  const key = windowKey('itemTypes', context);
  requests.set(key, { tab, id: ++requestId });
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    await existing.reload();
    return existing;
  }
  let showAll = false;
  let info: ItemTypesInfo | undefined;
  const available = () => [...new Set([...(info?.types ?? []).map(t => t.name), ...(info?.fileTypes ?? [])])];
  const retype = async ({ files, type }: { files: string[]; type: string }) => {
    if (!files?.length) throw new Error(l10n.t('Select one or more items.'));
    if (!available().some(t => t.toLowerCase() === type?.toLowerCase())) throw new Error(l10n.t('Unknown item type: {0}', type));
    return applyEdit(explorer, context.solution, { action: 'setItemType', project: context.project, files, item: type }, files,
      { title: l10n.t('Changing the item type...') });
  };
  return Window.open(key, l10n.t('Item Types — {0}', context.name), explorer, {
    page: 'itemTypes',
    strings: {
      title: l10n.t('Item Types'), items: l10n.t('Items by type'), buildActions: l10n.t('Custom Build Actions'),
      search: l10n.t('Search items'), allTypes: l10n.t('All item types'), showAll: l10n.t('Show all files'),
      notIncluded: l10n.t('Not in the project'), selectGroup: l10n.t('Select all {0} items'), item: l10n.t('Item'), type: l10n.t('Item type'),
      imported: l10n.t('Imported'), importedFrom: l10n.t('Defined in {0}; changes are written to the project file.'), missing: l10n.t('Missing'), link: l10n.t('Link'),
      selected: l10n.t('{0} item(s) selected'), noSelection: l10n.t('Select items with the check boxes (several at once for bulk changes).'),
      changeTo: l10n.t('Change item type to:'), change: l10n.t('Change Type'), exclude: l10n.t('Exclude From Project'), include: l10n.t('Include In Project'),
      excludeConfirm: l10n.t('Exclude {0} item(s) from the project?'), excludeDetail: l10n.t('Files are kept on disk.'),
      clear: l10n.t('Clear Selection'), open: l10n.t('Open'), none: l10n.t('No items.'), changed: l10n.t('Item type changed to {0}.'),
      typesTitle: l10n.t('Available item types (Build Actions)'), source: l10n.t('Source'), count: l10n.t('Items'),
      custom: l10n.t('Custom (AvailableItemName in this project)'), known: l10n.t('Built-in'), availableSource: l10n.t('Imported AvailableItemName'),
      newType: l10n.t('New build action:'), newTypePlaceholder: l10n.t('e.g. MyAsset'), add: l10n.t('Add'), remove: l10n.t('Remove'),
      inUse: l10n.t('Used by {0} item(s): change their item type first.'),
      buildActionsHint: l10n.t('Custom build actions are declared with <AvailableItemName Include="Name" />. They appear in the Build Action lists of the Properties window and of this editor; targets can process the items (@(Name)).'),
      added: l10n.t('Build action {0} added.'), removed: l10n.t('Build action {0} removed.'), engine: l10n.t('Evaluated by {0}')
    },
    load: async () => {
      info = await query<ItemTypesInfo>(explorer, context, 'projectItemTypes', { showAll });
      return { ...info, name: context.name, showAll, available: available(), request: requests.get(key) };
    },
    actions: {
      setType: retype,
      exclude: async ({ files }: { files: string[] }) => {
        if (!files?.length) throw new Error(l10n.t('Select one or more items.'));
        return applyEdit(explorer, context.solution, { action: 'removeFile', project: context.project, files }, files);
      },
      include: async ({ files }: { files: string[] }) => {
        if (!files?.length) throw new Error(l10n.t('Select one or more items.'));
        // Files excluded from a default glob by a Remove item get it dropped; the others are added as items.
        const { pending } = await edit<{ pending: string[] }>(explorer, context, 'projectRestoreItems', { files });
        if (!pending.length) return undefined;
        return applyEdit(explorer, context.solution, { action: 'includeFiles', project: context.project, files: pending }, pending);
      },
      showAll: ({ value }: { value: boolean }) => { showAll = !!value; },
      addType: async ({ name }: { name: string }) => {
        const value = (name ?? '').trim();
        const problem = msbuildNameError(value, available(), reserved);
        if (problem) throw new Error(problem);
        await edit(explorer, context, 'projectAddItemType', { name: value });
        return value;
      },
      removeType: async ({ name }: { name: string }) => {
        await edit(explorer, context, 'projectRemoveItemType', { name });
        return name;
      },
      open: async ({ file }: { file: string }) => {
        await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
      },
      close: () => CLOSE
    },
    free: ['open', 'close', 'showAll']
  });
}
