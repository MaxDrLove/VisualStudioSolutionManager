// Native build systems of folder projects (CMake, Meson, Ninja, GNU Make and NMake), next to the dotnet and MSBuild
// builds of solutions: tool discovery (ms.<tool>Path settings, PATH, the CMake and Ninja bundled with Visual
// Studio, standard install folders), the Visual Studio developer environment for MSVC builds outside MSBuild, CMake
// presets, cache and File API, command plans for Configure / Build / Rebuild / Clean / Test, target lists and
// guidance when a tool is missing. Pure module (no vscode import).
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseJsonWithComments, run, stream } from './Cli';
import { DebugConfiguration } from './Launch';
import { l10n } from './l10n';
import { detectFolder, ProjectType } from './ProjectTypes';

export type Tool = 'cmake' | 'ctest' | 'ninja' | 'make' | 'nmake' | 'meson';

export interface ToolInfo {
  tool: Tool;
  path: string;
  /** Where it was found: a ms.<tool>Path setting, PATH, the copy bundled with Visual Studio or a standard folder. */
  source: 'setting' | 'path' | 'visual-studio' | 'standard';
  version?: string;
}

export type Tools = Partial<Record<Tool, ToolInfo>>;

/** A project defined by the build file of a folder: CMakeLists.txt, meson.build, build.ninja or a makefile. */
export interface FolderProject extends ProjectType {
  file: string;
  directory: string;
}

export function folderProject(directory: string): FolderProject | undefined {
  const type = detectFolder(directory);
  return type && { ...type, directory: path.dirname(type.file) };
}

const isFile = (file: string) => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};
const readText = (file: string) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
};

// ---- Tool discovery ---------------------------------------------------------------------------------------------

export interface DiscoveryOptions {
  /** Paths set by the user (ms.cmakePath...): used as is, never replaced by another copy. */
  overrides?: Partial<Record<Tool, string>>;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Visual Studio installation folders, newest first (their CMake and Ninja are used when PATH has none). */
  visualStudio?: string[];
  exists?: (file: string) => boolean;
}

const executableNames: Record<Tool, string[]> = {
  cmake: ['cmake'], ctest: ['ctest'], ninja: ['ninja'], meson: ['meson'], nmake: ['nmake'], make: ['make', 'gmake', 'mingw32-make']
};

/** Setting that overrides the path of a tool (ctest comes with cmake). */
export const toolSetting = (tool: Tool) => `ms.${tool === 'ctest' ? 'cmake' : tool}Path`;

const variable = (env: NodeJS.ProcessEnv, name: string) =>
  env[name] ?? Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1];

