// Crash and memory dumps (.dmp), read without a debugger like Visual Studio's "Minidump File Summary":
// - Windows minidumps (MDMP: MiniDumpWriteDump, Task Manager, procdump, Visual Studio's Save Dump As, .NET's createdump,
//   Windows Error Reporting; Breakpad and Crashpad minidumps of other systems too): the system (OS version, processor
//   architecture), the process (ID, creation time, main module, .NET runtimes), the exception that triggered the dump
//   (code, faulting module and offset, access violation address, C++ exception type when the dump holds the memory of
//   its throw information), the modules (version, path, PDB) and the threads. Format: minidumpapiset.h.
// - Linux core dumps (ELF ET_CORE: the kernel, gcore, .NET's createdump): the process (name, arguments, PID), the signal,
//   the threads and the mapped files (NT_PRPSINFO, NT_PRSTATUS, NT_SIGINFO and NT_FILE notes).
// - macOS core dumps (Mach-O MH_CORE): the format and architecture.
// Files are read by ranges: full dumps reach gigabytes.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { l10n } from './l10n';

export interface DumpSource {
  size: number;
  read(offset: number, length: number): Buffer;
}

export function bufferSource(data: Buffer): DumpSource {
  return { size: data.length, read: (offset, length) => data.subarray(offset, Math.min(data.length, offset + length)) };
}

export interface DumpModule {
  path: string;
  name: string;
  base: string;
  size: number;
  version: string;
  /** PDB file name and the key of the symbol server (GUID and age). */
  pdb: string;
  symbolKey: string;
}

export interface DumpThread {
  id: number;
  name: string;
  priority: number;
  suspendCount: number;
}

export interface DumpException {
  thread: number;
  code: string;
  name: string;
  description: string;
  address: string;
  /** Module and offset of the address ("app.exe+0x1234"), when known. */
  location: string;
}

export interface DumpSummary {
  format: 'minidump' | 'elf' | 'macho';
  size: number;
  time: string | null;
  /** full, heap, mini (Windows minidumps) or core. */
  kind: 'full' | 'heap' | 'mini' | 'core';
  heap: boolean;
  flags: string[];
  platform: string;
  os: string;
  osName: string;
  build: string;
  architecture: string;
  processors: number;
  processId: number | null;
  processName: string;
  processPath: string;
  commandLine: string;
  created: string | null;
  runtimes: { name: string; version: string; path: string }[];
  exception: DumpException | null;
  modules: DumpModule[];
  unloaded: { path: string; base: string; size: number }[];
  threads: DumpThread[];
  comment: string;
  warnings: string[];
}

/** Reads a dump file (by ranges). Throws when the file is not a dump this module understands. */
export function readDumpFile(file: string): DumpSummary {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    return readDump({
      size,
      read: (offset, length) => {
        const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
        if (buffer.length) fs.readSync(fd, buffer, 0, buffer.length, offset);
        return buffer;
      }
    });
  } finally {
    fs.closeSync(fd);
  }
}

export function readDump(source: DumpSource): DumpSummary {
  const magic = source.read(0, 4);
  if (magic.toString('latin1') === 'MDMP') return readMinidump(source);
  if (magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return readElfCore(source);
  if (magic.length === 4 && [0xfeedfacf, 0xfeedface].includes(magic.readUInt32LE(0))) return readMachCore(source);
  throw new Error(l10n.t('This file is not a minidump or a core dump.'));
}

const empty = (format: DumpSummary['format'], size: number): DumpSummary => ({
  format, size, time: null, kind: 'core', heap: false, flags: [], platform: '', os: '', osName: '', build: '', architecture: '', processors: 0,
  processId: null, processName: '', processPath: '', commandLine: '', created: null, runtimes: [], exception: null, modules: [], unloaded: [],
  threads: [], comment: '', warnings: []
});

const fileName = (file: string) => file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);
const hex = (value: bigint | number, digits: number) => `0x${value.toString(16).toUpperCase().padStart(digits, '0')}`;

// ===== Windows minidumps =====

const architectures: Record<number, string> = { 0: 'x86', 5: 'ARM', 6: 'IA64', 9: 'x64', 12: 'ARM64' };
// Breakpad/Crashpad platform IDs (MD_OS_*) of non-Windows minidumps.
const platforms: Record<number, string> = { 2: 'Windows', 0x8000: 'macOS', 0x8101: 'iOS', 0x8201: 'Linux', 0x8202: 'Solaris', 0x8203: 'Android', 0x8206: 'Fuchsia' };

