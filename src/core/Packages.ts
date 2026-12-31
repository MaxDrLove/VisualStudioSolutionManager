import * as fs from 'node:fs';
import * as path from 'node:path';
import { check } from './Cli';
import { l10n } from './l10n';

export interface PackageResult {
  id: string;
  version: string;
  description?: string;
  downloads?: number;
  source: string;
}

interface SearchOutput {
  problems?: { text?: string }[];
  searchResult: { sourceName: string; packages: { id: string; latestVersion?: string; version?: string; description?: string; totalDownloads?: number }[] }[];
}

// Searches every configured NuGet source; --verbosity detailed adds descriptions and download counts.
export async function searchPackages(term: string, cwd: string, prerelease = false): Promise<PackageResult[]> {
  const args = ['package', 'search', term, '--format', 'json', '--take', '30', '--verbosity', 'detailed'];
  if (prerelease) args.push('--prerelease');
  const output: SearchOutput = JSON.parse(await check('dotnet', args, cwd, 120000));
  const results = new Map<string, PackageResult>();
  const remote = (source: SearchOutput['searchResult'][number]) => source.packages?.some(p => p.totalDownloads !== undefined) ? 1 : 0;
  for (const source of [...output.searchResult ?? []].sort((a, b) => remote(b) - remote(a)))
    for (const entry of source.packages ?? []) {
      const key = entry.id.toLowerCase();
      const version = entry.latestVersion ?? entry.version ?? '';
      const known = results.get(key);
      if (!known) {
        results.set(key, { id: entry.id, version, description: entry.description, downloads: entry.totalDownloads, source: source.sourceName });
        continue;
      }
      // Sources answer in any order: keep the newest version and the largest download count.
      if (compareVersions(version, known.version) > 0) Object.assign(known, { version, source: source.sourceName });
      known.description ||= entry.description;
      if (entry.totalDownloads !== undefined) known.downloads = Math.max(known.downloads ?? 0, entry.totalDownloads);
    }
  return Array.from(results.values());
}

// All versions of a package across sources, newest first.
export async function packageVersions(id: string, cwd: string, prerelease = false): Promise<string[]> {
  const args = ['package', 'search', id, '--exact-match', '--format', 'json'];
  if (prerelease) args.push('--prerelease');
  const output: SearchOutput = JSON.parse(await check('dotnet', args, cwd, 120000));
  const versions = new Set<string>();
  for (const source of output.searchResult ?? [])
    for (const entry of source.packages ?? []) {
      const version = entry.version ?? entry.latestVersion;
      if (version && entry.id.toLowerCase() === id.toLowerCase()) versions.add(version);
    }
  return Array.from(versions).sort(compareVersions).reverse();
}

// Simplified SemVer ordering: numeric parts first, then a release sorts after any of its prereleases.
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const [core, pre] = value.split('-', 2);
    return { parts: core.split('.').map(n => Number(n) || 0), pre };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.parts.length, right.parts.length); i++) {
    const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
    if (diff) return diff;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre.localeCompare(right.pre, 'en', { numeric: true });
}

export function addPackage(project: string, id: string, version?: string, source?: string, prerelease = false): Promise<string> {
  const args = ['add', project, 'package', id];
  if (version) args.push('--version', version);
  else if (prerelease) args.push('--prerelease');
  if (source) args.push('--source', source);
  return check('dotnet', args, path.dirname(project), 600000);
}

export function removePackage(project: string, id: string): Promise<string> {
  return check('dotnet', ['remove', project, 'package', id], path.dirname(project), 300000);
}

export interface ListedPackage {
  project: string;
  framework: string;
  id: string;
  requested?: string;
  resolved?: string;
  latest?: string;
  transitive: boolean;
  vulnerable: boolean;
}

interface ListOutput {
  projects?: {
    path: string;
    frameworks?: {
      framework: string;
      topLevelPackages?: { id: string; requestedVersion?: string; resolvedVersion?: string; latestVersion?: string; vulnerabilities?: unknown[] }[];
      transitivePackages?: { id: string; resolvedVersion?: string; latestVersion?: string; vulnerabilities?: unknown[] }[];
    }[];
  }[];
}

export async function listPackages(target: string, options: { outdated?: boolean; transitive?: boolean; vulnerable?: boolean } = {}): Promise<ListedPackage[]> {
  const args = ['list', target, 'package', '--format', 'json'];
  if (options.outdated) args.push('--outdated');
  if (options.transitive) args.push('--include-transitive');
  if (options.vulnerable) args.push('--vulnerable');
  const output: ListOutput = JSON.parse(await check('dotnet', args, path.dirname(target), 600000));
  const result: ListedPackage[] = [];
  for (const project of output.projects ?? [])
    for (const framework of project.frameworks ?? []) {
      for (const entry of framework.topLevelPackages ?? [])
        result.push({
          project: path.normalize(project.path), framework: framework.framework, id: entry.id, requested: entry.requestedVersion,
          resolved: entry.resolvedVersion, latest: entry.latestVersion, transitive: false, vulnerable: !!entry.vulnerabilities?.length
        });
      for (const entry of framework.transitivePackages ?? [])
        result.push({
          project: path.normalize(project.path), framework: framework.framework, id: entry.id, resolved: entry.resolvedVersion,
          latest: entry.latestVersion, transitive: true, vulnerable: !!entry.vulnerabilities?.length
        });
    }
  return result;
}

