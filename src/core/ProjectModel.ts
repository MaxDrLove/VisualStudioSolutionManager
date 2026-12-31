// Pure helpers of the "projects" feature area (src/features/projects): target framework monikers (parse, compose,
// support by the installed SDK), item type and metadata names, global.json values and capability descriptions.
// No VS Code dependency, so the unit tests (test/unit/projects.test.js) can load it directly.
import { l10n } from './l10n';

/** A target framework moniker split into its parts: base (net8.0, netstandard2.0, net48) and the optional OS part. */
export interface Moniker {
  moniker: string;
  base: string;
  family: 'net' | 'netcoreapp' | 'netstandard' | 'netframework' | 'other';
  version: string;
  platform?: string;
  platformVersion?: string;
}

/** Support of a target framework by the machine: what `dotnet build` needs to build it. */
export type Support = 'installed' | 'restore' | 'workload' | 'unsupported';

export interface FrameworkFacts {
  /** Highest .NET version the SDK can target (NETCoreAppMaximumVersion, e.g. "11.0"). */
  maximum?: string | null;
  /** Lowest .NET version still in support (_MinimumNonEolSupportedNetCoreTargetFramework, e.g. "net8.0"). */
  minimumSupported?: string | null;
  packs: { framework: string; reference: string; installed: boolean }[];
  platforms: { name: string; installed: boolean }[];
  /** .NET Framework reference assembly folders installed (v4.7.2...). */
  referenceAssemblies: string[];
}

const same = (a: string | undefined, b: string | undefined) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/** Parses a target framework moniker; returns undefined when it is not a valid short TFM. */
export function parseFramework(value: string): Moniker | undefined {
  const moniker = value.trim();
  const match = /^([A-Za-z]+)(\d[\d.]*)(?:-([A-Za-z]+)([\d.]*))?$/.exec(moniker);
  if (!match) return undefined;
  const [, prefix, digits, platform, platformVersion] = match;
  const lower = prefix.toLowerCase();
  let family: Moniker['family'];
  let version: string;
  if (lower === 'netstandard') {
    family = 'netstandard';
    version = digits;
  } else if (lower === 'netcoreapp') {
    family = 'netcoreapp';
    version = digits;
  } else if (lower === 'net' && digits.includes('.')) {
    family = 'net';
    version = digits;
  } else if (lower === 'net' && /^\d{2,3}$/.test(digits)) {
    // net48, net472, net20: .NET Framework, version digits without dots.
    family = 'netframework';
    version = digits.split('').join('.');
  } else {
    family = 'other';
    version = digits;
  }
  if (platform && family !== 'net') return undefined;
  return {
    moniker, base: `${prefix}${digits}`, family, version,
    platform: platform ? platform.toLowerCase() : undefined, platformVersion: platform ? platformVersion || undefined : undefined
  };
}

/** Builds an OS-specific moniker: composeFramework('net9.0', 'windows', '10.0.19041.0') → net9.0-windows10.0.19041.0. */
export function composeFramework(base: string, platform?: string, platformVersion?: string): string {
  const parsed = parseFramework(base);
  if (!parsed || parsed.platform) throw new Error(l10n.t('"{0}" is not a valid target framework moniker.', base));
  if (!platform) return parsed.base;
  if (parsed.family !== 'net' || Number.parseFloat(parsed.version) < 5) throw new Error(l10n.t('OS-specific target frameworks require .NET 5 or later.'));
  if (!/^[a-z]+$/i.test(platform)) throw new Error(l10n.t('Invalid platform: {0}', platform));
  if (platformVersion && !/^\d+(\.\d+)*$/.test(platformVersion)) throw new Error(l10n.t('Invalid platform version: {0}', platformVersion));
  return `${parsed.base}-${platform.toLowerCase()}${platformVersion ?? ''}`;
}

/** Trims, drops empty entries and duplicates (case-insensitive), keeping the first spelling and the order. */
export function normalizeFrameworks(values: string[]): string[] {
  const result: string[] = [];
  for (const value of values.map(v => v.trim()).filter(Boolean)) if (!result.some(r => same(r, value))) result.push(value);
  return result;
}

/** Error message for an invalid target framework list, or undefined. */
export function frameworksError(values: string[]): string | undefined {
  if (!values.length) return l10n.t('Select at least one target framework.');
  const invalid = values.find(v => !parseFramework(v));
  if (invalid) return l10n.t('"{0}" is not a valid target framework moniker.', invalid);
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value.toLowerCase())) return l10n.t('The target framework {0} is listed twice.', value);
    seen.add(value.toLowerCase());
  }
  return undefined;
}

