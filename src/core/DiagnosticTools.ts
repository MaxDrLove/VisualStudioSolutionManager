// .NET diagnostic tools (Diagnostic Tools window): running .NET processes found from their diagnostic ports and
// described with the documented diagnostics IPC protocol (ProcessInfo2, ProcessInfo before .NET 6), the dotnet-counters,
// dotnet-trace and dotnet-gcdump tools (MS Solution Manager's tool folder, the global tools or PATH), their arguments, and
// the parsing of their outputs: counters exported as JSON (EventCounters of .NET 8, System.Runtime meter of .NET 9+),
// CPU traces converted to speedscope (sampled thread time: managed stacks end in CPU_TIME, native code or waiting in
// UNMANAGED_CODE_TIME), traces of chosen providers read with src/core/NetTrace.ts (.NET Async and Database tools,
// src/core/EventReports.ts) and GC heap dump reports.
// IPC protocol: https://github.com/dotnet/diagnostics/blob/main/documentation/design-docs/ipc-protocol.md
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { run } from './Cli';
import { l10n } from './l10n';
import { NetTrace, readNetTrace } from './NetTrace';

// File name of a Windows or Unix path, whatever the platform (command lines and dumps of other systems).
const baseName = (file: string) => file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);

// ===== Processes =====

export interface DiagnosticPort {
  pid: number;
  /** Named pipe (Windows) or Unix domain socket of the runtime's diagnostic server. */
  port: string;
}

/** Diagnostic port of a pipe (Windows: dotnet-diagnostic-<pid>) or socket (dotnet-diagnostic-<pid>-<key>-socket) name. */
export function parseDiagnosticPort(name: string, platform: NodeJS.Platform = process.platform): { pid: number; key: number } | undefined {
  const match = platform === 'win32' ? /^dotnet-diagnostic-(\d+)(?:-(\d+))?$/.exec(name) : /^dotnet-diagnostic-(\d+)-(\d+)-socket$/.exec(name);
  return match ? { pid: Number(match[1]), key: Number(match[2] ?? 0) } : undefined;
}

/** Whether a process is still running. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Diagnostic ports of the running .NET processes (.NET Core 3.0 and later): the named pipes on Windows, the sockets of the
 * temporary folder elsewhere (the newest one of a process; those of exited processes are ignored).
 */
export function diagnosticPorts(platform: NodeJS.Platform = process.platform, folder = platform === 'win32' ? '\\\\.\\pipe\\' : os.tmpdir()): DiagnosticPort[] {
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  const found = new Map<number, { key: number; port: string }>();
  for (const name of names) {
    const parsed = parseDiagnosticPort(name, platform);
    if (!parsed) continue;
    const current = found.get(parsed.pid);
    if (!current || parsed.key > current.key) found.set(parsed.pid, { key: parsed.key, port: platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(folder, name) });
  }
  return [...found].filter(([pid]) => platform === 'win32' || isRunning(pid)).map(([pid, { port }]) => ({ pid, port })).sort((a, b) => a.pid - b.pid);
}

export interface DotnetProcess {
  pid: number;
  commandLine: string;
  os: string;
  arch: string;
  /** Entry assembly name (ProcessInfo2, .NET 6+). */
  entryAssembly: string;
  /** .NET runtime version (ProcessInfo2, .NET 6+). */
  runtimeVersion: string;
}

const magic = Buffer.from('DOTNET_IPC_V1\0', 'ascii');
const headerSize = 20;
/** Command set Process (0x04): ProcessInfo (0x00) and ProcessInfo2 (0x04). */
export const processInfoCommand = 0x00;
export const processInfo2Command = 0x04;

/** IPC request: header (magic, total size, command set, command id, reserved) and payload. */
export function ipcRequest(commandSet: number, commandId: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(headerSize);
  magic.copy(header, 0);
  header.writeUInt16LE(headerSize + payload.length, 14);
  header.writeUInt8(commandSet, 16);
  header.writeUInt8(commandId, 17);
  return Buffer.concat([header, payload]);
}

/** Error returned by the diagnostic server (HRESULT), e.g. 0x80131385 for an unknown command. */
export class IpcError extends Error {
  constructor(readonly code: number) {
    super(l10n.t('The .NET runtime refused the diagnostics request (0x{0}).', code.toString(16).toUpperCase()));
  }
}

/** Process description of a ProcessInfo (v2 false) or ProcessInfo2 response. */
export function parseProcessInfo(response: Buffer, v2: boolean): DotnetProcess {
  if (response.length < headerSize || !response.subarray(0, magic.length).equals(magic)) throw new Error(l10n.t('Invalid diagnostics response.'));
  if (response[16] === 0xff && response[17] === 0xff) throw new IpcError(response.length >= headerSize + 4 ? response.readUInt32LE(headerSize) : 0);
  let offset = headerSize;
  const pid = Number(response.readBigUInt64LE(offset));
  offset += 8 + 16;
  // Strings: UTF-16 character count (terminator included) then the characters.
  const text = () => {
    const length = response.readUInt32LE(offset);
    offset += 4;
    const value = response.subarray(offset, offset + length * 2).toString('utf16le').replace(/\0+$/, '');
    offset += length * 2;
    return value;
  };
  const commandLine = text();
  const system = text();
  const arch = text();
  return { pid, commandLine, os: system, arch, entryAssembly: v2 ? text() : '', runtimeVersion: v2 ? text() : '' };
}

