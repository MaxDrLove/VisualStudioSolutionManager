// Project system diagnostics without VS Code (unit-tested in test/unit/diagnostics.test.js): the shapes returned by the
// .NET helper (core/Features/Diagnostics), the .NET SDK selection of global.json, the suggested fixes of Project Load
// Diagnostics, the findings of the Project Compatibility Checker and the paths of "Build with Binary Log".
import * as path from 'node:path';
import { l10n } from './l10n';

export type Severity = 'error' | 'warning' | 'info';

export interface DiagnosticMessage {
  severity: Severity | string;
  code: string | null;
  message: string;
  file: string | null;
  line: number;
  column: number;
}

export interface InstalledSdk { version: string; path: string }

export interface GlobalJson {
  path: string;
  version: string | null;
  rollForward: string | null;
  allowPrerelease: boolean | null;
  msBuildSdks: Record<string, string>;
  error: string | null;
}

/** Machine facts (installed SDKs, MSBuild instances, targeting packs, C++ toolsets, Windows SDKs). */
export interface DiagnosticEnvironment {
  sdks: InstalledSdk[];
  cliSdk: string | null;
  cliError: string | null;
  globalJson: GlobalJson | null;
  inProcess: string | null;
  native: string | null;
  frameworkPacks: string[];
  windowsSdks: string[];
  toolsets: string[];
  platforms: string[];
}

export interface ImportEntry {
  id: number;
  parent: number;
  file: string | null;
  project: string;
  importer: string | null;
  line: number;
  column: number;
  condition: string | null;
  /** imported, condition (false condition), noMatch (wildcard without match), empty, missing. */
  status: string;
  message: string | null;
  implicit: boolean;
  sdk: string | null;
  sdkVersion: string | null;
}

export interface SourceLocation { file: string | null; line: number; column: number }

export interface PropertyEntry {
  name: string;
  value: string;
  unevaluated: string | null;
  /** project, imported, global, environment, reserved. */
  kind: string;
  location: SourceLocation | null;
  condition: string | null;
  history: { unevaluated: string | null; location: SourceLocation | null }[] | null;
}

export interface MetadataEntry { name: string; value: string; unevaluated: string | null; location: SourceLocation | null }

export interface ItemEntry {
  type: string;
  include: string;
  unevaluated: string | null;
  imported: boolean;
  location: SourceLocation | null;
  metadata: MetadataEntry[];
}

export interface TargetEntry {
  name: string;
  dependsOn: string | null;
  before: string | null;
  after: string | null;
  condition: string | null;
  inputs: string | null;
  outputs: string | null;
  returns: string | null;
  location: SourceLocation | null;
  tasks: string[];
}

export interface Inspection {
  project: string;
  engine: string;
  msBuild: string | null;
  /** loaded, partial (loaded ignoring missing or invalid imports), failed. */
  status: string;
  evaluationMs: number;
  messages: DiagnosticMessage[];
  imports: ImportEntry[];
  sdks: { name: string; version: string | null; path: string | null }[];
  values: Record<string, string>;
  globals: Record<string, string>;
  properties?: PropertyEntry[] | null;
  items?: ItemEntry[] | null;
  definitions?: { type: string; metadata: MetadataEntry[] }[] | null;
  targets?: TargetEntry[] | null;
  log: string | null;
  importEvents: boolean;
}

export interface RestoreState {
  /** PackageReference, PackagesConfig, ProjectJson, DotnetToolReference, None. */
  style: string;
  assetsFile: string | null;
  assetsExists: boolean;
  assetsTime: string | null;
  assetsProject: string | null;
  frameworks: string[];
  missingFrameworks: string[];
  newerInputs: string[];
  cacheFile: string | null;
  cacheSuccess: boolean | null;
  expectedPackages: number;
  missingPackageCount: number;
  missingPackages: string[];
  packagesConfig: string | null;
  packagesFolder: string | null;
  missingConfigPackages: string[];
  messages: DiagnosticMessage[];
}

export interface LoadResult {
  project: string;
  name: string;
  language: string;
  sdkStyle: boolean;
  configuration: { configurationName: string; platform: string };
  totalMs: number;
  inspection: Inspection;
  globalJson: GlobalJson | null;
  cliSdk: string | null;
  cliError: string | null;
  restore: RestoreState;
}

// ===== .NET SDK versions and global.json =====

interface Version { numbers: number[]; prerelease: string[] }

function parseVersion(text: string): Version | undefined {
  const match = /^\s*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?\s*$/.exec(text ?? '');
  if (!match) return undefined;
  return { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] ? match[4].split('.') : [] };
}