/** MSBuild property for a target framework list: TargetFramework for one, TargetFrameworks for several. */
export function frameworkProperty(values: string[]): 'TargetFramework' | 'TargetFrameworks' {
  return values.length > 1 ? 'TargetFrameworks' : 'TargetFramework';
}

const versionNumber = (version: string) => version.split('.').map(Number).reduce((total, part, index) => total + part / 1000 ** index, 0);

/** Whether a moniker targets a .NET version that is out of support (older than the SDK's minimum non-EOL version). */
export function isEndOfLife(moniker: string, facts: Pick<FrameworkFacts, 'minimumSupported'>): boolean {
  const parsed = parseFramework(moniker);
  const minimum = facts.minimumSupported ? parseFramework(facts.minimumSupported) : undefined;
  if (!parsed || !minimum || parsed.family !== 'net' && parsed.family !== 'netcoreapp') return false;
  return versionNumber(parsed.version) < versionNumber(minimum.version);
}

/** How the machine supports a target framework: targeting pack installed, downloaded at restore, workload or SDK missing. */
export function frameworkSupport(moniker: string, facts: FrameworkFacts): { support: Support; detail: string } {
  const parsed = parseFramework(moniker);
  if (!parsed || parsed.family === 'other') return { support: 'unsupported', detail: l10n.t('Unknown target framework.') };
  if (parsed.platform) {
    const platform = facts.platforms.find(p => same(p.name, parsed.platform));
    if (!platform) return { support: 'unsupported', detail: l10n.t('The {0} platform is not supported by the installed SDK.', parsed.platform) };
    if (!platform.installed) return { support: 'workload', detail: l10n.t('Requires the {0} workload (dotnet workload install).', parsed.platform) };
  }
  switch (parsed.family) {
    case 'net':
    case 'netcoreapp': {
      if (facts.maximum && versionNumber(parsed.version) > versionNumber(facts.maximum))
        return { support: 'unsupported', detail: l10n.t('Requires a newer .NET SDK (this SDK targets up to .NET {0}).', facts.maximum) };
      const pack = facts.packs.find(p => same(p.framework, parsed.base) && p.reference === 'Microsoft.NETCore.App');
      if (pack?.installed) return { support: 'installed', detail: l10n.t('Targeting pack installed with the SDK.') };
      return { support: 'restore', detail: l10n.t('Targeting pack downloaded from NuGet at restore.') };
    }
    case 'netstandard': {
      const pack = facts.packs.find(p => same(p.framework, parsed.base));
      if (pack?.installed) return { support: 'installed', detail: l10n.t('Targeting pack installed with the SDK.') };
      return { support: 'restore', detail: l10n.t('NETStandard.Library package downloaded at restore.') };
    }
    case 'netframework':
      if (facts.referenceAssemblies.some(r => same(r, `v${parsed.version}`)))
        return { support: 'installed', detail: l10n.t('.NET Framework reference assemblies installed.') };
      return { support: 'restore', detail: l10n.t('Reference assemblies downloaded from NuGet at restore (Microsoft.NETFramework.ReferenceAssemblies).') };
  }
}

/** Target frameworks named in an MSBuild condition ('$(TargetFramework)' == 'net8.0'...). */
export function mentionedFrameworks(condition: string): string[] {
  return normalizeFrameworks(Array.from(condition.matchAll(/(?<![A-Za-z0-9.])(net(?:coreapp|standard)?\d[A-Za-z0-9.]*(?:-[A-Za-z][A-Za-z0-9.]*)?)/gi),
    m => m[1].toLowerCase()));
}

/** Conditioned elements that only apply to frameworks no longer targeted (they become dead code after the change). */
export function orphanedConditions<T extends { frameworks: string[] }>(conditioned: T[], frameworks: string[]): T[] {
  return conditioned.filter(c => c.frameworks.length && !c.frameworks.some(f => frameworks.some(t => same(t, f))));
}

/** Display group of a moniker in the Target Framework Manager. */
export function frameworkGroup(moniker: string): string {
  const parsed = parseFramework(moniker);
  if (parsed?.platform) return l10n.t('OS-specific');
  switch (parsed?.family) {
    case 'net': return '.NET';
    case 'netcoreapp': return '.NET Core';
    case 'netstandard': return '.NET Standard';
    case 'netframework': return '.NET Framework';
    default: return l10n.t('Other');
  }
}