/** Sends one request to a diagnostic port and returns the complete response (the server answers once per connection). */
export function ipcSend(port: string, request: Buffer, timeout = 3000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = net.connect(port);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    const timer = setTimeout(() => finish(new Error(l10n.t('The .NET process did not answer.'))), timeout);
    socket.on('connect', () => socket.write(request));
    socket.on('data', chunk => {
      chunks.push(chunk);
      const received = Buffer.concat(chunks);
      if (received.length >= headerSize && received.length >= received.readUInt16LE(14)) finish();
    });
    socket.on('end', () => finish());
    socket.on('error', error => finish(error));
  });
}

/** Command line, entry assembly and runtime version of the .NET process listening on a diagnostic port. */
export async function processInfo(port: string, timeout = 3000): Promise<DotnetProcess> {
  try {
    return parseProcessInfo(await ipcSend(port, ipcRequest(0x04, processInfo2Command), timeout), true);
  } catch (error) {
    // .NET Core 3.1 and .NET 5 only know ProcessInfo.
    if (!(error instanceof IpcError)) throw error;
    return parseProcessInfo(await ipcSend(port, ipcRequest(0x04, processInfoCommand), timeout), false);
  }
}

/** Name shown for a process: its entry assembly, else its program (the application of `dotnet [exec] App.dll`). */
export function processName(info: Pick<DotnetProcess, 'entryAssembly' | 'commandLine'>): string {
  if (info.entryAssembly) return info.entryAssembly;
  const words = [...info.commandLine.matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);
  const host = /^dotnet(\.exe)?$/i.test(baseName(words[0] ?? ''));
  const program = (host && words.slice(1).find(word => /\.dll$/i.test(word))) || (words[0] ?? '');
  return baseName(program).replace(/\.(exe|dll)$/i, '');
}

// ===== Dumps =====

/** Dump types of the runtime's GenerateCoreDump command (dotnet-dump collect --type Mini, Heap, Triage, Full). */
export const dotnetDumpTypes = { mini: 1, heap: 2, triage: 3, full: 4 } as const;
const unknownCommand = 0x80131385;

/** Command set Dump (0x01): GenerateCoreDump (0x01), GenerateCoreDump2 (0x02, flags) and GenerateCoreDump3 (0x03, error message). */
export function dumpRequest(file: string, type: number, command = 0x03): Buffer {
  const name = Buffer.from(`${file}\0`, 'utf16le');
  const payload = Buffer.alloc(4 + name.length + 8);
  payload.writeUInt32LE(file.length + 1, 0);
  name.copy(payload, 4);
  payload.writeUInt32LE(type, 4 + name.length);
  return ipcRequest(0x01, command, payload);
}

/** Result of a dump request: HRESULT 0 (OK response) or the error code and, for GenerateCoreDump3, the runtime's message. */
export function parseDumpResponse(response: Buffer): { code: number; message: string } {
  if (response.length < headerSize || !response.subarray(0, magic.length).equals(magic)) throw new Error(l10n.t('Invalid diagnostics response.'));
  if (response[16] === 0xff && response[17] === 0x00) return { code: 0, message: '' };
  const code = response.length >= headerSize + 4 ? response.readUInt32LE(headerSize) : 0x80004005;
  const length = response.length >= headerSize + 8 ? response.readUInt32LE(headerSize + 4) : 0;
  return { code, message: response.subarray(headerSize + 8, headerSize + 8 + length * 2).toString('utf16le').replace(/\0+$/, '') };
}

/**
 * Asks the .NET runtime of a process to write a dump of itself (it runs createdump, like dotnet-dump collect): the
 * newest command the runtime knows (GenerateCoreDump3 since .NET 8, then 2, then 1).
 */
export async function writeDotnetDump(port: string, file: string, type: number, timeout = 10 * 60 * 1000): Promise<void> {
  for (const command of [0x03, 0x02, 0x01]) {
    const { code, message } = parseDumpResponse(await ipcSend(port, dumpRequest(file, type, command), timeout));
    if (code === 0) return;
    if (code === unknownCommand) continue;
    const error = l10n.t('The .NET runtime could not write the dump (0x{0}).', code.toString(16).toUpperCase());
    throw new Error(message ? `${error} ${message}` : error);
  }
  throw new IpcError(unknownCommand);
}

// ===== Tools =====

export type DiagnosticTool = 'dotnet-counters' | 'dotnet-trace' | 'dotnet-gcdump' | 'dotnet-dump';
// Tools of the Diagnostic Tools window (dotnet-dump is installed on demand by the Dump Summary).
export const diagnosticTools: readonly DiagnosticTool[] = ['dotnet-counters', 'dotnet-trace', 'dotnet-gcdump'];

