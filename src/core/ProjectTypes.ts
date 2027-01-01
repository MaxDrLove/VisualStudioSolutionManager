// Project technology detection. Classifies project files (extension, the solution's project type GUID and the file
// content) and build system folders (CMake, Meson, Ninja, Make) into technologies with their language, build system
// and level of support, so that every project is shown with what it is and unsupported technologies are explained
// instead of failing. Pure module (no vscode import): used by the extension, the build adapters and the unit tests.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { l10n } from './l10n';

/** Tool chain that builds a project: dotnet CLI, Visual Studio MSBuild, or a native build system. */
export type BuildSystem = 'dotnet' | 'msbuild' | 'cmake' | 'meson' | 'ninja' | 'make' | 'none';
/** full: browse, edit and build; partial: browse and edit, building needs another tool (see reason); none: listed only. */
export type Support = 'full' | 'partial' | 'none';

export interface ProjectType {
  /** Technology id: dotnet-sdk, dotnet-legacy, cpp, shared, website, javascript, sql, wix, packaging, docker-compose,
   *  service-fabric, cloud-service, python, node, msbuild, setup, cpp-legacy, ssis, ssas, cmake, meson, ninja, make, unknown. */
  id: string;
  /** Display name, Visual Studio wording (e.g. "C# (.NET Framework)", "C++ (MFC)", "Setup Project"). */
  name: string;
  /** cs, vb, fs, cpp, js, sql, python, other. */
  language: string;
  buildSystem: BuildSystem;
  support: Support;
  /** Why support is partial or missing, and what to use instead. */
  reason?: string;
  /** Details: sdk, legacy, netframework, packages.config, wpf, winforms, web, test, worker, maui, aspire, multi-targeting,
   *  com, exe, library, application, dll, static-library, makefile, utility, mfc, atl, clr, linux, android, uwp, presets... */
  traits: string[];
  /** MSBuild SDK of SDK-style projects (Microsoft.NET.Sdk, Microsoft.NET.Sdk.Web...). */
  sdk?: string;
}

/** Project type GUIDs of solution files (.sln "Project(...)" lines). */
export const projectTypeGuids: Record<string, string> = {
  'FAE04EC0-301F-11D3-BF4B-00C04F79EFBC': 'cs', '9A19103F-16F7-4668-BE54-9A1E7A4F7556': 'cs',
  'F184B08F-C81C-45F6-A57F-5ABD9991F28F': 'vb', '778DAE3C-4631-46EA-AA77-85C1314464D9': 'vb',
  'F2A71F9B-5D33-465A-A702-920D77279786': 'fs', '6EC3EE1D-3C4E-46DD-8F32-0CC8E7565705': 'fs',
  '8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942': 'cpp', 'D954291E-2A0B-460D-934E-DC6B0785DB48': 'shared',
  'E24C65DC-7377-472B-9ABA-BC803B73C61A': 'website', '2150E333-8FDC-42A3-9474-1A3956D46DE8': 'folder',
  '54435603-DBB4-11D2-8724-00A0C9A8B90C': 'setup', '00D1A9C2-B5F0-4AF3-8072-F6C62B433612': 'sql',
  '888888A0-9F3D-457C-B088-3A5042F75D52': 'python', '54A90642-561A-4BB1-A94E-469ADEE60C69': 'javascript',
  '930C7802-8A8C-48F9-8165-68863BCCD9DD': 'wix', 'C7167F0D-BC9F-4E6E-AFE1-012C56B48DB5': 'packaging',
  'E53339B2-1760-4266-BCC7-CA923CBCF16C': 'docker-compose'
};

