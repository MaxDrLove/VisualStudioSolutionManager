// NuGet configuration, like Visual Studio's Options > NuGet Package Manager (Package Sources, Package Source Mapping)
// and NuGet Audit: the configuration files that apply to a folder (closest first, as `dotnet nuget config paths` lists
// them), the effective package and audit sources (<clear /> and redefinitions follow NuGet's priority rules), and
// minimal text edits of nuget.config and Directory.Build.props (XmlEdit.ts) that keep comments and formatting.
// No vscode import: unit tested.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { check } from './Cli';
import { encodeAttribute, encodeText, XmlDocument, XmlElement } from './XmlEdit';

export type ConfigLevel = 'folder' | 'user' | 'machine';

export interface ConfigFile {
  path: string;
  level: ConfigLevel;
  /** Machine-wide files (Program Files, /etc/opt) are not edited: they need administrator rights. */
  readOnly: boolean;
}

export interface SourceEntry {
  name: string;
  value: string;
  protocolVersion?: string;
  allowInsecureConnections?: boolean;
}

export interface ConfigContent {
  sources: SourceEntry[];
  /** <clear /> in the section: the entries of lower-priority files are ignored. */
  clearSources: boolean;
  disabled: { name: string; disabled: boolean }[];
  clearDisabled: boolean;
  auditSources: SourceEntry[];
  clearAudit: boolean;
  /** Sources with a <packageSourceCredentials> entry. */
  credentials: string[];
  mappings: { source: string; patterns: string[] }[];
}

export interface PackageSource extends SourceEntry {
  /** Configuration file that defines the source (the closest one when several do). */
  file: string;
  level: ConfigLevel;
  enabled: boolean;
  credentials: boolean;
}

export interface AuditSettings {
  NuGetAudit?: string;
  NuGetAuditMode?: string;
  NuGetAuditLevel?: string;
  suppressions: string[];
}

export const configNames = ['nuget.config', 'NuGet.config', 'NuGet.Config'];
export const auditValues: Record<string, string[]> = {
  NuGetAudit: ['true', 'false'], NuGetAuditMode: ['direct', 'all'], NuGetAuditLevel: ['low', 'moderate', 'high', 'critical']
};

const lower = (value: string) => value.toLowerCase();
const attr = (element: XmlElement | undefined, name: string) => XmlDocument.attribute(element, name);
const elements = (parent: XmlElement | undefined, name?: string) => parent ? XmlDocument.elements(parent, name) : [];

/** Element names of <packageSourceCredentials>: XmlConvert.EncodeLocalName ("My Feed" is "My_x0020_Feed"). */
export function encodeName(name: string): string {
  let result = '';
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    const valid = i === 0 ? /[\p{L}_]/u.test(c) : /[\p{L}\p{N}._-]/u.test(c);
    const escaped = c === '_' && /^_x[0-9a-f]{4}_/i.test(name.slice(i));
    result += valid && !escaped ? c : `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`;
  }
  return result;
}

export const decodeName = (name: string) => name.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** Package ID pattern of Package Source Mapping: an exact ID, a prefix ending with "*", or "*". */
export const validPattern = (pattern: string) => /^(\*|[A-Za-z0-9_.-]+\*?)$/.test(pattern);

function load(text: string): XmlDocument {
  const document = new XmlDocument(text);
  if (document.root.name !== 'configuration') throw new Error('The root element of a NuGet configuration file must be <configuration>.');
  return document;
}

// Entries of a section after its last <clear />.
function section(document: XmlDocument, name: string): { entries: XmlElement[]; clear: boolean } {
  const children = elements(XmlDocument.element(document.root, name));
  const last = children.map(c => c.name).lastIndexOf('clear');
  return { entries: children.slice(last + 1).filter(c => c.name === 'add'), clear: last >= 0 };
}

const entryOf = (element: XmlElement): SourceEntry => ({
  name: attr(element, 'key') ?? '', value: attr(element, 'value') ?? '',
  ...attr(element, 'protocolVersion') ? { protocolVersion: attr(element, 'protocolVersion') } : {},
  ...attr(element, 'allowInsecureConnections') ? { allowInsecureConnections: lower(attr(element, 'allowInsecureConnections')!) === 'true' } : {}
});