/** Compares SDK versions (semantic versioning: a release is newer than its previews). Invalid versions sort first. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i] - y.numbers[i];
  if (!x.prerelease.length || !y.prerelease.length) return y.prerelease.length - x.prerelease.length;
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
    const p = x.prerelease[i];
    const q = y.prerelease[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    const numeric = /^\d+$/.test(p) && /^\d+$/.test(q);
    const order = numeric ? Number(p) - Number(q) : p.localeCompare(q);
    if (order) return order;
  }
  return 0;
}

const band = (version: Version) => Math.floor(version.numbers[2] / 100);
const patch = (version: Version) => version.numbers[2] % 100;

export const rollForwardPolicies = ['patch', 'feature', 'minor', 'major', 'latestPatch', 'latestFeature', 'latestMinor', 'latestMajor', 'disable'];

/**
 * The SDK `dotnet` selects for a global.json (https://learn.microsoft.com/dotnet/core/tools/global-json#matching-rules),
 * or null when none of the installed SDKs matches. Without a version, the latest SDK is used.
 */
export function selectSdk(globalJson: Pick<GlobalJson, 'version' | 'rollForward' | 'allowPrerelease'> | null, installed: string[]): string | null {
  const allowPrerelease = globalJson?.allowPrerelease ?? true;
  const parsed = installed.map(text => ({ text, version: parseVersion(text) })).filter(v => v.version)
    .filter(v => allowPrerelease || !v.version!.prerelease.length || v.text === globalJson?.version) as { text: string; version: Version }[];
  const latest = (list: typeof parsed) => list.sort((a, b) => compareVersions(b.text, a.text))[0]?.text ?? null;
  const requested = globalJson?.version ? parseVersion(globalJson.version) : undefined;
  if (!requested) return latest(parsed);
  const policy = (globalJson?.rollForward ?? 'latestPatch').trim();
  const [major, minor] = requested.numbers;
  const atLeast = parsed.filter(v => compareVersions(v.text, globalJson!.version!) >= 0);
  const sameMajor = atLeast.filter(v => v.version.numbers[0] === major);
  const sameMinor = sameMajor.filter(v => v.version.numbers[1] === minor);
  const sameBand = sameMinor.filter(v => band(v.version) === band(requested));
  // Lowest group (by the given key) above the requested one, then its latest patch.
  const nextGroup = (list: typeof parsed, key: (v: Version) => number) => {
    const keys = [...new Set(list.map(v => key(v.version)))].sort((a, b) => a - b);
    return keys.length ? latest(list.filter(v => key(v.version) === keys[0])) : null;
  };
  switch (policy.toLowerCase()) {
    case 'disable':
      return parsed.find(v => compareVersions(v.text, globalJson!.version!) === 0)?.text ?? null;
    case 'patch':
      return parsed.find(v => compareVersions(v.text, globalJson!.version!) === 0)?.text ?? latest(sameBand);
    case 'latestpatch':
      return latest(sameBand);
    case 'feature':
      return latest(sameBand) ?? nextGroup(sameMinor, band);
    case 'minor':
      return latest(sameBand) ?? nextGroup(sameMinor, band) ?? nextGroup(sameMajor.filter(v => v.version.numbers[1] > minor), v => v.numbers[1] * 100 + band(v));
    case 'major':
      return latest(sameBand) ?? nextGroup(sameMinor, band) ?? nextGroup(sameMajor.filter(v => v.version.numbers[1] > minor), v => v.numbers[1] * 100 + band(v)) ??
        nextGroup(atLeast.filter(v => v.version.numbers[0] > major), v => v.numbers[0] * 10000 + v.numbers[1] * 100 + band(v));
    case 'latestfeature':
      return latest(sameMinor);
    case 'latestminor':
      return latest(sameMajor);
    case 'latestmajor':
      return latest(atLeast);
    default:
      return null;
  }
}

/** Short explanation of a global.json SDK requirement and whether an installed SDK satisfies it. */
export function globalJsonStatus(globalJson: GlobalJson | null, installed: string[]): { ok: boolean; selected: string | null; message: string } | undefined {
  if (!globalJson) return undefined;
  if (globalJson.error) return { ok: false, selected: null, message: l10n.t('global.json is invalid: {0}', globalJson.error) };
  if (globalJson.rollForward && !rollForwardPolicies.some(p => p.toLowerCase() === globalJson.rollForward!.toLowerCase()))
    return { ok: false, selected: null, message: l10n.t('global.json has an unknown rollForward policy "{0}".', globalJson.rollForward) };
  if (globalJson.version && !parseVersion(globalJson.version))
    return { ok: false, selected: null, message: l10n.t('global.json requests an invalid SDK version "{0}".', globalJson.version) };
  const selected = selectSdk(globalJson, installed);
  if (!globalJson.version) return { ok: true, selected, message: l10n.t('global.json does not pin an SDK version: the latest SDK is used ({0}).', selected ?? '?') };
  const policy = globalJson.rollForward ?? 'latestPatch';
  return selected
    ? { ok: true, selected, message: l10n.t('global.json requests SDK {0} (rollForward: {1}); SDK {2} is used.', globalJson.version, policy, selected) }
    : { ok: false, selected, message: l10n.t('global.json requests SDK {0} (rollForward: {1}) but no installed SDK matches. Installed: {2}.', globalJson.version, policy, installed.join(', ') || l10n.t('none')) };
}

