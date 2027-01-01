import { ChildProcess, execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { l10n } from './l10n';

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

// Runs a command line tool and never rejects: failures are reported through `code` and `stderr`.
export function run(file: string, args: string[], cwd: string, timeout = 600000, env?: Record<string, string>, signal?: AbortSignal): Promise<Result> {
  return new Promise(resolve => {
    execFile(file, args, {
      cwd, timeout, signal, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', ...env }
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      let text = String(stderr || (error && !stdout ? error.message : ''));
      // Stopped at the timeout (killed by Node, so without exit code): the output ends wherever the tool was.
      if (error?.killed && error.code === null)
        text = `${(text || String(stdout)).trimEnd()}\n${l10n.t('The command did not finish within {0} seconds and was stopped.', Math.round(timeout / 1000))}`.trimStart();
      resolve({ code, stdout: String(stdout), stderr: text });
    });
  });
}

// Like run(), but returns stdout and throws on a non-zero exit code with the last lines of the tool's output.
export async function check(file: string, args: string[], cwd: string, timeout?: number, env?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  const result = await run(file, args, cwd, timeout, env, signal);
  if (result.code !== 0) {
    const message = (result.stderr.trim() || result.stdout.trim()).split(/\r?\n/).slice(-15).join('\n');
    throw new Error(`${file}${args[0] ? ` ${args[0]}` : ''}: ${message || l10n.t('exit code {0}', result.code)}`);
  }
  return result.stdout;
}

export interface StreamOptions {
  cwd: string;
  /** Complete environment of the tool (default: the current process environment). */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Called for each line printed on stdout or stderr, as soon as it is printed. */
  onLine: (line: string) => void;
}

// Stops a process and every process it started. Outside Windows, the process must have been spawned with
// `detached: true` so that it leads its own process group.
export function stopProcessTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
  }
}

// Runs a tool and reports its output line by line (builds). Aborting the signal kills the whole process tree
// (CMake, MSBuild, make and the compilers they started). Resolves with the exit code (-1 when killed); rejects when
// the tool cannot be started (error.code ENOENT when it does not exist).
export function stream(file: string, args: string[], options: StreamOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return resolve(-1);
    const windows = process.platform === 'win32';
    // Elsewhere the tool leads its own process group, so that the whole group can be stopped.
    const child = spawn(file, args, { cwd: options.cwd, env: options.env ?? process.env, windowsHide: true, detached: !windows });
    let killed = false;
    const kill = () => {
      killed = true;
      stopProcessTree(child);
    };
    options.signal?.addEventListener('abort', kill, { once: true });
    for (const input of [child.stdout, child.stderr]) createInterface({ input, crlfDelay: Infinity }).on('line', options.onLine);
    child.on('error', error => {
      options.signal?.removeEventListener('abort', kill);
      reject(error);
    });
    child.on('close', code => {
      options.signal?.removeEventListener('abort', kill);
      resolve(killed ? -1 : code ?? -1);
    });
  });
}

// Splits a Windows command line like CommandLineToArgvW.
export function splitArguments(text: string | undefined): string[] {
  const args: string[] = [];
  if (!text) return args;
  let current = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\\') {
      let slashes = 0;
      while (text[i] === '\\') {
        slashes++;
        i++;
      }
      if (text[i] === '"') {
        current += '\\'.repeat(Math.floor(slashes / 2));
        if (slashes % 2) current += '"';
        else quoted = !quoted;
      } else {
        current += '\\'.repeat(slashes);
        i--;
      }
      started = true;
    } else if (char === '"') {
      quoted = !quoted;
      started = true;
    } else if (/\s/.test(char) && !quoted) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

// Parses JSON with comments and trailing commas (e.g. launchSettings.json), which JSON.parse rejects.
export function parseJsonWithComments<T>(text: string): T {
  let output = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      output += char;
      if (char === '\\') output += text[++i] ?? '';
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      output += char;
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      output += '\n';
    } else if (char === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else if (char === ',' && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) {
      continue;
    } else output += char;
  }
  return JSON.parse(output.replace(/^\uFEFF/, ''));
}