export function readConfig(text: string): ConfigContent {
  const document = load(text);
  const sources = section(document, 'packageSources');
  const disabled = section(document, 'disabledPackageSources');
  const audit = section(document, 'auditSources');
  return {
    sources: sources.entries.map(entryOf), clearSources: sources.clear,
    disabled: disabled.entries.map(e => ({ name: attr(e, 'key') ?? '', disabled: lower(attr(e, 'value') ?? '') === 'true' })), clearDisabled: disabled.clear,
    auditSources: audit.entries.map(entryOf), clearAudit: audit.clear,
    credentials: elements(XmlDocument.element(document.root, 'packageSourceCredentials')).map(e => decodeName(e.name)),
    mappings: elements(XmlDocument.element(document.root, 'packageSourceMapping'), 'packageSource').map(e => ({
      source: attr(e, 'key') ?? '', patterns: elements(e, 'package').map(p => attr(p, 'pattern') ?? '').filter(Boolean)
    }))
  };
}

/**
 * Effective sources of configuration files listed closest first: a closer file's definition of a name wins, and a
 * <clear /> stops at its file. Audit sources follow the same rules. A source is disabled when any of the files
 * disables it (a closer value="false" does not enable it again: only removing the entry or a <clear /> does).
 */
export function effectiveSources(files: (ConfigFile & { content: ConfigContent })[]): { sources: PackageSource[]; auditSources: (SourceEntry & { file: string })[] } {
  const disabled = new Set<string>();
  for (const file of files) {
    for (const entry of file.content.disabled) if (entry.disabled) disabled.add(lower(entry.name));
    if (file.content.clearDisabled) break;
  }
  const credentials = new Set(files.flatMap(f => f.content.credentials.map(lower)));
  const sources: PackageSource[] = [];
  for (const file of files) {
    for (const entry of file.content.sources) {
      if (sources.some(s => lower(s.name) === lower(entry.name))) continue;
      sources.push({ ...entry, file: file.path, level: file.level, enabled: !disabled.has(lower(entry.name)), credentials: credentials.has(lower(entry.name)) });
    }
    if (file.content.clearSources) break;
  }
  const auditSources: (SourceEntry & { file: string })[] = [];
  for (const file of files) {
    for (const entry of file.content.auditSources) if (!auditSources.some(s => lower(s.name) === lower(entry.name))) auditSources.push({ ...entry, file: file.path });
    if (file.content.clearAudit) break;
  }
  return { sources, auditSources };
}

/** User-level NuGet folder: %APPDATA%\NuGet on Windows, ~/.nuget/NuGet elsewhere. */
export function userConfigFolder(): string {
  return process.platform === 'win32' ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'NuGet')
    : path.join(os.homedir(), '.nuget', 'NuGet');
}

/** The real on-disk name of a file whose name differs only by case (NuGet reports "NuGet.Config" for "nuget.config"). */
function actualPath(file: string): string {
  try {
    const name = fs.readdirSync(path.dirname(file)).find(n => lower(n) === lower(path.basename(file)));
    return name ? path.join(path.dirname(file), name) : file;
  } catch {
    return file;
  }
}

function levelOf(file: string, directory: string): ConfigLevel {
  const folder = lower(path.resolve(path.dirname(file))) + path.sep;
  if ((lower(path.resolve(directory)) + path.sep).startsWith(folder)) return 'folder';
  return folder.startsWith(lower(userConfigFolder()) + path.sep) ? 'user' : 'machine';
}

/** Configuration files in the folder and its parents, closest first (used when the dotnet CLI cannot list them). */
export function folderConfigFiles(directory: string): string[] {
  const result: string[] = [];
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    let names: string[] = [];
    try { names = fs.readdirSync(current); } catch { /* unreadable folder */ }
    const name = names.find(n => configNames.some(c => c === n || process.platform === 'win32' && lower(c) === lower(n)));
    if (name) result.push(path.join(current, name));
    if (path.dirname(current) === current) return result;
  }
}

/** Configuration files that apply to a folder, closest first: `dotnet nuget config paths`, else the folder walk and the user file. */
export async function configFiles(directory: string): Promise<ConfigFile[]> {
  let paths: string[];
  try {
    paths = (await check('dotnet', ['nuget', 'config', 'paths', '--working-directory', directory], directory, 60000))
      .split(/\r?\n/).map(l => l.trim()).filter(l => path.isAbsolute(l) && fs.existsSync(l)).map(actualPath);
  } catch {
    const user = path.join(userConfigFolder(), 'NuGet.Config');
    paths = [...folderConfigFiles(directory), ...fs.existsSync(user) ? [user] : []];
  }
  return paths.map(file => {
    const level = levelOf(file, directory);
    return { path: file, level, readOnly: level === 'machine' };
  });
}