/** Finds a tool: its setting, then PATH, then the copies bundled with Visual Studio, then standard install folders. */
export function findTool(tool: Tool, options: DiscoveryOptions = {}): ToolInfo | undefined {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? isFile;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const env = options.env ?? process.env;
  const override = options.overrides?.[tool]?.trim() ||
    (tool === 'ctest' && options.overrides?.cmake?.trim() ? p.join(p.dirname(options.overrides.cmake.trim()), platform === 'win32' ? 'ctest.exe' : 'ctest') : '');
  if (override) return exists(override) ? { tool, path: override, source: 'setting' } : undefined;
  const executable = (name: string) => platform === 'win32' ? `${name}.exe` : name;
  for (const directory of (variable(env, 'PATH') ?? '').split(platform === 'win32' ? ';' : ':')) {
    const folder = directory.trim().replace(/^"(.*)"$/, '$1');
    if (!folder) continue;
    for (const name of executableNames[tool]) {
      const file = p.join(folder, executable(name));
      if (exists(file)) return { tool, path: file, source: 'path' };
    }
  }
  if (platform === 'win32') {
    for (const root of options.visualStudio ?? []) {
      const cmake = p.join(root, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake');
      const bundled = tool === 'cmake' || tool === 'ctest' ? p.join(cmake, 'CMake', 'bin', `${tool}.exe`) : tool === 'ninja' ? p.join(cmake, 'Ninja', 'ninja.exe') : undefined;
      if (bundled && exists(bundled)) return { tool, path: bundled, source: 'visual-studio' };
    }
  }
  for (const file of standardLocations(tool, platform, env)) if (exists(file)) return { tool, path: file, source: 'standard' };
  return undefined;
}

function standardLocations(tool: Tool, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const p = path.win32;
    const programFiles = [variable(env, 'ProgramFiles') ?? 'C:\\Program Files', variable(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)'];
    switch (tool) {
      case 'cmake': case 'ctest': return programFiles.map(folder => p.join(folder, 'CMake', 'bin', `${tool}.exe`));
      case 'meson': return programFiles.map(folder => p.join(folder, 'Meson', 'meson.exe'));
      case 'make': return ['C:\\msys64\\usr\\bin\\make.exe', 'C:\\msys64\\ucrt64\\bin\\mingw32-make.exe', 'C:\\msys64\\mingw64\\bin\\mingw32-make.exe',
        p.join(programFiles[1], 'GnuWin32', 'bin', 'make.exe')];
      default: return [];
    }
  }
  // Applications started from the macOS Dock or a Linux desktop do not inherit the PATH of login shells.
  const folders = platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : ['/usr/local/bin', '/usr/bin', '/snap/bin'];
  return [...folders.flatMap(folder => executableNames[tool].map(name => path.posix.join(folder, name))),
    ...platform === 'darwin' && tool === 'cmake' ? ['/Applications/CMake.app/Contents/bin/cmake'] : []];
}

/** Version printed by `<tool> --version` (cmake version 3.31.6 → 3.31.6), or undefined. */
export async function toolVersion(file: string): Promise<string | undefined> {
  const result = await run(file, ['--version'], path.dirname(file), 15000);
  return /(\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?)/.exec(`${result.stdout}\n${result.stderr}`)?.[1];
}

/** Finds every native build tool, with its version. */
export async function discoverTools(options: DiscoveryOptions = {}): Promise<Tools> {
  const visualStudio = options.visualStudio ?? (await visualStudioInstallations()).map(i => i.path);
  const tools: Tools = {};
  await Promise.all((['cmake', 'ctest', 'ninja', 'make', 'meson'] as Tool[]).map(async tool => {
    const info = findTool(tool, { ...options, visualStudio });
    if (!info) return;
    info.version = await toolVersion(info.path).catch(() => undefined);
    tools[tool] = info;
  }));
  return tools;
}

/** How to install a missing tool, or that its ms.<tool>Path setting points to a missing file. */
export function missingToolMessage(tool: Tool, platform: NodeJS.Platform = process.platform, override?: string): string {
  if (override?.trim()) return l10n.t('{0} points to a file that does not exist: {1}', toolSetting(tool), override.trim());
  const setting = toolSetting(tool);
  switch (tool) {
    case 'cmake':
    case 'ctest':
      return platform === 'win32'
        ? l10n.t('CMake was not found. Install CMake (https://cmake.org/download or winget install Kitware.CMake) or the "C++ CMake tools for Windows" component of Visual Studio, or set {0}.', setting)
        : l10n.t('CMake was not found. Install CMake (https://cmake.org/download, apt install cmake, brew install cmake...), or set {0}.', setting);
    case 'ninja':
      return platform === 'win32'
        ? l10n.t('Ninja was not found. Install it (winget install Ninja-build.Ninja) or the "C++ CMake tools for Windows" component of Visual Studio, or set {0}.', setting)
        : l10n.t('Ninja was not found. Install it (apt install ninja-build, brew install ninja...), or set {0}.', setting);
    case 'make':
      return platform === 'win32'
        ? l10n.t('GNU Make was not found. Install it (winget install ezwinports.make, choco install make, or MSYS2: pacman -S make), or set {0}.', setting)
        : platform === 'darwin'
          ? l10n.t('GNU Make was not found. Install the Xcode command line tools (xcode-select --install), or set {0}.', setting)
          : l10n.t('GNU Make was not found. Install it (apt install build-essential, dnf install make...), or set {0}.', setting);
    case 'meson':
      return l10n.t('Meson was not found. Install it (pip install meson, or the installer from https://mesonbuild.com), or set {0}.', setting);
    case 'nmake':
      return msvcMissingMessage();
  }
}

export const msvcMissingMessage = () =>
  l10n.t('The Visual Studio C++ build tools were not found: MSVC builds outside MSBuild (Ninja, NMake) need the "Desktop development with C++" workload of Visual Studio or of the Build Tools for Visual Studio.');

export class MissingToolError extends Error {
  constructor(readonly tool: Tool, platform: NodeJS.Platform = process.platform, override?: string) {
    super(missingToolMessage(tool, platform, override));
    this.name = 'MissingToolError';
  }
}

function need(tools: Tools, tool: Tool, platform: NodeJS.Platform): ToolInfo {
  const info = tools[tool];
  if (!info) throw new MissingToolError(tool, platform);
  return info;
}

// ---- Visual Studio and its developer environment ------------------------------------------------------------------

export interface VisualStudio {
  path: string;
  name: string;
  version: string;
  /** vcvarsall.bat, when the MSVC compiler is installed. */
  vcvars?: string;
  /** devenv.exe of the IDE; undefined for the Build Tools, which have no IDE. */
  devenv?: string;
}

const compareVersions = (a: string, b: string) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

function hasMsvc(root: string): boolean {
  const msvc = path.join(root, 'VC', 'Tools', 'MSVC');
  try {
    return fs.readdirSync(msvc).some(version => {
      const bin = path.join(msvc, version, 'bin');
      try {
        return fs.readdirSync(bin).some(host => fs.readdirSync(path.join(bin, host)).some(target => isFile(path.join(bin, host, target, 'cl.exe'))));
      } catch { return false; }
    });
  } catch { return false; }
}

let installations: Promise<VisualStudio[]> | undefined;

/** Visual Studio and Build Tools installations (vswhere), newest first; empty outside Windows. */
export function visualStudioInstallations(): Promise<VisualStudio[]> {
  installations ??= (async () => {
    if (process.platform !== 'win32') return [];
    const vswhere = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    if (!isFile(vswhere)) return [];
    const result = await run(vswhere, ['-all', '-prerelease', '-products', '*', '-format', 'json', '-utf8'], path.dirname(vswhere), 60000);
    let list: { installationPath?: string; displayName?: string; installationVersion?: string; productPath?: string }[];
    try { list = JSON.parse(result.stdout); } catch { return []; }
    return list.filter(entry => entry.installationPath).map(entry => {
      const root = entry.installationPath!;
      const vcvars = path.join(root, 'VC', 'Auxiliary', 'Build', 'vcvarsall.bat');
      // productPath is devenv.exe for the IDE editions and LaunchDevCmd.bat for the Build Tools.
      const devenv = entry.productPath && /[\\/]devenv\.exe$/i.test(entry.productPath) && isFile(entry.productPath) ? entry.productPath : undefined;
      return {
        path: root, name: entry.displayName ?? root, version: entry.installationVersion ?? '0',
        vcvars: isFile(vcvars) && hasMsvc(root) ? vcvars : undefined, devenv
      };
    }).sort((a, b) => compareVersions(b.version, a.version));
  })();
  return installations;
}

/**
 * devenv.exe arguments opening `target` in Visual Studio: a solution, solution filter or project file is opened as
 * such; other files with /Edit, which opens them in the running instance (or a new one).
 */
export function devenvArguments(target: string | string[]): string[] {
  const files = Array.isArray(target) ? target : [target];
  return files.length === 1 && /\.(sln|slnx|slnf|\w+proj)$/i.test(files[0]) ? files : ['/Edit', ...files];
}

/** Whether a Visual Studio version (installationVersion) opens .slnx solutions: Visual Studio 2022 17.13 or later. */
export function opensSlnx(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major > 17 || major === 17 && minor >= 13;
}

const architectures: Record<string, string> = {
  win32: 'x86', x86: 'x86', ia32: 'x86', i386: 'x86', i686: 'x86', x64: 'x64', amd64: 'x64', x86_64: 'x64', arm64: 'arm64', aarch64: 'arm64', arm: 'arm'
};

/** vcvarsall.bat argument that builds for `target` (x64, x86/Win32, arm64...) on `host`: x64, x64_x86, x64_arm64... */
export function vcvarsArchitecture(target: string = os.arch(), host: string = os.arch()): string {
  const from = architectures[host.toLowerCase()] ?? 'x64';
  const to = architectures[target.toLowerCase()] ?? from;
  return from === to ? to : `${from}_${to}`;
}

/** Terminal running a Developer Command Prompt or Developer PowerShell of a Visual Studio installation. */
export interface DeveloperShell {
  name: string;
  shellPath: string;
  /** A string is a Windows command line, given as is (cmd.exe has its own quoting rules). */
  shellArgs: string | string[];
  env: Record<string, string>;
}

/**
 * Developer Command Prompt (VsDevCmd.bat) or Developer PowerShell (Enter-VsDevShell) of `installation`, staying in the
 * terminal's working directory, with the tools building for `platform` (a solution platform: x86/Win32, x64, ARM64;
 * the processor's architecture for Any CPU and the others) on `host` (the processor's architecture).
 */
export function developerShell(kind: 'cmd' | 'powershell', installation: Pick<VisualStudio, 'path' | 'name' | 'version'>,
  platform?: string, host: string = os.arch(), system = process.env.SystemRoot ?? 'C:\\Windows'): DeveloperShell {
  let hostArch = architectures[host.toLowerCase()] ?? 'x64';
  // Native ARM64 tools are in Visual Studio 2022 17.4 and later; older versions run their x64 tools under emulation.
  if (hostArch === 'arm64' && compareVersions(installation.version, '17.4') < 0) hostArch = 'x64';
  const arch = architectures[(platform ?? '').toLowerCase()] ?? architectures[host.toLowerCase()] ?? 'x64';
  const options = `-arch=${arch} -host_arch=${hostArch}`;
  const tools = path.join(installation.path, 'Common7', 'Tools');
  if (kind === 'cmd') {
    return {
      name: `Developer Command Prompt - ${installation.name}`,
      shellPath: path.join(system, 'System32', 'cmd.exe'),
      // With /s, cmd.exe only removes the outer quotes: paths with spaces, '&' or parentheses work.
      shellArgs: `/s /k ""${path.join(tools, 'VsDevCmd.bat')}" ${options}"`,
      // Without VSCMD_START_DIR, VsDevCmd.bat moves to %USERPROFILE%\source when that folder exists.
      env: { VSCMD_START_DIR: '.' }
    };
  }
  const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
  return {
    name: `Developer PowerShell - ${installation.name}`,
    shellPath: path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    shellArgs: ['-NoExit', '-Command', `& { Import-Module ${quote(path.join(tools, 'Microsoft.VisualStudio.DevShell.dll'))}; ` +
      `Enter-VsDevShell -VsInstallPath ${quote(installation.path)} -SkipAutomaticLocation -DevCmdArguments ${quote(options)} }`],
    env: {}
  };
}

/** Variables printed by `set` (NAME=value lines). */
export function parseEnvironment(text: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index > 0) environment[line.slice(0, index)] = line.slice(index + 1);
  }
  return environment;
}

