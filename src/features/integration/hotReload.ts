// Hot Reload, like Visual Studio's Start with Hot Reload and Apply Code Changes (Alt+F10), for .NET projects: dotnet watch
// from the installed .NET SDK builds and starts the startup projects (or a project from its context menu) in a terminal,
// applies saved code changes to the running app and restarts it for changes that cannot be applied. The compilation
// errors of a change go to the Problems panel and the status bar shows the state of the sessions. The dotnet watch
// process and its messages are handled by src/core/HotReload.ts.
import * as vscode from 'vscode';
import { askForStartup, profileFor } from '../../builds';
import { BuildMessage, parseBuildLine } from '../../core/BuildOutput';
import { WatchMessage, WatchOptions, WatchSession, WatchState } from '../../core/HotReload';
import { l10n } from '../../core/l10n';
import { Evaluation, Settings } from '../../core/SolutionParser';
import { currentSolution, need, register } from '../../ui';
import { isUnloaded, same, SolutionExplorer } from '../../views/SolutionExplorer';
import { setting, affects } from '../../renamed';

/** What sessions report to the feature: a change of state or problems, and their end. */
interface SessionHost {
  changed(): void;
  ended(session: HotReloadSession): void;
}

const labels: Record<WatchState, () => string> = {
  building: () => l10n.t('Building...'),
  running: () => l10n.t('Running'),
  applying: () => l10n.t('Applying code changes...'),
  applied: () => l10n.t('Code changes applied'),
  errors: () => l10n.t('Compilation errors'),
  restarting: () => l10n.t('Restarting...'),
  waiting: () => l10n.t('Waiting for a change to restart'),
  exited: () => l10n.t('Stopped')
};

/** A project started with Hot Reload: its dotnet watch process and the terminal that shows its output and takes its input. */
export class HotReloadSession {
  watch!: WatchSession;
  /** State shown in the status bar: the dotnet watch state, back to "running" a few seconds after "applied". */
  state: WatchState = 'building';
  /** Last lines of output, for troubleshooting and tests. */
  readonly output: string[] = [];
  /** Problems of the last build or code change that failed. */
  problems: BuildMessage[] = [];
  readonly terminal: vscode.Terminal;
  private readonly writer = new vscode.EventEmitter<string>();
  private readonly closer = new vscode.EventEmitter<void>();
  private opened = false;
  private pending = '';
  private input = '';
  private ended = false;
  private restartRequested = false;
  // The last attempt (build or change) ended: its problems stay listed until the next attempt reports its own.
  private attemptEnded = false;
  private appliedTimer?: NodeJS.Timeout;

  constructor(readonly solution: string, readonly project: string, readonly name: string, readonly options: WatchOptions,
    private readonly host: SessionHost, private warned: boolean) {
    const pty: vscode.Pseudoterminal = {
      onDidWrite: this.writer.event,
      onDidClose: this.closer.event,
      open: () => {
        this.opened = true;
        if (this.pending) this.writer.fire(this.pending);
        this.pending = '';
      },
      close: () => this.stop(),
      handleInput: data => this.type(data)
    };
    this.terminal = vscode.window.createTerminal({ name: l10n.t('Hot Reload: {0}', name), pty, iconPath: new vscode.ThemeIcon('flame') });
    this.start();
  }

  /** Ends the app and dotnet watch; the terminal closes. */
  stop(): void {
    this.restartRequested = false;
    this.watch.stop();
  }

  /** Stops the app and dotnet watch, then builds and starts them again in the same terminal. */
  restart(): void {
    if (this.ended) return;
    this.restartRequested = true;
    this.watch.stop();
  }

  private start(): void {
    this.state = 'building';
    this.problems = [];
    this.attemptEnded = false;
    this.watch = new WatchSession(this.options, {
      onData: text => this.print(text),
      onLine: (line, message) => this.line(line, message),
      onState: state => this.changed(state),
      onExit: code => this.exited(code),
      onError: error => this.end((error as NodeJS.ErrnoException).code === 'ENOENT' ? l10n.t('No .NET SDK was found.') : error.message)
    });
    this.watch.start();
  }

  private print(text: string): void {
    const data = text.replace(/\r?\n/g, '\r\n');
    if (this.opened) this.writer.fire(data);
    else this.pending += data;
  }