/** MINIDUMP_TYPE flags, as named by minidumpapiset.h. */
export const minidumpFlags: [number, string][] = [
  [0x1, 'WithDataSegs'], [0x2, 'WithFullMemory'], [0x4, 'WithHandleData'], [0x8, 'FilterMemory'], [0x10, 'ScanMemory'],
  [0x20, 'WithUnloadedModules'], [0x40, 'WithIndirectlyReferencedMemory'], [0x80, 'FilterModulePaths'], [0x100, 'WithProcessThreadData'],
  [0x200, 'WithPrivateReadWriteMemory'], [0x400, 'WithoutOptionalData'], [0x800, 'WithFullMemoryInfo'], [0x1000, 'WithThreadInfo'],
  [0x2000, 'WithCodeSegs'], [0x4000, 'WithoutAuxiliaryState'], [0x8000, 'WithFullAuxiliaryState'], [0x10000, 'WithPrivateWriteCopyMemory'],
  [0x20000, 'IgnoreInaccessibleMemory'], [0x40000, 'WithTokenInformation'], [0x80000, 'WithModuleHeaders'], [0x100000, 'FilterTriage'],
  [0x200000, 'WithAvxXStateContext'], [0x400000, 'WithIptTrace'], [0x800000, 'ScanInaccessiblePartialPages']
];

/** MINIDUMP_TYPE of the dumps written by Create Dump File for native processes (Visual Studio's choices). */
export const nativeDumpFlags = {
  mini: 0x4 | 0x20 | 0x40 | 0x100 | 0x800 | 0x1000,
  heap: 0x1 | 0x4 | 0x20 | 0x40 | 0x100 | 0x200 | 0x800 | 0x1000 | 0x8000 | 0x20000,
  full: 0x2 | 0x4 | 0x20 | 0x800 | 0x1000 | 0x8000 | 0x20000
};

/** Windows version name of a system (major, minor, build, product type: 1 workstation, 2 domain controller, 3 server). */
export function windowsName(major: number, minor: number, build: number, productType: number): string {
  const server = productType !== 1;
  if (major === 10 && minor === 0) {
    if (!server) return build >= 22000 ? 'Windows 11' : 'Windows 10';
    return build >= 26100 ? 'Windows Server 2025' : build >= 20348 ? 'Windows Server 2022' : build >= 17763 ? 'Windows Server 2019' : 'Windows Server 2016';
  }
  const names: Record<string, [string, string]> = {
    '6.3': ['Windows 8.1', 'Windows Server 2012 R2'], '6.2': ['Windows 8', 'Windows Server 2012'], '6.1': ['Windows 7', 'Windows Server 2008 R2'],
    '6.0': ['Windows Vista', 'Windows Server 2008'], '5.2': ['Windows XP x64', 'Windows Server 2003'], '5.1': ['Windows XP', 'Windows XP']
  };
  const entry = names[`${major}.${minor}`];
  return entry ? entry[server ? 1 : 0] : '';
}

/** Name of an exception code (NTSTATUS of the exception record), or ''. */
export function exceptionName(code: number): string {
  const names: Record<number, () => string> = {
    0x80000002: () => l10n.t('Datatype misalignment'),
    0x80000003: () => l10n.t('Breakpoint'),
    0x80000004: () => l10n.t('Single step'),
    0xc0000005: () => l10n.t('Access violation'),
    0xc0000006: () => l10n.t('In-page I/O error'),
    0xc0000008: () => l10n.t('Invalid handle'),
    0xc000001d: () => l10n.t('Illegal instruction'),
    0xc0000025: () => l10n.t('Noncontinuable exception'),
    0xc000008c: () => l10n.t('Array bounds exceeded'),
    0xc000008e: () => l10n.t('Floating-point division by zero'),
    0xc0000090: () => l10n.t('Floating-point invalid operation'),
    0xc0000091: () => l10n.t('Floating-point overflow'),
    0xc0000094: () => l10n.t('Integer division by zero'),
    0xc0000095: () => l10n.t('Integer overflow'),
    0xc0000096: () => l10n.t('Privileged instruction'),
    0xc00000fd: () => l10n.t('Stack overflow'),
    0xc0000135: () => l10n.t('DLL not found'),
    0xc0000139: () => l10n.t('Entry point not found'),
    0xc0000142: () => l10n.t('DLL initialization failed'),
    0xc0000374: () => l10n.t('Heap corruption'),
    0xc0000409: () => l10n.t('Stack buffer overrun or fail fast'),
    0xc0000417: () => l10n.t('Invalid C runtime parameter'),
    0xc0000420: () => l10n.t('Assertion failure'),
    0xc0000602: () => l10n.t('Fail fast exception'),
    0x40000015: () => l10n.t('Fatal application exit'),
    0x40010005: () => l10n.t('Control-C'),
    0xe0434352: () => l10n.t('.NET exception'),
    0xe0434f4d: () => l10n.t('.NET Framework exception'),
    0xe06d7363: () => l10n.t('C++ exception')
  };
  return names[code >>> 0]?.() ?? '';
}