const environments = new Map<string, Promise<Record<string, string>>>();
const marker = '__MS_ENVIRONMENT__';

/**
 * Environment of a Visual Studio developer command prompt (vcvarsall.bat <architecture>): what MSVC needs (PATH,
 * INCLUDE, LIB...) when it runs outside MSBuild, from Ninja or NMake. Computed once per installation and architecture.
 */
export function developerEnvironment(vcvars: string, architecture: string): Promise<Record<string, string>> {
  const key = `${vcvars.toLowerCase()}|${architecture}`;
  let result = environments.get(key);
  if (!result) {
    result = new Promise((resolve, reject) => {
      // chcp 65001: UTF-8 output, so that paths with accents survive; the marker separates vcvarsall's own messages.
      const script = `"chcp 65001 >nul && call "${vcvars}" ${architecture} && echo ${marker} && set"`;
      execFile(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', script], {
        windowsVerbatimArguments: true, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, VSCMD_SKIP_SENDTELEMETRY: '1' }
      }, (error, stdout, stderr) => {
        const text = String(stdout);
        const index = text.indexOf(marker);
        const environment = index < 0 ? {} : parseEnvironment(text.slice(index + marker.length));
        if (error || !variable(environment, 'VCToolsInstallDir')) {
          const details = `${index < 0 ? text : text.slice(0, index)}\n${stderr}`.trim().split(/\r?\n/).filter(Boolean).slice(-6).join(' ');
          reject(new Error(l10n.t('The Visual Studio developer environment could not be set up ({0}): {1}', `vcvarsall.bat ${architecture}`,
            details || (error ? error.message : l10n.t('exit code {0}', 1)))));
        } else resolve(environment);
      });
    });
    result.catch(() => environments.delete(key));
    environments.set(key, result);
  }
  return result;
}

// ---- CMake ------------------------------------------------------------------------------------------------------

/** Client name of the CMake File API queries written by the extension (<build>/.cmake/api/v1/query/client-ms). */
export const fileApiClient = 'client-ms';

/** Query file that makes CMake describe the project (targets, sources, compile settings, compilers) when configuring. */
export function fileApiQuery(buildDirectory: string): { file: string; content: string } {
  return {
    file: path.join(buildDirectory, '.cmake', 'api', 'v1', 'query', fileApiClient, 'query.json'),
    content: JSON.stringify({ requests: [{ kind: 'codemodel', version: 2 }, { kind: 'toolchains', version: 1 }] }, null, 2) + '\n'
  };
}

/** Entries of <build>/CMakeCache.txt (NAME:TYPE=value), or undefined when the folder was never configured. */
export function readCMakeCache(buildDirectory: string): Record<string, string> | undefined {
  const text = readText(path.join(buildDirectory, 'CMakeCache.txt'));
  if (text === undefined) return undefined;
  const cache: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^("?)([^"#/:=][^:=]*)\1(?::[A-Z_]+)?=(.*)$/.exec(line);
    if (match) cache[match[2]] = match[3];
  }
  return cache;
}

/** Visual Studio, Xcode and Ninja Multi-Config pick the configuration when building; other generators when configuring. */
export const isMultiConfig = (generator: string) => /^(Visual Studio|Xcode|Ninja Multi-Config)/i.test(generator);

export interface CMakePreset {
  name: string;
  displayName?: string;
  description?: string;
  generator?: string;
  /** Absolute build folder, when binaryDir is set and its macros could be expanded. */
  binaryDir?: string;
  /** "set": the generator selects the platform (Visual Studio); "external": the environment does (Ninja + vcvarsall). */
  architecture?: { value?: string; strategy?: string };
  cacheVariables: Record<string, string>;
}

interface RawPreset {
  name: string;
  hidden?: boolean;
  inherits?: string | string[];
  condition?: unknown;
  displayName?: string;
  description?: string;
  generator?: string;
  binaryDir?: string;
  architecture?: string | { value?: string; strategy?: string };
  cacheVariables?: Record<string, string | boolean | { type?: string; value?: string | boolean } | null>;
  environment?: Record<string, string | null>;
  file: string;
}

const hostSystemNames: Record<string, string> = { win32: 'Windows', darwin: 'Darwin', linux: 'Linux' };

/**
 * Configure presets of CMakePresets.json and CMakeUserPresets.json (with their "include" files), as Visual Studio
 * lists them: inherited fields merged, macros expanded, hidden presets and presets whose condition is false removed.
 */