// ---- nuget.config edits (text in, text out) ----

/** Text of a new nuget.config (no sources: the user and machine sources still apply). */
export const newConfig = (eol = '\r\n') => ['<?xml version="1.0" encoding="utf-8"?>', '<configuration>', '  <packageSources>', '  </packageSources>', '</configuration>', ''].join(eol);

/** Returns the section element, created when missing (packageSources first, the others at the end). */
function ensure(document: XmlDocument, name: string): XmlElement {
  const existing = XmlDocument.element(document.root, name);
  if (existing) return existing;
  const first = elements(document.root)[0];
  document.insert(document.root, () => `<${name}></${name}>`, name === 'packageSources' && first ? { before: first } : {});
  return XmlDocument.element(document.root, name)!;
}

const findAdd = (document: XmlDocument, sectionName: string, key: string) =>
  elements(XmlDocument.element(document.root, sectionName), 'add').find(e => lower(attr(e, 'key') ?? '') === lower(key));

/** Removes sections left without entries by an edit (a section with a comment is kept). */
function prune(document: XmlDocument, ...names: string[]): void {
  for (const name of names) {
    const element = XmlDocument.element(document.root, name);
    if (element && !element.children.some(c => c.kind === 'element' || c.kind === 'comment')) document.remove(element);
  }
}

function addEntry(document: XmlDocument, sectionName: string, entry: SourceEntry): void {
  if (findAdd(document, sectionName, entry.name)) throw new Error(`A source named "${entry.name}" already exists in this file.`);
  const parent = ensure(document, sectionName);
  const extra = (entry.protocolVersion ? ` protocolVersion="${encodeAttribute(entry.protocolVersion)}"` : '') +
    (entry.allowInsecureConnections ? ' allowInsecureConnections="true"' : '');
  document.insert(parent, () => `<add key="${encodeAttribute(entry.name)}" value="${encodeAttribute(entry.value)}"${extra} />`);
}

/** Validates a source name and location (URL or folder), as Visual Studio does before adding or updating a source. */
export function checkSource(name: string, value: string): void {
  if (!name.trim()) throw new Error('The package source name cannot be empty.');
  if (!value.trim()) throw new Error('The package source location cannot be empty.');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !/^https?:\/\//i.test(value)) throw new Error('The package source must be an http(s) URL or a folder.');
}

export function addSource(text: string, entry: SourceEntry): string {
  checkSource(entry.name, entry.value);
  const document = load(text);
  addEntry(document, 'packageSources', { ...entry, name: entry.name.trim(), value: entry.value.trim() });
  return document.text;
}

/** Renames a source and/or changes its location; a rename also renames its disabled, credentials and mapping entries in the file. */
export function updateSource(text: string, name: string, changes: { name?: string; value?: string }): string {
  const document = load(text);
  const element = findAdd(document, 'packageSources', name);
  if (!element) throw new Error(`The package source "${name}" is not defined in this file.`);
  const newName = changes.name?.trim() ?? name;
  checkSource(newName, changes.value ?? attr(element, 'value') ?? '');
  if (changes.value !== undefined) document.setAttribute(element, 'value', changes.value.trim());
  if (newName === name) return document.text;
  if (lower(newName) !== lower(name) && findAdd(document, 'packageSources', newName)) throw new Error(`A source named "${newName}" already exists in this file.`);
  document.setAttribute(findAdd(document, 'packageSources', name)!, 'key', newName);
  const disabled = findAdd(document, 'disabledPackageSources', name);
  if (disabled) document.setAttribute(disabled, 'key', newName);
  const mapping = elements(XmlDocument.element(document.root, 'packageSourceMapping'), 'packageSource').find(e => lower(attr(e, 'key') ?? '') === lower(name));
  if (mapping) document.setAttribute(mapping, 'key', newName);
  const credentials = elements(XmlDocument.element(document.root, 'packageSourceCredentials')).find(e => lower(decodeName(e.name)) === lower(name));
  if (credentials) {
    const source = document.source(credentials);
    const encoded = encodeName(newName);
    const renamed = credentials.selfClosing ? source.replace(/^<[^\s/>]+/, `<${encoded}`)
      : source.replace(/^<[^\s/>]+/, `<${encoded}`).replace(/<\/[^\s>]+\s*>$/, `</${encoded}>`);
    document.replaceNode(credentials, renamed);
  }
  return document.text;
}