/** Executable of a .NET tool in a tool folder (an apphost: .exe on Windows). */
export function toolExecutable(folder: string, tool: string, platform: NodeJS.Platform = process.platform): string {
  return (platform === 'win32' ? path.win32 : path.posix).join(folder, platform === 'win32' ? `${tool}.exe` : tool);
}

/** First folder of PATH holding the executable. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const value = env.PATH ?? env.Path ?? '';
  for (const folder of value.split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    const file = toolExecutable(folder.replace(/^"|"$/g, ''), name, platform);
    if (fs.existsSync(file)) return file;
  }
  return undefined;
}

/**
 * Executable of a diagnostic tool: MS Solution Manager's tool folder first (installed from the window), then the global
 * tools folder (~/.dotnet/tools, or under DOTNET_CLI_HOME), then PATH.
 */
export function findTool(tool: DiagnosticTool, privateFolder: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const home = env.DOTNET_CLI_HOME || os.homedir();
  for (const folder of [privateFolder, path.join(home, '.dotnet', 'tools')]) {
    const file = toolExecutable(folder, tool, platform);
    if (fs.existsSync(file)) return file;
  }
  return findOnPath(tool, env, platform);
}

/**
 * Environment of the tools: an apphost installed in a tool folder finds the runtime through DOTNET_ROOT, set to the
 * folder of the dotnet on PATH when it is not set; invariant culture keeps the reports' numbers parseable.
 */