interface Range { start: bigint; size: bigint; offset: number }

class Minidump {
  readonly directory = new Map<number, { size: number; rva: number }>();
  private memory: Range[] | undefined;

  constructor(readonly source: DumpSource) {
    const header = source.read(0, 32);
    if (header.length < 32) throw new Error(l10n.t('The dump file is truncated.'));
    const count = header.readUInt32LE(8);
    const rva = header.readUInt32LE(12);
    const entries = source.read(rva, count * 12);
    for (let i = 0; i + 12 <= entries.length; i += 12) {
      const type = entries.readUInt32LE(i);
      // Unused entries are type 0; the first stream of a type wins, like dbghelp.
      if (type && !this.directory.has(type)) this.directory.set(type, { size: entries.readUInt32LE(i + 4), rva: entries.readUInt32LE(i + 8) });
    }
  }

  stream(type: number): Buffer | undefined {
    const entry = this.directory.get(type);
    return entry ? this.source.read(entry.rva, entry.size) : undefined;
  }

  /** MINIDUMP_STRING (UTF-16, length in bytes) at an RVA. */
  string(rva: number): string {
    if (!rva) return '';
    const length = this.source.read(rva, 4);
    if (length.length < 4) return '';
    return this.source.read(rva + 4, Math.min(length.readUInt32LE(0), 64 * 1024)).toString('utf16le');
  }

  /** Bytes of the process memory from an address (up to `length`, within one range), when the dump holds them. */
  readMemory(address: bigint, length: number): Buffer | undefined {
    if (!this.memory) {
      this.memory = [];
      const list = this.stream(5);
      if (list && list.length >= 4) {
        for (let i = 0, count = list.readUInt32LE(0); i < count && 4 + i * 16 + 16 <= list.length; i++) {
          const o = 4 + i * 16;
          this.memory.push({ start: list.readBigUInt64LE(o), size: BigInt(list.readUInt32LE(o + 8)), offset: list.readUInt32LE(o + 12) });
        }
      }
      const list64 = this.stream(9);
      if (list64 && list64.length >= 16) {
        let offset = Number(list64.readBigUInt64LE(8));
        for (let i = 0, count = Number(list64.readBigUInt64LE(0)); i < count && 16 + i * 16 + 16 <= list64.length; i++) {
          const o = 16 + i * 16;
          const size = list64.readBigUInt64LE(o + 8);
          this.memory.push({ start: list64.readBigUInt64LE(o), size, offset });
          offset += Number(size);
        }
      }
    }
    const range = this.memory.find(r => address >= r.start && address < r.start + r.size);
    if (!range) return undefined;
    const available = Number(range.start + range.size - address);
    const data = this.source.read(range.offset + Number(address - range.start), Math.min(length, available));
    return data.length ? data : undefined;
  }
}

function fileVersion(record: Buffer, offset: number): string {
  if (record.readUInt32LE(offset) !== 0xfeef04bd) return '';
  const ms = record.readUInt32LE(offset + 8);
  const ls = record.readUInt32LE(offset + 12);
  return `${ms >>> 16}.${ms & 0xffff}.${ls >>> 16}.${ls & 0xffff}`;
}

function guid(data: Buffer, offset: number): string {
  const part = (start: number, end: number) => data.subarray(offset + start, offset + end).toString('hex').toUpperCase();
  return `${data.readUInt32LE(offset).toString(16).toUpperCase().padStart(8, '0')}${data.readUInt16LE(offset + 4).toString(16).toUpperCase().padStart(4, '0')}` +
    `${data.readUInt16LE(offset + 6).toString(16).toUpperCase().padStart(4, '0')}${part(8, 16)}`;
}