export function readCMakePresets(directory: string, options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): CMakePreset[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const presets = new Map<string, RawPreset>();
  const visited = new Set<string>();
  const load = (file: string) => {
    const key = path.resolve(file).toLowerCase();
    if (visited.has(key)) return;
    visited.add(key);
    const text = readText(file);
    if (text === undefined) return;
    let json: { include?: string[]; configurePresets?: Omit<RawPreset, 'file'>[] };
    try { json = parseJsonWithComments(text); } catch { return; }
    for (const preset of json.configurePresets ?? [])
      if (preset?.name && !presets.has(preset.name)) presets.set(preset.name, { ...preset, file });
    for (const include of json.include ?? []) load(path.resolve(path.dirname(file), include));
  };
  load(path.join(directory, 'CMakePresets.json'));
  load(path.join(directory, 'CMakeUserPresets.json'));

  const resolved = new Map<string, RawPreset>();
  const resolve = (name: string, seen: string[] = []): RawPreset | undefined => {
    if (resolved.has(name)) return resolved.get(name);
    const raw = presets.get(name);
    if (!raw || seen.includes(name)) return undefined;
    const parents = ([] as string[]).concat(raw.inherits ?? []).map(parent => resolve(parent, [...seen, name])).filter((p): p is RawPreset => !!p);
    // The first preset of "inherits" wins over the next ones; the preset's own fields win over all of them. Every field
    // is inherited except name, hidden, inherits, description and displayName (cmake-presets(7)), the condition too.
    const first = <K extends keyof RawPreset>(field: K) => raw[field] ?? parents.find(parent => parent[field] !== undefined)?.[field];
    const merged: RawPreset = {
      ...raw, generator: first('generator'), binaryDir: first('binaryDir'), architecture: first('architecture'), condition: first('condition'),
      cacheVariables: Object.assign({}, ...[...parents].reverse().map(parent => parent.cacheVariables), raw.cacheVariables),
      environment: Object.assign({}, ...[...parents].reverse().map(parent => parent.environment), raw.environment)
    };
    resolved.set(name, merged);
    return merged;
  };

  const expand = (value: string, preset: RawPreset): string | undefined => {
    let unresolved = false;
    const text = value.replace(/\$(env|penv|vendor)?\{([^}]*)\}/g, (match, kind: string | undefined, name: string) => {
      if (kind === 'env') return preset.environment?.[name] ?? variable(env, name) ?? '';
      if (kind === 'penv') return variable(env, name) ?? '';
      if (kind === 'vendor') {
        unresolved = true;
        return match;
      }
      switch (name) {
        case 'sourceDir': return directory;
        case 'sourceParentDir': return path.dirname(directory);
        case 'sourceDirName': return path.basename(directory);
        case 'presetName': return preset.name;
        case 'generator': return preset.generator ?? '';
        case 'hostSystemName': return hostSystemNames[platform] ?? platform;
        case 'fileDir': return path.dirname(preset.file);
        case 'dollar': return '$';
        case 'pathListSep': return platform === 'win32' ? ';' : ':';
        default:
          unresolved = true;
          return match;
      }
    });
    return unresolved ? undefined : text;
  };

  type Condition = { type?: string; value?: boolean; lhs?: string; rhs?: string; string?: string; list?: string[]; regex?: string; conditions?: unknown[]; condition?: unknown };
  const holds = (condition: unknown, preset: RawPreset): boolean => {
    if (condition === undefined || condition === null) return true;
    if (typeof condition === 'boolean') return condition;
    const c = condition as Condition;
    const x = (text?: string) => expand(text ?? '', preset) ?? '';
    const matches = () => {
      try { return new RegExp(c.regex ?? '').test(x(c.string)); } catch { return false; }
    };
    switch (c.type) {
      case 'const': return !!c.value;
      case 'equals': return x(c.lhs) === x(c.rhs);
      case 'notEquals': return x(c.lhs) !== x(c.rhs);
      case 'inList': return (c.list ?? []).map(x).includes(x(c.string));
      case 'notInList': return !(c.list ?? []).map(x).includes(x(c.string));
      case 'matches': return matches();
      case 'notMatches': return !matches();
      case 'anyOf': return (c.conditions ?? []).some(entry => holds(entry, preset));
      case 'allOf': return (c.conditions ?? []).every(entry => holds(entry, preset));
      case 'not': return !holds(c.condition, preset);
      default: return true;
    }
  };

  const result: CMakePreset[] = [];
  for (const name of presets.keys()) {
    const preset = resolve(name);
    if (!preset || preset.hidden || !holds(preset.condition, preset)) continue;
    const binary = preset.binaryDir === undefined ? undefined : expand(preset.binaryDir, preset);
    const cacheVariables: Record<string, string> = {};
    for (const [key, value] of Object.entries(preset.cacheVariables ?? {})) {
      if (value === null || value === undefined) continue;
      const text = typeof value === 'object' ? String(value.value ?? '') : String(value);
      cacheVariables[key] = expand(text, preset) ?? text;
    }
    result.push({
      name, displayName: preset.displayName, description: preset.description,
      generator: preset.generator === undefined ? undefined : expand(preset.generator, preset) ?? preset.generator,
      binaryDir: binary === undefined ? undefined : path.resolve(directory, binary),
      architecture: typeof preset.architecture === 'string' ? { value: preset.architecture, strategy: 'set' } : preset.architecture,
      cacheVariables
    });
  }
  return result;
}

export interface CompileGroup {
  language: string;
  /** Language standard (11, 14, 17, 20, 23...). */
  standard?: string;
  includes: string[];
  defines: string[];
  /** Other compiler flags, as CMake passes them. */
  fragments: string[];
  sysroot?: string;
  sources: string[];
}

export interface FolderTarget {
  name: string;
  /** executable, static-library, shared-library, module-library, object-library, interface-library, utility, phony, file, custom. */
  type: string;
  /** Absolute paths of the files that the target produces. */
  artifacts: string[];
  /** Folder of the build file that defines the target. */
  definedIn?: string;
  sources?: string[];
  compileGroups?: CompileGroup[];
}

export interface CMakeModel {
  generator?: string;
  multiConfig?: boolean;
  cmakeVersion?: string;
  source: string;
  build: string;
  configurations: { name: string; targets: FolderTarget[] }[];
  /** Compiler per language (C, CXX...): CMake compiler id (MSVC, GNU, Clang...), path and version. */
  compilers: Record<string, { id?: string; path?: string; version?: string }>;
}

const cmakeTypes: Record<string, string> = {
  EXECUTABLE: 'executable', STATIC_LIBRARY: 'static-library', SHARED_LIBRARY: 'shared-library', MODULE_LIBRARY: 'module-library',
  OBJECT_LIBRARY: 'object-library', INTERFACE_LIBRARY: 'interface-library', UTILITY: 'utility'
};
// Targets that Visual Studio generators add to every project.
const generatedTargets = new Set(['ALL_BUILD', 'ZERO_CHECK', 'INSTALL', 'PACKAGE', 'RUN_TESTS']);

