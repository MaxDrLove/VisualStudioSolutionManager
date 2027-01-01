import * as vscode from 'vscode';
import { BuildTone, stripAnsi, terminalLine } from './core/BuildOutput';
import { setting } from './renamed';

const name = 'MS — Build';
// Text kept for a build terminal that is not open yet.
const pendingLimit = 4_000_000;

/**
 * Output of builds. The MS — Build output channel receives the text of every build; with the setting
 * ms.buildOutput = "terminal", builds are shown in the MS — Build terminal instead, with the colors of MSBuild and of the
 * build tools (the Output panel cannot show colors). The setting is read when a build shows its output.
 */
export class BuildLog implements vscode.Disposable {
  readonly channel = vscode.window.createOutputChannel(name);
  private terminal?: vscode.Terminal;
  private readonly writes = new vscode.EventEmitter<string>();
  private opened = false;
  private pending = '';
  private timer?: ReturnType<typeof setTimeout>;
  private inTerminal = false;

  /** True when the current build is shown in the terminal: MSBuild then prints its colors (ForceConsoleColor). */
  get colored(): boolean {
    return this.inTerminal;
  }

  clear(): void {
    this.channel.clear();
    if (this.terminal) this.write('\x1b[0m\x1b[2J\x1b[3J\x1b[H');
  }

  show(preserveFocus = true): void {
    this.inTerminal = setting<string>('buildOutput', 'output') === 'terminal';
    if (this.inTerminal) (this.terminal ?? this.create()).show(preserveFocus);
    else this.channel.show(preserveFocus);
  }

  appendLine(line: string, tone?: BuildTone): void {
    this.channel.appendLine(stripAnsi(line));
    if (this.inTerminal) this.write(terminalLine(line, tone) + '\r\n');
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.channel.dispose();
    this.terminal?.dispose();
    this.writes.dispose();
  }

  private create(): vscode.Terminal {
    this.opened = false;
    const pty: vscode.Pseudoterminal = {
      onDidWrite: this.writes.event,
      open: () => {
        this.opened = true;
        this.flush();
      },
      close: () => {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.terminal = undefined;
        this.opened = false;
        this.pending = '';
      }
    };
    return this.terminal = vscode.window.createTerminal({ name, pty, iconPath: new vscode.ThemeIcon('tools') });
  }

  // Writes are sent to the terminal in batches: builds can print thousands of lines per second.
  private write(text: string): void {
    if (!this.terminal) this.create();
    this.pending += text;
    if (!this.opened && this.pending.length > pendingLimit) this.pending = this.pending.slice(this.pending.indexOf('\n', this.pending.length - pendingLimit / 2) + 1);
    if (this.opened) this.timer ??= setTimeout(() => this.flush(), 30);
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.opened || !this.pending) return;
    const text = this.pending;
    this.pending = '';
    this.writes.fire(text);
  }
}