/** .NET runtimes hosted by the process, from the runtime modules (coreclr, clr, mscorwks). */
export function runtimesOf(modules: { path: string; version: string }[]): DumpSummary['runtimes'] {
  const result: DumpSummary['runtimes'] = [];
  for (const module of modules) {
    const name = fileName(module.path).toLowerCase();
    if (/^(lib)?coreclr\.(dll|so|dylib)$/.test(name)) {
      const shared = /Microsoft\.NETCore\.App[\\/](\d[^\\/]*)[\\/]/i.exec(module.path);
      result.push({ name: '.NET', version: shared?.[1] ?? module.version, path: module.path });
    } else if (name === 'clr.dll' || name === 'mscorwks.dll') {
      result.push({ name: '.NET Framework', version: module.version, path: module.path });
    }
  }
  return result;
}

// Type of a Microsoft C++ exception (0xE06D7363): ThrowInfo -> CatchableTypeArray -> first CatchableType -> TypeDescriptor
// name (".?AVruntime_error@std@@"). 64-bit processes store image-relative offsets, 32-bit ones pointers.
function cppExceptionType(dump: Minidump, parameters: bigint[], pointer: number): string {
  if (parameters.length < 3 || parameters[0] !== 0x19930520n && parameters[0] !== 0x19930521n && parameters[0] !== 0x19930522n) return '';
  const image = pointer === 8 ? parameters[3] ?? 0n : 0n;
  const at = (value: number) => pointer === 8 ? image + BigInt(value >>> 0) : BigInt(value >>> 0);
  const read = (address: bigint, length: number) => {
    const data = dump.readMemory(address, length);
    return data && data.length >= length ? data : undefined;
  };
  const throwInfo = read(parameters[2], 16);
  if (!throwInfo) return '';
  const array = read(at(throwInfo.readInt32LE(12)), 8);
  if (!array || array.readInt32LE(0) < 1) return '';
  const catchable = read(at(array.readInt32LE(4)), 8);
  if (!catchable) return '';
  const descriptor = dump.readMemory(at(catchable.readInt32LE(4)) + BigInt(pointer * 2), 256);
  if (!descriptor) return '';
  const end = descriptor.indexOf(0);
  return undecorateType(descriptor.subarray(0, end < 0 ? descriptor.length : end).toString('latin1'));
}

/** Readable name of a decorated RTTI type name: ".?AVruntime_error@std@@" -> "std::runtime_error" (templates kept as is). */
export function undecorateType(name: string): string {
  const match = /^\.\?A[UVT](.+)@@$/.exec(name);
  if (!match || match[1].includes('?')) return name;
  return match[1].split('@').reverse().join('::');
}

