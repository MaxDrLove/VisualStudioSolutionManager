// Open With... (Visual Studio's Open With dialog) on the files of Solution Explorer: VS Code's text editor, the XML and
// JSON text editors, the custom editors and notebooks of the installed extensions whose file patterns match the file,
// Visual Studio (Windows), the system's default program, and programs added to the list (Add Program...). The button of
// an editor makes it the default one for the file extension, like "Set as Default" in Visual Studio
// (workbench.editorAssociations for editors, files.associations for the XML and JSON text editors).
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { globToRegExp } from '../../core/EditorConfig';
import { l10n } from '../../core/l10n';
import { SharedValue } from '../../core/SharedState';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { registerFeature } from '../registry';

const programsKey = 'ms.openWithPrograms';

/** Whether a `filenamePattern` of a custom editor or notebook selector applies to `file` (case-insensitive). */
export function selectorMatches(pattern: string, file: string): boolean {
  try {
    return globToRegExp(pattern.toLowerCase()).test(file.replace(/\\/g, '/').toLowerCase());
  } catch {
    return false;
  }
}

/** Key of the settings associating an editor or a language with the files of the same kind: `*.ext`, else the name. */
export function associationKey(file: string): string {
  const name = path.basename(file);
  const extension = path.extname(name);
  return extension && extension !== name ? `*${extension}` : name;
}

interface Contribution { viewType?: string; type?: string; displayName?: string; selector?: { filenamePattern?: string }[] }

type Association = { section: 'workbench.editorAssociations' | 'files.associations'; value: string };
type Item = vscode.QuickPickItem & { open?: (uri: vscode.Uri) => Thenable<unknown> | Promise<unknown>; association?: Association; program?: string };

/** Starts `program` with the file, detached from VS Code; .app bundles go through `open -a` on macOS. */
function launch(program: string, file: string): Promise<void> {
  const [command, args] = process.platform === 'darwin' && /\.app$/i.test(program) ? ['open', ['-a', program, file]] : [program, [file]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: path.dirname(file), detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

const openAs = (language: string) => async (uri: vscode.Uri) => {
  const document = await vscode.languages.setTextDocumentLanguage(await vscode.workspace.openTextDocument(uri), language);
  await vscode.window.showTextDocument(document, { preview: false });
};

export function registerOpenWith(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const programList = new SharedValue<string[]>(context.globalState, programsKey, []);
  registerFeature(context, explorer, 'openWith', async target => {
    const node = target?.node;
    const file = node && ['file', 'solutionFile', 'extraFile', 'fsFile'].includes(node.kind) ? node.file : target?.file;
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(l10n.t('Select a file in Solution Explorer.'));
    const uri = vscode.Uri.file(file);
    const key = associationKey(file);
    const current = (section: Association['section']) => {
      const [first, ...rest] = section.split('.');
      return vscode.workspace.getConfiguration(first).get<Record<string, string>>(rest.join('.'))?.[key];
    };
    const isDefault = (association?: Association) => !!association && current(association.section) === association.value;
    const setDefault = { iconPath: new vscode.ThemeIcon('star-empty'), tooltip: l10n.t('Set as Default') };
    const resetDefault = { iconPath: new vscode.ThemeIcon('star-full'), tooltip: l10n.t('Reset Default') };
    const remove = { iconPath: new vscode.ThemeIcon('close'), tooltip: l10n.t('Remove from List') };

    const editors = (): Item[] => {
      const list: Item[] = [
        { label: l10n.t('Text Editor'), open: u => vscode.commands.executeCommand('vscode.openWith', u, 'default'),
          association: { section: 'workbench.editorAssociations', value: 'default' } },
        { label: l10n.t('XML (Text) Editor'), open: openAs('xml'), association: { section: 'files.associations', value: 'xml' } },
        { label: l10n.t('JSON Editor'), open: openAs('json'), association: { section: 'files.associations', value: 'json' } }
      ];
      const seen = new Set<string>();
      for (const extension of vscode.extensions.all) {
        const contributes = (extension.packageJSON as { contributes?: { customEditors?: Contribution[]; notebooks?: Contribution[] } }).contributes;
        for (const editor of [...contributes?.customEditors ?? [], ...contributes?.notebooks ?? []]) {
          const viewType = editor.viewType ?? editor.type;
          if (!viewType || seen.has(viewType) || !editor.selector?.some(s => s.filenamePattern && selectorMatches(s.filenamePattern, file))) continue;
          seen.add(viewType);
          list.push({
            label: editor.displayName?.startsWith('%') ? viewType : editor.displayName ?? viewType,
            detail: (extension.packageJSON as { displayName?: string }).displayName?.replace(/^%.*%$/, '') || extension.id,
            open: u => vscode.commands.executeCommand('vscode.openWith', u, viewType),
            association: { section: 'workbench.editorAssociations', value: viewType }
          });
        }
      }
      return list.map(item => ({ ...item, description: isDefault(item.association) ? l10n.t('Default') : undefined,
        buttons: [isDefault(item.association) ? resetDefault : setDefault] }));
    };
    const programs = (): string[] => programList.get();
    const fill = (quickPick: vscode.QuickPick<Item>) => {
      const separator = (label: string): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });
      quickPick.items = [
        separator(l10n.t('Editors')),
        ...editors(),
        separator(l10n.t('Programs')),
        ...process.platform === 'win32' ? [{ label: l10n.t('Visual Studio'), open: () => vscode.commands.executeCommand('ms.openInVisualStudio', node ?? target) }] : [],
        { label: l10n.t('Default Program'), detail: l10n.t('The program the system opens this kind of file with'), open: u => vscode.env.openExternal(u) },
        ...programs().map((program): Item => ({ label: path.basename(program), detail: program, program, buttons: [remove] })),
        { label: l10n.t('Add Program...'), iconPath: new vscode.ThemeIcon('add') }
      ];
    };

    const quickPick = vscode.window.createQuickPick<Item>();
    quickPick.title = l10n.t('Open With - {0}', path.basename(file));
    quickPick.placeholder = l10n.t('Choose the program to open this file with');
    fill(quickPick);
    quickPick.onDidTriggerItemButton(async ({ item, button }) => {
      if (item.program) await programList.set(programs().filter(p => !same(p, item.program)));
      else if (item.association) {
        const [first, ...rest] = item.association.section.split('.');
        const configuration = vscode.workspace.getConfiguration(first);
        const name = rest.join('.');
        const values = { ...configuration.inspect<Record<string, string>>(name)?.globalValue };
        if (button === resetDefault) delete values[key];
        else values[key] = item.association.value;
        await configuration.update(name, Object.keys(values).length ? values : undefined, vscode.ConfigurationTarget.Global);
      }
      fill(quickPick);
    });
    const choice = await new Promise<Item | undefined>(resolve => {
      quickPick.onDidAccept(() => {
        resolve(quickPick.selectedItems[0]);
        quickPick.hide();
      });
      quickPick.onDidHide(() => resolve(undefined));
      quickPick.show();
    });
    quickPick.dispose();
    if (!choice) return;
    if (choice.open) return choice.open(uri);
    let program = choice.program;
    if (!program) {
      const picked = await vscode.window.showOpenDialog({
        title: l10n.t('Add Program'), openLabel: l10n.t('Add Program'), canSelectMany: false,
        filters: process.platform === 'win32' ? { [l10n.t('Programs')]: ['exe', 'com'] } : undefined
      });
      if (!picked?.[0]) return;
      program = picked[0].fsPath;
      await programList.set([...programs().filter(p => !same(p, program)), program]);
    }
    await launch(program, file);
  }, false);
}