// Flavors of legacy .NET projects (<ProjectTypeGuids>): trait, and why the flavor cannot be built today.
const flavors: Record<string, { trait: string; unsupported?: () => string }> = {
  '60DC8134-EBA5-43B8-BCC9-BB4BC16C2548': { trait: 'wpf' },
  '349C5851-65DF-11DA-9384-00065B846F21': { trait: 'web' },
  'E3E379DF-F4C6-4180-9B81-6769533ABE47': { trait: 'web' },
  '3AC096D0-A1C2-E12C-1390-A8335801FDAB': { trait: 'test' },
  '3D9AD99F-2412-4246-B90B-4EAA41C64699': { trait: 'wcf' },
  'BAA0C2D2-18E2-41B9-852F-F413020CAA33': { trait: 'office', unsupported: () => l10n.t('Office (VSTO) projects need Visual Studio with the Office developer tools to build.') },
  'A5A43C5B-DE2A-4C0C-9213-0A381AF9435A': { trait: 'uwp' },
  'EFBA0AD7-5A72-4C68-AF49-83D382785DCF': { trait: 'android', unsupported: () => l10n.t('Xamarin projects are no longer supported by Microsoft; migrate them to .NET MAUI.') },
  'FEACFBD2-3405-455C-9665-78FE426C6842': { trait: 'ios', unsupported: () => l10n.t('Xamarin projects are no longer supported by Microsoft; migrate them to .NET MAUI.') },
  'A1591282-1198-4647-A2B1-27E5FF5F6F3B': { trait: 'silverlight', unsupported: () => l10n.t('Silverlight projects cannot be built by current tools.') },
  'C089C8C0-30E0-4E22-80C0-CE093F111A43': { trait: 'windows-phone', unsupported: () => l10n.t('Windows Phone projects cannot be built by current tools.') }
};

const languages: Record<string, string> = { '.csproj': 'cs', '.vbproj': 'vb', '.fsproj': 'fs' };
const languageNames = (): Record<string, string> => ({ cs: 'C#', vb: 'Visual Basic', fs: 'F#' });

// Project formats that are not MSBuild projects, or need a Visual Studio extension: listed, never evaluated.
const foreign: Record<string, () => Pick<ProjectType, 'id' | 'name' | 'reason'>> = {
  '.vdproj': () => ({ id: 'setup', name: l10n.t('Setup Project'),
    reason: l10n.t('Setup projects (.vdproj) are built by Visual Studio with the Microsoft Visual Studio Installer Projects extension.') }),
  '.vcproj': () => ({ id: 'cpp-legacy', name: l10n.t('Visual C++ 2008 project'),
    reason: l10n.t('Visual C++ projects from Visual Studio 2008 and earlier (.vcproj) must be upgraded to .vcxproj (devenv /Upgrade).') }),
  '.dtproj': () => ({ id: 'ssis', name: l10n.t('Integration Services Project'),
    reason: l10n.t('Integration Services projects need Visual Studio with the SQL Server Integration Services Projects extension.') }),
  '.dwproj': () => ({ id: 'ssas', name: l10n.t('Analysis Services Project'),
    reason: l10n.t('Analysis Services projects need Visual Studio with the Analysis Services Projects extension.') })
};

/** First value of an MSBuild property in the project text (literal values only), or undefined. */
export function propertyValue(text: string, name: string): string | undefined {
  return propertyValues(text, name)[0];
}