function readMinidump(source: DumpSource): DumpSummary {
  const dump = new Minidump(source);
  const summary = empty('minidump', source.size);
  const header = source.read(0, 32);
  const stamp = header.readUInt32LE(20);
  summary.time = stamp ? new Date(stamp * 1000).toISOString() : null;
  const flags = Number(header.readBigUInt64LE(24) & 0xffffffffn);
  summary.flags = minidumpFlags.filter(([bit]) => flags & bit).map(([, name]) => name);
  summary.kind = flags & 0x2 ? 'full' : flags & 0x200 || dump.directory.has(9) ? 'heap' : 'mini';
  summary.heap = summary.kind !== 'mini';

  let pointer = 8;
  const system = dump.stream(7);
  if (system && system.length >= 32) {
    const architecture = system.readUInt16LE(0);
    summary.architecture = architectures[architecture] ?? `0x${architecture.toString(16)}`;
    pointer = architecture === 0 || architecture === 5 ? 4 : 8;
    summary.processors = system.readUInt8(6);
    const [major, minor, build, platform] = [system.readUInt32LE(8), system.readUInt32LE(12), system.readUInt32LE(16), system.readUInt32LE(20)];
    summary.platform = platforms[platform] ?? '';
    const servicePack = dump.string(system.readUInt32LE(24));
    if (platform === 2) {
      summary.os = `${major}.${minor}.${build}`;
      summary.osName = [windowsName(major, minor, build, system.readUInt8(7)), servicePack].filter(Boolean).join(' ');
    } else {
      // Breakpad stores the kernel release and version in the CSD string ("5.15.0 #1 SMP...").
      summary.os = servicePack || `${major}.${minor}.${build}`;
    }
  } else {
    summary.warnings.push(l10n.t('The dump has no system information.'));
  }

  const misc = dump.stream(15);
  if (misc && misc.length >= 24) {
    const info = misc.readUInt32LE(4);
    if (info & 0x1) summary.processId = misc.readUInt32LE(8);
    if (info & 0x2 && misc.readUInt32LE(12)) summary.created = new Date(misc.readUInt32LE(12) * 1000).toISOString();
    if (info & 0x100 && misc.length >= 752) summary.build = misc.subarray(232, 752).toString('utf16le').replace(/\0[\s\S]*$/, '');
  }

  const modules = dump.stream(4);
  if (modules && modules.length >= 4) {
    for (let i = 0, count = modules.readUInt32LE(0); i < count && 4 + (i + 1) * 108 <= modules.length; i++) {
      const record = modules.subarray(4 + i * 108, 4 + (i + 1) * 108);
      const modulePath = dump.string(record.readUInt32LE(20));
      let pdb = '';
      let symbolKey = '';
      const cvSize = record.readUInt32LE(76);
      if (cvSize >= 24 && cvSize < 4096) {
        const cv = source.read(record.readUInt32LE(80), cvSize);
        if (cv.length >= 24 && cv.readUInt32LE(0) === 0x53445352) {
          const end = cv.indexOf(0, 24);
          pdb = cv.subarray(24, end < 0 ? cv.length : end).toString('utf8');
          symbolKey = `${guid(cv, 4)}${cv.readUInt32LE(20).toString(16).toUpperCase()}`;
        }
      }
      summary.modules.push({
        path: modulePath, name: fileName(modulePath), base: hex(record.readBigUInt64LE(0), pointer * 2), size: record.readUInt32LE(8),
        version: fileVersion(record, 24), pdb, symbolKey
      });
    }
  }
  const main = summary.modules[0];
  if (main) {
    summary.processPath = main.path;
    summary.processName = main.name;
  }
  summary.runtimes = runtimesOf(summary.modules);

  const unloaded = dump.stream(14);
  if (unloaded && unloaded.length >= 12) {
    const [headerSize, entrySize, count] = [unloaded.readUInt32LE(0), unloaded.readUInt32LE(4), unloaded.readUInt32LE(8)];
    for (let i = 0; entrySize >= 24 && i < count && headerSize + (i + 1) * entrySize <= unloaded.length; i++) {
      const o = headerSize + i * entrySize;
      summary.unloaded.push({ path: dump.string(unloaded.readUInt32LE(o + 20)), base: hex(unloaded.readBigUInt64LE(o), pointer * 2), size: unloaded.readUInt32LE(o + 8) });
    }
  }

  const names = new Map<number, string>();
  const threadNames = dump.stream(24);
  if (threadNames && threadNames.length >= 4) {
    for (let i = 0, count = threadNames.readUInt32LE(0); i < count && 4 + (i + 1) * 12 <= threadNames.length; i++) {
      const o = 4 + i * 12;
      names.set(threadNames.readUInt32LE(o), dump.string(Number(threadNames.readBigUInt64LE(o + 4))));
    }
  }
  const threads = dump.stream(3);
  if (threads && threads.length >= 4) {
    for (let i = 0, count = threads.readUInt32LE(0); i < count && 4 + (i + 1) * 48 <= threads.length; i++) {
      const o = 4 + i * 48;
      const id = threads.readUInt32LE(o);
      summary.threads.push({ id, name: names.get(id) ?? '', suspendCount: threads.readUInt32LE(o + 4), priority: threads.readInt32LE(o + 12) });
    }
  }

  const exception = dump.stream(6);
  if (exception && exception.length >= 160) {
    const code = exception.readUInt32LE(8);
    const address = exception.readBigUInt64LE(24);
    const count = Math.min(15, exception.readUInt32LE(32));
    const parameters = Array.from({ length: count }, (_, i) => exception.readBigUInt64LE(40 + i * 8));
    const name = exceptionName(code);
    let description = '';
    if ((code === 0xc0000005 || code === 0xc0000006) && parameters.length >= 2) {
      const location = hex(parameters[1], pointer * 2);
      description = parameters[0] === 1n ? l10n.t('Access violation writing location {0}.', location)
        : parameters[0] === 8n ? l10n.t('Access violation executing location {0}.', location) : l10n.t('Access violation reading location {0}.', location);
    } else if (code === 0xe06d7363 && parameters.length >= 3) {
      const type = cppExceptionType(dump, parameters, pointer);
      description = l10n.t('Microsoft C++ exception: {0} at memory location {1}.', type || '?', hex(parameters[1], pointer * 2));
    } else if ((code === 0xe0434352 || code === 0xe0434f4d) && parameters.length >= 1) {
      description = l10n.t('.NET exception (HRESULT {0}): analyze the dump with dotnet-dump to see its type, message and stack.', hex(Number(parameters[0] & 0xffffffffn), 8));
    }
    const module = summary.modules.find(m => {
      const base = BigInt(m.base);
      return address >= base && address < base + BigInt(m.size);
    });
    summary.exception = {
      thread: exception.readUInt32LE(0), code: hex(code, 8), name, description, address: hex(address, pointer * 2),
      location: module ? `${module.name}+0x${(address - BigInt(module.base)).toString(16).toUpperCase()}` : ''
    };
  }

  const comment = dump.stream(11) ?? dump.stream(10);
  if (comment) summary.comment = (dump.directory.has(11) ? comment.toString('utf16le') : comment.toString('latin1')).replace(/\0[\s\S]*$/, '');
  return summary;
}