// ===== Project Load Diagnostics =====

export interface Suggestion {
  severity: Severity;
  message: string;
  detail?: string;
  /** restore (NuGet restore), open (file:line), download (.NET SDK download page), log (open the evaluation log). */
  action?: { kind: 'restore' | 'open' | 'download' | 'log'; label: string; file?: string; line?: number; column?: number };
}

/** Summary of the restore state: ok, missing (never restored), outdated, failed, or none (no NuGet restore). */
export function restoreStatus(restore: RestoreState | undefined): 'ok' | 'missing' | 'outdated' | 'failed' | 'none' {
  if (!restore) return 'none';
  if (restore.style === 'PackagesConfig') return restore.missingConfigPackages.length ? 'missing' : 'ok';
  if (restore.style !== 'PackageReference' || !restore.assetsFile) return 'none';
  if (!restore.assetsExists) return 'missing';
  if (restore.cacheSuccess === false || restore.messages.some(m => m.severity === 'error')) return 'failed';
  if (restore.missingFrameworks.length || restore.newerInputs.length || restore.missingPackageCount) return 'outdated';
  return 'ok';
}

const restoreAction = () => ({ kind: 'restore' as const, label: l10n.t('Restore NuGet Packages') });

/** Suggested fixes of a project load, most severe first. */
export function loadSuggestions(result: LoadResult, installed: string[] = []): Suggestion[] {
  const list: Suggestion[] = [];
  const { inspection, restore } = result;
  const errors = inspection.messages.filter(m => m.severity === 'error');
  if (inspection.status === 'failed')
    list.push({ severity: 'error', message: l10n.t('The project failed to load: fix the evaluation errors below.') });
  else if (inspection.status === 'partial')
    list.push({ severity: 'warning', message: l10n.t('The project loaded only after ignoring missing or invalid imports: the build will fail until they are fixed.') });
  const seen = new Set<string>();
  for (const error of [...errors, ...inspection.messages.filter(m => m.severity === 'warning')]) {
    const key = `${error.code}|${error.file}|${error.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const open = error.file ? { kind: 'open' as const, label: l10n.t('Go to {0}', `${path.basename(error.file)}${error.line ? `(${error.line})` : ''}`), file: error.file, line: error.line, column: error.column } : undefined;
    const severity: Severity = error.severity === 'error' ? 'error' : 'warning';
    switch (error.code) {
      case 'MSB4236':
      case 'MSB4276':
      case 'NETSDK1141':
        list.push({ severity, message: l10n.t('An MSBuild project SDK could not be resolved. Install the .NET SDK required by the project or global.json, or fix the Sdk name and version.'), detail: error.message,
          action: { kind: 'download', label: l10n.t('Download .NET SDK') } });
        break;
      case 'NETSDK1045':
        list.push({ severity, message: l10n.t('The project targets a .NET version newer than the SDK in use. Install a newer .NET SDK or retarget the project.'), detail: error.message,
          action: { kind: 'download', label: l10n.t('Download .NET SDK') } });
        break;
      case 'MSB4019':
      case 'MSB4226':
        list.push({ severity, message: l10n.t('An imported project file was not found. Check the Import path and the property values it uses, or install the missing workload or build tools.'), detail: error.message, action: open });
        break;
      case 'MSB4024':
      case 'MSB4025':
        list.push({ severity, message: l10n.t('A project or imported file is not valid XML.'), detail: error.message, action: open });
        break;
      case 'MSB8020':
        list.push({ severity, message: l10n.t('The C++ build tools (PlatformToolset) used by the project are not installed. Install them or retarget the project to an installed toolset.'), detail: error.message, action: open });
        break;
      case 'MSB8036':
        list.push({ severity, message: l10n.t('The Windows SDK version used by the project is not installed. Install it or retarget the project.'), detail: error.message, action: open });
        break;
      default:
        if (severity === 'error') list.push({ severity, message: l10n.t('Evaluation error {0}.', error.code ?? ''), detail: error.message, action: open });
    }
  }
  const global = globalJsonStatus(result.globalJson, installed);
  if (global && !global.ok)
    list.push({ severity: 'error', message: global.message, action: { kind: 'open', label: l10n.t('Open global.json'), file: result.globalJson!.path, line: 1, column: 1 } });
  if (result.cliError)
    list.push({ severity: 'warning', message: l10n.t('The .NET CLI cannot select an SDK for this folder: {0}', result.cliError), action: { kind: 'download', label: l10n.t('Download .NET SDK') } });
  switch (restoreStatus(restore)) {
    case 'missing':
      list.push({ severity: 'warning', message: restore.style === 'PackagesConfig'
        ? l10n.t('{0} packages of packages.config are missing from {1}.', restore.missingConfigPackages.length, restore.packagesFolder ?? 'packages')
        : l10n.t('NuGet restore has not run for this project ({0} is missing): references and IntelliSense are incomplete.', path.basename(restore.assetsFile ?? 'project.assets.json')),
        action: restoreAction() });
      break;
    case 'failed':
      list.push({ severity: 'error', message: l10n.t('The last NuGet restore failed: see the restore messages.'), action: restoreAction() });
      break;
    case 'outdated':
      if (restore.missingFrameworks.length)
        list.push({ severity: 'warning', message: l10n.t('The restore output does not contain the target frameworks {0}: restore again.', restore.missingFrameworks.join(', ')), action: restoreAction() });
      if (restore.newerInputs.length)
        list.push({ severity: 'warning', message: l10n.t('{0} restore inputs changed after the last restore (e.g. {1}): restore again.', restore.newerInputs.length, path.basename(restore.newerInputs[0])), action: restoreAction() });
      if (restore.missingPackageCount)
        list.push({ severity: 'warning', message: l10n.t('{0} restored package files are missing from the packages folder.', restore.missingPackageCount), action: restoreAction() });
      break;
  }
  if (restore?.assetsExists && restore.assetsProject && path.resolve(restore.assetsProject).toLowerCase() !== path.resolve(result.project).toLowerCase())
    list.push({ severity: 'warning', message: l10n.t('The restore output belongs to another project ({0}): projects sharing an obj folder overwrite each other\'s restore. Give each project its own BaseIntermediateOutputPath.', path.basename(restore.assetsProject)) });
  if (inspection.evaluationMs > 5000)
    list.push({ severity: 'info', message: l10n.t('Evaluation is slow ({0} s): large folders matched by wildcards (node_modules, output folders) or many imports slow down loading.', (inspection.evaluationMs / 1000).toFixed(1)) });
  if (inspection.log)
    list.push({ severity: 'info', message: l10n.t('The project was evaluated by Visual Studio MSBuild; the evaluation was recorded in a binary log.'), action: { kind: 'log', label: l10n.t('Open Evaluation Log'), file: inspection.log } });
  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return list.sort((a, b) => order[a.severity] - order[b.severity]);
}

// ===== Project Compatibility Checker =====

export interface ReferenceFact {
  path: string;
  include: string;
  exists: boolean;
  inSolution: boolean;
  file: string | null;
  line: number;
  column: number;
  metadata: Record<string, string>;
  nearest: { framework: string; nearest: string | null }[];
}

export interface ProjectFact {
  path: string;
  name: string;
  language: string;
  sdkStyle: boolean;
  /** dotnet, cppcli, native, other, unknown. */
  kind: string;
  loaded: boolean;
  error: string | null;
  properties: Record<string, string>;
  frameworks: string[];
  references: ReferenceFact[];
  restore: DiagnosticMessage[];
  /** Optional MSVC libraries (MFC, ATL) a C++ project uses that are not installed with its toolset. */
  missingLibraries?: string[];
}

export interface CompatibilityFacts {
  projects: ProjectFact[];
  outside: string[];
  rulesError: string | null;
  environment: DiagnosticEnvironment;
}

export interface Fix {
  kind: 'addFramework' | 'retarget' | 'referenceOutputAssembly' | 'property';
  /** Project file changed by the fix. */
  project: string;
  label: string;
  value?: string;
  name?: string;
  previous?: string;
  reference?: string;
}

export interface Finding {
  severity: Severity;
  code: string;
  /** framework, package, sdk, targetingPack, toolset, windowsSdk, platform, nonDotnet, missing, load. */
  category: string;
  title: string;
  message: string;
  explanation: string;
  project: string;
  projectName: string;
  reference?: string;
  file: string;
  line: number;
  column: number;
  fixes: Fix[];
}

/** Framework family and version of a NuGet short framework name (net8.0, net48, netstandard2.0, netcoreapp3.1...). */
export function parseFramework(name: string): { identifier: '.NETCoreApp' | '.NETFramework' | '.NETStandard' | 'other'; version: number[]; platform?: string } {
  const value = (name ?? '').trim().toLowerCase();
  let match = /^net(\d+)\.(\d+)(?:-([a-z]+)[\d.]*)?$/.exec(value);
  if (match && Number(match[1]) >= 5) return { identifier: '.NETCoreApp', version: [Number(match[1]), Number(match[2])], platform: match[3] };
  if ((match = /^netcoreapp(\d+)\.(\d+)$/.exec(value))) return { identifier: '.NETCoreApp', version: [Number(match[1]), Number(match[2])] };
  if ((match = /^netstandard(\d+)\.(\d+)$/.exec(value))) return { identifier: '.NETStandard', version: [Number(match[1]), Number(match[2])] };
  if ((match = /^net(\d)(\d)(\d)?$/.exec(value))) return { identifier: '.NETFramework', version: [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] };
  return { identifier: 'other', version: [] };
}

/**
 * Architecture a .NET project runs as: x86, x64, arm64... or anycpu. AnyCPU executables with Prefer32Bit run as x86
 * (.NET Framework).
 */
export function platformTarget(properties: Record<string, string>): string {
  const value = (properties.PlatformTarget ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (value && value !== 'anycpu') return value;
  const exe = /^(exe|winexe|appcontainerexe)$/i.test((properties.OutputType ?? '').trim());
  return exe && (properties.Prefer32Bit ?? '').trim().toLowerCase() === 'true' && /^\.NETFramework$/i.test(properties.TargetFrameworkIdentifier ?? '') ? 'x86' : 'anycpu';
}

function windowsSdkInstalled(version: string, installed: string[]): boolean {
  const value = version.trim();
  if (!value || value === '10.0' || value === '$(LatestTargetPlatformVersion)') return installed.length > 0 || !value;
  const normalize = (v: string) => v.split('.').concat(['0', '0', '0', '0']).slice(0, 4).map(Number).join('.');
  return installed.some(sdk => normalize(sdk) === normalize(value));
}

const latestSdkOf = (installed: string[]) => [...installed].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];

/** Findings of the compatibility checker for the facts collected by the helper (compatibilityFacts). */
export function compatibilityFindings(facts: CompatibilityFacts): Finding[] {
  const findings: Finding[] = [];
  const environment = facts.environment;
  const byPath = new Map(facts.projects.map(p => [p.path.toLowerCase(), p]));
  const outside = new Set(facts.outside.map(p => p.toLowerCase()));
  const sdkVersions = environment.sdks.map(s => s.version);
  const add = (finding: Omit<Finding, 'fixes' | 'file' | 'line' | 'column'> & Partial<Pick<Finding, 'fixes' | 'file' | 'line' | 'column'>>) =>
    findings.push({ fixes: [], file: finding.project, line: 0, column: 0, ...finding });

  // global.json SDK requirement.
  if (environment.globalJson) {
    const status = globalJsonStatus(environment.globalJson, sdkVersions);
    if (status && !status.ok)
      add({ severity: 'error', code: 'DLC0001', category: 'sdk', title: l10n.t('The .NET SDK required by global.json is not installed'), message: status.message,
        explanation: l10n.t('dotnet selects the SDK from the version and rollForward policy of the nearest global.json. When no installed SDK matches, every .NET command and the project system fail. Install a matching SDK or change global.json.'),
        project: environment.globalJson.path, projectName: 'global.json', file: environment.globalJson.path, line: 1, column: 1 });
  }
  if (facts.rulesError)
    add({ severity: 'warning', code: 'DLC0002', category: 'framework', title: l10n.t('Target framework compatibility cannot be checked'), message: facts.rulesError,
      explanation: l10n.t('The compatibility of project references is computed with NuGet.Frameworks from the .NET SDK, like MSBuild does.'), project: facts.projects[0]?.path ?? '', projectName: '' });
  const newestSdk = environment.cliSdk ?? [...sdkVersions].sort(compareVersions).at(-1) ?? null;

  for (const project of facts.projects) {
    if (!project.loaded) continue;
    if (project.error) {
      add({ severity: 'error', code: 'DLC0003', category: 'load', title: l10n.t('The project cannot be evaluated'), message: project.error,
        explanation: l10n.t('Its compatibility cannot be checked until it loads. Open Project Load Diagnostics for details.'), project: project.path, projectName: project.name });
      continue;
    }
    const properties = project.properties;
    // Target frameworks the SDK in use does not support (NETSDK1045).
    if (project.kind === 'dotnet' && newestSdk) {
      const sdkMajor = Number(newestSdk.split('.')[0]);
      for (const framework of project.frameworks) {
        const parsed = parseFramework(framework);
        if (parsed.identifier === '.NETCoreApp' && parsed.version[0] > sdkMajor) {
          const fallback = `net${sdkMajor}.0`;
          add({ severity: 'error', code: 'DLC0004', category: 'sdk', title: l10n.t('{0} targets {1}, newer than the .NET SDK in use', project.name, framework),
            message: l10n.t('The .NET SDK {0} does not support targeting {1} (NETSDK1045).', newestSdk, framework),
            explanation: l10n.t('A .NET SDK can only target its own .NET version and older ones. Install the .NET {0} SDK (and update global.json if it pins an older one) or retarget the project.', parsed.version.join('.')),
            project: project.path, projectName: project.name,
            fixes: project.sdkStyle && project.frameworks.length === 1 ? [{ kind: 'retarget', project: project.path, value: fallback, label: l10n.t('Retarget {0} to {1}', project.name, fallback) }] : [] });
        }
      }
    }
    // .NET Framework targeting packs of classic (non-SDK) projects; SDK projects get reference assemblies from NuGet.
    const frameworkVersion = properties.TargetFrameworkVersion ?? '';
    if (!project.sdkStyle && project.kind !== 'native' && /^\.NETFramework$/i.test(properties.TargetFrameworkIdentifier ?? '') && frameworkVersion &&
      !environment.frameworkPacks.some(pack => pack.toLowerCase() === frameworkVersion.toLowerCase())) {
      add({ severity: 'error', code: 'DLC0005', category: 'targetingPack', title: l10n.t('The .NET Framework {0} targeting pack is not installed', frameworkVersion),
        message: l10n.t('{0} targets .NET Framework {1} but its reference assemblies are not installed (MSB3644). Installed: {2}.', project.name, frameworkVersion, environment.frameworkPacks.join(', ') || l10n.t('none')),
        explanation: l10n.t('Classic projects compile against the reference assemblies of the .NET Framework Developer Pack. Install the {0} developer pack or retarget the project to an installed version.', frameworkVersion),
        project: project.path, projectName: project.name });
    }
    // C++ toolset and Windows SDK.
    if (project.language === 'cpp') {
      const toolset = (properties.PlatformToolset ?? '').trim();
      const noTools = !environment.toolsets.length && !environment.native;
      const toolsetMissing = noTools || !!toolset && environment.toolsets.length > 0 && !environment.toolsets.some(t => t.toLowerCase() === toolset.toLowerCase());
      if (noTools)
        add({ severity: 'error', code: 'DLC0006', category: 'toolset', title: l10n.t('No C++ build tools are installed'),
          message: l10n.t('{0} is a C++ project but Visual Studio or the Build Tools with the C++ workload were not found.', project.name),
          explanation: l10n.t('C++ projects are built by Visual Studio MSBuild with the toolset of the "Desktop development with C++" workload.'), project: project.path, projectName: project.name });
      else if (toolsetMissing) {
        const latest = latestSdkOf(environment.toolsets);
        add({ severity: 'error', code: 'DLC0007', category: 'toolset', title: l10n.t('The C++ toolset {0} is not installed', toolset),
          message: l10n.t('{0} uses PlatformToolset {1}; installed toolsets: {2} (MSB8020).', project.name, toolset, environment.toolsets.join(', ')),
          explanation: l10n.t('Install the matching MSVC build tools, or retarget the project to an installed toolset (Visual Studio\'s "Retarget Projects").'),
          project: project.path, projectName: project.name,
          fixes: latest ? [{ kind: 'property', project: project.path, name: 'PlatformToolset', value: latest, previous: toolset, label: l10n.t('Retarget to {0}', latest) }] : [] });
      }
      const windowsSdk = (properties.WindowsTargetPlatformVersion ?? '').trim();
      if (windowsSdk && !windowsSdkInstalled(windowsSdk, environment.windowsSdks)) {
        const latest = latestSdkOf(environment.windowsSdks);
        add({ severity: 'error', code: 'DLC0008', category: 'windowsSdk', title: l10n.t('The Windows SDK {0} is not installed', windowsSdk),
          message: l10n.t('{0} uses WindowsTargetPlatformVersion {1}; installed Windows SDKs: {2} (MSB8036).', project.name, windowsSdk, environment.windowsSdks.join(', ') || l10n.t('none')),
          explanation: l10n.t('Install that Windows SDK, or use an installed version ("10.0" selects the latest installed Windows 10/11 SDK).'),
          project: project.path, projectName: project.name,
          fixes: latest ? [{ kind: 'property', project: project.path, name: 'WindowsTargetPlatformVersion', value: latest, previous: windowsSdk, label: l10n.t('Use Windows SDK {0}', latest) }] : [] });
      }
      // MFC and ATL are optional components of the build tools (MSB8041, or MSB8042 for the Spectre-mitigated libraries),
      // reported once the toolset itself is installed (MSB8020 stops the build first).
      const spectre = !['', 'false'].includes((properties.SpectreMitigation ?? '').trim().toLowerCase());
      const architecture = properties.PlatformShortName || properties.Platform || '?';
      for (const library of toolsetMissing ? [] : project.missingLibraries ?? []) {
        add({ severity: 'error', code: 'DLC0012', category: 'toolset', title: l10n.t('The {0} libraries of the C++ toolset are not installed', library),
          message: spectre
            ? l10n.t('{0} uses {1} with Spectre mitigation, but the Spectre-mitigated {1} libraries are not installed for the {2} toolset and {3} (MSB8042).', project.name, library, toolset || 'MSVC', architecture)
            : l10n.t('{0} uses {1}, but the {1} libraries are not installed for the {2} toolset and {3} (MSB8041).', project.name, library, toolset || 'MSVC', architecture),
          explanation: l10n.t('MFC and ATL are optional components of the C++ build tools. In the Visual Studio Installer, choose Modify > Individual components and select the "C++ {0}" component of the {1} build tools for each architecture you build ({2}), in its Spectre-mitigated version if the project enables Spectre mitigation.', library, toolset || 'MSVC', architecture),
          project: project.path, projectName: project.name });
      }
    }
    // Package and project compatibility errors recorded by NuGet restore.
    for (const message of project.restore) {
      if (!/^NU1(2\d\d|7\d\d)$/i.test(message.code ?? '')) continue;
      add({ severity: message.severity === 'error' ? 'error' : message.severity === 'warning' ? 'warning' : 'info', code: message.code!, category: 'package',
        title: l10n.t('{0}: package or project not compatible with {1}', project.name, project.frameworks.join(', ') || '?'), message: message.message,
        explanation: l10n.t('NuGet restore found a package or project reference without assets for the project\'s target framework. Use a package version that supports the framework, change the target framework, or remove the reference.'),
        project: project.path, projectName: project.name, file: message.file ?? project.path, line: message.line, column: message.column });
    }

    for (const reference of project.references) {
      const location = { file: reference.file ?? project.path, line: reference.line, column: reference.column };
      const target = byPath.get(reference.path.toLowerCase());
      const name = target?.name ?? path.basename(reference.path, path.extname(reference.path));
      if (!reference.exists) {
        add({ severity: 'error', code: 'DLC0009', category: 'missing', title: l10n.t('{0} references a missing project', project.name),
          message: l10n.t('The referenced project {0} does not exist.', reference.include),
          explanation: l10n.t('Fix the ProjectReference path or remove the reference.'), project: project.path, projectName: project.name, reference: reference.path, ...location });
        continue;
      }
      if (!target || !target.loaded || target.error) continue;
      const referenceOutput = (reference.metadata.ReferenceOutputAssembly ?? 'true').trim().toLowerCase() !== 'false';
      const consumer = project.kind === 'dotnet' || project.kind === 'cppcli';
      if (consumer && target.kind === 'native' && referenceOutput) {
        add({ severity: 'error', code: 'DLC0010', category: 'nonDotnet', title: l10n.t('{0} references the native C++ project {1}', project.name, name),
          message: l10n.t('A .NET project cannot reference the output of a native C++ project as an assembly.'),
          explanation: l10n.t('Keep the reference for the build order only (ReferenceOutputAssembly=false, SkipGetTargetFrameworkProperties=true) and load the native DLL with P/Invoke, or make the C++ project a C++/CLI project.'),
          project: project.path, projectName: project.name, reference: reference.path, ...location,
          fixes: [{ kind: 'referenceOutputAssembly', project: project.path, reference: reference.path, label: l10n.t('Reference for build order only') }] });
        continue;
      }
      if (!referenceOutput) continue;
      if ((consumer && target.kind === 'other') || (project.kind === 'native' && (target.kind === 'dotnet' || target.kind === 'cppcli')) || project.kind === 'other') {
        add({ severity: 'info', code: 'DLC0011', category: 'nonDotnet', title: l10n.t('{0} references the non-.NET project {1}', project.name, name),
          message: l10n.t('{0} ({1}) references {2} ({3}); only the build order is guaranteed.', project.name, project.kind, name, target.kind),
          explanation: l10n.t('References between different project systems are not resolved as assemblies. Set ReferenceOutputAssembly=false when the reference only orders the build.'),
          project: project.path, projectName: project.name, reference: reference.path, ...location });
        continue;
      }
      if (!consumer || !(target.kind === 'dotnet' || target.kind === 'cppcli')) continue;
      // Target framework compatibility (NU1201): no framework of the referenced project is compatible.
      const incompatible = reference.nearest.filter(n => n.nearest === null).map(n => n.framework);
      const skip = (reference.metadata.SkipGetTargetFrameworkProperties ?? '').toLowerCase() === 'true' || !!reference.metadata.SetTargetFramework;
      if (incompatible.length && !skip) {
        const fixes: Fix[] = [];
        if (target.sdkStyle && !outside.has(target.path.toLowerCase()))
          for (const framework of incompatible)
            fixes.push({ kind: 'addFramework', project: target.path, value: framework, label: l10n.t('Add {0} to {1}', framework, target.name) });
        const highest = [...target.frameworks].sort((a, b) => compareFrameworks(b, a))[0];
        if (project.sdkStyle && project.frameworks.length === 1 && highest && parseFramework(highest).identifier !== 'other')
          fixes.push({ kind: 'retarget', project: project.path, value: highest, label: l10n.t('Retarget {0} to {1}', project.name, highest) });
        add({ severity: 'error', code: 'NU1201', category: 'framework', title: l10n.t('{0} ({1}) is not compatible with {2} ({3})', name, target.frameworks.join(', '), project.name, incompatible.join(', ')),
          message: l10n.t('Project {0} targets {1}; it cannot be referenced by a project that targets {2}.', name, target.frameworks.join(', '), incompatible.join(', ')),
          explanation: l10n.t('A project can reference another project only when one of its target frameworks is compatible (same or older .NET version, or a .NET Standard it implements). Add a compatible target framework to the referenced library (multi-targeting) or retarget the referencing project.'),
          project: project.path, projectName: project.name, reference: reference.path, ...location, fixes });
        continue;
      }
      // Processor architecture (MSB3270): a 32-bit process cannot load a 64-bit library and conversely.
      const from = platformTarget(project.properties);
      const to = platformTarget(target.properties);
      if (to !== 'anycpu' && from !== to) {
        const severity: Severity = from === 'anycpu' ? 'warning' : 'error';
        const declared = (target.properties.PlatformTarget ?? '').trim();
        const architecture = declared && !/^any\s*cpu$/i.test(declared) ? declared : to;
        const fixes: Fix[] = [];
        if (!outside.has(target.path.toLowerCase()) && declared && architecture === declared)
          fixes.push({ kind: 'property', project: target.path, name: 'PlatformTarget', value: 'AnyCPU', previous: declared, label: l10n.t('Build {0} as AnyCPU', name) });
        if (from !== 'anycpu' || (project.properties.OutputType ?? '').toLowerCase() !== 'library')
          fixes.push({ kind: 'property', project: project.path, name: 'PlatformTarget', value: architecture, previous: project.properties.PlatformTarget || undefined,
            label: l10n.t('Build {0} as {1}', project.name, architecture) });
        add({ severity, code: 'MSB3270', category: 'platform', title: l10n.t('Processor architecture mismatch: {0} ({1}) references {2} ({3})', project.name, from === 'anycpu' ? 'AnyCPU' : from, name, to),
          message: severity === 'error'
            ? l10n.t('{0} runs as {1} and cannot load {2}, built for {3} (BadImageFormatException at run time).', project.name, from, name, to)
            : l10n.t('{0} is AnyCPU but references {1}, built for {2}: it fails when the process runs with another architecture.', project.name, name, to),
          explanation: l10n.t('Every assembly loaded in a process must match its architecture or be AnyCPU. Build libraries as AnyCPU, or give the referencing project the same PlatformTarget.'),
          project: project.path, projectName: project.name, reference: reference.path, ...location, fixes });
      }
    }
  }
  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return findings.sort((a, b) => order[a.severity] - order[b.severity] || a.projectName.localeCompare(b.projectName) || a.title.localeCompare(b.title));
}

/** Orders short framework names of the same family by version (net48 < net8.0 < net10.0). */
export function compareFrameworks(a: string, b: string): number {
  const x = parseFramework(a);
  const y = parseFramework(b);
  const rank = { '.NETStandard': 0, '.NETFramework': 1, '.NETCoreApp': 2, other: -1 };
  if (x.identifier !== y.identifier) return rank[x.identifier] - rank[y.identifier];
  for (let i = 0; i < Math.max(x.version.length, y.version.length); i++) {
    const order = (x.version[i] ?? 0) - (y.version[i] ?? 0);
    if (order) return order;
  }
  return 0;
}

// ===== Build with Binary Log =====

const stamp = (date: Date) => {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
};

/**
 * Binary log of "Build with Binary Log": obj/<Project>-<timestamp>.binlog for a project, .vs/<Solution>/BinLogs/
 * <Solution>-<timestamp>.binlog for a solution (next to Visual Studio's own solution state).
 */
export function binaryLogPath(file: string, kind: 'project' | 'solution', date = new Date()): string {
  const name = path.basename(file, path.extname(file));
  return kind === 'project'
    ? path.join(path.dirname(file), 'obj', `${name}-${stamp(date)}.binlog`)
    : path.join(path.dirname(file), '.vs', name, 'BinLogs', `${name}-${stamp(date)}.binlog`);
}
