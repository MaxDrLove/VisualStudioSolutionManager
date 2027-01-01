// Graphical windows (webviews) modeled on the Visual Studio dialogs and tool windows.
// A Window is a controller around one webview: the page script (media/webview/<page>.js) renders the state returned
// by `load()` and requests named actions; after each action the state is reloaded and rendered again, so pages never
// touch files themselves and every change goes through the same edit functions as the commands.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { errorText } from '../ui';
import { SolutionExplorer } from '../views/SolutionExplorer';
import { l10n } from '../core/l10n';
import { setting } from '../renamed';

/** Action result that closes the window (OK / Close buttons). */
export const CLOSE = Symbol('close');

export interface WindowSpec<State> {
  /** Page script in media/webview, without the .js extension. */
  page: string;
  /** Localized strings used by the page script (merged with the common strings below). */
  strings: Record<string, string>;
  /** Builds the state rendered by the page: on open, after every action and after external changes. */
  load: () => Promise<State>;
  /** Actions the page can request by name (each declares the shape of the JSON arguments its page sends). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handlers take specific argument types, which `unknown` would reject.
  actions: Record<string, (args: any) => unknown>;
  /** Actions that may run while another operation of the extension is running (they do not take the explorer lock). */
  free?: string[];
}

// Strings shared by every page (buttons and editors of the common controls in window.js).
const common = () => ({
  ok: l10n.t('OK'), cancel: l10n.t('Cancel'), apply: l10n.t('Apply'), close: l10n.t('Close'), yes: l10n.t('Yes'), no: l10n.t('No'),
  inherit: l10n.t('<inherit from parent or project defaults>'), edit: l10n.t('<Edit...>'), dismiss: l10n.t('Dismiss'),
  loading: l10n.t('Loading...'), search: l10n.t('Search'), empty: l10n.t('(empty)'), none: l10n.t('(none)')
});

let media: vscode.Uri | undefined;

/** Must be called once on activation: windows load their scripts and styles from the extension's media folder. */
export function initWindows(context: vscode.ExtensionContext): void {
  media = vscode.Uri.joinPath(context.extensionUri, 'media', 'webview');
}

/** Webview options shared by editor windows and docked views: scripts enabled, resources limited to media/webview. */
export function webviewOptions(): vscode.WebviewOptions {
  return { enableScripts: true, localResourceRoots: media ? [media] : [] };
}

/** Dialog style chosen by the user: graphical windows (default) or the original quick picks. */
export function useWindows(): boolean {
  return setting<string>('dialogStyle', 'window') !== 'quickPick';
}

export class Window<State = unknown> {
  /** Open windows by key: commands reveal an existing window instead of opening a duplicate; tests drive them. */
  static readonly all = new Map<string, Window>();

  /** Editor tab hosting the window (undefined for docked views). */
  panel?: vscode.WebviewPanel;
  state: State | undefined;
  /** Text rendered by the page (innerText of the window), refreshed after every render. */
  text = '';
  /** Id of the page element that has keyboard focus ('' for none), refreshed with `text` (used by tests). */
  focused = '';
  /** Errors reported by the page script and by actions requested from the page (tests expect it to stay empty). */
  readonly errors: string[] = [];
  private posted = 0;
  private acknowledged = 0;
  private pending = 0;
  private commands = 0;
  private readonly handlers = new Map<number, () => void>();
  private timer: NodeJS.Timeout | undefined;
  private readonly subscriptions: vscode.Disposable[] = [];
  private disposed = false;

  constructor(readonly key: string, readonly webview: vscode.Webview, private readonly spec: WindowSpec<State>,
    private readonly explorer: SolutionExplorer, private readonly closeHost: () => void) {
    Window.all.set(key, this as Window);
    webview.options = webviewOptions();
    this.subscriptions.push(
      webview.onDidReceiveMessage(message => void this.receive(message)),
      // External changes (file watcher, other commands): reload once things settle.
      explorer.onDidChangeTreeData(() => this.schedule())
    );
    webview.html = this.html();
  }

  /** Opens (or reveals) a window in the editor area, like a Visual Studio dialog. */
  static open<State>(key: string, title: string, explorer: SolutionExplorer, spec: WindowSpec<State>): Window<State> {
    const existing = Window.all.get(key) as Window<State> | undefined;
    if (existing?.panel) {
      existing.panel.reveal();
      return existing;
    }
    const panel = vscode.window.createWebviewPanel(`ms.${spec.page}`, title, vscode.ViewColumn.Active, {
      ...webviewOptions(), retainContextWhenHidden: true
    });
    if (media) panel.iconPath = vscode.Uri.joinPath(media, '..', 'icon.png');
    const window = new Window<State>(key, panel.webview, spec, explorer, () => panel.dispose());
    window.panel = panel;
    panel.onDidDispose(() => window.dispose());
    return window;
  }