  // Keyboard input: the app reads whole lines, so the terminal echoes and edits the line until Enter. Ctrl+C stops.
  private type(data: string): void {
    if (this.ended) {
      this.closer.fire();
      return;
    }
    // Terminal escape sequences (arrow keys, focus reports...) are dropped.
    // eslint-disable-next-line no-control-regex
    for (const char of data.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[O\]]./g, '')) {
      if (char === '\x03') {
        this.stop();
        return;
      }
      if (char === '\r') {
        this.writer.fire('\r\n');
        this.watch.write(`${this.input}\n`);
        this.input = '';
      } else if (char === '\x7f' || char === '\b') {
        if (this.input) {
          this.input = [...this.input].slice(0, -1).join('');
          this.writer.fire('\b \b');
        }
      } else if (char >= ' ') {
        this.input += char;
        this.writer.fire(char);
      }
    }
  }

  private line(line: string, message: WatchMessage | undefined): void {
    this.output.push(line);
    if (this.output.length > 500) this.output.splice(0, this.output.length - 500);
    // Compiler errors: MSBuild output while dotnet watch builds, and dotnet watch messages for changes that do not compile.
    // The output of the running app is not parsed.
    const building = ['building', 'restarting', 'errors', 'waiting'].includes(this.watch.state);
    const problem = message ? message.diagnostic ? parseBuildLine(message.text, this.project) : undefined
      : building ? parseBuildLine(line, this.project) : undefined;
    if (problem) {
      if (this.attemptEnded) {
        this.problems = [];
        this.attemptEnded = false;
      }
      if (!this.problems.some(p => same(p.file, problem.file) && p.line === problem.line && p.column === problem.column && p.code === problem.code
        && p.message === problem.message)) this.problems.push(problem);
      this.host.changed();
    }
    if (message?.unsupported && !this.warned) {
      this.warned = true;
      void vscode.window.showWarningMessage(l10n.t('{0} does not support Hot Reload: saved changes restart the app. {1}', this.name, message.text));
    }
  }

  private changed(state: WatchState): void {
    clearTimeout(this.appliedTimer);
    if (state === 'errors' || state === 'waiting') this.attemptEnded = true;
    else {
      // A new build or change, or a success: the problems of the previous attempt are gone.
      this.problems = [];
      this.attemptEnded = false;
    }
    this.state = state;
    if (state === 'applied') {
      this.appliedTimer = setTimeout(() => {
        if (this.state !== 'applied') return;
        this.state = 'running';
        this.host.changed();
      }, 5000);
    }
    this.host.changed();
  }

  private exited(code: number | null): void {
    clearTimeout(this.appliedTimer);
    if (!this.restartRequested) {
      this.end(code === null ? undefined : l10n.t('dotnet watch exited with code {0}.', code));
      return;
    }
    this.restartRequested = false;
    this.print(`\n${l10n.t('Restarting {0}...', this.name)}\n`);
    this.start();
    this.host.changed();
  }

  // The session is over: it leaves the list; its terminal closes when it was stopped, or shows why it ended.
  private end(reason?: string): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.appliedTimer);
    this.problems = [];
    this.host.ended(this);
    if (reason === undefined) this.closer.fire();
    else this.print(`\n${reason} ${l10n.t('Press any key to close the terminal.')}\n`);
  }
}

/** Running Hot Reload sessions (exported for tests). */
export const hotReloadSessions: HotReloadSession[] = [];

// Why a project cannot start with Hot Reload, or undefined when it can.
function unsupported(name: string, evaluation: Evaluation): string | undefined {
  if (!['cs', 'vb', 'fs'].includes(evaluation.language)) return l10n.t('Hot Reload applies to .NET projects (C#, Visual Basic, F#): {0} is not one.', name);
  if (!evaluation.sdkStyle) return l10n.t('Hot Reload requires an SDK-style project: {0} is not one.', name);
  if (!evaluation.executable) return l10n.t('{0} does not produce an executable.', name);
  return undefined;
}

// The project configuration of the active solution configuration, its selected target framework when it has several,
// and its launch profile when dotnet run can use it (a "Project" profile).
function watchOptions(project: string, evaluation: Evaluation, settings: Settings): WatchOptions {
  const profile = profileFor(project, settings);
  return {
    project, configuration: evaluation.configuration, platform: evaluation.platform,
    framework: evaluation.targetFrameworks.length > 1 ? evaluation.targetFramework : undefined,
    launchProfile: profile?.commandName === 'Project' ? profile.name : undefined
  };
}