/** Common frameworks shown by default (the others with "Show all"): .NET 5+, .NET Standard 2.x, .NET Framework 4.6.2+. */
export function isCommonFramework(moniker: string): boolean {
  const parsed = parseFramework(moniker);
  if (!parsed) return false;
  const version = versionNumber(parsed.version);
  switch (parsed.family) {
    case 'net': return version >= 5;
    case 'netstandard': return version >= 2;
    case 'netframework': return version >= versionNumber('4.6.2');
    default: return false;
  }
}

/** Sort key: newest .NET first, then .NET Standard, .NET Framework, .NET Core. */
export function compareFrameworks(a: string, b: string): number {
  const order = ['net', 'netstandard', 'netframework', 'netcoreapp', 'other'];
  const pa = parseFramework(a);
  const pb = parseFramework(b);
  const family = order.indexOf(pa?.family ?? 'other') - order.indexOf(pb?.family ?? 'other');
  if (family) return family;
  const version = versionNumber(pb?.version ?? '0') - versionNumber(pa?.version ?? '0');
  if (version) return version;
  return a.localeCompare(b);
}

// ===== Item types, metadata, SDKs =====

/** Error for a new MSBuild item type or metadata name, or undefined. */
export function msbuildNameError(name: string, existing: string[] = [], reserved: string[] = []): string | undefined {
  const value = name.trim();
  if (!value) return l10n.t('A name is required.');
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(value)) return l10n.t('"{0}" is not a valid MSBuild name (letters, digits, _ and -; no leading digit).', value);
  if (reserved.some(r => same(r, value))) return l10n.t('"{0}" is a reserved or well-known metadata name and cannot be set.', value);
  if (existing.some(e => same(e, value))) return l10n.t('"{0}" already exists.', value);
  return undefined;
}

/** Error for an MSBuild project SDK name (Microsoft.NET.Sdk.Web, MSTest.Sdk...), or undefined. */
export function sdkNameError(name: string): string | undefined {
  const value = name.trim();
  if (!value) return l10n.t('A name is required.');
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(value)) return l10n.t('"{0}" is not a valid SDK name.', value);
  return undefined;
}

/** Error for an SDK or package version (11.0.100, 1.2.3-preview.1), or undefined; empty means "no version". */
export function versionError(version: string): string | undefined {
  const value = version.trim();
  if (!value) return undefined;
  return /^\d+(\.\d+){1,3}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(value) ? undefined : l10n.t('"{0}" is not a valid version.', value);
}

/** global.json rollForward policies (dotnet SDK resolution). */
export const rollForwardPolicies = ['patch', 'feature', 'minor', 'major', 'latestPatch', 'latestFeature', 'latestMinor', 'latestMajor', 'disable'];

/** Well-known MSBuild project SDKs offered by the Project SDK Manager. */
export const knownSdks: { name: string; description: () => string }[] = [
  { name: 'Microsoft.NET.Sdk', description: () => l10n.t('Class libraries, console applications, Windows Forms/WPF (with UseWindowsForms/UseWPF).') },
  { name: 'Microsoft.NET.Sdk.Web', description: () => l10n.t('ASP.NET Core web applications and APIs.') },
  { name: 'Microsoft.NET.Sdk.Worker', description: () => l10n.t('Worker services (hosted background services).') },
  { name: 'Microsoft.NET.Sdk.Razor', description: () => l10n.t('Razor class libraries.') },
  { name: 'Microsoft.NET.Sdk.BlazorWebAssembly', description: () => l10n.t('Blazor WebAssembly applications.') },
  { name: 'Microsoft.NET.Sdk.WindowsDesktop', description: () => l10n.t('Windows desktop applications (legacy SDK name, now part of Microsoft.NET.Sdk).') },
  { name: 'MSTest.Sdk', description: () => l10n.t('MSTest test projects (NuGet SDK, needs a version or global.json msbuild-sdks).') },
  { name: 'Aspire.AppHost.Sdk', description: () => l10n.t('.NET Aspire application host (NuGet SDK, needs a version).') },
  { name: 'Microsoft.Build.NoTargets', description: () => l10n.t('Projects that build nothing (NuGet SDK, needs a version).') },
  { name: 'Microsoft.Build.Traversal', description: () => l10n.t('Traversal projects that build other projects (NuGet SDK, needs a version).') }
];