export function toolEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined) result[key] = value;
  Object.assign(result, { DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' });
  if (!env.DOTNET_ROOT) {
    const dotnet = findOnPath('dotnet', env, platform);
    if (dotnet) {
      let real = dotnet;
      try { real = fs.realpathSync(dotnet); } catch { /* keep the PATH entry */ }
      result.DOTNET_ROOT = path.dirname(real);
    }
  }
  return result;
}

/** `dotnet tool install` of a diagnostic tool into a tool folder. */
export function installArguments(tool: DiagnosticTool, folder: string): string[] {
  return ['tool', 'install', tool, '--tool-path', folder];
}

/** Duration option of the tools: dd:hh:mm:ss. */
export function durationArgument(seconds: number): string {
  const total = Math.max(1, Math.round(seconds));
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(total / 86400))}:${pad(Math.floor(total / 3600) % 24)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

/** One counters session written as JSON when it ends (dotnet-counters writes files in bursts, so short sessions follow each other). */
export function countersArguments(pid: number, output: string, providers: string, seconds: number): string[] {
  const list = providers.split(',').map(p => p.trim()).filter(Boolean).join(',');
  return ['collect', '-p', String(pid), '--format', 'json', '-o', output, '--refresh-interval', '1', '--duration', durationArgument(seconds),
    ...list ? ['--counters', list] : []];
}

/** CPU trace of the default profile (sampled thread time), converted to speedscope next to the .nettrace file. */
export function traceArguments(pid: number, output: string, seconds: number): string[] {
  return ['collect', '-p', String(pid), '--duration', durationArgument(seconds), '--format', 'speedscope', '-o', output];
}

/** Trace of some providers only (no CPU samples), without the runtime's rundown unless `rundown` (tools without --rundown). */
export function eventTraceArguments(pid: number, output: string, seconds: number, providers: string, rundown = false): string[] {
  return ['collect', '-p', String(pid), '--providers', providers, '--duration', durationArgument(seconds), ...rundown ? [] : ['--rundown', 'false'], '-o', output];
}

/** Speedscope file written by dotnet-trace for a .nettrace output. */
export function speedscopeFile(trace: string): string {
  return trace.replace(/\.nettrace$/i, '') + '.speedscope.json';
}

// ===== Counters =====

export interface CounterValue {
  provider: string;
  /** Counter name with its unit, as dotnet-counters prints it: "CPU Usage (%)", "dotnet.process.cpu.time (s / 1 sec)". */
  name: string;
  /** Dimensions of a meter instrument, such as "gc.heap.generation=gen0". */
  tags: string;
  /** Metric (last value) or Rate (per second). */
  type: string;
  value: number;
}

/** Values of a counters session file (dotnet-counters collect --format json): the last value of each counter. */
export function parseCounters(text: string): CounterValue[] {
  let events: { provider?: string; name?: string; tags?: string; counterType?: string; value?: number }[];
  try {
    events = (JSON.parse(text) as { Events?: typeof events }).Events ?? [];
  } catch {
    return [];
  }
  const latest = new Map<string, CounterValue>();
  for (const event of events) {
    if (typeof event.value !== 'number' || !event.name) continue;
    const value = { provider: event.provider ?? '', name: event.name, tags: event.tags ?? '', type: event.counterType ?? '', value: event.value };
    latest.set(`${value.provider}\u0000${value.name}\u0000${value.tags}`, value);
  }
  return [...latest.values()];
}

/** Key figures of the System.Runtime counters, the same for EventCounters (.NET 8) and meters (.NET 9+). */
export interface CounterSummary {
  /** Process CPU usage, percent of all processors. */
  cpu?: number;
  /** Working set, MB. */
  workingSet?: number;
  /** GC heap size, MB (at the last collection on .NET 9+). */
  gcHeap?: number;
  /** Allocated, MB per second. */
  allocationRate?: number;
  /** Garbage collections per second. */
  gcCount?: number;
  /** Exceptions thrown per second. */
  exceptions?: number;
  /** Thread pool threads. */
  threadPoolThreads?: number;
}

export type SummaryKey = keyof CounterSummary;
export const summaryKeys: readonly SummaryKey[] = ['cpu', 'workingSet', 'gcHeap', 'allocationRate', 'gcCount', 'exceptions', 'threadPoolThreads'];

export function counterSummary(values: CounterValue[]): CounterSummary {
  const runtime = values.filter(v => v.provider === 'System.Runtime');
  const base = (name: string) => name.replace(/\s*\(.*$/, '');
  const one = (name: string) => runtime.find(v => v.name === name || base(v.name) === name)?.value;
  const sum = (name: string) => {
    const found = runtime.filter(v => base(v.name) === name);
    return found.length ? found.reduce((total, v) => total + v.value, 0) : undefined;
  };
  const scaled = (value: number | undefined, factor: number) => value === undefined ? undefined : value / factor;
  const cpuTime = sum('dotnet.process.cpu.time');
  const cpuCount = one('dotnet.process.cpu.count');
  const summary: CounterSummary = {
    cpu: one('CPU Usage') ?? (cpuTime !== undefined ? cpuTime / (cpuCount || os.cpus().length || 1) * 100 : undefined),
    workingSet: one('Working Set') ?? scaled(one('dotnet.process.memory.working_set'), 1e6),
    gcHeap: one('GC Heap Size') ?? scaled(sum('dotnet.gc.last_collection.heap.size'), 1e6),
    allocationRate: scaled(one('Allocation Rate') ?? one('dotnet.gc.heap.total_allocated'), 1e6),
    // The gen 0 count of EventCounters includes the collections of the older generations.
    gcCount: one('Gen 0 GC Count') ?? sum('dotnet.gc.collections'),
    exceptions: one('Exception Count') ?? sum('dotnet.exceptions') ?? (runtime.some(v => base(v.name).startsWith('dotnet.')) ? 0 : undefined),
    threadPoolThreads: one('ThreadPool Thread Count') ?? one('dotnet.thread_pool.thread.count')
  };
  for (const key of summaryKeys) if (summary[key] === undefined) delete summary[key];
  return summary;
}

// ===== CPU traces =====

interface SpeedscopeFrame { name: string }
interface SpeedscopeProfile {
  type: 'evented' | 'sampled';
  name?: string;
  startValue: number;
  endValue: number;
  events?: { type: 'O' | 'C'; frame: number; at: number }[];
  samples?: number[][];
  weights?: number[];
}
export interface Speedscope {
  shared: { frames: SpeedscopeFrame[] };
  profiles: SpeedscopeProfile[];
}

export interface FunctionCost {
  /** Method with its type and parameters: Program.BurnCpu(int32). */
  name: string;
  /** Assembly (module) of the method. */
  module: string;
  /** Managed CPU time of the method itself, ms. */
  self: number;
  /** Managed CPU time of the method and the methods it called, ms. */
  total: number;
}

export interface CpuReport {
  /** Sampled managed CPU time of all threads, ms. */
  cpuTime: number;
  /** Sampled time in native code or waiting (UNMANAGED_CODE_TIME), ms. */
  unmanagedTime: number;
  threads: number;
  /** Length of the trace, ms. */
  duration: number;
  /** Methods sorted by total, then self time. */
  functions: FunctionCost[];
}

const cpuMarker = 'CPU_TIME';
const unmanagedMarker = 'UNMANAGED_CODE_TIME';

/**
 * CPU usage by method of a speedscope trace (dotnet-trace --format speedscope: one evented profile per thread; sampled
 * profiles of other exporters too). Frames "Module!Method" are methods; the process, thread and activity frames are not.
 */
export function cpuReport(file: Speedscope): CpuReport {
  const frames = file.shared.frames;
  const method = frames.map(f => f.name.includes('!') && f.name !== cpuMarker && f.name !== unmanagedMarker);
  const costs = new Map<number, { self: number; total: number }>();
  let cpuTime = 0;
  let unmanagedTime = 0;
  let threads = 0;
  let start = Infinity;
  let end = -Infinity;
  const attribute = (stack: readonly number[], time: number) => {
    if (time <= 0 || !stack.length) return false;
    const top = stack[stack.length - 1];
    const leaf = frames[top]?.name;
    if (leaf === unmanagedMarker) {
      unmanagedTime += time;
      return true;
    }
    // Stacks of synthetic frames only (a thread or an activity without a sample) are not CPU time; stacks ending in a
    // method come from exporters without markers.
    if (leaf !== cpuMarker && !method[top]) return false;
    cpuTime += time;
    const methods = stack.filter(index => method[index]);
    const seen = new Set<number>();
    for (const index of methods) {
      const cost = costs.get(index) ?? { self: 0, total: 0 };
      if (!seen.has(index)) cost.total += time;
      seen.add(index);
      costs.set(index, cost);
    }
    if (methods.length) costs.get(methods[methods.length - 1])!.self += time;
    return true;
  };
  for (const profile of file.profiles) {
    start = Math.min(start, profile.startValue);
    end = Math.max(end, profile.endValue);
    let used = false;
    if (profile.type === 'sampled') {
      (profile.samples ?? []).forEach((sample, index) => { used = attribute(sample, profile.weights?.[index] ?? 0) || used; });
    } else {
      const stack: number[] = [];
      let last = profile.startValue;
      for (const event of profile.events ?? []) {
        used = attribute(stack, event.at - last) || used;
        last = event.at;
        if (event.type === 'O') stack.push(event.frame);
        else {
          const index = stack.lastIndexOf(event.frame);
          if (index >= 0) stack.splice(index, 1);
        }
      }
    }
    if (used) threads++;
  }
  const functions = [...costs].map(([index, cost]) => {
    const name = frames[index].name;
    const separator = name.indexOf('!');
    return { module: name.slice(0, separator), name: name.slice(separator + 1), self: cost.self, total: cost.total };
  }).sort((a, b) => b.total - a.total || b.self - a.self || a.name.localeCompare(b.name));
  return { cpuTime, unmanagedTime, threads, duration: Number.isFinite(start) && end > start ? end - start : 0, functions };
}

/** Modules of the .NET libraries, hidden with "Just My Code" like Visual Studio's external code. */
export function externalModule(module: string): boolean {
  return /^(System|Microsoft|mscorlib|netstandard|WindowsBase|PresentationCore|PresentationFramework|Newtonsoft\.Json|xunit|nunit|MSTest)(\.|$)/i.test(module) ||
    /^(coreclr|clrjit|ntdll|kernel32|kernelbase|libcoreclr|libclrjit|libc)(\.|$)/i.test(module);
}

// ===== GC heap dumps =====

export interface HeapType {
  type: string;
  /** Assembly of the type, such as App.dll. */
  module: string;
  count: number;
  /** Bytes of the objects themselves, not of what they reference (undefined when only counts are known). */
  size?: number;
}

export interface HeapReport {
  /** GC heap bytes (objects of the dump). */
  size: number;
  objects: number;
  /** One row per type (the size buckets of large arrays and strings added together), largest first. */
  types: HeapType[];
  /** Sizes by type are known (read from the .gcdump file) or not (fallback on the report printed by dotnet-gcdump). */
  sizes: boolean;
}

// dotnet-gcdump names the large arrays and strings after their size bucket: "System.Byte[] (Bytes > 10K)".
const bucket = /\s*\(Bytes\s*>\s*[^)]*\)\s*$/;

function sortedTypes(types: Iterable<HeapType>): HeapType[] {
  return [...types].sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || b.count - a.count || a.type.localeCompare(b.type));
}

