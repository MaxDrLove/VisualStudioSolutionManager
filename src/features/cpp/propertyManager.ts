// Property Manager: the property sheets (.props) each configuration of a C++ project imports, like Visual Studio's
// Property Manager window. Add Existing / Add New Property Sheet, Remove, Move Up / Move Down (precedence) and Open,
// applied to one or several configurations at once. Edits go through core/Features/Cpp/CppPropertySheets.cs.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { cppEdit, cppRead, lower, openFile, projectName, reveal } from './common';

export interface SheetInfo {
  project: string;
  path: string | null;
  exists: boolean;
  user?: boolean;
  condition?: string | null;
  children: SheetInfo[];
}

export interface PropertySheets {
  project: string;
  configurations: { name: string; configuration: string; platform: string; sheets: SheetInfo[] }[];
}

export async function openPropertyManager(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `cppPropertyManager:${lower(project)}`;
  const existing = reveal(key);
  if (existing) return existing;
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  const edit = (data: Record<string, unknown>, files: string[] = []) =>
    cppEdit(explorer, solution, 'cppEditPropertySheets', project, data, files, l10n.t('Updating property sheets...'));
  return Window.open(key, l10n.t('Property Manager - {0}', name), explorer, {
    page: 'cppPropertyManager',
    strings: {
      title: l10n.t('Property Manager - {0}', name), addExisting: l10n.t('Add Existing Property Sheet...'),
      addNew: l10n.t('Add New Property Sheet...'), remove: l10n.t('Remove'), moveUp: l10n.t('Move Up'), moveDown: l10n.t('Move Down'),
      open: l10n.t('Open'), refresh: l10n.t('Refresh'), applyTo: l10n.t('Apply to the checked configurations ({0})', '{0}'),
      noSheets: l10n.t('No property sheets.'), missing: l10n.t('(not found)'), userSheet: l10n.t('user'),
      selectHint: l10n.t('Select a configuration or a property sheet.'), path: l10n.t('Path'), importedAs: l10n.t('Imported as'),
      condition: l10n.t('Condition'), importedBy: l10n.t('Imported by'), configuration: l10n.t('Configuration'), platform: l10n.t('Platform'),
      precedence: l10n.t('Sheets are listed by precedence: the top sheet overrides the ones below it.'),
      newTitle: l10n.t('Add New Property Sheet'), sheetName: l10n.t('Name'), sheetFolder: l10n.t('Location'), add: l10n.t('Add'),
      invalidName: l10n.t('Enter a file name ending with .props.'), confirmRemove: l10n.t('Remove {0} from {1} configuration(s)?', '{0}', '{1}'),
      removeDetail: l10n.t('The file is not deleted.'), nested: l10n.t('Imported by this sheet'), noConfigurations: l10n.t('The project has no configurations.')
    },
    load: () => cppRead<PropertySheets>(explorer, solution, 'cppPropertySheets', project).then(state => ({ ...state, name, directory })),
    actions: {
      // `file` comes from tests or other commands; without it the user picks the sheet.
      addExisting: async ({ file, configurations }: { file?: string; configurations: string[] }) => {
        let sheet = file;
        if (!sheet) {
          const picked = await vscode.window.showOpenDialog({
            title: l10n.t('Add Existing Property Sheet'), canSelectMany: false, defaultUri: vscode.Uri.file(directory),
            filters: { [l10n.t('Property Sheets')]: ['props'] }
          });
          if (!picked?.length) return undefined;
          sheet = picked[0].fsPath;
        }
        return edit({ operation: 'add', sheet: path.resolve(directory, sheet), configurations });
      },
      addNew: async ({ file, configurations }: { file: string; configurations: string[] }) => {
        const sheet = path.resolve(directory, file);
        return edit({ operation: 'create', sheet, configurations }, [sheet]);
      },
      remove: ({ sheet, configurations }: { sheet: string; configurations: string[] }) => edit({ operation: 'remove', project: sheet, configurations }),
      move: ({ sheet, configurations, direction }: { sheet: string; configurations: string[]; direction: 'up' | 'down' }) =>
        edit({ operation: direction === 'up' ? 'up' : 'down', project: sheet, configurations }),
      open: ({ file }: { file: string }) => openFile(file),
      refresh: () => explorer.refresh()
    },
    free: ['open', 'refresh']
  });
}