/** Every literal value of an MSBuild property or item definition metadata element in the project text. */
export function propertyValues(text: string, name: string): string[] {
  const values: string[] = [];
  for (const match of text.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`, 'g'))) {
    const value = match[1].trim();
    if (value && !values.some(v => v.toLowerCase() === value.toLowerCase())) values.push(value);
  }
  return values;
}

/** MSBuild SDK of an SDK-style project: <Project Sdk="...">, <Sdk Name="..."/> or <Import Sdk="..."/>. */
export function projectSdk(text: string): string | undefined {
  const root = /<Project\b[^>]*?\sSdk\s*=\s*"([^"]+)"/.exec(text) ?? /<Sdk\b[^>]*?\sName\s*=\s*"([^"]+)"/.exec(text)
    ?? /<Import\b[^>]*?\sSdk\s*=\s*"([^"]+)"/.exec(text);
  return root?.[1].split(';')[0].split('/')[0].trim();
}

/** Whether the text is an MSBuild project: a <Project> root with MSBuild content (not SSIS/SSAS-style XML). */
export function isMsBuildProject(text: string): boolean {
  const body = text.replace(/^\uFEFF/, '').replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '').trimStart();
  return /^<Project\b/.test(body) && (/<Project\b[^>]*\sSdk\s*=/.test(body) ||
    /<(PropertyGroup|ItemGroup|Import|ImportGroup|ItemDefinitionGroup|Target|Choose|Sdk)\b/.test(body));
}

/**
 * NuGet packages.config file of a project, like NuGet: packages.<project name>.config (spaces possibly written as
 * underscores) before packages.config, next to the project file. Undefined when the project has none.
 */
export function packagesConfigFile(project: string): string | undefined {
  const directory = path.dirname(project);
  const name = path.basename(project, path.extname(project));
  for (const candidate of [`packages.${name}.config`, `packages.${name.replace(/ /g, '_')}.config`, 'packages.config']) {
    const file = path.join(directory, candidate);
    if (fs.existsSync(file)) return file;
  }
  return undefined;
}

const unique = (values: string[]) => values.filter((value, index) => value && values.indexOf(value) === index);
const isFalse = (value: string | undefined) => !value || /^(false|no)$/i.test(value);

/**
 * Detects the technology of a project file. `content` avoids reading the file; `typeGuid` is the solution's project
 * type GUID (used for web sites and files that cannot be read). Never throws.
 */
export function detectProjectFile(file: string, options: { content?: string; typeGuid?: string } = {}): ProjectType {
  const extension = path.extname(file).toLowerCase();
  const guid = options.typeGuid?.replace(/[{}]/g, '').toUpperCase();
  if (guid && projectTypeGuids[guid] === 'website' || !extension && options.content === undefined && isDirectory(file))
    return { id: 'website', name: l10n.t('Web Site'), language: 'other', buildSystem: 'none', support: 'partial', traits: ['web'],
      reason: l10n.t('Web sites have no project file: their files are edited in place and Visual Studio compiles them with aspnet_compiler.') };
  if (foreign[extension]) return { ...foreign[extension](), language: extension === '.vcproj' ? 'cpp' : 'other', buildSystem: 'none', support: 'none', traits: [] };
  let text = options.content;
  if (text === undefined) {
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (error) {
      return { id: 'unknown', name: l10n.t('Unavailable project'), language: 'other', buildSystem: 'none', support: 'none', traits: [],
        reason: l10n.t('The project file cannot be read: {0}', error instanceof Error ? error.message : String(error)) };
    }
  }
  if (!isMsBuildProject(text))
    return { id: 'unknown', name: l10n.t('Unknown project type'), language: 'other', buildSystem: 'none', support: 'none', traits: [],
      reason: l10n.t('{0} is not an MSBuild project: it needs the Visual Studio extension that created it.', path.basename(file)) };
  const sdk = projectSdk(text);
  if (languages[extension]) return dotnet(file, text, languages[extension], sdk);
  switch (extension) {
    case '.vcxproj': return cpp(text, file);
    case '.vcxitems':
      return { id: 'shared', name: l10n.t('Shared Items (C++)'), language: 'cpp', buildSystem: 'none', support: 'full', traits: ['shared'] };
    case '.shproj': {
      const language = /CodeSharing\\Microsoft\.CodeSharing\.VisualBasic\.targets/i.test(text) ? 'vb' : 'cs';
      return { id: 'shared', name: l10n.t('Shared Project ({0})', languageNames()[language]), language, buildSystem: 'none', support: 'full', traits: ['shared'] };
    }
    case '.esproj':
      return { id: 'javascript', name: l10n.t('JavaScript/TypeScript Project'), language: 'js', buildSystem: 'dotnet', support: 'partial', sdk,
        traits: sdk ? ['sdk'] : [], reason: l10n.t('Building runs the npm scripts of the project: Node.js and npm are required.') };
    case '.sqlproj':
      return sdk ? { id: 'sql', name: l10n.t('SQL Server Database Project'), language: 'sql', buildSystem: 'dotnet', support: 'full', sdk, traits: ['sdk'] }
        : { id: 'sql', name: l10n.t('SQL Server Database Project'), language: 'sql', buildSystem: 'msbuild', support: 'partial', traits: ['legacy'],
          reason: l10n.t('Classic database projects are built by Visual Studio with SQL Server Data Tools; SDK-style projects (Microsoft.Build.Sql) build with dotnet.') };
    case '.wixproj':
      return sdk ? { id: 'wix', name: l10n.t('WiX Installer Project'), language: 'other', buildSystem: 'dotnet', support: 'full', sdk, traits: ['sdk'] }
        : { id: 'wix', name: l10n.t('WiX Installer Project'), language: 'other', buildSystem: 'msbuild', support: 'partial', traits: ['legacy'],
          reason: l10n.t('WiX v3 projects need the WiX Toolset v3 installed; WiX v4+ projects (WixToolset.Sdk) build with dotnet.') };
    case '.wapproj':
      return { id: 'packaging', name: l10n.t('Windows Application Packaging Project'), language: 'other', buildSystem: 'msbuild', support: 'partial',
        traits: [], reason: l10n.t('Packaging projects are built by Visual Studio MSBuild with the Windows application development tools.') };
    case '.dcproj':
      return { id: 'docker-compose', name: l10n.t('Docker Compose'), language: 'other', buildSystem: 'none', support: 'partial', traits: [],
        reason: l10n.t('Docker Compose projects are run by Visual Studio; use docker compose with the project\'s compose files.') };
    case '.sfproj':
      return { id: 'service-fabric', name: l10n.t('Service Fabric Application'), language: 'other', buildSystem: 'msbuild', support: 'partial', traits: [],
        reason: l10n.t('Service Fabric applications need the Service Fabric SDK and Visual Studio MSBuild.') };
    case '.ccproj':
      return { id: 'cloud-service', name: l10n.t('Azure Cloud Service'), language: 'other', buildSystem: 'none', support: 'partial', traits: [],
        reason: l10n.t('Azure Cloud Services (classic) are retired and need Visual Studio with the Azure SDK.') };
    case '.pyproj':
      return { id: 'python', name: l10n.t('Python Project'), language: 'python', buildSystem: 'none', support: 'partial', traits: [],
        reason: l10n.t('Python projects are not compiled: run them with the Python extension.') };
    case '.njsproj':
      return { id: 'node', name: l10n.t('Node.js Project'), language: 'js', buildSystem: 'none', support: 'partial', traits: [],
        reason: l10n.t('Node.js projects are run with npm and the JavaScript debugger.') };
    default:
      return { id: 'msbuild', name: sdk === 'Microsoft.Build.Traversal' ? l10n.t('Traversal Project') : l10n.t('MSBuild Project'),
        language: 'other', buildSystem: sdk ? 'dotnet' : 'msbuild', support: 'full', sdk, traits: sdk ? ['sdk'] : [] };
  }
}

function isDirectory(file: string): boolean {
  try { return fs.statSync(file).isDirectory(); } catch { return false; }
}

function dotnet(file: string, text: string, language: string, sdk: string | undefined): ProjectType {
  const traits: string[] = [];
  const has = (name: string) => propertyValues(text, name).some(v => /^true$/i.test(v));
  const frameworks = [...propertyValues(text, 'TargetFrameworks').flatMap(v => v.split(';')), ...propertyValues(text, 'TargetFramework')]
    .map(v => v.trim()).filter(v => v && !v.includes('$('));
  const legacyVersion = propertyValue(text, 'TargetFrameworkVersion');
  if (propertyValue(text, 'TargetFrameworks')) traits.push('multi-targeting');
  if (legacyVersion || frameworks.some(f => /^net[1-4]\d*$/i.test(f))) traits.push('netframework');
  const output = propertyValue(text, 'OutputType');
  if (output) traits.push(/^(exe|winexe|appcontainerexe)$/i.test(output) ? 'exe' : 'library');
  if (has('UseWPF')) traits.push('wpf');
  if (has('UseWindowsForms') || /<Reference\s+Include="System\.Windows\.Forms[",]/.test(text)) traits.push('winforms');
  if (has('UseMaui')) traits.push('maui');
  if (has('IsAspireHost') || /Aspire\.AppHost\.Sdk|<PackageReference\s+Include="Aspire\.Hosting\.AppHost"/i.test(text)) traits.push('aspire');
  if (has('IsTestProject') || /Include="Microsoft\.NET\.Test\.Sdk"/i.test(text) || sdk === 'MSTest.Sdk') traits.push('test');
  if (/<COMReference\b/i.test(text)) traits.push('com');
  const name = languageNames()[language];
  if (sdk) {
    traits.unshift('sdk');
    if (/^Microsoft\.NET\.Sdk\.(Web|Razor|BlazorWebAssembly)$/i.test(sdk)) traits.push('web');
    if (/^Microsoft\.NET\.Sdk\.Worker$/i.test(sdk)) traits.push('worker');
    if (/^Microsoft\.NET\.Sdk\.WindowsDesktop$/i.test(sdk) && !traits.includes('wpf') && !traits.includes('winforms')) traits.push('windowsdesktop');
    return { id: 'dotnet-sdk', name: l10n.t('{0} (.NET SDK)', name), language, sdk, support: 'full',
      // dotnet build cannot resolve COM references (MSB4803): those projects build with Visual Studio MSBuild.
      buildSystem: traits.includes('com') ? 'msbuild' : 'dotnet', traits: unique(traits) };
  }
  traits.unshift('legacy');
  if (!traits.includes('netframework')) traits.push('netframework');
  if (packagesConfigFile(file)) traits.push('packages.config');
  let reason: string | undefined;
  for (const guid of propertyValue(text, 'ProjectTypeGuids')?.toUpperCase().match(/[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}/g) ?? []) {
    const flavor = flavors[guid];
    if (!flavor) continue;
    traits.push(flavor.trait);
    reason ??= flavor.unsupported?.();
  }
  return { id: 'dotnet-legacy', name: l10n.t('{0} (.NET Framework)', name), language, buildSystem: 'msbuild', traits: unique(traits),
    support: reason ? 'partial' : 'full', reason };
}

// C++ test projects, as Visual Studio's test adapters run them: Native Unit Test projects (CppUnitTest, from the VS
// template or its UnitTest include and library folders), Google Test (the NuGet package of the VS template, gtest
// libraries, or gtest in the vcpkg manifest) and Boost.Test; IsTestProject=true marks any other one.
function isCppTestProject(text: string, file: string): boolean {
  if (/<ProjectSubType>\s*NativeUnitTestProject\s*<\/ProjectSubType>/i.test(text) || propertyValues(text, 'IsTestProject').some(v => /^true$/i.test(v))) return true;
  if (/UnitTest[\\/](include|lib)\b|\bMicrosoft\.googletest\.|\bgtest(_main)?d?\.lib\b|\bboost_unit_test_framework|boost[\\/]test[\\/]/i.test(text)) return true;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'vcpkg.json'), 'utf8')) as { dependencies?: (string | { name?: string })[] };
    return (manifest.dependencies ?? []).some(dependency => /^(gtest|boost-test)$/i.test(typeof dependency === 'string' ? dependency : dependency?.name ?? ''));
  } catch { return false; }
}

/**
 * Whether the sources of a C++ project (its first 20 ClCompile and ClInclude files, pch.h included) include a test
 * framework: CppUnitTest.h, Google Test or Boost.Test (header-only Boost.Test, gtest from a classic vcpkg or a folder).
 * Static libraries cannot be test containers.
 */
export async function includesCppTestFramework(file: string): Promise<boolean> {
  let text: string;
  try { text = await fs.promises.readFile(file, 'utf8'); } catch { return false; }
  if (propertyValues(text, 'ConfigurationType').length && propertyValues(text, 'ConfigurationType').every(v => /^(StaticLibrary|Utility|Makefile)$/i.test(v))) return false;
  const sources = [...text.matchAll(/<Cl(?:Compile|Include)\s+Include="([^"]+)"/gi)].map(match => match[1].replace(/&amp;/g, '&'))
    .filter(name => !/[$%*?;]/.test(name)).slice(0, 20);
  for (const source of sources) {
    let start: string;
    try {
      const handle = await fs.promises.open(path.resolve(path.dirname(file), source.replace(/[\\/]/g, path.sep)), 'r');
      try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(16384), 0, 16384, 0);
        start = buffer.toString('utf8', 0, bytesRead);
      } finally { await handle.close(); }
    } catch { continue; }
    if (/#\s*include\s*[<"](?:CppUnitTest\.h|gtest\/gtest\.h|boost\/test\/)/.test(start)) return true;
  }
  return false;
}

function cpp(text: string, file: string): ProjectType {
  const traits: string[] = [];
  const types: Record<string, string> = { application: 'application', dynamiclibrary: 'dll', staticlibrary: 'static-library', makefile: 'makefile', utility: 'utility' };
  for (const value of propertyValues(text, 'ConfigurationType')) if (types[value.toLowerCase()]) traits.push(types[value.toLowerCase()]);
  const keyword = propertyValue(text, 'Keyword')?.toLowerCase();
  if (keyword === 'makefileproj') traits.push('makefile');
  if (propertyValues(text, 'UseOfMfc').some(v => !isFalse(v)) || keyword === 'mfcproj') traits.push('mfc');
  if (propertyValues(text, 'UseOfAtl').some(v => !isFalse(v)) || keyword === 'atlproj') traits.push('atl');
  const clr = propertyValues(text, 'CLRSupport').filter(v => !isFalse(v));
  if (clr.length || keyword === 'managedcproj') traits.push('clr');
  if (clr.some(v => /^netcore$/i.test(v))) traits.push('netcore');
  const application = propertyValue(text, 'ApplicationType')?.toLowerCase();
  if (application === 'linux' || keyword === 'linux') traits.push('linux');
  if (application === 'android') traits.push('android');
  if (application === 'windows store') traits.push('uwp');
  if (isCppTestProject(text, file)) traits.push('test');
  const all = unique(traits);
  const name = all.includes('clr') ? l10n.t('C++/CLI') : all.includes('mfc') ? l10n.t('C++ (MFC)') : all.includes('atl') ? l10n.t('C++ (ATL)')
    : all.includes('linux') ? l10n.t('C++ (Linux)') : all.includes('android') ? l10n.t('C++ (Android)') : all.includes('makefile') ? l10n.t('C++ (Makefile)') : 'C++';
  const reason = all.includes('linux') ? l10n.t('Linux C++ projects are built by Visual Studio on a remote Linux machine or WSL; MS Solution Manager can browse and edit them.')
    : all.includes('android') ? l10n.t('Android C++ projects need Visual Studio with the Mobile development with C++ workload.') : undefined;
  return { id: 'cpp', name, language: 'cpp', buildSystem: 'msbuild', support: reason ? 'partial' : 'full', reason, traits: all };
}

// ---- Build system folders ---------------------------------------------------------------------------------------

const makefiles = ['GNUmakefile', 'makefile', 'Makefile'];

/**
 * Detects a folder project from its file names (or the folder's content): CMake (CMakeLists.txt), Meson (meson.build),
 * Ninja (build.ninja) or Make (GNUmakefile, makefile, Makefile). Build trees generated by CMake (CMakeCache.txt) are
 * not projects. Returns undefined for other folders.
 */
export function detectFolder(directory: string, names?: string[]): (ProjectType & { file: string }) | undefined {
  try { names ??= fs.readdirSync(directory); } catch { return undefined; }
  const has = (name: string) => names!.includes(name);
  const file = (name: string) => path.join(directory, name);
  if (has('CMakeCache.txt') || has('meson-private')) return undefined;
  if (has('CMakeLists.txt'))
    return { id: 'cmake', name: 'CMake', language: 'cpp', buildSystem: 'cmake', support: 'full', file: file('CMakeLists.txt'),
      traits: has('CMakePresets.json') || has('CMakeUserPresets.json') ? ['presets'] : [] };
  if (has('meson.build'))
    return { id: 'meson', name: 'Meson', language: 'cpp', buildSystem: 'meson', support: 'full', file: file('meson.build'), traits: [] };
  if (has('build.ninja'))
    return { id: 'ninja', name: 'Ninja', language: 'other', buildSystem: 'ninja', support: 'full', file: file('build.ninja'), traits: [] };
  const makefile = makefiles.find(has);
  if (makefile)
    return { id: 'make', name: 'Make', language: 'other', buildSystem: 'make', support: 'full', file: file(makefile), traits: makefile === 'GNUmakefile' ? ['gnu'] : [] };
  return undefined;
}

// Folders that never contain projects of their own: tool caches, dependencies and build outputs.
const skippedFolders = new Set(['.git', '.vs', '.vscode', 'node_modules', 'bin', 'obj', 'out', 'build', 'builds', 'cmake-build-debug',
  'cmake-build-release', '_deps', 'vcpkg_installed', 'packages', '.cache', 'dist', 'target']);

/**
 * Finds the folder projects under `root`, breadth first, without blocking (the extension host keeps running). A folder
 * project owns its subfolders (add_subdirectory, recursive make), so the search does not descend into it. Limits keep
 * large workspaces fast.
 */
export async function scanFolderProjects(root: string, options: { depth?: number; limit?: number } = {}): Promise<(ProjectType & { file: string })[]> {
  const depth = options.depth ?? 5;
  const limit = options.limit ?? 20000;
  const found: (ProjectType & { file: string })[] = [];
  let visited = 0;
  let level: string[] = [root];
  for (let current = 0; current <= depth && level.length && visited < limit; current++) {
    const next: string[] = [];
    const listed = await Promise.all(level.map(directory => fs.promises.readdir(directory, { withFileTypes: true }).then(entries => ({ directory, entries }), () => undefined)));
    for (const entry of listed) {
      if (!entry) continue;
      const { directory, entries } = entry;
      visited += entries.length;
      const project = detectFolder(directory, entries.map(e => e.name));
      if (project) {
        found.push(project);
        continue;
      }
      // CMake build trees are not projects and are not searched either.
      if (entries.some(e => e.name === 'CMakeCache.txt')) continue;
      for (const child of entries)
        if (child.isDirectory() && !child.name.startsWith('.') && !skippedFolders.has(child.name.toLowerCase())) next.push(path.join(directory, child.name));
    }
    level = next;
  }
  return found;
}