/**
 * Objects by type of a .gcdump file (dotnet-gcdump collect): a FastSerialization stream whose MemoryGraph holds the types
 * (name, size of the first object, module), one blob offset per node (object) and the blob, where each node starts with a
 * compressed int "type index << 1 | size follows" and, when that bit is set, its size. Pseudo nodes (roots) have no size.
 * Format: dotnet/diagnostics src/Tools/dotnet-gcdump/DotNetHeapDump/Graph.cs (ToStream, SetNodeTypeAndSize, ReadCompressedInt).
 */
export function readHeapDump(data: Buffer): HeapReport {
  const invalid = () => new Error(l10n.t('The heap snapshot format is not recognized.'));
  // The graph's fields follow its type, a FastSerialization string (character count, UTF-8 bytes) and the EndObject tag (6).
  const marker = Buffer.from('Graphs.MemoryGraph', 'ascii');
  let offset = -1;
  for (let at = data.indexOf(marker); at >= 4 && offset < 0; at = data.indexOf(marker, at + 1)) {
    if (data.readInt32LE(at - 4) === marker.length && data[at + marker.length] === 6) offset = at + marker.length + 1;
  }
  if (offset < 0) throw invalid();
  try {
    const int32 = () => {
      const value = data.readInt32LE(offset);
      offset += 4;
      return value;
    };
    // Strings: UTF-16 code unit count, then each code unit as 1 to 3 UTF-8 bytes.
    const text = () => {
      const length = int32();
      if (length > data.length - offset) throw invalid();
      const units: number[] = [];
      for (let i = 0; i < length; i++) {
        const first = data[offset++];
        if (first < 0x80) units.push(first);
        else if ((first & 0xe0) === 0xc0) units.push((first & 0x1f) << 6 | data[offset++] & 0x3f);
        else {
          units.push((first & 0x0f) << 12 | (data[offset] & 0x3f) << 6 | data[offset + 1] & 0x3f);
          offset += 2;
        }
      }
      return length < 0 ? '' : String.fromCharCode(...units);
    };
    const total = Number(data.readBigInt64LE(offset));
    offset += 8;
    int32(); // Root node
    const typeCount = int32();
    if (typeCount < 0 || typeCount > data.length) throw invalid();
    const types: { name: string; size: number; module: string }[] = [];
    for (let i = 0; i < typeCount; i++) types.push({ name: text(), size: int32(), module: text() });
    const nodeCount = int32();
    const labels = offset;
    offset += nodeCount * 4;
    const blobLength = int32();
    const blob = offset;
    if (nodeCount < 0 || blobLength < 0 || blob + blobLength > data.length) throw invalid();
    const counts = new Float64Array(typeCount);
    const sizes = new Float64Array(typeCount);
    // Compressed ints: 7 bits per byte, most significant first, high bit set when more bytes follow; the first byte is
    // sign-extended.
    let at = 0;
    const compressed = () => {
      let byte = data[at++];
      let value = byte << 25 >> 25;
      for (let i = 0; i < 4 && byte & 0x80; i++) {
        byte = data[at++];
        value = value << 7 | (i < 3 ? byte & 0x7f : byte);
      }
      return value;
    };
    for (let node = 0; node < nodeCount; node++) {
      const label = data.readUInt32LE(labels + node * 4);
      if (label >= blobLength) throw invalid();
      at = blob + label;
      const typeAndSize = compressed();
      const type = typeAndSize >> 1;
      if (type < 0 || type >= typeCount) throw invalid();
      const size = typeAndSize & 1 ? compressed() : types[type].size;
      if (size <= 0) continue;
      counts[type]++;
      sizes[type] += size;
    }
    const merged = new Map<string, HeapType>();
    let objects = 0;
    types.forEach((info, index) => {
      if (!counts[index] || !info.name || info.name === 'UNDEFINED') return;
      const type = info.name.replace(bucket, '');
      const module = baseName(info.module ?? '');
      const key = `${type}\u0000${module}`;
      const entry = merged.get(key) ?? { type, module, count: 0, size: 0 };
      entry.count += counts[index];
      entry.size! += sizes[index];
      merged.set(key, entry);
      objects += counts[index];
    });
    return { size: total, objects, types: sortedTypes(merged.values()), sizes: true };
  } catch (error) {
    if (error instanceof RangeError) throw invalid();
    throw error;
  }
}