// ===== ELF core dumps (Linux) =====

const machines: Record<number, string> = { 3: 'x86', 0x28: 'ARM', 0x3e: 'x64', 0xb7: 'ARM64', 0xf3: 'RISC-V', 0x102: 'LoongArch' };
const signals: Record<number, [string, () => string]> = {
  2: ['SIGINT', () => l10n.t('Control-C')], 3: ['SIGQUIT', () => l10n.t('Quit')], 4: ['SIGILL', () => l10n.t('Illegal instruction')],
  5: ['SIGTRAP', () => l10n.t('Breakpoint')], 6: ['SIGABRT', () => l10n.t('Aborted')], 7: ['SIGBUS', () => l10n.t('Bus error')],
  8: ['SIGFPE', () => l10n.t('Floating-point exception')], 9: ['SIGKILL', () => l10n.t('Killed')], 11: ['SIGSEGV', () => l10n.t('Segmentation fault')],
  15: ['SIGTERM', () => l10n.t('Terminated')], 31: ['SIGSYS', () => l10n.t('Bad system call')]
};

function readElfCore(source: DumpSource): DumpSummary {
  const summary = empty('elf', source.size);
  const header = source.read(0, 64);
  const is64 = header[4] === 2;
  if (header[5] !== 1) throw new Error(l10n.t('Big-endian core dumps are not supported.'));
  if (header.readUInt16LE(16) !== 4) throw new Error(l10n.t('This ELF file is not a core dump.'));
  summary.platform = 'Linux';
  const machine = header.readUInt16LE(18);
  summary.architecture = machines[machine] ?? `0x${machine.toString(16)}`;
  const word = is64 ? 8 : 4;
  const readWord = (data: Buffer, offset: number) => is64 ? data.readBigUInt64LE(offset) : BigInt(data.readUInt32LE(offset));
  const programOffset = Number(readWord(header, is64 ? 32 : 28));
  const entrySize = header.readUInt16LE(is64 ? 54 : 42);
  const count = header.readUInt16LE(is64 ? 56 : 44);
  const programs = source.read(programOffset, entrySize * count);
  const files = new Map<string, bigint>();
  for (let i = 0; i < count && (i + 1) * entrySize <= programs.length; i++) {
    const o = i * entrySize;
    if (programs.readUInt32LE(o) !== 4) continue;
    const offset = Number(is64 ? programs.readBigUInt64LE(o + 8) : BigInt(programs.readUInt32LE(o + 4)));
    const size = Number(is64 ? programs.readBigUInt64LE(o + 32) : BigInt(programs.readUInt32LE(o + 16)));
    const notes = source.read(offset, Math.min(size, 64 * 1024 * 1024));
    for (let n = 0; n + 12 <= notes.length;) {
      const [nameSize, descSize, type] = [notes.readUInt32LE(n), notes.readUInt32LE(n + 4), notes.readUInt32LE(n + 8)];
      const descStart = n + 12 + Math.ceil(nameSize / 4) * 4;
      const desc = notes.subarray(descStart, descStart + descSize);
      n = descStart + Math.ceil(descSize / 4) * 4;
      if (type === 1 && desc.length >= (is64 ? 36 : 28)) {
        // NT_PRSTATUS: one per thread (pr_pid is the thread ID); the first one is the thread that received the signal.
        const id = desc.readInt32LE(is64 ? 32 : 24);
        summary.threads.push({ id, name: '', priority: 0, suspendCount: 0 });
        const signal = desc.readInt32LE(0);
        if (!summary.exception && signal) {
          const [name, description] = signals[signal] ?? [`SIG${signal}`, () => ''];
          summary.exception = { thread: id, code: name, name: description(), description: '', address: '', location: '' };
        }
      } else if (type === 3 && desc.length >= (is64 ? 136 : 124)) {
        // NT_PRPSINFO: pid, program name (16 characters) and arguments (80 characters).
        summary.processId = desc.readInt32LE(is64 ? 24 : 12);
        const text = (start: number, length: number) => desc.subarray(start, start + length).toString('utf8').replace(/\0[\s\S]*$/, '');
        summary.processName = text(is64 ? 40 : 28, 16);
        summary.commandLine = text(is64 ? 56 : 44, 80).trim();
      } else if (type === 0x53494749 && desc.length >= (is64 ? 24 : 16) && summary.exception) {
        // NT_SIGINFO: fault address of SIGSEGV, SIGBUS, SIGILL and SIGFPE.
        const signal = desc.readInt32LE(0);
        if ([4, 7, 8, 11].includes(signal)) summary.exception.address = hex(readWord(desc, is64 ? 16 : 12), word * 2);
      } else if (type === 0x46494c45 && desc.length >= word * 2) {
        // NT_FILE: count, page size, then (start, end, offset) for each mapping and the file names.
        const mappings = Number(readWord(desc, 0));
        let at = word * 2 + mappings * word * 3;
        for (let m = 0; m < mappings && at < desc.length; m++) {
          const end = desc.indexOf(0, at);
          const name = desc.subarray(at, end < 0 ? desc.length : end).toString('utf8');
          const start = readWord(desc, word * 2 + m * word * 3);
          if (!files.has(name) || start < files.get(name)!) files.set(name, start);
          at = (end < 0 ? desc.length : end) + 1;
        }
      }
    }
  }
  summary.modules = [...files].sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
    .map(([file, start]) => ({ path: file, name: fileName(file), base: hex(start, word * 2), size: 0, version: '', pdb: '', symbolKey: '' }));
  const program = summary.modules.find(m => m.name.startsWith(summary.processName) && summary.processName) ?? summary.modules[0];
  if (program) summary.processPath = program.path;
  summary.runtimes = runtimesOf(summary.modules);
  return summary;
}