/** Whether an SDK ships with the .NET SDK (no version needed) or comes from NuGet. */
export function isBundledSdk(name: string): boolean {
  return /^Microsoft\.NET\.Sdk(\.|$)/i.test(name.trim());
}

const capabilities: Record<string, () => string> = {
  CSharp: () => l10n.t('C# project.'), VB: () => l10n.t('Visual Basic project.'), FSharp: () => l10n.t('F# project.'), VisualC: () => l10n.t('Visual C++ project.'),
  Managed: () => l10n.t('Managed (.NET) code.'), Native: () => l10n.t('Native code.'),
  AssemblyReferences: () => l10n.t('Supports assembly references.'), COMReferences: () => l10n.t('Supports COM references.'),
  ProjectReferences: () => l10n.t('Supports project references.'), SharedProjectReferences: () => l10n.t('Supports shared project references.'),
  PackageReferences: () => l10n.t('Supports NuGet package references.'), WinRTReferences: () => l10n.t('Supports Windows Runtime references.'),
  SDKReferences: () => l10n.t('Supports extension SDK references.'), ReferencesFolder: () => l10n.t('Shows a References/Dependencies node.'),
  OutputGroups: () => l10n.t('Exposes output groups.'), AllTargetOutputGroups: () => l10n.t('Exposes all target output groups.'),
  VisualStudioWellKnownOutputGroups: () => l10n.t('Exposes the well-known Visual Studio output groups.'),
  SingleFileGenerators: () => l10n.t('Supports single-file generators (Custom Tool).'), DeclaredSourceItems: () => l10n.t('Source items are declared in the project.'),
  UserSourceItems: () => l10n.t('Users can add source items.'), LanguageService: () => l10n.t('Has a language service.'),
  RelativePathDerivedDefaultNamespace: () => l10n.t('Default namespaces follow the folder structure.'),
  Pack: () => l10n.t('Can be packed as a NuGet package (dotnet pack).'), CrossPlatformExecutable: () => l10n.t('Builds a cross-platform executable.'),
  SupportsHotReload: () => l10n.t('Supports Hot Reload.'), SupportsComputeRunCommand: () => l10n.t('Computes its run command (dotnet run).'),
  NativeAOT: () => l10n.t('Supports Native AOT publishing.'), GenerateDocumentationFile: () => l10n.t('Can generate an XML documentation file.'),
  NetSdkOCIImageBuild: () => l10n.t('Can publish container images.'), DotNetCoreWeb: () => l10n.t('ASP.NET Core web project.'),
  AspNetCore: () => l10n.t('ASP.NET Core project.'), DotNetCoreRazor: () => l10n.t('Razor project.'), WindowsXaml: () => l10n.t('Windows XAML project.'),
  WPF: () => l10n.t('WPF project.'), WindowsForms: () => l10n.t('Windows Forms project.'), TestContainer: () => l10n.t('Contains tests.'),
  MultiTarget: () => l10n.t('Targets several frameworks.'), MultipleTargetFrameworks: () => l10n.t('Targets several frameworks.'),
  HandlesOwnReload: () => l10n.t('Reloads itself after changes.'), OpenProjectFile: () => l10n.t('The project file can be edited while loaded.'),
  'ProjectConfigurationsDeclaredDimensions': () => l10n.t('Configuration dimensions are declared by the project.')
};

/** Short description of a well-known project capability, or an empty string. */
export function capabilityDescription(name: string): string {
  const key = Object.keys(capabilities).find(k => same(k, name));
  return key ? capabilities[key]() : '';
}

/** Groups items by type, sorted by type then logical path. */
export function groupByType<T extends { type: string; logical: string }>(items: T[]): { type: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.type) ?? [];
    list.push(item);
    groups.set(item.type, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([type, list]) => ({ type, items: list.sort((a, b) => a.logical.localeCompare(b.logical)) }));
}

/** Items whose logical path or type contains the search text (case-insensitive). */
export function filterItems<T extends { type: string; logical: string }>(items: T[], search: string): T[] {
  const text = search.trim().toLowerCase();
  return text ? items.filter(i => i.logical.toLowerCase().includes(text) || i.type.toLowerCase().includes(text)) : items;
}

/** Replaces $(Name) references with the macro values (unknown macros are kept), like the "Macros >>" preview. */
export function expandMacros(command: string, macros: { name: string; value: string }[]): string {
  return command.replace(/\$\(([A-Za-z_][A-Za-z0-9_.-]*)\)/g, (match, name: string) => macros.find(m => same(m.name, name))?.value ?? match);
}
