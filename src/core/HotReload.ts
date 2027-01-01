// Hot Reload of .NET projects (Visual Studio's Hot Reload) with `dotnet watch` from the installed SDK: the project is
// built and started, supported code edits are applied to the running app when their file is saved, and unsupported
// ("rude") edits restart it. This module holds the command line, the parsing of the dotnet watch messages (SDK 8 to 11)
// and the process session; the terminal, commands and status bar are in src/features/integration/hotReload.ts.
import { ChildProcess, spawn } from 'node:child_process';
import * as path from 'node:path';
import { stopProcessTree } from './Cli';

export interface WatchOptions {
  project: string;
  /** Project configuration (Debug, Release...). */
  configuration?: string;
  /** Project platform; Any CPU is the default platform of .NET projects and is not passed. */
  platform?: string;
  /** Target framework of a multi-targeting project. */
  framework?: string;
  /** Launch profile ("Project" kind) applied by dotnet run: arguments, environment variables, URLs and browser. */
  launchProfile?: string;
}

/**
 * Arguments of `dotnet` for a Hot Reload session. Rude edits restart the app without asking (--non-interactive), which
 * also leaves the console input to the app. dotnet watch 8 has no --configuration option: the configuration is passed
 * as an MSBuild property, which every version accepts.
 */
export function watchArguments(options: WatchOptions): string[] {
  const args = ['watch', '--non-interactive', '--project', options.project];
  if (options.framework) args.push('--framework', options.framework);
  if (options.launchProfile) args.push('--launch-profile', options.launchProfile);
  if (options.configuration) args.push(`--property:Configuration=${options.configuration}`);
  if (options.platform && !/^any ?cpu$/i.test(options.platform)) args.push(`--property:Platform=${options.platform}`);
  return args;
}

/**
 * building: dotnet watch builds the project; running: the app runs and edits are watched; applying: a saved change is
 * being applied; applied: the change was applied to the running app; errors: the change does not compile;
 * restarting: the app restarts (rude edit); waiting: the app exited or did not build, the next change restarts it;
 * exited: dotnet watch ended.
 */
export type WatchState = 'building' | 'running' | 'applying' | 'applied' | 'errors' | 'restarting' | 'waiting' | 'exited';

export interface WatchMessage {
  /** Message without the "dotnet watch 🔥" prefix and the "[App (net8.0)]" project label. */
  text: string;
  state?: WatchState;
  /** File reported changed. */
  file?: string;
  /** Exit code reported by "Exited with error code N". */
  exitCode?: number;
  /** The message is a compiler diagnostic ("file(line,col): error CS1002: ..."), with its severity. */
  diagnostic?: 'error' | 'warning';
  /** The project cannot apply changes while it runs (optimized code...): every change restarts it. */
  unsupported?: boolean;
}