// vcpkg manifest mode: vcpkg.json next to the project or solution.
export interface Manifest {
  name?: string;
  dependencies?: (string | { name: string; [key: string]: unknown })[];
  [key: string]: unknown;
}

export function portName(entry: string | { name: string }): string {
  return typeof entry === 'string' ? entry : entry.name;
}

export function manifestName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-') || 'app';
}

function writeManifest(file: string, manifest: Manifest): void {
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}

export function readManifest(file: string): Manifest {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

// Like Visual Studio: "vcpkg new --application" also writes vcpkg-configuration.json with the registry baseline
// that the vcpkg bundled with Visual Studio requires. Without vcpkg, a minimal manifest is written instead.
export async function createManifest(vcpkg: string | undefined, directory: string, projectName: string): Promise<string> {
  const file = path.join(directory, 'vcpkg.json');
  if (fs.existsSync(file)) return file;
  if (vcpkg) await check(vcpkg, ['new', '--application'], directory, 300000);
  else writeManifest(file, { name: manifestName(projectName), 'version-string': '0.1.0', dependencies: [] });
  return file;
}

// Adds a port ("name" or "name[feature1,feature2]") to the manifest's dependencies.
export function addPort(file: string, port: string, projectName: string): void {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*(\[[a-z0-9,-]+\])?$/.test(port)) throw new Error(l10n.t('Invalid vcpkg port name: {0}', port));
  const [name, features] = port.replace(']', '').split('[');
  const manifest: Manifest = fs.existsSync(file) ? readManifest(file) : { name: manifestName(projectName), 'version-string': '0.1.0', dependencies: [] };
  manifest.dependencies ??= [];
  if (manifest.dependencies.some(entry => portName(entry) === name)) throw new Error(l10n.t('Port {0} is already in the manifest.', name));
  manifest.dependencies.push(features ? { name, features: features.split(',') } : name);
  writeManifest(file, manifest);
}

export function removePort(file: string, port: string): void {
  const manifest = readManifest(file);
  const before = manifest.dependencies?.length ?? 0;
  manifest.dependencies = (manifest.dependencies ?? []).filter(entry => portName(entry) !== port);
  if (manifest.dependencies.length === before) throw new Error(l10n.t('Port not found in the manifest: {0}', port));
  writeManifest(file, manifest);
}

export interface Port { name: string; version: string; description: string }

// VCPKG_ROOT, then PATH, then the copy bundled with Visual Studio 2022 and 2026.
export function findVcpkg(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | undefined {
  const exe = platform === 'win32' ? 'vcpkg.exe' : 'vcpkg';
  const candidates: string[] = [];
  if (env.VCPKG_ROOT) candidates.push(path.join(env.VCPKG_ROOT, exe));
  for (const directory of (env.PATH ?? env.Path ?? '').split(path.delimiter))
    if (directory) candidates.push(path.join(directory, exe));
  if (platform === 'win32')
    for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']])
      for (const version of ['18', '2022'])
        for (const edition of ['Enterprise', 'Professional', 'Community', 'BuildTools', 'Preview', 'Insiders'])
          if (root) candidates.push(path.join(root, 'Microsoft Visual Studio', version, edition, 'VC', 'vcpkg', exe));
  return candidates.find(file => fs.existsSync(file));
}

// Recent vcpkg releases ignore --x-json for search: fall back to the aligned text table ("port[feature]" rows have no version).
// Only the column layout is used, so the parser does not depend on vcpkg's output language.
export function parsePortSearch(text: string): Port[] {
  const ports: Port[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-z0-9]+(?:-[a-z0-9]+)*(?:\[[a-z0-9-]+\])?)\s{2,}(.*)$/.exec(line.trimEnd());
    if (!match) continue;
    const [, name, rest] = match;
    if (name.includes('[')) ports.push({ name, version: '', description: rest.trim() });
    else {
      const columns = /^(\S+)(?:\s{2,}(.*))?$/.exec(rest)!;
      ports.push({ name, version: columns[1], description: columns[2]?.trim() ?? '' });
    }
  }
  return ports;
}

// In a manifest, the first search downloads the vcpkg registry at its baseline: about 5 minutes on a new machine.
export async function searchPorts(vcpkg: string, term: string, cwd: string, signal?: AbortSignal): Promise<Port[]> {
  const text = await check(vcpkg, ['search', term, '--x-full-desc', '--x-json'], cwd, 1800000, undefined, signal);
  let output: Record<string, { version?: string; description?: string | string[] }>;
  try { output = JSON.parse(text); } catch { return parsePortSearch(text); }
  return Object.entries(output).map(([name, value]) => ({
    name, version: value.version ?? '', description: Array.isArray(value.description) ? value.description.join(' ') : value.description ?? ''
  }));
}