const number = (text: string) => Number(text.replace(/[^\d]/g, ''));

/**
 * Report printed by `dotnet-gcdump report <file>` (invariant culture): the GC heap totals and the object count of each type.
 * Its "Object Bytes" column is the size of the first object of each type, not the size of all of them, so sizes by type
 * are left unknown.
 */
export function parseHeapReport(text: string): HeapReport {
  let size = 0;
  let objects = 0;
  const types = new Map<string, HeapType>();
  for (const line of text.split(/\r?\n/)) {
    const total = /^\s*([\d,.\s]+?)\s+GC Heap (bytes|objects)\s*$/.exec(line);
    if (total) {
      if (total[2] === 'bytes') size = number(total[1]);
      else objects = number(total[1]);
      continue;
    }
    const row = /^\s*([\d,]+)\s+([\d,]+)\s+(.+?)\s*$/.exec(line);
    if (!row) continue;
    let rest = row[3];
    const module = /\s*\[([^\]]+)\]$/.exec(rest);
    if (module) rest = rest.slice(0, module.index);
    const type = rest.replace(bucket, '').trim();
    if (!type) continue;
    const key = `${type}\u0000${module?.[1] ?? ''}`;
    const entry = types.get(key) ?? { type, module: module?.[1] ?? '', count: 0 };
    entry.count += number(row[2]);
    types.set(key, entry);
  }
  return { size, objects, types: sortedTypes(types.values()), sizes: false };
}

export interface HeapTypeDiff extends HeapType {
  /** Change since the previous snapshot (undefined for the first one). */
  countDiff?: number;
  sizeDiff?: number;
}

/** Types of a snapshot with their change since the previous one (types gone since then included with 0 objects). */
export function heapDiff(current: HeapReport, previous?: HeapReport): HeapTypeDiff[] {
  if (!previous) return current.types.map(t => ({ ...t }));
  const key = (t: HeapType) => `${t.type}\u0000${t.module}`;
  const before = new Map(previous.types.map(t => [key(t), t]));
  const sizes = current.sizes && previous.sizes;
  const rows: HeapTypeDiff[] = current.types.map(t => {
    const old = before.get(key(t));
    before.delete(key(t));
    return { ...t, countDiff: t.count - (old?.count ?? 0), sizeDiff: sizes ? (t.size ?? 0) - (old?.size ?? 0) : undefined };
  });
  for (const old of before.values()) {
    rows.push({ type: old.type, module: old.module, count: 0, size: current.sizes ? 0 : undefined, countDiff: -old.count, sizeDiff: sizes ? -(old.size ?? 0) : undefined });
  }
  return rows;
}