  /** Runs an action exactly as the page does, then reloads the state. Throws the action's error. */
  async invoke(name: string, args?: unknown): Promise<unknown> {
    const action = this.spec.actions[name];
    if (!action) throw new Error(`Unknown action: ${name}`);
    const exclusive = !this.spec.free?.includes(name);
    if (exclusive && this.explorer.busy) throw new Error(l10n.t('MS Solution Manager is already running an operation.'));
    this.pending++;
    if (exclusive) this.explorer.busy = true;
    void this.post({ type: 'busy', value: true });
    try {
      const result = await action(args);
      if (result === CLOSE) {
        this.close();
        return result;
      }
      await this.reload();
      return result;
    } finally {
      if (exclusive) this.explorer.busy = false;
      this.pending--;
      void this.post({ type: 'busy', value: false });
    }
  }

  /** Reloads the state and sends it to the page. Load errors are shown in the page. */
  async reload(): Promise<void> {
    if (this.disposed) return;
    this.pending++;
    try {
      this.state = await this.spec.load();
      await this.post({ type: 'state', state: this.state, version: ++this.posted });
    } catch (error) {
      await this.post({ type: 'failure', message: errorText(error), version: ++this.posted });
    } finally {
      this.pending--;
    }
  }

  /** Resolves when no action or reload is running and the page has rendered the last state (used by tests). */
  async idle(timeout = 60000): Promise<void> {
    for (const started = Date.now(); Date.now() - started < timeout; await new Promise(resolve => setTimeout(resolve, 50))) {
      if (this.disposed || !this.pending && !this.timer && this.posted > 0 && this.acknowledged === this.posted) return;
    }
    throw new Error(`Window ${this.key} did not render (posted ${this.posted}, rendered ${this.acknowledged}).`);
  }

  /**
   * Sends a request to the page script and waits until the page has handled it: `{ click: id }`, `{ press: id, key }`
   * and `{ change: id, value }` simulate user input (tests), other messages go to the page's command handler.
   * Actions requested by the page while handling it are already running when this resolves.
   */
  async send(message: Record<string, unknown>): Promise<void> {
    const id = ++this.commands;
    const handled = new Promise<void>(resolve => this.handlers.set(id, resolve));
    await this.post({ ...message, type: 'command', id });
    await Promise.race([handled, new Promise(resolve => setTimeout(resolve, 10000))]);
    this.handlers.delete(id);
  }

  get closed(): boolean {
    return this.disposed;
  }

  close(): void {
    this.closeHost();
    this.dispose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (Window.all.get(this.key) === (this as Window)) Window.all.delete(this.key);
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  /** Reloads the state once things settle (external changes: file watcher, document edits, other commands). */
  schedule(): void {
    if (this.disposed || this.pending) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.reload();
    }, 300);
  }

  private async post(message: Record<string, unknown>): Promise<void> {
    if (!this.disposed) await this.webview.postMessage(message);
  }

  private async receive(message: { type: string; id?: number; name?: string; args?: unknown; version?: number; message?: string; text?: string; focused?: string }): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.reload();
        break;
      case 'rendered':
        this.acknowledged = Math.max(this.acknowledged, message.version ?? 0);
        this.text = message.text ?? '';
        this.focused = message.focused ?? '';
        break;
      case 'handled':
        if (message.text !== undefined) this.text = message.text;
        if (message.focused !== undefined) this.focused = message.focused;
        this.handlers.get(message.id ?? 0)?.();
        break;
      case 'error':
        this.errors.push(message.message ?? '');
        break;
      case 'action':
        try {
          const value = await this.invoke(message.name ?? '', message.args);
          await this.post({ type: 'result', id: message.id, value: value === CLOSE ? undefined : value });
        } catch (error) {
          this.errors.push(errorText(error));
          await this.post({ type: 'result', id: message.id, error: errorText(error) });
        }
        break;
    }
  }

  private html(): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (file: string) => media ? this.webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString() : file;
    // JSON inside <script type="application/json"> is not executed; escaping '<' prevents closing the element early.
    const data = JSON.stringify({ strings: { ...common(), ...this.spec.strings }, language: vscode.env.language }).replace(/</g, '\\u003c');
    // Optional page stylesheet (media/webview/<page>.css) after the shared one.
    const pageStyle = media && fs.existsSync(path.join(media.fsPath, `${this.spec.page}.css`))
      ? `\n<link rel="stylesheet" href="${uri(`${this.spec.page}.css`)}">` : '';
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${this.webview.cspSource} data:; style-src ${this.webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('window.css')}">${pageStyle}
</head>
<body>
<div id="progress" class="progress"></div>
<main id="app"></main>
<div id="status" class="status" role="alert"></div>
<script type="application/json" id="ms-data">${data}</script>
<script nonce="${nonce}" src="${uri('window.js')}"></script>
<script nonce="${nonce}" src="${uri(`${this.spec.page}.js`)}"></script>
</body>
</html>`;
  }
}
