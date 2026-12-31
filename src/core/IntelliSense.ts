// C/C++ IntelliSense configurations computed from the build systems, in the format of the custom configuration provider
// API of the C/C++ extension (vscode-cpptools SourceFileConfiguration and WorkspaceBrowseConfiguration):
// - Visual C++ projects (.vcxproj) from their MSBuild evaluation: ClCompile item definition (defines, include folders,
//   language standard, options), include paths of the toolset and Windows SDK, cl.exe (or clang-cl.exe) that MSBuild runs;
// - CMake projects from the compile groups of the CMake File API (src/core/BuildSystems.ts readCMakeModel).
// Pure functions without VS Code: src/intellisense.ts registers the provider.
import * as path from 'node:path';
import { CMakeModel, CompileGroup, FolderTarget } from './BuildSystems';
import { splitArguments } from './Cli';

/** IntelliSense configuration of a source file (vscode-cpptools SourceFileConfiguration). */
export interface SourceFileConfiguration {
  includePath: string[];
  defines: string[];
  /** Platform, compiler and architecture to emulate: windows-msvc-x64, linux-gcc-arm64... */
  intelliSenseMode?: string;
  /** c++20, gnu++17, c11... */
  standard?: string;
  forcedInclude?: string[];
  compilerPath?: string;
  /** Arguments without shell quoting (MSBuild). */
  compilerArgs?: string[];
  /** Command line fragments with shell quoting (CMake compileCommandFragments). */
  compilerFragments?: string[];
  windowsSdkVersion?: string;
}

/** Code browsing configuration of the workspace (vscode-cpptools WorkspaceBrowseConfiguration). */
export interface BrowseConfiguration {
  browsePath: string[];
  compilerPath?: string;
  compilerArgs?: string[];
  compilerFragments?: string[];
  standard?: string;
  windowsSdkVersion?: string;
}

const nativeExtensions = /\.(c|cc|cpp|cxx|c\+\+|cp|ixx|cppm|mpp|h|hh|hpp|hxx|h\+\+|inl|ipp|tpp|tcc)$/i;
/** C and C++ sources, module interfaces and headers: the files that IntelliSense configurations apply to. */
export const isNativeSource = (file: string) => nativeExtensions.test(file);

/** Key of a file in configuration indexes: normalized, and case-insensitive on Windows. */
export function fileKey(file: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return path.posix.normalize(file);
  return path.win32.normalize(file).toLowerCase();
}