export function registerHotReload(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const diagnostics = vscode.languages.createDiagnosticCollection('ms.hotReload');
  const status = vscode.window.createStatusBarItem('ms.hotReload', vscode.StatusBarAlignment.Left, 57.5);
  status.name = l10n.t('MS: Hot Reload');
  status.command = 'ms.hotReloadApply';
  context.subscriptions.push(diagnostics, status, { dispose: () => [...hotReloadSessions].forEach(session => session.stop()) });

  // Problems of every session, each listed once.
  const publish = () => {
    const files = new Map<string, { uri: vscode.Uri; list: vscode.Diagnostic[] }>();
    for (const problem of hotReloadSessions.flatMap(session => session.problems)) {
      const uri = vscode.Uri.file(problem.file);
      const entry = files.get(uri.toString()) ?? { uri, list: [] };
      const position = new vscode.Position(problem.line, problem.column);
      const diagnostic = new vscode.Diagnostic(new vscode.Range(position, position.translate(0, 1)), problem.message,
        problem.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
      if (problem.code) diagnostic.code = problem.code;
      diagnostic.source = 'MS Hot Reload';
      if (!entry.list.some(d => d.message === diagnostic.message && d.range.isEqual(diagnostic.range) && d.code === diagnostic.code)) entry.list.push(diagnostic);
      files.set(uri.toString(), entry);
    }
    diagnostics.clear();
    for (const { uri, list } of files.values()) diagnostics.set(uri, list);
  };

  // The status bar shows the most important state of the sessions; the tooltip lists them all.
  const order: WatchState[] = ['errors', 'restarting', 'building', 'applying', 'waiting', 'applied', 'running', 'exited'];
  const update = () => {
    void vscode.commands.executeCommand('setContext', 'ms.hotReloadActive', hotReloadSessions.length > 0);
    if (!hotReloadSessions.length || !setting<boolean>('statusBar', true)) {
      status.hide();
      return;
    }
    const state = order.find(s => hotReloadSessions.some(session => session.state === s)) ?? 'running';
    status.text = `$(flame) ${labels[state]()}`;
    const tooltip = new vscode.MarkdownString(`**${l10n.t('Hot Reload')}**\n\n`, true);
    for (const session of hotReloadSessions) {
      tooltip.appendMarkdown('$(flame) ');
      tooltip.appendText(`${session.name} — ${labels[session.state]()}`);
      tooltip.appendMarkdown('\n\n');
    }
    tooltip.appendText(setting<boolean>('visualStudioKeybindings', true)
      ? l10n.t('Click to apply code changes (Alt+F10). Restart: Ctrl+Shift+F5. Stop: Shift+F5.') : l10n.t('Click to apply code changes.'));
    status.tooltip = tooltip;
    status.backgroundColor = state === 'errors' ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
    status.show();
  };
  const host: SessionHost = {
    changed: () => {
      publish();
      update();
    },
    ended: session => {
      const index = hotReloadSessions.indexOf(session);
      if (index >= 0) hotReloadSessions.splice(index, 1);
      publish();
      update();
    }
  };
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (affects(event, 'statusBar') || affects(event, 'visualStudioKeybindings')) update();
  }));

  // Starts the projects that support Hot Reload (.NET SDK-style executables); the others are reported and skipped.
  // A project that already runs with Hot Reload shows its terminal.
  const start = async (solution: string, projects: string[]) => {
    if (!await explorer.approve(solution)) return;
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    const ready: { project: string; name: string; options: WatchOptions; optimized: boolean }[] = [];
    const skipped: string[] = [];
    for (const project of projects) {
      const entry = info.projects.find(p => same(p.path, project));
      if (!entry) throw new Error(l10n.t('Startup project is not in the solution: {0}', project));
      if (isUnloaded(settings, entry)) throw new Error(l10n.t('Startup project is unloaded: {0}', entry.name));
      if (!await explorer.approve(project)) return;
      const evaluation = await explorer.evaluation(solution, project);
      const reason = unsupported(entry.name, evaluation);
      if (reason) skipped.push(reason);
      else ready.push({ project, name: entry.name, options: watchOptions(project, evaluation, settings), optimized: /^true$/i.test(evaluation.properties.Optimize ?? '') });
    }
    if (!ready.length) throw new Error(skipped.join(' '));
    if (setting<boolean>('saveBeforeBuild', true) &&
      vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled) && !await vscode.workspace.saveAll(false))
      throw new Error(l10n.t('Some files could not be saved. Operation cancelled.'));
    if (skipped.length) void vscode.window.showWarningMessage(skipped.join(' '));
    for (const entry of ready) {
      const running = hotReloadSessions.find(session => same(session.project, entry.project));
      if (running) {
        running.terminal.show(true);
        continue;
      }
      // dotnet watch 10 and later restart optimized apps for every change; dotnet watch 8 does not apply the changes at all.
      if (entry.optimized) {
        void vscode.window.showWarningMessage(l10n.t('{0} is built with optimizations in the {1} configuration: Hot Reload cannot apply code changes while it runs. Select a configuration without optimizations, such as Debug.',
          entry.name, entry.options.configuration ?? ''));
      }
      const session = new HotReloadSession(solution, entry.project, entry.name, entry.options, host, entry.optimized);
      hotReloadSessions.push(session);
      session.terminal.show(true);
    }
    update();
  };

  r('hotReloadStartup', async node => {
    const solution = await currentSolution(explorer, node);
    const entries = explorer.settings(solution).startup ?? [];
    if (!entries.length) return askForStartup(node);
    await start(solution, entries.map(entry => entry.project));
  });
  r('hotReloadProject', async node => {
    const target = need(node, 'project');
    await start(target.solution, [target.project!.path]);
  });
  // dotnet watch applies the changes of the files it watches when they are saved.
  r('hotReloadApply', async () => {
    if (!hotReloadSessions.length) throw new Error(l10n.t('No Hot Reload session is running.'));
    if (!vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled)) {
      vscode.window.setStatusBarMessage(l10n.t('No code changes to apply.'), 3000);
      return;
    }
    if (!await vscode.workspace.saveAll(false)) throw new Error(l10n.t('Some files could not be saved. Operation cancelled.'));
  }, false);
  r('hotReloadRestart', async () => hotReloadSessions.forEach(session => session.restart()), false);
  r('hotReloadStop', async () => [...hotReloadSessions].forEach(session => session.stop()), false);
  update();
}