/** Removes a source with its disabled, credentials and Package Source Mapping entries of the same file. */
export function removeSource(text: string, name: string): string {
  const document = load(text);
  const element = findAdd(document, 'packageSources', name);
  if (!element) throw new Error(`The package source "${name}" is not defined in this file.`);
  document.remove(element);
  const disabled = findAdd(document, 'disabledPackageSources', name);
  if (disabled) document.remove(disabled);
  const credentials = elements(XmlDocument.element(document.root, 'packageSourceCredentials')).find(e => lower(decodeName(e.name)) === lower(name));
  if (credentials) document.remove(credentials);
  const mapping = elements(XmlDocument.element(document.root, 'packageSourceMapping'), 'packageSource').find(e => lower(attr(e, 'key') ?? '') === lower(name));
  if (mapping) document.remove(mapping);
  prune(document, 'disabledPackageSources', 'packageSourceCredentials', 'packageSourceMapping');
  return document.text;
}

/** Moves a source one place up (-1) or down (+1) among the sources of the file. */
export function moveSource(text: string, name: string, offset: number): string {
  const document = load(text);
  const adds = elements(XmlDocument.element(document.root, 'packageSources'), 'add');
  const index = adds.findIndex(e => lower(attr(e, 'key') ?? '') === lower(name));
  const other = index + Math.sign(offset);
  if (index < 0 || other < 0 || other >= adds.length) return text;
  const [first, second] = index < other ? [adds[index], adds[other]] : [adds[other], adds[index]];
  const t = document.text;
  return t.slice(0, first.start) + t.slice(second.start, second.end) + t.slice(first.end, second.start) + t.slice(first.start, first.end) + t.slice(second.end);
}

/** Disables a source in this file (<add key value="true" />), or removes the file's entries that disable it. */
export function setSourceDisabled(text: string, name: string, disabled: boolean): string {
  const document = load(text);
  if (!disabled) {
    for (let e = findAdd(document, 'disabledPackageSources', name); e; e = findAdd(document, 'disabledPackageSources', name)) document.remove(e);
    prune(document, 'disabledPackageSources');
    return document.text;
  }
  const existing = findAdd(document, 'disabledPackageSources', name);
  if (existing) document.setAttribute(existing, 'value', 'true');
  else document.insert(ensure(document, 'disabledPackageSources'), () => `<add key="${encodeAttribute(name)}" value="true" />`);
  return document.text;
}

/** Adds or removes the <clear /> that makes a section ignore the configuration files of lower priority. */
export function setClear(text: string, sectionName: 'packageSources' | 'auditSources', clear: boolean): string {
  const document = load(text);
  const existing = elements(XmlDocument.element(document.root, sectionName), 'clear');
  if (!clear) {
    for (let e = existing[0]; e; e = elements(XmlDocument.element(document.root, sectionName), 'clear')[0]) document.remove(e);
    return document.text;
  }
  if (existing.length) return text;
  const parent = ensure(document, sectionName);
  const first = elements(parent)[0];
  document.insert(parent, () => '<clear />', first ? { before: first } : {});
  return document.text;
}

/** Package Source Mapping of the file: the sources each pattern maps to, in file order. */
export function patternSources(content: ConfigContent): { pattern: string; sources: string[] }[] {
  const result: { pattern: string; sources: string[] }[] = [];
  for (const mapping of content.mappings) {
    for (const pattern of mapping.patterns) {
      const known = result.find(r => lower(r.pattern) === lower(pattern));
      if (known) known.sources.push(mapping.source);
      else result.push({ pattern, sources: [mapping.source] });
    }
  }
  return result;
}

/** Maps a package ID pattern to exactly these sources (none removes the pattern); empty sections are removed. */
export function setPatternSources(text: string, pattern: string, sources: string[]): string {
  if (!validPattern(pattern)) throw new Error(`Invalid package pattern: "${pattern}". Use a package ID, a prefix ending with "*" or "*".`);
  const document = load(text);
  const wanted = new Set(sources.map(lower));
  const mappingSources = () => elements(XmlDocument.element(document.root, 'packageSourceMapping'), 'packageSource');
  const matches = (p: XmlElement) => lower(attr(p, 'pattern') ?? '') === lower(pattern);
  for (;;) {
    const stale = mappingSources().find(e => !wanted.has(lower(attr(e, 'key') ?? '')) && elements(e, 'package').some(matches));
    if (!stale) break;
    const packages = elements(stale, 'package');
    document.remove(packages.length === 1 ? stale : packages.find(matches)!);
  }
  for (const source of sources) {
    const existing = mappingSources().find(e => lower(attr(e, 'key') ?? '') === lower(source));
    if (existing) {
      if (!elements(existing, 'package').some(matches)) document.insert(existing, () => `<package pattern="${encodeAttribute(pattern)}" />`);
    } else {
      document.insert(ensure(document, 'packageSourceMapping'), (indent, unit, eol) =>
        `<packageSource key="${encodeAttribute(source)}">${eol}${indent}${unit}<package pattern="${encodeAttribute(pattern)}" />${eol}${indent}</packageSource>`);
    }
  }
  prune(document, 'packageSourceMapping');
  return document.text;
}