/** Values without duplicates (paths compared case-insensitively on Windows when `ignoreCase` is set). */
function unique(values: string[], ignoreCase = false): string[] {
  const seen = new Set<string>();
  return values.filter(value => {
    const key = ignoreCase ? value.toLowerCase() : value;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Removes the optional fields that are undefined or empty arrays. */
function compact<T extends object>(value: T): T {
  for (const [key, entry] of Object.entries(value))
    if (entry === undefined || (Array.isArray(entry) && !entry.length && key !== 'includePath' && key !== 'defines' && key !== 'browsePath'))
      delete (value as Record<string, unknown>)[key];
  return value;
}

/** Entries of an MSBuild list (a;b;;c) without empty values and unexpanded %(Metadata) or $(Property) references. */
export function msbuildList(value: string | undefined): string[] {
  return (value ?? '').split(';').map(entry => entry.trim()).filter(entry => entry && !/^[%$]\([\w.]+\)$/.test(entry));
}

// ---- Language standard, architecture, compiler and IntelliSense mode --------------------------------------------

const cStandards = new Set(['c89', 'c99', 'c11', 'c17', 'c23']);
const cppStandards = new Set(['c++98', 'c++03', 'c++11', 'c++14', 'c++17', 'c++20', 'c++23', 'c++26']);
// Draft and alternative names of the standards (c++2a, c18, gnu9x...).
const versions: Record<string, string> = {
  '90': '89', '9x': '99', '1x': '11', '18': '17', '2x': '23', '0x': '11', '1y': '14', '1z': '17', '2a': '20', '2b': '23', '2c': '26', latest: '23'
};

/** IntelliSense standard (c++20, gnu++17, c11...) of a compiler standard name (c++2a, gnu18, c++latest...), or undefined. */
export function normalizeStandard(name: string): string | undefined {
  const match = /^(c|gnu)(\+\+)?(\d\w|latest)$/i.exec(name.trim());
  if (!match) return undefined;
  const cpp = !!match[2];
  const version = match[3].toLowerCase();
  const standard = `${cpp ? 'c++' : 'c'}${versions[version] ?? version}`;
  if (!(cpp ? cppStandards : cStandards).has(standard)) return undefined;
  return match[1].toLowerCase() === 'gnu' ? `gnu${standard.slice(1)}` : standard;
}

/** Standard set by compiler flags (-std=gnu++17, /std:c++20, -std=c11...): the last one wins, like for the compilers. */
export function standardFromFlags(fragments: string[]): string | undefined {
  let found: string | undefined;
  for (const fragment of fragments)
    for (const match of fragment.matchAll(/(?:^|\s)["']?[-/]std[:=]([\w+]+)/g)) found = normalizeStandard(match[1]) ?? found;
  return found;
}

/** Standard of a CMake compile group: languageStandard 17 of CXX → c++17, 99 of C → c99. */
export function cmakeStandard(language: string, standard: string | undefined): string | undefined {
  return standard ? normalizeStandard(`${language === 'C' ? 'c' : 'c++'}${standard}`) : undefined;
}

/**
 * Standard of the MSVC LanguageStandard (stdcpp20, stdcpplatest...) or LanguageStandard_C (stdc17...) setting. When it
 * is Default, MSVC compiles C++14 and its legacy C dialect (no IntelliSense standard: the C/C++ extension decides).
 */
export function msvcStandard(value: string | undefined, c: boolean): string | undefined {
  const match = (c ? /^stdc(\d\d|latest)$/i : /^stdcpp(\d\d|latest)$/i).exec((value ?? '').trim());
  if (match) return normalizeStandard(`${c ? 'c' : 'c++'}${match[1]}`);
  return c ? undefined : 'c++14';
}

export type Architecture = 'x86' | 'x64' | 'arm' | 'arm64';

/** Architecture of a platform, target or CPU name (Win32, x64, ARM64, amd64, x86_64, aarch64, ia32...). */
export function architecture(name: string | undefined): Architecture | undefined {
  switch ((name ?? '').trim().toLowerCase()) {
    case 'x64': case 'amd64': case 'x86_64': case 'win64': return 'x64';
    case 'x86': case 'win32': case 'i386': case 'i686': case 'ia32': return 'x86';
    case 'arm64': case 'aarch64': case 'arm64ec': return 'arm64';
    case 'arm': case 'armv7': case 'armv7l': case 'arm32': return 'arm';
    default: return undefined;
  }
}

export type CompilerKind = 'msvc' | 'gcc' | 'clang';

const baseName = (file: string) => file.split(/[\\/]/).pop()!.toLowerCase();

/** Compiler family of a CMake compiler id (MSVC, GNU, Clang, AppleClang...) or of the compiler's file name. */
export function compilerKind(id: string | undefined, compilerPath?: string): CompilerKind | undefined {
  const name = compilerPath ? baseName(compilerPath) : '';
  if (id === 'MSVC' || name === 'cl.exe') return 'msvc';
  if (/clang/i.test(id ?? '') || name.includes('clang')) return 'clang';
  if (id === 'GNU' || /(^|-)(gcc|g\+\+|cc|c\+\+)(-\d+)?(\.exe)?$/.test(name)) return 'gcc';
  return undefined;
}

/**
 * Target architecture of a compiler, when its path tells it: the folder of cl.exe (bin\HostX64\arm64\cl.exe) or the
 * target prefix of a cross compiler (aarch64-linux-gnu-g++).
 */
export function compilerArchitecture(compilerPath: string | undefined): Architecture | undefined {
  if (!compilerPath) return undefined;
  const parts = compilerPath.split(/[\\/]/);
  const name = parts[parts.length - 1].toLowerCase();
  if (name === 'cl.exe') return architecture(parts[parts.length - 2]);
  return architecture(/^([a-z0-9_]+)-/.exec(name)?.[1]);
}

/** IntelliSense mode emulating a compiler targeting an architecture: windows-msvc-x64, linux-gcc-arm64, macos-clang-arm64... */
export function intelliSenseMode(compiler: CompilerKind, arch: Architecture, platform: NodeJS.Platform = process.platform): string {
  const system = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux';
  return `${system}-${compiler}-${arch}`;
}

// ---- Visual C++ projects (MSBuild) ------------------------------------------------------------------------------

/** Properties that msvcConfiguration reads, to evaluate with the project. */
export const msvcProperties = [
  'IncludePath', 'ExternalIncludePath', 'ExecutablePath', 'VCToolsInstallDir', 'LLVMInstallDir', 'PlatformToolset', 'PlatformTarget', 'Platform',
  'TargetPlatformVersion', 'ConfigurationType', 'NMakeIncludeSearchPath', 'NMakePreprocessorDefinitions', 'NMakeForcedIncludes', 'AdditionalOptions'
];

/** Evaluated values of a Visual C++ project for one configuration. */
export interface MsvcProject {
  /** Folder of the .vcxproj: relative include folders start there. */
  directory: string;
  /** Evaluated properties (msvcProperties). */
  properties: Record<string, string | undefined>;
  /** Evaluated ClCompile item definition metadata (PreprocessorDefinitions, AdditionalIncludeDirectories, LanguageStandard...). */
  clCompile: Record<string, string | undefined>;
}

/** Macros that cl defines for the C runtime option: _MT for every runtime, _DLL for /MD and /MDd, _DEBUG for /MTd and /MDd. */
export function runtimeDefines(runtimeLibrary: string | undefined): string[] {
  const value = (runtimeLibrary ?? '').trim().toLowerCase();
  if (!value.startsWith('multithreaded')) return [];
  return ['_MT', ...value.endsWith('dll') ? ['_DLL'] : [], ...value.includes('debug') ? ['_DEBUG'] : []];
}

/**
 * Compiler that MSBuild runs for a Visual C++ project: cl.exe (clang-cl.exe for the LLVM toolset) of the first folder of
 * ExecutablePath that has it (MSBuild sets PATH to ExecutablePath), else bin\Host<host>\<target>\cl.exe of VCToolsInstallDir.
 */
export function msvcCompiler(properties: Record<string, string | undefined>, exists: (file: string) => boolean, hostArch: string = process.arch): string | undefined {
  const clang = /^clangcl$/i.test(properties.PlatformToolset?.trim() ?? '');
  const name = clang ? 'clang-cl.exe' : 'cl.exe';
  const folders = msbuildList(properties.ExecutablePath);
  if (clang && properties.LLVMInstallDir?.trim()) folders.unshift(path.win32.join(properties.LLVMInstallDir.trim(), 'bin'));
  for (const folder of folders) {
    const file = path.win32.join(folder, name);
    if (exists(file)) return file;
  }
  const tools = properties.VCToolsInstallDir?.trim();
  const target = architecture(properties.PlatformTarget || properties.Platform);
  if (clang || !tools || !target) return undefined;
  for (const host of architecture(hostArch) === 'arm64' ? ['HostARM64', 'HostX64', 'HostX86'] : ['HostX64', 'HostX86']) {
    const file = path.win32.join(tools, 'bin', host, target, 'cl.exe');
    if (exists(file)) return file;
  }
  return undefined;
}

/**
 * IntelliSense configuration of a file of a Visual C++ project: include folders of the project, then of the toolset and
 * Windows SDK; defines of the project and of its C runtime; C or C++ standard (/std: option, else LanguageStandard, for
 * the language of CompileAs or of the extension); the compiler and Windows SDK version that MSBuild uses; /permissive-
 * for conformance mode and the additional options. Makefile projects (NMake) use their IntelliSense settings instead
 * (NMakeIncludeSearchPath, NMakePreprocessorDefinitions, NMakeForcedIncludes, AdditionalOptions), like Visual Studio.
 */
export function msvcConfiguration(project: MsvcProject, file: string, options: { exists: (file: string) => boolean; hostArch?: string }): SourceFileConfiguration {
  const p = path.win32;
  const { properties, clCompile } = project;
  const nmake = (properties.ConfigurationType ?? '').trim().toLowerCase() === 'makefile';
  const compileAs = nmake ? '' : (clCompile.CompileAs ?? '').trim().toLowerCase();
  const c = compileAs === 'compileasc' || (compileAs !== 'compileascpp' && /\.c$/i.test(file));
  const folders = [
    ...msbuildList(nmake ? properties.NMakeIncludeSearchPath : clCompile.AdditionalIncludeDirectories).map(folder => p.resolve(project.directory, folder)),
    ...msbuildList(properties.IncludePath), ...msbuildList(properties.ExternalIncludePath)
  ].map(folder => folder.length > 3 ? folder.replace(/[\\/]+$/, '') : folder);
  const defines = nmake ? msbuildList(properties.NMakePreprocessorDefinitions)
    : [...msbuildList(clCompile.PreprocessorDefinitions), ...runtimeDefines(clCompile.RuntimeLibrary)];
  const args = nmake ? splitArguments(properties.AdditionalOptions)
    : [...(clCompile.ConformanceMode ?? '').trim().toLowerCase() === 'true' ? ['/permissive-'] : [], ...splitArguments(clCompile.AdditionalOptions)];
  // A /std: option of the other language (C++ standard for a C file) does not apply.
  const flagged = standardFromFlags(args);
  const standard = flagged && flagged.includes('++') !== c ? flagged
    : nmake ? (c ? undefined : 'c++14') : c ? msvcStandard(clCompile.LanguageStandard_C, true) : msvcStandard(clCompile.LanguageStandard, false);
  const compilerPath = msvcCompiler(properties, options.exists, options.hostArch);
  const arch = compilerArchitecture(compilerPath) ?? architecture(properties.PlatformTarget || properties.Platform) ?? 'x64';
  const sdk = properties.TargetPlatformVersion?.trim();
  return compact({
    includePath: unique(folders, true),
    defines: unique(defines),
    intelliSenseMode: intelliSenseMode(/clang/i.test(properties.PlatformToolset ?? '') ? 'clang' : 'msvc', arch, 'win32'),
    standard,
    forcedInclude: msbuildList(nmake ? properties.NMakeForcedIncludes : clCompile.ForcedIncludeFiles).map(include => p.resolve(project.directory, include)),
    compilerPath,
    compilerArgs: args,
    windowsSdkVersion: sdk && /^\d+(\.\d+)+$/.test(sdk) ? sdk : undefined
  });
}

// ---- CMake projects (File API) ----------------------------------------------------------------------------------

export interface CMakeOptions {
  platform?: NodeJS.Platform;
  /** Architecture when the compiler path does not tell it (default: the architecture of this machine). */
  arch?: string;
  /** Windows SDK of Visual Studio generators (CMAKE_VS_WINDOWS_TARGET_PLATFORM_VERSION). */
  windowsSdkVersion?: string;
}

/** IntelliSense configuration of the files of a CMake compile group, built by `compiler` (File API toolchain). */
export function cmakeConfiguration(group: CompileGroup, compiler: { id?: string; path?: string } | undefined, options: CMakeOptions = {}): SourceFileConfiguration {
  const platform = options.platform ?? process.platform;
  const kind = compilerKind(compiler?.id, compiler?.path);
  const fragments = [...group.fragments];
  if (group.sysroot && kind !== 'msvc') fragments.push(`--sysroot=${group.sysroot}`);
  const arch = compilerArchitecture(compiler?.path) ?? architecture(options.arch) ?? architecture(process.arch) ?? 'x64';
  return compact({
    includePath: group.includes,
    defines: group.defines,
    intelliSenseMode: kind ? intelliSenseMode(kind, arch, platform) : undefined,
    standard: standardFromFlags(fragments) ?? cmakeStandard(group.language, group.standard),
    compilerPath: compiler?.path,
    compilerFragments: fragments,
    windowsSdkVersion: options.windowsSdkVersion
  });
}

/** Configurations of the files of a project: exact files, and a fallback for its other C/C++ files (headers). */
export interface ConfigurationIndex {
  /** Configuration of each file (key: fileKey). */
  files: Map<string, SourceFileConfiguration>;
  /** Configuration of the other C/C++ files of the project folder. */
  fallback?: SourceFileConfiguration;
}

/**
 * Configurations of the C and C++ files of CMake targets: each compiled source gets the configuration of its compile
 * group; headers listed in a target get the target's first configuration; other files of the project folder get the
 * first C++ (else C) configuration.
 */
export function cmakeIndex(targets: FolderTarget[], compilers: CMakeModel['compilers'] | undefined, options: CMakeOptions = {}): ConfigurationIndex {
  const platform = options.platform ?? process.platform;
  const files = new Map<string, SourceFileConfiguration>();
  let cpp: SourceFileConfiguration | undefined;
  let c: SourceFileConfiguration | undefined;
  for (const target of targets) {
    let first: SourceFileConfiguration | undefined;
    for (const group of target.compileGroups ?? []) {
      if (group.language !== 'C' && group.language !== 'CXX') continue;
      const configuration = cmakeConfiguration(group, compilers?.[group.language], options);
      first ??= configuration;
      if (group.language === 'CXX') cpp ??= configuration;
      else c ??= configuration;
      for (const source of group.sources) {
        const key = fileKey(source, platform);
        if (!files.has(key)) files.set(key, configuration);
      }
    }
    if (!first) continue;
    for (const source of target.sources ?? []) {
      const key = fileKey(source, platform);
      if (!files.has(key) && isNativeSource(source)) files.set(key, first);
    }
  }
  return { files, fallback: cpp ?? c };
}

/**
 * Browse configuration of several projects: their source folders and the include paths of all their configurations,
 * with the compiler and standard of the first configuration.
 */
export function browseConfiguration(configurations: Iterable<SourceFileConfiguration>, folders: string[] = [], platform: NodeJS.Platform = process.platform): BrowseConfiguration | undefined {
  let first: SourceFileConfiguration | undefined;
  const paths = [...folders];
  for (const configuration of configurations) {
    first ??= configuration;
    paths.push(...configuration.includePath);
  }
  if (!first) return undefined;
  return compact({
    browsePath: unique(paths, platform === 'win32'),
    compilerPath: first.compilerPath, compilerArgs: first.compilerArgs, compilerFragments: first.compilerFragments,
    standard: first.standard, windowsSdkVersion: first.windowsSdkVersion
  });
}