// ===== Collection =====

const lastLines = (result: { stdout: string; stderr: string }) =>
  (result.stderr.trim() || result.stdout.trim()).split(/\r?\n/).filter(line => line.trim()).slice(-6).join('\n');

// Failure of a tool run on a process: the process exited, or the last lines of the tool's output.
function toolError(tool: string, pid: number, result: { code: number; stdout: string; stderr: string }): Error {
  if (!isRunning(pid)) return new Error(l10n.t('The process {0} has exited.', pid));
  return new Error(`${path.basename(tool).replace(/\.exe$/i, '')}: ${lastLines(result) || l10n.t('exit code {0}', result.code)}`);
}

export const cancelled = () => new Error(l10n.t('The collection was cancelled.'));

export interface CounterSample {
  /** Time of the sample, ms since the epoch. */
  time: number;
  values: CounterValue[];
  summary: CounterSummary;
}

/**
 * Live counters of a process: dotnet-counters sessions of three seconds back to back (one sample each, since the tool
 * writes its files when a session ends) until stop(), the exit of the process or a failure of the tool, which rejects
 * `done`. The runtime collects once a second from the start of a session, and the rates (CPU, allocations, collections,
 * exceptions) only come with the second collection: a session of two seconds can end before it on a slow machine.
 */
export class CountersCollector {
  readonly done: Promise<void>;
  private readonly controller = new AbortController();
  private stopped = false;

  constructor(private readonly tool: string, readonly pid: number, readonly providers: string, private readonly folder: string,
    private readonly env: Record<string, string>, private readonly onSample: (sample: CounterSample) => void) {
    this.done = this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.controller.abort();
  }

  private async loop(): Promise<void> {
    let busy = 0;
    for (let index = 0; !this.stopped; index++) {
      const output = path.join(this.folder, `counters-${index % 2}.json`);
      fs.rmSync(output, { force: true });
      const result = await run(this.tool, countersArguments(this.pid, output, this.providers, 3), this.folder, 60000, this.env, this.controller.signal);
      if (this.stopped) return;
      let text = '';
      try { text = fs.readFileSync(output, 'utf8'); } catch { /* no values */ }
      if (result.code === 0) {
        busy = 0;
        const values = parseCounters(text);
        if (values.length) this.onSample({ time: Date.now(), values, summary: counterSummary(values) });
        continue;
      }
      // The session of the previous chunk (or of another tool) can linger for a moment.
      if (/already in progress/i.test(result.stdout + result.stderr) && busy++ < 5 && isRunning(this.pid)) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      throw toolError(this.tool, this.pid, result);
    }
  }
}

export interface CpuTrace {
  report: CpuReport;
  /** EventPipe trace (opens in Visual Studio and PerfView). */
  trace: string;
  /** Speedscope conversion (opens in speedscope.app). */
  speedscope: string;
}

/** Samples the threads of a process for some seconds (dotnet-trace) and reads the CPU usage by method of the trace. */
export async function collectCpuTrace(tool: string, pid: number, trace: string, seconds: number, env: Record<string, string>, signal?: AbortSignal): Promise<CpuTrace> {
  const speedscope = speedscopeFile(trace);
  for (const file of [trace, speedscope]) fs.rmSync(file, { force: true });
  const result = await run(tool, traceArguments(pid, trace, seconds), path.dirname(trace), (seconds + 300) * 1000, env, signal);
  if (signal?.aborted) throw cancelled();
  if (result.code !== 0 || !fs.existsSync(speedscope)) throw toolError(tool, pid, result);
  return { report: cpuReport(JSON.parse(fs.readFileSync(speedscope, 'utf8')) as Speedscope), trace, speedscope };
}

/**
 * Traces the events of some EventPipe providers of a process for some seconds (dotnet-trace) and reads those of the
 * `names` providers from the trace (at most `limit` events). dotnet-trace versions without the --rundown option collect
 * the runtime's rundown too.
 */
export async function collectEventTrace(tool: string, pid: number, trace: string, seconds: number, providers: string, names: readonly string[],
  env: Record<string, string>, signal?: AbortSignal, limit?: number): Promise<NetTrace> {
  fs.rmSync(trace, { force: true });
  const collect = (rundown: boolean) =>
    run(tool, eventTraceArguments(pid, trace, seconds, providers, rundown), path.dirname(trace), (seconds + 300) * 1000, env, signal);
  let result = await collect(false);
  if (result.code !== 0 && !signal?.aborted && /--rundown/.test(result.stdout + result.stderr)) result = await collect(true);
  if (signal?.aborted) throw cancelled();
  if (result.code !== 0 || !fs.existsSync(trace)) throw toolError(tool, pid, result);
  return readNetTrace(await fs.promises.readFile(trace), names, limit);
}