/**
 * Project model written by CMake in <build>/.cmake/api/v1/reply (File API codemodel v2 and toolchains v1): targets per
 * configuration with their artifacts, sources and compile settings. Undefined when the folder has no reply (not yet
 * configured with a query, or configured by a CMake older than 3.14).
 */
export function readCMakeModel(buildDirectory: string): CMakeModel | undefined {
  const reply = path.join(buildDirectory, '.cmake', 'api', 'v1', 'reply');
  let names: string[];
  try { names = fs.readdirSync(reply); } catch { return undefined; }
  const index = names.filter(name => /^index-.*\.json$/.test(name)).sort().pop();
  if (!index) return undefined;
  const read = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(reply, name), 'utf8')) as T;
  type Reference = { kind?: string; version?: { major?: number }; jsonFile?: string };
  type Target = {
    name: string; type: string; artifacts?: { path: string }[]; paths?: { source?: string };
    sources?: { path: string; compileGroupIndex?: number }[];
    compileGroups?: { language: string; languageStandard?: { standard?: string }; includes?: { path: string }[]; defines?: { define: string }[];
      compileCommandFragments?: { fragment: string }[]; sysroot?: { path: string }; sourceIndexes?: number[] }[];
  };
  try {
    const content = read<{ cmake?: { version?: { string?: string }; generator?: { name?: string; multiConfig?: boolean } }; objects?: Reference[];
      reply?: Record<string, Record<string, { responses?: Reference[] }>> }>(index);
    // Our own query first; otherwise any client's (Visual Studio, CMake Tools) objects of the same kind.
    const references = [...content.reply?.[fileApiClient]?.['query.json']?.responses ?? [], ...content.objects ?? []];
    const find = (kind: string, major: number) => references.find(entry => entry?.kind === kind && entry.version?.major === major && entry.jsonFile);
    const codemodelReference = find('codemodel', 2);
    if (!codemodelReference) return undefined;
    const codemodel = read<{ paths: { source: string; build: string }; configurations: { name: string; targets: { name: string; jsonFile: string }[] }[] }>(codemodelReference.jsonFile!);
    const source = path.resolve(codemodel.paths.source);
    const build = path.resolve(codemodel.paths.build);
    const configurations = codemodel.configurations.map(configuration => ({
      name: configuration.name,
      targets: configuration.targets.filter(entry => !generatedTargets.has(entry.name)).map(entry => {
        const target = read<Target>(entry.jsonFile);
        const sources = (target.sources ?? []).map(file => path.resolve(source, file.path));
        return {
          name: target.name, type: cmakeTypes[target.type] ?? 'custom',
          artifacts: (target.artifacts ?? []).map(artifact => path.resolve(build, artifact.path)),
          definedIn: target.paths?.source === undefined ? undefined : path.resolve(source, target.paths.source),
          sources,
          compileGroups: (target.compileGroups ?? []).map(group => ({
            language: group.language, standard: group.languageStandard?.standard,
            includes: (group.includes ?? []).map(include => path.resolve(source, include.path)),
            defines: (group.defines ?? []).map(define => define.define),
            fragments: (group.compileCommandFragments ?? []).map(fragment => fragment.fragment),
            sysroot: group.sysroot?.path,
            sources: (group.sourceIndexes ?? []).map(i => sources[i]).filter(Boolean)
          }))
        };
      })
    }));
    const compilers: CMakeModel['compilers'] = {};
    const toolchains = find('toolchains', 1);
    if (toolchains) {
      for (const toolchain of read<{ toolchains?: { language: string; compiler?: { id?: string; path?: string; version?: string } }[] }>(toolchains.jsonFile!).toolchains ?? [])
        compilers[toolchain.language] = { id: toolchain.compiler?.id, path: toolchain.compiler?.path, version: toolchain.compiler?.version };
    }
    return { generator: content.cmake?.generator?.name, multiConfig: content.cmake?.generator?.multiConfig, cmakeVersion: content.cmake?.version?.string,
      source, build, configurations, compilers };
  } catch {
    return undefined;
  }
}

// ---- Makefiles and build.ninja ------------------------------------------------------------------------------------

/** Whether a makefile uses NMake syntax (!IF, !INCLUDE... directives): built by nmake with the MSVC environment. */
export const isNMakeMakefile = (text: string) => /^[ \t]*![ \t]*(if|ifdef|ifndef|else|elseif|endif|include|message|error|undef)\b/im.test(text);