// Messages of dotnet watch 8 to 11 (dotnet/sdk, dotnet-watch IReporter.cs): the first matching pattern gives the state.
// The app runs after "Started" (8), "Build succeeded: App.csproj" (10.0.1xx) or "Waiting for changes" (10.0.4xx, 11);
// dotnet watch 9 announces nothing (see WatchTracker).
const states: [RegExp, WatchState][] = [
  [/^Unable to apply hot reload because of a rude edit|^Restart is needed to apply the changes|^Restarting\b|^Restart (requested|in progress)/i, 'restarting'],
  [/^Unable to apply changes due to compilation errors|^Fix the error to continue|^Build failed/i, 'errors'],
  [/^Hot reload (of changes )?succeeded|changes applied in \d+\s*ms|^Hot reload change handled/i, 'applied'],
  [/^Waiting for a file to change before restarting|^Exited\b|^Application failed|^Failed to launch/i, 'waiting'],
  [/^(Started|Waiting for changes|Build succeeded|No (C#|managed code|hot reload) changes to apply)\b/i, 'running'],
  [/^Building\b/i, 'building']
];

/** Parses a line of dotnet watch output; undefined for the output of the build and of the app. */
export function parseWatchLine(line: string, directory = ''): WatchMessage | undefined {
  // The prefix carries an emoji, or ":" when DOTNET_WATCH_SUPPRESS_EMOJIS is set.
  const match = /^dotnet watch\s*(?:[^\p{L}\p{N}\s[(]+\s+)?(.*)$/u.exec(line.trimEnd());
  if (!match) return undefined;
  const text = match[1].replace(/^\[[^\]]*\]\s*/, '');
  const message: WatchMessage = { text };
  const changed = /^File (?:updated|changed|added|created|deleted|removed)\s*:\s*(.+?)\.?$/i.exec(text);
  if (changed) {
    message.state = 'applying';
    message.file = path.resolve(directory, changed[1]);
    return message;
  }
  message.state = states.find(([pattern]) => pattern.test(text))?.[1];
  const exit = /^Exited with error code (-?\d+)/i.exec(text);
  if (exit) message.exitCode = Number(exit[1]);
  const diagnostic = /\(\d+(?:,\d+){0,3}\)\s*:\s*(error|warning)\s+[A-Za-z]+\d+\s*:/i.exec(text);
  if (diagnostic) message.diagnostic = diagnostic[1].toLowerCase() as 'error' | 'warning';
  if (/does not support Hot Reload/i.test(text)) message.unsupported = true;
  return message;
}

/** "App -> C:\...\App.dll": MSBuild built a project. */
const built = /\S -> .+\.(?:dll|exe)\s*$/i;

/**
 * Follows the state of a dotnet watch session through its output lines. dotnet watch 9 announces neither the start of
 * the app nor "Waiting for changes" (verbose there): a successful build ("App -> C:\...\App.dll") that no state message
 * follows within `readyDelay` milliseconds is taken as the app running. The other versions announce it sooner.
 */
export class WatchTracker {
  state: WatchState = 'building';
  private timer?: NodeJS.Timeout;

  constructor(private readonly directory: string, private readonly onState: (state: WatchState, message: WatchMessage | undefined) => void,
    private readonly readyDelay = 10000) {}

  /** Processes a line of output and returns its dotnet watch message, if it is one. */
  push(line: string): WatchMessage | undefined {
    const message = parseWatchLine(line, this.directory);
    if (message?.state) {
      clearTimeout(this.timer);
      // During a restart, the previous app exits ("[App (net8.0)] Exited") before the new one is built.
      if (!(this.state === 'restarting' && /^Exited\b/i.test(message.text))) this.set(message.state, message);
    } else if (message?.diagnostic === 'error' && this.state === 'applying') {
      // dotnet watch 8 reports the compilation errors of a change without a message of its own.
      this.set('errors', message);
    } else if (!message && built.test(line) && ['building', 'restarting', 'errors', 'waiting'].includes(this.state)) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.set('running', undefined), this.readyDelay);
      this.timer.unref?.();
    }
    return message;
  }

  /** dotnet watch ended. */
  exit(): void {
    clearTimeout(this.timer);
    this.set('exited', undefined);
  }

  private set(state: WatchState, message: WatchMessage | undefined): void {
    if (this.state === 'exited') return;
    const changed = state !== this.state;
    this.state = state;
    // A second change applied in a row is reported again.
    if (changed || state === 'applied' || state === 'applying') this.onState(state, message);
  }
}

export interface WatchCallbacks {
  /** Output as printed (for a terminal), stdout and stderr interleaved. */
  onData?(text: string): void;
  /** Each complete line of output, with its dotnet watch message when it is one. */
  onLine?(line: string, message: WatchMessage | undefined): void;
  onState?(state: WatchState, message: WatchMessage | undefined): void;
  /** dotnet watch ended: its exit code, or null when stopped. */
  onExit?(code: number | null): void;
  /** dotnet could not be started (error.code ENOENT when the .NET SDK is not installed). */
  onError?(error: Error): void;
}

/** One `dotnet watch` process. */
export class WatchSession {
  private child?: ChildProcess;
  private stopped = false;
  private readonly tracker: WatchTracker;

  constructor(readonly options: WatchOptions, private readonly callbacks: WatchCallbacks = {}, private readonly env: NodeJS.ProcessEnv = process.env) {
    this.tracker = new WatchTracker(path.dirname(options.project), (state, message) => callbacks.onState?.(state, message));
  }

  get state(): WatchState {
    return this.tracker.state;
  }

  start(): void {
    const directory = path.dirname(this.options.project);
    // Outside Windows, dotnet watch leads its own process group so that stop() ends the app it started too.
    const child = spawn('dotnet', watchArguments(this.options), {
      cwd: directory, windowsHide: true, detached: process.platform !== 'win32',
      env: { ...this.env, DOTNET_WATCH_RESTART_ON_RUDE_EDIT: '1', DOTNET_CLI_FORCE_UTF8_ENCODING: 'true' }
    });
    this.child = child;
    // Input written after the app or dotnet watch ended (EPIPE) is dropped.
    child.stdin.on('error', () => undefined);
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (text: string) => {
        this.callbacks.onData?.(text);
        const lines = (pending + text).split(/\r?\n/);
        pending = lines.pop()!;
        for (const line of lines) this.line(line);
      });
      stream.on('end', () => {
        if (pending) this.line(pending);
        pending = '';
      });
    }
    child.on('error', error => {
      this.tracker.exit();
      this.callbacks.onError?.(error);
    });
    child.on('close', code => {
      this.tracker.exit();
      this.callbacks.onExit?.(this.stopped ? null : code);
    });
  }

  /** Sends keyboard input to the app (dotnet watch runs non-interactively and passes its input on). */
  write(text: string): void {
    if (this.child?.stdin?.writable) this.child.stdin.write(text);
  }

  /** Ends dotnet watch and the app. */
  stop(): void {
    this.stopped = true;
    if (this.child && this.state !== 'exited') stopProcessTree(this.child);
  }

  private line(line: string): void {
    const message = this.tracker.push(line);
    this.callbacks.onLine?.(line, message);
  }
}