function readMachCore(source: DumpSource): DumpSummary {
  const summary = empty('macho', source.size);
  const header = source.read(0, 16);
  if (header.readUInt32LE(12) !== 4) throw new Error(l10n.t('This Mach-O file is not a core dump.'));
  summary.platform = 'macOS';
  const cpu = header.readUInt32LE(4);
  summary.architecture = cpu === 0x01000007 ? 'x64' : cpu === 0x0100000c ? 'ARM64' : cpu === 7 ? 'x86' : `0x${cpu.toString(16)}`;
  return summary;
}

// ===== Debugging =====

/** Folders where the debugger looks for symbols: the dump's folder and the folders of its modules on this machine. */
export function symbolSearchPaths(file: string, summary: DumpSummary, exists: (folder: string) => boolean = fs.existsSync): string[] {
  const folders = [path.dirname(file)];
  const system = (process.env.SystemRoot ?? 'C:\\Windows').toLowerCase();
  for (const module of summary.modules) {
    const folder = path.dirname(module.path);
    if (!folder || folder === '.' || folder.toLowerCase().startsWith(system)) continue;
    if (!folders.some(f => f.toLowerCase() === folder.toLowerCase()) && exists(folder)) folders.push(folder);
  }
  return folders;
}

/**
 * Debug configuration opening the dump in the native debugger: cppvsdbg with dumpPath (Windows minidumps), cppdbg with
 * coreDumpPath and gdb (Linux core dumps, which need the program). Undefined when this machine cannot debug the dump.
 */
