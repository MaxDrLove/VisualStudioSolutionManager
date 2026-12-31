// Running processes for Attach to Process: listing (tasklist on Windows, ps elsewhere), the runtime a process hosts
// (detected from its loaded modules, like Visual Studio's "Automatic" code type) and the matching debug configuration.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { l10n } from './l10n';

export interface ProcessEntry {
  pid: number;
  name: string;
  /** Command line, when the platform reports it (ps). */
  command?: string;
}

/** Debugger needed by a process: .NET (Core, 5+), .NET Framework, or native code. */
export type CodeType = 'coreclr' | 'clr' | 'native';

/** Fields of one CSV line as printed by tasklist /fo csv ("a","b,c","d"). */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  for (const match of line.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)) fields.push(match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2].trim());
  return fields;
}

/** Processes printed by `tasklist /fo csv /nh`: name and PID come first; the localized session and memory columns are ignored. */
export function parseTasklist(text: string): ProcessEntry[] {
  return text.split(/\r?\n/).map(parseCsvLine).filter(fields => fields.length >= 2 && /^\d+$/.test(fields[1]))
    .map(([name, pid]) => ({ name, pid: Number(pid) }));
}

/** Modules of a process printed by `tasklist /m /fi "PID eq <pid>" /fo csv /nh` ("name","pid","a.dll,b.dll"). */
export function parseTasklistModules(text: string): string[] {
  const fields = text.split(/\r?\n/).map(parseCsvLine).find(f => f.length >= 3 && /^\d+$/.test(f[1]));
  return fields ? fields[2].split(',').map(module => module.trim()).filter(Boolean) : [];
}

/** Processes printed by `ps -A -o pid= -o args=`: the name is the file name of the first word of the command line. */
export function parsePs(text: string): ProcessEntry[] {
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    const command = match[2];
    return [{ pid: Number(match[1]), name: path.basename(command.split(/\s+/)[0]) || command, command }];
  });
}

/** Runtime hosted by a process, from the files of its loaded modules (coreclr.dll / libcoreclr.so, clr.dll...). */
export function codeTypeOf(modules: string[]): CodeType {
  const names = modules.map(module => path.basename(module.replace(/\\/g, '/')).toLowerCase());
  if (names.some(name => /^(lib)?coreclr\.(dll|so|dylib)$/.test(name))) return 'coreclr';
  if (names.some(name => name === 'clr.dll' || name === 'mscorwks.dll')) return 'clr';
  return 'native';
}

export interface AttachConfiguration {
  type: string;
  request: 'attach';
  name: string;
  processId: number | string;
  [key: string]: unknown;
}

/**
 * Debug configuration attaching to a process: coreclr (.NET), clr (.NET Framework, Windows), cppvsdbg (native,
 * Windows) or cppdbg with gdb/lldb (native elsewhere, which needs the program path).
 */
export function attachConfiguration(entry: ProcessEntry, type: CodeType, platform: NodeJS.Platform = process.platform,
  program?: string): AttachConfiguration {
  const name = `MS: ${l10n.t('Attach to {0} ({1})', entry.name, entry.pid)}`;
  if (type !== 'native') return { type, request: 'attach', name, processId: entry.pid };
  if (platform === 'win32') return { type: 'cppvsdbg', request: 'attach', name, processId: entry.pid };
  return { type: 'cppdbg', request: 'attach', name, processId: String(entry.pid), program: program ?? entry.name, MIMode: platform === 'darwin' ? 'lldb' : 'gdb' };
}

function capture(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile(command, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 30000 },
    (error, stdout) => error ? reject(error) : resolve(stdout)));
}

/** Processes of the machine, sorted by name then PID. */
export async function listProcesses(platform: NodeJS.Platform = process.platform): Promise<ProcessEntry[]> {
  const list = platform === 'win32' ? parseTasklist(await capture('tasklist', ['/fo', 'csv', '/nh']))
    : parsePs(await capture('ps', ['-A', '-o', 'pid=', '-o', 'args=']));
  return list.filter(entry => entry.pid > 0)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.pid - b.pid);
}

/** Code type of a running process, or undefined when its modules cannot be read (exited, other user, no /proc...). */
export async function detectCodeType(pid: number, platform: NodeJS.Platform = process.platform): Promise<CodeType | undefined> {
  try {
    if (platform === 'win32') {
      const modules = parseTasklistModules(await capture('tasklist', ['/m', '/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh']));
      return modules.length ? codeTypeOf(modules) : undefined;
    }
    if (platform === 'linux') return codeTypeOf(fs.readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').map(line => line.split(/\s+/)[5] ?? ''));
    const files = (await capture('lsof', ['-p', String(pid), '-Fn'])).split('\n').filter(line => line.startsWith('n')).map(line => line.slice(1));
    return files.length ? codeTypeOf(files) : undefined;
  } catch {
    return undefined;
  }
}

/** Executable of a process, which cppdbg needs to attach (Linux: /proc/<pid>/exe, macOS: ps). */
export async function processProgram(pid: number, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  try {
    if (platform === 'linux') return fs.readlinkSync(`/proc/${pid}/exe`);
    if (platform === 'darwin') return (await capture('ps', ['-p', String(pid), '-o', 'comm='])).trim() || undefined;
  } catch {
    // The process exited or belongs to another user.
  }
  return undefined;
}
