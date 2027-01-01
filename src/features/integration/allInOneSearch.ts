// All-in-One Search (Ctrl+Q), like Visual Studio's: one box searches the files of the loaded solutions, the types and
// members of the workspace (workspace symbol providers of the language extensions: C#, C/C++...) and the commands of MS
// Solution Manager (features). Prefixes narrow the search: "f:" files, "t:" types, "m:" members, ">" or "/" features.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { parseSearchQuery, rankMatches, SearchScope, symbolCategory } from '../../core/SearchQuery';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';

type Item = vscode.QuickPickItem & { file?: string; symbol?: vscode.SymbolInformation; command?: string };

interface FileEntry { name: string; description: string; file: string; project: boolean }
interface Feature { id: string; title: string }

const limits = { files: 50, symbols: 100, features: 30 };
const symbolIcons: Record<number, string> = {
  1: 'symbol-module', 4: 'symbol-class', 5: 'symbol-method', 6: 'symbol-property', 7: 'symbol-field', 8: 'symbol-constructor',
  9: 'symbol-enum', 10: 'symbol-interface', 11: 'symbol-function', 12: 'symbol-variable', 13: 'symbol-constant',
  21: 'symbol-enum-member', 22: 'symbol-struct', 23: 'symbol-event', 24: 'symbol-operator'
};
const text = (value: string | { value: string } | undefined) => typeof value === 'string' ? value : value?.value ?? '';

/** Commands of the extension shown in the Command Palette, with their (translated) titles. */
function features(context: vscode.ExtensionContext): Feature[] {
  const contributes = (context.extension.packageJSON as {
    contributes: { commands: { command: string; title: string | { value: string } }[]; menus: { commandPalette?: { command: string; when?: string }[] } }
  }).contributes;
  const hidden = new Set((contributes.menus.commandPalette ?? []).filter(entry => entry.when === 'false').map(entry => entry.command));
  return contributes.commands.filter(c => !hidden.has(c.command) && c.command !== 'ms.allInOneSearch')
    .map(c => ({ id: c.command, title: text(c.title) }));
}