/**
 * Heap snapshot of a process (dotnet-gcdump collect, which runs a full garbage collection first) and its objects by type,
 * read from the .gcdump file; when its format is not recognized, the object counts of the tool's report.
 */
export async function takeHeapSnapshot(tool: string, pid: number, file: string, env: Record<string, string>, signal?: AbortSignal): Promise<HeapReport> {
  fs.rmSync(file, { force: true });
  const result = await run(tool, ['collect', '-p', String(pid), '-o', file], path.dirname(file), 600000, env, signal);
  if (signal?.aborted) throw cancelled();
  if (result.code !== 0 || !fs.existsSync(file)) throw toolError(tool, pid, result);
  try {
    return readHeapDump(fs.readFileSync(file));
  } catch {
    const report = await run(tool, ['report', file], path.dirname(file), 600000, env, signal);
    if (report.code !== 0) throw toolError(tool, pid, report);
    return parseHeapReport(report.stdout);
  }
}

/** Installs diagnostic tools into a tool folder with the .NET SDK (`dotnet tool install`, from the user's NuGet sources). */
export async function installTools(tools: readonly DiagnosticTool[], folder: string, onTool?: (tool: DiagnosticTool) => void, dotnet = 'dotnet'): Promise<void> {
  fs.mkdirSync(folder, { recursive: true });
  for (const tool of tools) {
    onTool?.(tool);
    const result = await run(dotnet, installArguments(tool, folder), folder, 600000);
    if (result.code !== 0 && !/already installed/i.test(result.stdout + result.stderr))
      throw new Error(l10n.t('{0} could not be installed: {1}', tool, lastLines(result) || l10n.t('exit code {0}', result.code)));
  }
}

// Namespaces, types and method of a full method name, split at the dots and pluses outside the angle brackets of the
// compiler-generated names ("<.ctor>b__0_0").
function nameParts(full: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < full.length; i++) {
    if (full[i] === '<') depth++;
    else if (full[i] === '>') depth = Math.max(0, depth - 1);
    else if ((full[i] === '.' || full[i] === '+') && !depth) {
      parts.push(full.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, full.slice(start)];
}

// Declared methods of a method or type name, the most specific first. The compiler names lambdas "<Main>b__0_0", local
// functions "<Main>g__Local|0_0", async and iterator state machines "<RunAsync>d__1" after the method they are in; the
// entry point of top-level statements ("<Main>$") and the closure classes ("<>c") have no declaration.
function declaredNames(name: string): string[] {
  if (!name.startsWith('<')) return name ? [name] : [];
  let depth = 0;
  for (let i = 0; i < name.length; i++) {
    if (name[i] === '<') depth++;
    else if (name[i] === '>' && --depth === 0) {
      const rest = name.slice(i + 1);
      if (rest === '$') return [];
      const local = /^g__([^|]+)/.exec(rest)?.[1];
      return [...local ? [local] : [], ...declaredNames(name.slice(1, i))];
    }
  }
  return [];
}

/**
 * Methods (the most specific first) and type to look up the source of a function of a CPU report: "Ns.Type.Method(int32)"
 * is Method in Type, a constructor "Type..ctor()" is Type, an accessor "get_Name" is also the property Name, and the methods
 * the compiler generates for lambdas, local functions, iterators and async methods ("Type+<>c.<Main>b__0_0()",
 * "Type.<Run>g__Local|0_0()", "Type+<RunAsync>d__1.MoveNext()") are the local function and the method they come from.
 */
export function sourceSymbol(name: string): { methods: string[]; type: string } {
  let full = name.split('(')[0];
  // Generic arguments: List`1[System.__Canon].Add.
  while (/\[[^[\]]*\]/.test(full)) full = full.replace(/\[[^[\]]*\]/g, '');
  const parts = nameParts(full).map(part => part.replace(/`\d+$/, ''));
  let method = parts.pop() ?? '';
  if (/^c?ctor$/.test(method) && parts[parts.length - 1] === '') {
    parts.pop();
    method = '.ctor';
  }
  // Generated types (closures, state machines) come from the methods they are named after; their own methods (MoveNext)
  // are not declared.
  const fromTypes: string[] = [];
  while (parts.length > 1 && parts[parts.length - 1].startsWith('<')) fromTypes.push(...declaredNames(parts.pop()!));
  const owner = parts[parts.length - 1] ?? '';
  const type = owner.startsWith('<') ? '' : owner;
  const names = fromTypes.length && !method.startsWith('<') ? fromTypes : [...declaredNames(method), ...fromTypes];
  const methods = names.flatMap(m => m === '.ctor' || m === '.cctor' ? [type] : /^(get|set|add|remove)_./.test(m) ? [m, m.slice(m.indexOf('_') + 1)] : [m]);
  return { methods: [...new Set(methods.length ? methods : [type])].filter(Boolean), type };
}