/** Explicit targets of a makefile, in order (the first one is the default goal); .PHONY targets are marked phony. */
export function makefileTargets(text: string): { name: string; phony: boolean }[] {
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  const names: string[] = [];
  const phony = new Set<string>();
  let define = 0;
  for (const raw of lines) {
    if (/^[ \t]*define\b/.test(raw)) define++;
    else if (/^[ \t]*endef\b/.test(raw)) define = Math.max(0, define - 1);
    // Rules start at the first column; indented lines are commands (tab in GNU make, tab or spaces in NMake).
    if (define || /^\s/.test(raw)) continue;
    const line = raw.replace(/(^|[^\\])#.*$/, '$1');
    const match = /^([^:=#]+?)[ \t]*(::?)(?![:=])(.*)$/.exec(line);
    if (!match || /[=]/.test(match[1]) || /^[ \t]*(export|override|ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|sinclude|vpath)\b/.test(match[1])) continue;
    // Windows drive letters (C:\...) are not rules.
    if (/^[A-Za-z]$/.test(match[1].trim()) && /^[\\/]/.test(match[3])) continue;
    const targets = match[1].trim().split(/\s+/);
    if (targets.includes('.PHONY')) {
      for (const name of match[3].split(/[;|]/)[0].trim().split(/\s+/).filter(Boolean)) phony.add(name);
      continue;
    }
    for (const name of targets)
      if (name && !name.startsWith('.') && !/[%${}]/.test(name) && !names.includes(name)) names.push(name);
  }
  return names.map(name => ({ name, phony: phony.has(name) }));
}

/** Whether build.ninja runs the MSVC compiler (cl), which then needs the Visual Studio developer environment. */
export const ninjaUsesMsvc = (text: string) => /(^|[\s"'=\\/])(cl|clang-cl)(\.exe)?(?=[\s"']|$)/im.test(text);

/** Targets printed by `ninja -t targets` ("name: rule" lines). */
export function parseNinjaTargets(text: string, directory: string, platform: NodeJS.Platform = process.platform): FolderTarget[] {
  const targets: FolderTarget[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^(.+?): (\S+)$/.exec(line.trim());
    if (!match) continue;
    const [, name, rule] = match;
    const output = path.resolve(directory, name);
    targets.push({ name, type: rule === 'phony' ? 'phony' : platform === 'win32' && /\.exe$/i.test(name) ? 'executable' : 'file',
      artifacts: rule === 'phony' ? [] : [output], definedIn: directory });
  }
  return targets;
}

// ---- Plans ------------------------------------------------------------------------------------------------------

export type FolderAction = 'configure' | 'build' | 'rebuild' | 'clean' | 'test';

/** Per-project choices, saved in the workspace state. */
export interface FolderSettings {
  /** Debug (default), Release, RelWithDebInfo or MinSizeRel. */
  configuration?: string;
  /** CMake configure preset. */
  preset?: string;
  /** CMake or Meson build folder, absolute or relative to the project folder. */
  buildDirectory?: string;
  /** CMake generator of new build folders (CMake's default when empty). */
  generator?: string;
}

export interface Step {
  tool: Tool;
  command: string;
  args: string[];
  cwd: string;
  /** vcvarsall.bat architecture when the step runs in the Visual Studio developer environment (MSVC with Ninja or NMake). */
  developer?: string;
  /** Files created before the step runs, when missing (CMake File API query). */
  writes?: { file: string; content: string }[];
}

export interface PlanOptions {
  tools: Tools;
  settings?: FolderSettings;
  /** Target to build instead of the default one. */
  target?: string;
  /** CMake configure presets of the project (readCMakePresets). */
  presets?: CMakePreset[];
  platform?: NodeJS.Platform;
  /** Parallel jobs of CMake builds (default: the number of processors). */
  jobs?: number;
}

export const configurations = ['Debug', 'Release', 'RelWithDebInfo', 'MinSizeRel'];

/** Commands that run a Configure / Build / Rebuild / Clean / Test of a folder project, in order. Empty: nothing to do. */
export function planFolderAction(project: FolderProject, action: FolderAction, options: PlanOptions): Step[] {
  switch (project.buildSystem) {
    case 'cmake': return cmakePlan(project, action, options);
    case 'meson': return mesonPlan(project, action, options);
    case 'ninja': return ninjaPlan(project, action, options);
    case 'make': return makePlan(project, action, options);
    default: throw new Error(l10n.t('{0} is not built by CMake, Meson, Ninja or Make.', project.file));
  }
}

/** CMake build folder: the setting, then the preset's binaryDir, then out/build/<preset> or build. */
export function cmakeBuildDirectory(project: FolderProject, settings: FolderSettings = {}, preset?: CMakePreset): string {
  if (settings.buildDirectory) return path.resolve(project.directory, settings.buildDirectory);
  if (preset) return preset.binaryDir ?? path.join(project.directory, 'out', 'build', preset.name);
  return path.join(project.directory, 'build');
}

/** Configuration that CMake builds and tests: the preset's CMAKE_BUILD_TYPE, then the chosen one, then Debug. */
export const cmakeConfiguration = (settings: FolderSettings = {}, preset?: CMakePreset) =>
  preset?.cacheVariables.CMAKE_BUILD_TYPE || settings.configuration || 'Debug';

const noConfigure = (project: FolderProject) => new Error(l10n.t('{0} projects have no configure step.', project.name));

function cmakePlan(project: FolderProject, action: FolderAction, options: PlanOptions): Step[] {
  const platform = options.platform ?? process.platform;
  const settings = options.settings ?? {};
  const preset = settings.preset ? options.presets?.find(p => p.name === settings.preset) : undefined;
  if (settings.preset && !preset) throw new Error(l10n.t('The CMake preset {0} does not exist (anymore) in CMakePresets.json.', settings.preset));
  const cmake = need(options.tools, 'cmake', platform);
  const build = cmakeBuildDirectory(project, settings, preset);
  const cache = readCMakeCache(build);
  const generator = cache?.CMAKE_GENERATOR || preset?.generator || settings.generator || undefined;
  // Without a generator, CMake uses Visual Studio (multi-configuration) on Windows and Unix Makefiles elsewhere.
  const single = generator ? !isMultiConfig(generator) : platform !== 'win32';
  const configuration = cmakeConfiguration(settings, preset);
  const compiler = cache?.CMAKE_CXX_COMPILER || cache?.CMAKE_C_COMPILER || preset?.cacheVariables.CMAKE_CXX_COMPILER || preset?.cacheVariables.CMAKE_C_COMPILER || '';
  const gnu = /(^|[\\/])(gcc|g\+\+|c\+\+|cc)(-\d+)?(\.exe)?$/i.test(compiler) || /mingw/i.test(compiler);
  let developer: string | undefined;
  if (platform === 'win32' && generator && /^(Ninja|NMake Makefiles)/i.test(generator) && !gnu) {
    const host = /[\\/]Host(x64|x86|arm64)[\\/](x64|x86|arm64|arm)[\\/]cl\.exe$/i.exec(compiler);
    developer = host ? vcvarsArchitecture(host[2], host[1]) : vcvarsArchitecture(preset?.architecture?.value ?? os.arch());
  }
  const query = fileApiQuery(build);
  const step = (args: string[], tool: Tool = 'cmake', command = cmake.path): Step => ({ tool, command, args, cwd: project.directory, developer, writes: [query] });
  // -B only when the build folder is not the preset's own binaryDir.
  const explicitFolder = !!settings.buildDirectory || !preset?.binaryDir;
  // CMake looks for ninja in PATH: give it the copy found elsewhere (Visual Studio's, a setting).
  const ninja = options.tools.ninja;
  const makeProgram = !cache && generator && /^Ninja/i.test(generator) && ninja && ninja.source !== 'path' ? [`-DCMAKE_MAKE_PROGRAM=${ninja.path}`] : [];
  const configure = step(preset
    ? ['--preset', preset.name, ...explicitFolder ? ['-B', build] : [], ...makeProgram]
    : ['-S', project.directory, '-B', build, ...!cache && settings.generator ? ['-G', settings.generator] : [], ...single ? [`-DCMAKE_BUILD_TYPE=${configuration}`] : [], ...makeProgram]);
  const jobs = String(options.jobs ?? (os.availableParallelism?.() ?? os.cpus().length));
  const buildArgs = ['--build', build, '--config', configuration, ...options.target ? ['--target', options.target] : [], '--parallel', jobs];
  // A single-configuration build folder must be configured again when the configuration changes.
  const stale = !cache || single && !preset && (cache.CMAKE_BUILD_TYPE ?? '') !== configuration;
  switch (action) {
    case 'configure': return [configure];
    case 'build': return [...stale ? [configure] : [], step(buildArgs)];
    case 'rebuild': return [...stale ? [configure] : [], step([...buildArgs, '--clean-first'])];
    case 'clean': return cache ? [step(['--build', build, '--config', configuration, '--target', 'clean'])] : [];
    case 'test': {
      const ctest = need(options.tools, 'ctest', platform);
      return [...stale ? [configure] : [], step(buildArgs), step(['--test-dir', build, '-C', configuration, '--output-on-failure'], 'ctest', ctest.path)];
    }
  }
}

const mesonBuildTypes: Record<string, string> = { debug: 'debug', release: 'release', relwithdebinfo: 'debugoptimized', minsizerel: 'minsize' };

/** Meson build folder: the setting, else builddir. */
export const mesonBuildDirectory = (project: FolderProject, settings: FolderSettings = {}) => path.resolve(project.directory, settings.buildDirectory || 'builddir');

function mesonPlan(project: FolderProject, action: FolderAction, options: PlanOptions): Step[] {
  const platform = options.platform ?? process.platform;
  const meson = need(options.tools, 'meson', platform);
  const settings = options.settings ?? {};
  const build = mesonBuildDirectory(project, settings);
  const configured = isFile(path.join(build, 'meson-private', 'coredata.dat'));
  const buildType = mesonBuildTypes[(settings.configuration ?? 'Debug').toLowerCase()] ?? 'debug';
  let current: string | undefined;
  try {
    const buildOptions = JSON.parse(fs.readFileSync(path.join(build, 'meson-info', 'intro-buildoptions.json'), 'utf8')) as { name: string; value: unknown }[];
    current = String(buildOptions.find(option => option.name === 'buildtype')?.value ?? '');
  } catch { /* not configured, or by an old Meson */ }
  const step = (args: string[]): Step => ({ tool: 'meson', command: meson.path, args, cwd: project.directory });
  const setup = step(['setup', ...configured ? ['--reconfigure'] : [], build, `--buildtype=${buildType}`]);
  const stale = !configured || current !== undefined && current !== buildType;
  const target = options.target ? [options.target] : [];
  switch (action) {
    case 'configure': return [setup];
    case 'build': return [...stale ? [setup] : [], step(['compile', '-C', build, ...target])];
    case 'rebuild': return [...stale ? [setup] : [], step(['compile', '-C', build, '--clean']), step(['compile', '-C', build, ...target])];
    case 'clean': return configured ? [step(['compile', '-C', build, '--clean'])] : [];
    case 'test': return [...stale ? [setup] : [], step(['test', '-C', build, '--print-errorlogs'])];
  }
}

function ninjaPlan(project: FolderProject, action: FolderAction, options: PlanOptions): Step[] {
  const platform = options.platform ?? process.platform;
  const text = readText(project.file) ?? '';
  const ninja = need(options.tools, 'ninja', platform);
  const developer = platform === 'win32' && ninjaUsesMsvc(text) ? vcvarsArchitecture() : undefined;
  const step = (args: string[]): Step => ({ tool: 'ninja', command: ninja.path, args: ['-C', project.directory, ...args], cwd: project.directory, developer });
  const target = options.target ? [options.target] : [];
  switch (action) {
    case 'configure': throw noConfigure(project);
    case 'build': return [step(target)];
    case 'rebuild': return [step(['-t', 'clean']), step(target)];
    case 'clean': return [step(['-t', 'clean'])];
    case 'test':
      if (!/^build\s+test\s*:/m.test(text)) throw new Error(l10n.t('{0} has no "test" target.', path.basename(project.file)));
      return [step(['test'])];
  }
}

function makePlan(project: FolderProject, action: FolderAction, options: PlanOptions): Step[] {
  const platform = options.platform ?? process.platform;
  const text = readText(project.file) ?? '';
  const names = makefileTargets(text).map(entry => entry.name);
  const target = options.target ? [options.target] : [];
  const name = path.basename(project.file);
  if (action === 'configure') throw noConfigure(project);
  if (action === 'clean' && !names.includes('clean')) throw new Error(l10n.t('{0} has no "clean" target.', name));
  const test = names.includes('test') ? 'test' : names.includes('check') ? 'check' : undefined;
  if (action === 'test' && !test) throw new Error(l10n.t('{0} has no "test" or "check" target.', name));
  if (isNMakeMakefile(text)) {
    if (platform !== 'win32') throw new Error(l10n.t('{0} is an NMake makefile: it is built on Windows with the Visual Studio C++ tools.', name));
    const step = (args: string[]): Step => ({ tool: 'nmake', command: 'nmake.exe', args: ['/nologo', '/f', name, ...args], cwd: project.directory, developer: vcvarsArchitecture() });
    switch (action) {
      case 'build': return [step(target)];
      case 'rebuild': return [step(['/a', ...target])];
      case 'clean': return [step(['clean'])];
      case 'test': return [step([test!])];
    }
  }
  const make = need(options.tools, 'make', platform);
  const step = (args: string[]): Step => ({ tool: 'make', command: make.path, args: ['-f', name, ...args], cwd: project.directory });
  switch (action) {
    case 'build': return [step(target)];
    // Without a clean target, -B (--always-make) rebuilds everything.
    case 'rebuild': return names.includes('clean') ? [step(['clean']), step(target)] : [step(['-B', ...target])];
    case 'clean': return [step(['clean'])];
    case 'test': return [step([test!])];
  }
}

// ---- Running plans ----------------------------------------------------------------------------------------------

/** Command line of a step, quoted like a shell would need it (shown in the build output). */
export function commandLine(step: Step): string {
  const quote = (value: string) => /[\s"]/.test(value) || !value ? `"${value.replace(/"/g, '\\"')}"` : value;
  return [step.command, ...step.args].map(quote).join(' ');
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Each output line, with the step that printed it. */
  onLine: (line: string, step: Step) => void;
  /** Called before each step starts. */
  onStep?: (step: Step) => void;
  /** vcvarsall.bat of the Visual Studio used for the developer environment (default: the newest with MSVC). */
  vcvars?: string;
}

/**
 * ctest command of the Test Explorer: these arguments in the build folder of a configured CMake project, in the same
 * environment as the ctest step of its Test action (the developer environment of MSVC builds with Ninja or NMake).
 */
export function ctestStep(project: FolderProject, args: string[], options: PlanOptions): Step {
  const plan = cmakePlan(project, 'test', options);
  const preset = options.settings?.preset ? options.presets?.find(p => p.name === options.settings?.preset) : undefined;
  return { ...plan[plan.length - 1], args, cwd: cmakeBuildDirectory(project, options.settings, preset), writes: undefined };
}

/**
 * Environment of a step: the developer environment of Visual Studio when the step needs one (vcvarsall.bat of the
 * newest Visual Studio with MSVC by default), with English messages from the MSVC tools (VSLANG=1033).
 */
export async function stepEnvironment(step: Step, vcvars?: string): Promise<NodeJS.ProcessEnv> {
  let environment: NodeJS.ProcessEnv = process.env;
  if (step.developer) {
    const found = vcvars ?? (await visualStudioInstallations()).find(installation => installation.vcvars)?.vcvars;
    if (!found) throw new Error(msvcMissingMessage());
    environment = await developerEnvironment(found, step.developer);
  }
  return process.platform === 'win32' ? { ...environment, VSLANG: '1033' } : environment;
}

/**
 * Runs the steps of a plan in order, until one fails. Resolves with 0 on success, the failing exit code, or -1 when
 * cancelled. MSVC tools print English messages (VSLANG=1033, like the MSBuild builds of the .NET helper).
 */
export async function runSteps(steps: Step[], options: RunOptions): Promise<number> {
  for (const step of steps) {
    if (options.signal?.aborted) return -1;
    for (const write of step.writes ?? []) {
      if (fs.existsSync(write.file)) continue;
      fs.mkdirSync(path.dirname(write.file), { recursive: true });
      fs.writeFileSync(write.file, write.content);
    }
    const environment = await stepEnvironment(step, options.vcvars);
    options.onStep?.(step);
    let code: number;
    try {
      code = await stream(step.command, step.args, { cwd: step.cwd, env: environment, signal: options.signal, onLine: line => options.onLine(line, step) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new MissingToolError(step.tool);
      throw error;
    }
    if (options.signal?.aborted) return -1;
    if (code !== 0) return code;
  }
  return 0;
}

// ---- Targets ----------------------------------------------------------------------------------------------------

export interface TargetList {
  /** Whether the project has been configured (CMake, Meson); always true for Ninja and Make. */
  configured: boolean;
  targets: FolderTarget[];
  /** CMake or Meson build folder. */
  buildDirectory?: string;
  generator?: string;
  /** CMake compiler ids (MSVC, GNU, Clang...) per language. */
  compilers?: CMakeModel['compilers'];
  /** Why targets could not be listed (missing tool, error of the tool...). */
  problem?: string;
}

/** Targets of a folder project, as the build system reports them. */
export async function listTargets(project: FolderProject, options: PlanOptions): Promise<TargetList> {
  const platform = options.platform ?? process.platform;
  const settings = options.settings ?? {};
  switch (project.buildSystem) {
    case 'cmake': {
      const preset = settings.preset ? options.presets?.find(p => p.name === settings.preset) : undefined;
      const build = cmakeBuildDirectory(project, settings, preset);
      const cache = readCMakeCache(build);
      const model = cache ? readCMakeModel(build) : undefined;
      const wanted = cmakeConfiguration(settings, preset).toLowerCase();
      const configuration = model?.configurations.find(c => c.name.toLowerCase() === wanted) ?? model?.configurations[0];
      return {
        configured: !!cache, buildDirectory: build, generator: model?.generator ?? cache?.CMAKE_GENERATOR, compilers: model?.compilers,
        targets: configuration?.targets ?? [],
        problem: cache && !model ? l10n.t('Configure the project again to list its targets.') : undefined
      };
    }
    case 'meson': {
      const build = mesonBuildDirectory(project, settings);
      if (!isFile(path.join(build, 'meson-private', 'coredata.dat'))) return { configured: false, targets: [], buildDirectory: build };
      const meson = options.tools.meson;
      if (!meson) return { configured: true, targets: [], buildDirectory: build, problem: missingToolMessage('meson', platform) };
      const result = await run(meson.path, ['introspect', build, '--targets'], project.directory, 60000);
      try {
        const types: Record<string, string> = { executable: 'executable', 'static library': 'static-library', 'shared library': 'shared-library', 'shared module': 'module-library', run: 'utility' };
        const list = JSON.parse(result.stdout) as { name: string; type: string; filename?: string[]; defined_in?: string }[];
        return { configured: true, buildDirectory: build, targets: list.map(entry => ({ name: entry.name, type: types[entry.type] ?? 'custom',
          artifacts: entry.filename ?? [], definedIn: entry.defined_in ? path.dirname(entry.defined_in) : undefined })) };
      } catch {
        return { configured: true, targets: [], buildDirectory: build, problem: (result.stderr || result.stdout).trim().split(/\r?\n/).pop() };
      }
    }
    case 'ninja': {
      const ninja = options.tools.ninja;
      if (!ninja) return { configured: true, targets: [], problem: missingToolMessage('ninja', platform) };
      const result = await run(ninja.path, ['-C', project.directory, '-t', 'targets'], project.directory, 60000);
      if (result.code !== 0) return { configured: true, targets: [], problem: (result.stderr || result.stdout).trim().split(/\r?\n/).pop() };
      return { configured: true, targets: parseNinjaTargets(result.stdout, project.directory, platform) };
    }
    case 'make': {
      const text = readText(project.file) ?? '';
      return {
        configured: true,
        targets: makefileTargets(text).map(entry => ({
          name: entry.name, definedIn: project.directory, artifacts: entry.phony ? [] : [path.resolve(project.directory, entry.name)],
          type: entry.phony ? 'phony' : platform === 'win32' && /\.exe$/i.test(entry.name) ? 'executable' : 'file'
        }))
      };
    }
    default:
      return { configured: false, targets: [] };
  }
}

/** Program of an executable target (its first artifact that is an executable file). */
export function targetProgram(target: FolderTarget, platform: NodeJS.Platform = process.platform): string | undefined {
  if (target.type !== 'executable') return undefined;
  return target.artifacts.find(file => platform === 'win32' ? /\.exe$/i.test(file) : !/\.(pdb|lib|a|so|dylib|dSYM)$/i.test(file));
}

/**
 * Debug configuration of a native program built by a folder project: the Visual Studio debugger (cppvsdbg) on Windows
 * unless the program was built by GCC (MinGW), gdb or lldb (cppdbg) elsewhere.
 */
export function nativeDebugConfiguration(program: string, options: { name: string; cwd?: string; args?: string[]; compiler?: string; compilerPath?: string },
  platform: NodeJS.Platform = process.platform): DebugConfiguration {
  const cwd = options.cwd ?? path.dirname(program);
  const name = `MS: ${options.name}`;
  if (platform === 'win32' && options.compiler !== 'GNU')
    return { type: 'cppvsdbg', request: 'launch', name, program, args: options.args ?? [], cwd, environment: [], console: 'integratedTerminal' };
  const configuration: DebugConfiguration = { type: 'cppdbg', request: 'launch', name, program, args: options.args ?? [], cwd, environment: [],
    MIMode: platform === 'darwin' ? 'lldb' : 'gdb', externalConsole: false };
  if (platform === 'win32' && options.compilerPath) {
    const gdb = path.join(path.dirname(options.compilerPath), 'gdb.exe');
    if (isFile(gdb)) configuration.miDebuggerPath = gdb;
  }
  return configuration;
}