export function registerAllInOneSearch(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  context.subscriptions.push(vscode.commands.registerCommand('ms.allInOneSearch', async () => {
    const quickPick = vscode.window.createQuickPick<Item>();
    quickPick.title = l10n.t('All-in-One Search');
    quickPick.placeholder = l10n.t('Search files, types, members and features (f: files, t: types, m: members, > features)');
    quickPick.matchOnDescription = false;
    const files: FileEntry[] = [];
    const commands = features(context);
    let symbols: vscode.SymbolInformation[] = [];
    let symbolsFor = '';
    let gathering = true;
    let pending = 0;
    let hidden = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const closed = new Promise<void>(resolve => quickPick.onDidHide(() => { hidden = true; resolve(); }));
    const wanted = (scope: SearchScope, category: SearchScope) => scope === 'all' || scope === category;

    const render = () => {
      const { scope, text: query } = parseSearchQuery(quickPick.value);
      const items: Item[] = [];
      const section = (label: string, entries: Item[]) => {
        if (entries.length) items.push({ label, kind: vscode.QuickPickItemKind.Separator }, ...entries);
      };
      if (wanted(scope, 'files'))
        section(l10n.t('Files'), rankMatches(files, query, f => f.name, limits.files).map(f => ({
          label: `$(${f.project ? 'project' : 'file'}) ${f.name}`, description: f.description, file: f.file, alwaysShow: true
        })));
      for (const category of ['types', 'members'] as const)
        if (wanted(scope, category) && query && symbolsFor === query)
          section(category === 'types' ? l10n.t('Types') : l10n.t('Members'),
            rankMatches(symbols.filter(s => symbolCategory(s.kind) === category), query, s => s.name, limits.symbols).map(s => ({
              label: `$(${symbolIcons[s.kind] ?? 'symbol-misc'}) ${s.name}`,
              description: [s.containerName, `${path.basename(s.location.uri.fsPath)}:${s.location.range.start.line + 1}`].filter(Boolean).join(' · '),
              symbol: s, alwaysShow: true
            })));
      if (wanted(scope, 'features'))
        section(l10n.t('Features'), rankMatches(commands, query, c => c.title, limits.features).map(c => ({
          label: `$(symbol-event) ${c.title}`, description: c.id, command: c.id, alwaysShow: true
        })));
      quickPick.items = items;
      quickPick.busy = gathering || pending > 0;
    };

    // Types and members come from the workspace symbol providers, queried once the typing pauses.
    const querySymbols = async () => {
      if (hidden) return;
      const { scope, text: query } = parseSearchQuery(quickPick.value);
      const current = ++generation;
      if (!query || !(wanted(scope, 'types') || wanted(scope, 'members'))) return render();
      pending++;
      render();
      try {
        const found = await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', query);
        if (current === generation && !hidden) {
          symbols = (found ?? []).filter(s => s.location?.uri.scheme === 'file');
          symbolsFor = query;
        }
      } catch {
        // No symbol provider for this workspace: files and features only.
      } finally {
        pending--;
      }
      if (!hidden) render();
    };
    quickPick.onDidChangeValue(() => {
      render();
      clearTimeout(timer);
      timer = setTimeout(() => void querySymbols(), 250);
    });
    quickPick.onDidAccept(async () => {
      const choice = quickPick.selectedItems[0];
      quickPick.hide();
      if (choice?.command) await vscode.commands.executeCommand(choice.command);
      else if (choice?.symbol) {
        const { uri, range } = choice.symbol.location;
        await vscode.window.showTextDocument(uri, { selection: new vscode.Range(range.start, range.start) });
      } else if (choice?.file) {
        if (!/\.(sln|slnx|slnf)$/i.test(choice.file) && !files.find(f => f.file === choice.file)?.project &&
          fs.existsSync(choice.file) && fs.statSync(choice.file).isFile())
          await vscode.window.showTextDocument(vscode.Uri.file(choice.file), { preview: true });
        await explorer.reveal(choice.file, true);
      }
    });
    render();
    quickPick.show();

    // Files: solutions, solution items, projects and the items of the loaded projects of the workspace. A project of
    // several solutions is listed (and evaluated) once.
    const seen = new Set<string>();
    const evaluated = new Set<string>();
    const key = (file: string) => process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);
    const add = (entry: FileEntry) => {
      if (seen.has(key(entry.file))) return;
      seen.add(key(entry.file));
      files.push(entry);
    };
    for (const solution of await explorer.solutions()) {
      const info = await explorer.info(solution).catch(() => undefined);
      if (!info || hidden) continue;
      add({ name: path.basename(solution), description: path.dirname(solution), file: solution, project: true });
      const settings = explorer.settings(solution);
      for (const folder of info.folders)
        for (const file of folder.files) add({ name: path.basename(file), description: `${path.basename(solution)} · ${folder.path}`, file, project: false });
      for (const project of info.projects) {
        add({ name: path.basename(project.path), description: path.basename(solution), file: project.path, project: true });
        if (hidden || evaluated.has(key(project.path)) || !project.exists || settings.unloaded?.some(p => same(p, project.path)) ||
          !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.path))) continue;
        evaluated.add(key(project.path));
        const evaluation = await explorer.evaluation(solution, project.path).catch(() => undefined);
        for (const item of evaluation?.files ?? []) {
          if (item.kind === 'Folder') continue;
          const folder = path.posix.dirname(item.logicalPath);
          add({ name: path.posix.basename(item.logicalPath), description: `${project.name}${folder === '.' ? '' : ` · ${folder}`}`, file: item.path, project: false });
        }
        if (!hidden) render();
      }
    }
    gathering = false;
    if (!hidden) render();
    await closed;
    clearTimeout(timer);
    quickPick.dispose();
  }));
}