export function dumpDebugConfiguration(file: string, summary: DumpSummary, platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = fs.existsSync): Record<string, unknown> | undefined {
  const name = `MS: ${l10n.t('Debug {0}', fileName(file))}`;
  if (summary.format === 'minidump' && platform === 'win32') {
    return {
      type: 'cppvsdbg', request: 'launch', name, program: summary.processPath && exists(summary.processPath) ? summary.processPath : file, dumpPath: file,
      symbolOptions: { searchPaths: symbolSearchPaths(file, summary, exists), searchMicrosoftSymbolServer: false }
    };
  }
  if (summary.format === 'elf' && platform === 'linux' && summary.processPath) {
    return { type: 'cppdbg', request: 'launch', name, program: summary.processPath, coreDumpPath: file, cwd: path.dirname(file), MIMode: 'gdb' };
  }
  return undefined;
}

/** dotnet-dump analyze commands of the .NET analyses of the Dump Summary. */
export const managedAnalyses: Record<string, string[]> = {
  exception: ['pe -nested', 'clrstack'],
  threads: ['clrthreads'],
  heap: ['dumpheap -stat']
};

export function analyzeArguments(file: string, analysis: string): string[] {
  return ['analyze', file, ...(managedAnalyses[analysis] ?? []).flatMap(command => ['--command', command]), '--command', 'exit'];
}

// ===== Summary =====

const pad = (value: number) => String(value).padStart(2, '0');
/** Local date and time "2025-01-31 14:05:09". */
export function localTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Fields of the Dump Summary (and of Copy All), in Visual Studio's order; empty ones are left out. */
export function summaryRows(file: string, summary: DumpSummary, modified?: Date): { key: string; label: string; value: string }[] {
  const rows: { key: string; label: string; value: string }[] = [];
  const add = (key: string, label: string, value: string) => { if (value) rows.push({ key, label, value }); };
  const exception = summary.exception;
  add('file', l10n.t('Dump File'), `${fileName(file)} : ${file}`);
  if (modified) add('modified', l10n.t('Last Write Time'), localTime(modified));
  add('time', l10n.t('Dump Time'), summary.time ? localTime(new Date(summary.time)) : '');
  add('process', l10n.t('Process Name'), summary.processPath && summary.processPath !== summary.processName ? `${summary.processName} : ${summary.processPath}` : summary.processName);
  add('pid', l10n.t('Process ID'), summary.processId !== null ? String(summary.processId) : '');
  add('started', l10n.t('Process Start Time'), summary.created ? localTime(new Date(summary.created)) : '');
  add('commandLine', l10n.t('Command Line'), summary.commandLine);
  add('architecture', l10n.t('Process Architecture'), summary.architecture);
  add('exceptionCode', l10n.t('Exception Code'), exception ? [exception.code, exception.name].filter(Boolean).join(' — ') : '');
  add('exceptionInformation', l10n.t('Exception Information'), exception?.description ?? '');
  add('exceptionAddress', l10n.t('Exception Address'), exception?.address ? [exception.address, exception.location].filter(Boolean).join(' — ') : '');
  add('exceptionThread', l10n.t('Exception Thread'), exception ? String(exception.thread) : '');
  add('heap', l10n.t('Heap Information'), summary.format === 'minidump' ? summary.heap ? l10n.t('Present') : l10n.t('Not present') : '');
  add('flags', l10n.t('Dump Type'), summary.flags.join(', '));
  add('os', l10n.t('OS Version'), [summary.osName || summary.platform, summary.os, summary.build ? `(${summary.build})` : ''].filter(Boolean).join(' '));
  add('processors', l10n.t('Processors'), summary.processors ? String(summary.processors) : '');
  add('clr', l10n.t('CLR Version(s)'), summary.runtimes.map(r => `${r.name} ${r.version}`).join(', '));
  add('comment', l10n.t('Comment'), summary.comment);
  return rows;
}

/** Text copied by Copy All: the summary fields, then the modules (name, version, path). */
export function dumpReport(file: string, summary: DumpSummary, modified?: Date): string {
  const lines = summaryRows(file, summary, modified).map(row => `${row.label}: ${row.value}`);
  lines.push('', `${l10n.t('Modules')} (${summary.modules.length})`);
  for (const module of summary.modules) lines.push([module.name, module.version, module.path].join('\t'));
  return lines.join(process.platform === 'win32' ? '\r\n' : '\n');
}