export function addAuditSource(text: string, entry: SourceEntry): string {
  checkSource(entry.name, entry.value);
  if (!/^https?:\/\//i.test(entry.value.trim())) throw new Error('An audit source must be an http(s) URL.');
  const document = load(text);
  addEntry(document, 'auditSources', { name: entry.name.trim(), value: entry.value.trim() });
  return document.text;
}

export function removeAuditSource(text: string, name: string): string {
  const document = load(text);
  const element = findAdd(document, 'auditSources', name);
  if (!element) throw new Error(`The audit source "${name}" is not defined in this file.`);
  document.remove(element);
  prune(document, 'auditSources');
  return document.text;
}

/** Replaces the credentials of a source (`entries` from `credentialEntries`), or removes them (undefined). */
export function setCredentials(text: string, name: string, entries: { key: string; value: string }[] | undefined): string {
  const document = load(text);
  const existing = elements(XmlDocument.element(document.root, 'packageSourceCredentials')).find(e => lower(decodeName(e.name)) === lower(name));
  if (existing) document.remove(existing);
  if (entries?.length) {
    const encoded = encodeName(name);
    document.insert(ensure(document, 'packageSourceCredentials'), (indent, unit, eol) => [`<${encoded}>`,
      ...entries.map(e => `${indent}${unit}<add key="${encodeAttribute(e.key)}" value="${encodeAttribute(e.value)}" />`), `${indent}</${encoded}>`].join(eol));
  }
  prune(document, 'packageSourceCredentials');
  return document.text;
}

/**
 * Credential entries of a source as NuGet writes them: `dotnet nuget update source` runs on a temporary copy (the
 * password is encrypted for the current user on Windows unless `clearText`), so the real file keeps its formatting.
 */
export async function credentialEntries(name: string, value: string, username: string, password: string, clearText: boolean): Promise<{ key: string; value: string }[]> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-nuget-'));
  const file = path.join(folder, 'nuget.config');
  try {
    fs.writeFileSync(file, ['<?xml version="1.0" encoding="utf-8"?>', '<configuration>', '  <packageSources>',
      `    <add key="${encodeAttribute(name)}" value="${encodeAttribute(value)}" />`, '  </packageSources>', '</configuration>', ''].join('\n'));
    await check('dotnet', ['nuget', 'update', 'source', name, '--username', username, '--password', password,
      ...clearText ? ['--store-password-in-clear-text'] : [], '--configfile', file], folder, 60000);
    const document = load(fs.readFileSync(file, 'utf8'));
    const element = elements(XmlDocument.element(document.root, 'packageSourceCredentials'))[0];
    return elements(element, 'add').map(e => ({ key: attr(e, 'key') ?? '', value: attr(e, 'value') ?? '' }));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** Azure Artifacts Credential Provider (NuGet plugin) used for Azure DevOps feeds, when installed. */
export function credentialProvider(): string | undefined {
  const candidates = [
    ...(process.env.NUGET_PLUGIN_PATHS ?? '').split(path.delimiter).filter(Boolean),
    path.join(os.homedir(), '.nuget', 'plugins', 'netcore', 'CredentialProvider.Microsoft', 'CredentialProvider.Microsoft.dll'),
    path.join(os.homedir(), '.nuget', 'plugins', 'netfx', 'CredentialProvider.Microsoft', 'CredentialProvider.Microsoft.exe')
  ];
  return candidates.find(c => /credentialprovider/i.test(c) && fs.existsSync(c));
}

export const isAzureArtifacts = (url: string) => /^https:\/\/([^/]+\.)?(pkgs\.dev\.azure\.com|pkgs\.visualstudio\.com)\//i.test(url);

// ---- NuGet Audit properties in an MSBuild file (Directory.Build.props) ----

/** Text of a new Directory.Build.props; `importAbove` keeps importing the Directory.Build.props of a parent folder. */
export function newBuildProps(importAbove: boolean, eol = '\r\n'): string {
  return ['<Project>',
    ...importAbove ? [`  <Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />`] : [],
    '</Project>', ''].join(eol);
}

const unconditioned = (element: XmlElement) => attr(element, 'Condition') === undefined;

function project(text: string): XmlDocument {
  const document = new XmlDocument(text);
  if (document.root.name !== 'Project') throw new Error('The root element of an MSBuild file must be <Project>.');
  return document;
}

/** Audit settings set without conditions in the file (the last definition wins, as in MSBuild). */
export function readAudit(text: string): AuditSettings {
  const document = project(text);
  const settings: AuditSettings = { suppressions: [] };
  for (const group of elements(document.root, 'PropertyGroup').filter(unconditioned)) {
    for (const property of elements(group).filter(unconditioned)) {
      if (property.name in auditValues) settings[property.name as 'NuGetAudit'] = XmlDocument.textOf(property).trim();
    }
  }
  for (const group of elements(document.root, 'ItemGroup').filter(unconditioned)) {
    for (const item of elements(group, 'NuGetAuditSuppress').filter(unconditioned)) {
      for (const url of (attr(item, 'Include') ?? '').split(';').map(u => u.trim()).filter(Boolean))
        if (!settings.suppressions.some(s => lower(s) === lower(url))) settings.suppressions.push(url);
    }
  }
  return settings;
}

/** Sets an audit property (NuGetAudit, NuGetAuditMode, NuGetAuditLevel) or removes it (null) in the unconditioned groups. */
export function setAuditProperty(text: string, name: string, value: string | null): string {
  const allowed = auditValues[name];
  if (!allowed) throw new Error(`Unknown audit property: ${name}.`);
  if (value !== null && !allowed.includes(value)) throw new Error(`Invalid value for ${name}: ${value}.`);
  const document = project(text);
  const groups = () => elements(document.root, 'PropertyGroup').filter(unconditioned);
  const definitions = () => groups().flatMap(g => elements(g, name).filter(unconditioned));
  if (value === null) {
    for (let e = definitions()[0]; e; e = definitions()[0]) document.remove(elements(e.parent!).length === 1 ? e.parent! : e);
    return document.text;
  }
  const existing = definitions();
  if (existing.length) {
    document.setText(existing[existing.length - 1], value);
    return document.text;
  }
  if (!groups().length) document.insert(document.root, (indent, unit, eol) => `<PropertyGroup>${eol}${indent}</PropertyGroup>`);
  document.insert(groups()[0], () => `<${name}>${encodeText(value)}</${name}>`);
  return document.text;
}

/** Adds (present) or removes an advisory URL of <NuGetAuditSuppress> (a suppressed vulnerability). */
export function setAuditSuppression(text: string, url: string, present: boolean): string {
  const value = url.trim();
  if (!/^https?:\/\/\S+$/i.test(value)) throw new Error('The advisory must be a URL, such as https://github.com/advisories/GHSA-xxxx-xxxx-xxxx.');
  const document = project(text);
  const items = () => elements(document.root, 'ItemGroup').filter(unconditioned).flatMap(g => elements(g, 'NuGetAuditSuppress'))
    .filter(e => lower(attr(e, 'Include') ?? '') === lower(value));
  if (!present) {
    for (let e = items()[0]; e; e = items()[0]) {
      const group = e.parent!;
      if (elements(group).length === 1) document.remove(group);
      else document.remove(e);
    }
    return document.text;
  }
  if (items().length) return text;
  const group = elements(document.root, 'ItemGroup').filter(unconditioned).find(g => elements(g, 'NuGetAuditSuppress').length);
  if (group) document.insert(group, () => `<NuGetAuditSuppress Include="${encodeAttribute(value)}" />`);
  else document.insert(document.root, (indent, unit, eol) =>
    `<ItemGroup>${eol}${indent}${unit}<NuGetAuditSuppress Include="${encodeAttribute(value)}" />${eol}${indent}</ItemGroup>`);
  return document.text;
}

/** Closest Directory.Build.props of a folder (MSBuild imports the first one found walking up), if any. */
export function closestBuildProps(directory: string): string | undefined {
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    const file = path.join(current, 'Directory.Build.props');
    if (fs.existsSync(file)) return file;
    if (path.dirname(current) === current) return undefined;
  }
}
