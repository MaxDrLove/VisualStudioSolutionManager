// Visual Studio's standard toolbar in the status bar: solution configuration (click to change), the startup project
// (Start Debugging) and Start Without Debugging, and Build Solution, which turns into Cancel Build while building.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { configurationLabel, same, SolutionExplorer } from './views/SolutionExplorer';
import { l10n } from './core/l10n';

export function registerStatusBar(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const item = (id: string, name: string, priority: number) => {
    const entry = vscode.window.createStatusBarItem(`drlove.${id}`, vscode.StatusBarAlignment.Left, priority);
    entry.name = name;
    context.subscriptions.push(entry);
    return entry;
  };
  const configuration = item('configuration', l10n.t('Dr.Love: Solution Configurations'), 60);
  const start = item('start', l10n.t('Dr.Love: Start Debugging'), 59);
  const run = item('run', l10n.t('Dr.Love: Start Without Debugging'), 58);
  const build = item('buildSolution', l10n.t('Dr.Love: Build Solution'), 57);
  const all = [configuration, start, run, build];
  configuration.command = 'drlove.selectConfiguration';
  run.command = 'drlove.runStartup';
  run.text = '$(run)';
  run.tooltip = l10n.t('Start Without Debugging (Ctrl+F5)');

  // Each update reads the solution asynchronously; only the latest one is applied.
  let version = 0;
  const update = async () => {
    const ticket = ++version;
    const solution = explorer.current;
    if (!solution || !vscode.workspace.getConfiguration('drlove').get<boolean>('statusBar', true)) {
      all.forEach(entry => entry.hide());
      return;
    }
    let info;
    try {
      info = await explorer.info(solution);
    } catch {
      if (ticket === version) all.forEach(entry => entry.hide());
      return;
    }
    if (ticket !== version) return;
    const settings = explorer.settings(solution);
    configuration.text = `$(gear) ${configurationLabel(settings.active ?? info.active)}`;
    configuration.tooltip = l10n.t('Solution Configurations — {0} (click to change)', path.basename(solution));
    const names = (settings.startup ?? []).map(entry =>
      info.projects.find(p => same(p.path, entry.project))?.name ?? path.basename(entry.project, path.extname(entry.project)));
    if (names.length) {
      start.text = `$(debug-start) ${names.length > 1 ? l10n.t('Multiple Startup Projects') : names[0]}`;
      start.tooltip = l10n.t('Start Debugging (F5): {0}', names.join(', '));
      start.command = 'drlove.debugStartup';
      run.show();
    } else {
      start.text = `$(debug-start) ${l10n.t('Select Startup Item...')}`;
      start.tooltip = l10n.t('Choose the project started by F5');
      start.command = 'drlove.chooseStartup';
      run.hide();
    }
    if (explorer.building) {
      build.text = `$(loading~spin) ${l10n.t('Building...')} $(debug-stop)`;
      build.tooltip = l10n.t('Cancel Build (Ctrl+Break)');
      build.command = 'drlove.cancelBuild';
    } else {
      build.text = `$(tools) ${l10n.t('Build')}`;
      build.tooltip = l10n.t('Build Solution (Ctrl+Shift+B)');
      build.command = 'drlove.buildSolution';
    }
    configuration.show();
    start.show();
    build.show();
  };
  explorer.onDidChangeState(() => void update(), undefined, context.subscriptions);
  explorer.onDidChangeTreeData(() => void update(), undefined, context.subscriptions);
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('drlove.statusBar')) void update();
  }));
  void update();
}
