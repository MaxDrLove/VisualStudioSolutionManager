// Pure C++ source analysis used by the C++ windows (src/features/cpp): preprocessor include scanning, precompiled
// header diagnostics, C++20 module declarations and their dependency graph, and filter extension masks.
// No vscode dependency: unit-tested in test/unit/cpp.test.js.
import * as path from 'node:path';
import { l10n } from './l10n';

// ===== Source scanning =====

/** Removes comments and the contents of string/character literals, keeping line breaks (line numbers stay valid). */
export function stripComments(text: string): string {
  let result = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && text[i] !== '\n') {
        // A line comment continues on the next line after a backslash.
        if (text[i] === '\\' && (text[i + 1] === '\n' || text[i + 1] === '\r' && text[i + 2] === '\n')) {
          i += text[i + 1] === '\r' ? 2 : 1;
          result += '\n';
        }
        i++;
      }
    } else if (c === '/' && next === '*') {
      i += 2;
      result += ' ';
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') result += '\n';
        i++;
      }
      i += 2;
    } else if (c === 'R' && next === '"' && !/[\w]/.test(text[i - 1] ?? '')) {
      // Raw string literal R"delim( ... )delim"
      const open = text.indexOf('(', i + 2);
      const delimiter = open < 0 ? '' : text.slice(i + 2, open);
      const close = open < 0 ? -1 : text.indexOf(`)${delimiter}"`, open);
      const end = close < 0 ? n : close + delimiter.length + 2;
      result += 'R""' + '\n'.repeat((text.slice(i, end).match(/\n/g) ?? []).length);
      i = end;
    } else if (c === '"' || c === '\'') {
      // Keep the quotes, drop the contents (#include "x" is handled by the directive parser on the raw line).
      result += c;
      i++;
      while (i < n && text[i] !== c && text[i] !== '\n') {
        if (text[i] === '\\') i++;
        i++;
      }
      if (text[i] === c) {
        result += c;
        i++;
      }
    } else {
      result += c;
      i++;
    }
  }
  return result;
}

export interface Include {
  /** 1-based line of the directive. */
  line: number;
  /** Header name as written (between quotes or angle brackets). */
  name: string;
  system: boolean;
}

export interface SourceScan {
  includes: Include[];
  /** 1-based line of the first line that is neither blank, a comment nor a preprocessor directive (0 when none). */
  firstCode: number;
  /** 1-based lines of the preprocessor directives other than #include (with their text). */
  directives: { line: number; text: string }[];
}

/** Scans the #include directives of a C/C++ source, ignoring comments. */
export function scanSource(text: string): SourceScan {
  const clean = stripCommentsKeepIncludes(text.replace(/^\uFEFF/, '')).split(/\r?\n/);
  const includes: Include[] = [];
  const directives: { line: number; text: string }[] = [];
  let firstCode = 0;
  for (let i = 0; i < clean.length; i++) {
    const line = clean[i].trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const include = /^#\s*include\s*([<"])([^>"]+)[>"]/.exec(line);
      if (include) includes.push({ line: i + 1, name: include[2].trim(), system: include[1] === '<' });
      else directives.push({ line: i + 1, text: line });
      // Directives continued on the next lines.
      while (clean[i].trimEnd().endsWith('\\') && i + 1 < clean.length) i++;
      continue;
    }
    if (!firstCode) firstCode = i + 1;
  }
  return { includes, firstCode, directives };
}

// Like stripComments, but keeps the header names of #include lines (string literal contents are otherwise dropped).
function stripCommentsKeepIncludes(text: string): string {
  const lines = text.split(/\r?\n/);
  const stripped = stripComments(text).split(/\r?\n/);
  return stripped.map((line, i) => {
    const match = /^\s*#\s*include\s*"/.exec(line);
    if (!match) return line;
    const original = /^\s*#\s*include\s*("[^"]*")/.exec(lines[i] ?? '');
    return original ? line.replace(/"[^"]*"/, original[1]) : line;
  }).join('\n');
}

const slashes = (name: string) => name.replace(/\\/g, '/').toLowerCase();

/** Whether an #include names the precompiled header: same path as written, or same file name. */
export function namesHeader(include: string, header: string): boolean {
  const a = slashes(include).replace(/^\.\//, '');
  const b = slashes(header).replace(/^\.\//, '');
  return a === b || path.posix.basename(a) === path.posix.basename(b);
}

/** 1-based line of the first #include of the header, or 0. */
export function headerLine(scan: SourceScan, header: string): number {
  return scan.includes.find(i => namesHeader(i.name, header))?.line ?? 0;
}

/** Whether a source must get `#include "<header>"` to use the precompiled header (it is not its first include). */
export function needsPchInclude(text: string, header: string): boolean {
  const scan = scanSource(text);
  return !scan.includes.length || !namesHeader(scan.includes[0].name, header);
}

// ===== Precompiled header diagnostics =====

export type Severity = 'error' | 'warning' | 'info';

export interface CppDiagnostic {
  severity: Severity;
  /** MSVC diagnostic the problem leads to (C1010...), or a code of the extension (PCH001...). */
  code: string;
  message: string;
  /** File and 1-based line (0: whole file). */
  file: string;
  line: number;
  /** Configurations ("Debug|x64") where the problem occurs. */
  configurations: string[];
}

/** Evaluated metadata of a ClCompile item (subset). */
export interface PchFile {
  path: string;
  metadata: Record<string, string | null | undefined>;
}

export interface PchConfiguration {
  name: string;
  /** Project-level evaluated settings (PrecompiledHeader, PrecompiledHeaderFile...). */
  project: Record<string, string | null | undefined>;
  files: PchFile[];
}

export interface PchInput {
  project: string;
  configurations: PchConfiguration[];
  read: (file: string) => string | undefined;
  exists: (file: string) => boolean;
}

const list = (value: string | null | undefined) => (value ?? '').split(';').map(v => v.trim()).filter(Boolean);
const isC = (file: PchFile) => {
  const compileAs = file.metadata.CompileAs ?? 'Default';
  return compileAs === 'CompileAsC' || compileAs === 'Default' && /\.c$/i.test(file.path);
};
const mode = (file: PchFile) => file.metadata.PrecompiledHeader || 'NotUsing';
const key = (value: string | null | undefined, directory: string) => value ? path.resolve(directory, value).toLowerCase() : '';

/** Diagnoses the precompiled header setup of a C++ project from its evaluated items, merged across configurations. */
export function analyzePch(input: PchInput): CppDiagnostic[] {
  const directory = path.dirname(input.project);
  const merged = new Map<string, CppDiagnostic>();
  const scans = new Map<string, SourceScan | null>();
  const scan = (file: string) => {
    if (!scans.has(file)) {
      const text = input.read(file);
      scans.set(file, text === undefined ? null : scanSource(text));
    }
    return scans.get(file) ?? null;
  };
  for (const configuration of input.configurations) {
    const report = (severity: Severity, code: string, message: string, file: string, line = 0) => {
      const id = `${code}\0${file.toLowerCase()}\0${line}\0${message}`;
      const existing = merged.get(id);
      if (existing) existing.configurations.push(configuration.name);
      else merged.set(id, { severity, code, message, file, line, configurations: [configuration.name] });
    };
    const files = configuration.files.filter(f => (f.metadata.ExcludedFromBuild ?? '').toLowerCase() !== 'true');
    const creators = files.filter(f => mode(f) === 'Create');
    const users = files.filter(f => mode(f) === 'Use');
    const output = (f: PchFile) => key(f.metadata.PrecompiledHeaderOutputFile, directory);

    if ((configuration.project.PrecompiledHeader === 'Use' || users.length) && !creators.length && users.length)
      report('error', 'C1083', l10n.t('{0} source files use the precompiled header but no source file creates it (Precompiled Header = Create).', users.length), input.project);
    const byOutput = new Map<string, PchFile[]>();
    for (const creator of creators) byOutput.set(output(creator), [...byOutput.get(output(creator)) ?? [], creator]);
    for (const [, group] of byOutput) {
      if (group.length > 1)
        for (const creator of group)
          report('warning', 'PCH002', l10n.t('Several source files create the same precompiled header file: {0}.', group.map(f => path.basename(f.path)).join(', ')), creator.path);
    }

    for (const file of [...creators, ...users]) {
      const header = file.metadata.PrecompiledHeaderFile ?? '';
      const creating = mode(file) === 'Create';
      if (!header) {
        report('warning', 'PCH003', creating
          ? l10n.t('The precompiled header file name is empty: the whole source file is precompiled.')
          : l10n.t('The precompiled header file name is empty.'), file.path);
        continue;
      }
      if (creating) {
        const folders = [path.dirname(file.path), directory, ...list(file.metadata.AdditionalIncludeDirectories)
          .filter(d => !/[$%]/.test(d)).map(d => path.resolve(directory, d))];
        if (!/[$%]/.test(header) && !folders.some(folder => input.exists(path.resolve(folder, header))))
          report('error', 'C1083', l10n.t('The precompiled header "{0}" was not found next to the source, in the project folder or in the include directories.', header), file.path);
      } else {
        // A Use file needs a creator of the same .pch, built from the same header.
        const sameOutput = creators.filter(c => output(c) === output(file));
        if (creators.length && !sameOutput.length)
          report('error', 'C1083', l10n.t('No source file creates the precompiled header file "{0}" this file uses.', file.metadata.PrecompiledHeaderOutputFile ?? ''), file.path);
        const other = sameOutput.find(c => !namesHeader(c.metadata.PrecompiledHeaderFile ?? '', header));
        if (other)
          report('error', 'C2859', l10n.t('This file uses "{0}" but the precompiled header is created from "{1}" by {2}.', header, other.metadata.PrecompiledHeaderFile ?? '', path.basename(other.path)), file.path);
        if (isC(file) && sameOutput.some(c => !isC(c)))
          report('error', 'C1853', l10n.t('A C source file cannot use a C++ precompiled header: set Precompiled Header to Not Using Precompiled Headers for this file.'), file.path);
      }
      const forced = list(file.metadata.ForcedIncludeFiles);
      const forcedIndex = forced.findIndex(f => namesHeader(f, header));
      if (forcedIndex > 0)
        report('warning', 'C4627', l10n.t('The precompiled header must be the first forced include file: {0} is skipped.', forced.slice(0, forcedIndex).join(', ')), file.path);
      if (forcedIndex >= 0) continue;
      const source = scan(file.path);
      if (!source) continue;
      const line = headerLine(source, header);
      if (!line) {
        report('error', 'C1010', creating
          ? l10n.t('This file creates the precompiled header but does not include "{0}".', header)
          : l10n.t('Unexpected end of file while looking for the precompiled header: add #include "{0}" at the top of the file.', header), file.path, 1);
        continue;
      }
      if (creating) continue;
      for (const include of source.includes.filter(i => i.line < line))
        report('warning', 'C4627', l10n.t('"{0}" is skipped when looking for the precompiled header: include it after "{1}" or add it to the precompiled header.', include.name, header), file.path, include.line);
      if (source.firstCode && source.firstCode < line)
        report('warning', 'PCH004', l10n.t('Code before #include "{0}" is ignored when the precompiled header is used.', header), file.path, source.firstCode);
    }
    if (creators.length && !users.length)
      report('info', 'PCH005', l10n.t('The precompiled header is created but no source file uses it (Precompiled Header = Use).'), creators[0].path);
  }
  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return [...merged.values()].sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
}

// ===== C++ modules =====

export type UnitKind = 'interface' | 'interfacePartition' | 'implementation' | 'internalPartition' | 'none';

export interface ModuleImport {
  /** Module name ("math", "std"), partition (":part") or header unit ("<vector>", "\"x.h\""). */
  name: string;
  kind: 'module' | 'partition' | 'header';
  exported: boolean;
  line: number;
}

export interface ModuleUnit {
  kind: UnitKind;
  /** Module name (without the partition). */
  module: string | null;
  partition: string | null;
  line: number;
  globalFragment: boolean;
  privateFragment: boolean;
  imports: ModuleImport[];
}

const NAME = String.raw`[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*`;
const squeeze = (value: string) => value.replace(/\s+/g, '');

/** Parses the module declaration and the imports of a translation unit (C++20 module syntax, at the start of lines). */
export function parseModuleUnit(text: string): ModuleUnit {
  const source = stripComments(text.replace(/^\uFEFF/, ''));
  const original = text.replace(/^\uFEFF/, '');
  const unit: ModuleUnit = { kind: 'none', module: null, partition: null, line: 0, globalFragment: false, privateFragment: false, imports: [] };
  const lineOf = (index: number) => source.slice(0, index).split('\n').length;
  const declaration = new RegExp(String.raw`^[ \t]*(export[ \t]+)?module\b\s*(${NAME})?\s*(?::\s*(${NAME}|private))?\s*;`, 'gm');
  for (let match = declaration.exec(source); match; match = declaration.exec(source)) {
    const [, exported, name, partition] = match;
    if (!name && !partition) {
      unit.globalFragment = true;
      continue;
    }
    if (!name && partition === 'private') {
      unit.privateFragment = true;
      continue;
    }
    if (unit.module || !name) continue;
    unit.module = squeeze(name);
    unit.partition = partition ? squeeze(partition) : null;
    unit.line = lineOf(match.index + match[0].search(/\S/));
    unit.kind = exported ? partition ? 'interfacePartition' : 'interface' : partition ? 'internalPartition' : 'implementation';
  }
  // Header unit names keep their quotes: take them from the original text (string contents are stripped above).
  const imports = new RegExp(String.raw`^[ \t]*(export[ \t]+)?import\s+(?:(<[^>\n]+>)|("[^"\n]*")|(:\s*${NAME})|(${NAME}(?:\s*:\s*${NAME})?))\s*;`, 'gm');
  const originalLines = original.split(/\r?\n/);
  for (let match = imports.exec(source); match; match = imports.exec(source)) {
    const line = lineOf(match.index + match[0].search(/\S/));
    const [, exported, angle, quoted, partition, name] = match;
    if (angle) unit.imports.push({ name: angle.replace(/\s+/g, ''), kind: 'header', exported: !!exported, line });
    else if (quoted !== undefined) {
      const header = /import\s+("[^"\n]*")/.exec(originalLines[line - 1] ?? '');
      unit.imports.push({ name: header ? header[1] : quoted, kind: 'header', exported: !!exported, line });
    } else if (partition) unit.imports.push({ name: squeeze(partition), kind: 'partition', exported: !!exported, line });
    else if (name) unit.imports.push({ name: squeeze(name), kind: 'module', exported: !!exported, line });
  }
  return unit;
}

export interface ModuleSource {
  path: string;
  /** Evaluated Compile As (CompileAsCppModule, CompileAsCppModuleInternalPartition, CompileAsHeaderUnit, Default...). */
  compileAs?: string | null;
  unit: ModuleUnit;
}

export interface ModuleNode {
  name: string;
  /** Primary module interface unit. */
  interface: string | null;
  partitions: { name: string; path: string; kind: UnitKind }[];
  implementations: string[];
  /** Modules imported by any unit of the module (partitions excluded), sorted. */
  imports: string[];
  /** Modules that import this module. */
  importedBy: string[];
}

export interface ModuleGraph {
  modules: ModuleNode[];
  /** Header units imported (import <x>; / import "x";) and the sources importing them. */
  headerUnits: { name: string; files: string[] }[];
  /** Order in which the module interfaces build (dependencies first); cycles are left out. */
  order: string[];
  diagnostics: CppDiagnostic[];
}

/** Modules provided by the standard library (import std; / import std.compat;). */
export const standardModules = new Set(['std', 'std.compat']);

export interface ModuleSettings {
  /** Evaluated LanguageStandard ("stdcpp20", "stdcpplatest", "" = default C++14). */
  languageStandard?: string | null;
  scanSourceForModuleDependencies?: string | null;
  buildStlModules?: string | null;
  configuration?: string;
}

/** Builds the module dependency graph of a project and diagnoses unresolved, duplicate and cyclic modules. */
export function moduleGraph(sources: ModuleSource[], settings: ModuleSettings = {}): ModuleGraph {
  const diagnostics: CppDiagnostic[] = [];
  const configurations = settings.configuration ? [settings.configuration] : [];
  const report = (severity: Severity, code: string, message: string, file: string, line = 0) =>
    diagnostics.push({ severity, code, message, file, line, configurations });
  const modules = new Map<string, ModuleNode>();
  const node = (name: string) => {
    let entry = modules.get(name);
    if (!entry) modules.set(name, entry = { name, interface: null, partitions: [], implementations: [], imports: [], importedBy: [] });
    return entry;
  };
  const headerUnits = new Map<string, Set<string>>();
  const scanning = (settings.scanSourceForModuleDependencies ?? '').toLowerCase() === 'true';
  for (const source of sources) {
    const { unit } = source;
    if (!unit.module) continue;
    const entry = node(unit.module);
    const compileAs = source.compileAs ?? 'Default';
    const extension = path.extname(source.path).toLowerCase();
    switch (unit.kind) {
      case 'interface':
        if (entry.interface)
          report('error', 'C2025', l10n.t('The module "{0}" has several primary interface units: {1} and {2}.', unit.module, path.basename(entry.interface), path.basename(source.path)), source.path, unit.line);
        else entry.interface = source.path;
        break;
      case 'interfacePartition':
      case 'internalPartition': {
        const name = `:${unit.partition}`;
        const existing = entry.partitions.find(p => p.name === name);
        if (existing)
          report('error', 'C2025', l10n.t('The partition "{0}{1}" is declared by several files: {2} and {3}.', unit.module, name, path.basename(existing.path), path.basename(source.path)), source.path, unit.line);
        else entry.partitions.push({ name, path: source.path, kind: unit.kind });
        break;
      }
      case 'implementation':
        entry.implementations.push(source.path);
        break;
    }
    // MSVC compiles .ixx as interface units; other extensions need Compile As (or Scan Sources for Module Dependencies).
    if ((unit.kind === 'interface' || unit.kind === 'interfacePartition') && extension !== '.ixx' && compileAs !== 'CompileAsCppModule' && !scanning)
      report('warning', 'MOD001', l10n.t('This file declares a module interface: set Compile As to "Compile as C++ Module Code (/interface)" or enable Scan Sources for Module Dependencies.'), source.path, unit.line);
    if (unit.kind === 'internalPartition' && compileAs !== 'CompileAsCppModuleInternalPartition' && (extension === '.ixx' || compileAs === 'CompileAsCppModule'))
      report('warning', 'MOD002', l10n.t('This file declares an internal partition: set Compile As to "Compile as C++ Module Internal Partition (/internalPartition)".'), source.path, unit.line);
  }
  for (const source of sources) {
    const owner = source.unit.module;
    for (const imported of source.unit.imports) {
      if (imported.kind === 'header') {
        if (!headerUnits.has(imported.name)) headerUnits.set(imported.name, new Set());
        headerUnits.get(imported.name)!.add(source.path);
        continue;
      }
      if (imported.kind === 'partition') {
        if (!owner) {
          report('error', 'C7612', l10n.t('A partition ({0}) can only be imported by a unit of the same module.', imported.name), source.path, imported.line);
          continue;
        }
        if (!modules.get(owner)?.partitions.some(p => p.name === imported.name))
          report('error', 'C7612', l10n.t('The partition "{0}{1}" is not declared in the project.', owner, imported.name), source.path, imported.line);
        continue;
      }
      if (standardModules.has(imported.name)) {
        // MSVC builds std / std.compat in C++20 mode too (VS 2022 17.8+); C2429 below covers older standards.
        if ((settings.buildStlModules ?? '').toLowerCase() === 'false')
          report('warning', 'MOD004', l10n.t('import {0}; needs Build ISO C++23 Standard Library Modules.', imported.name), source.path, imported.line);
      } else if (!modules.get(imported.name)?.interface) {
        report('warning', 'MOD005', l10n.t('The module "{0}" is not built by this project: add a reference to the project that builds it.', imported.name), source.path, imported.line);
      }
      if (owner && owner !== imported.name) {
        const entry = node(owner);
        if (!entry.imports.includes(imported.name)) entry.imports.push(imported.name);
      }
    }
  }
  for (const entry of modules.values()) {
    if (!entry.interface && (entry.implementations.length || entry.partitions.length)) {
      const file = entry.implementations[0] ?? entry.partitions[0].path;
      report('error', 'C2230', l10n.t('The module "{0}" has no primary interface unit (export module {0};) in the project.', entry.name), file);
    }
    // Interface partitions must be exported by the primary interface ([module.unit]).
    if (entry.interface) {
      const primary = sources.find(s => s.path === entry.interface)!.unit;
      for (const partition of entry.partitions.filter(p => p.kind === 'interfacePartition'))
        if (!primary.imports.some(i => i.kind === 'partition' && i.exported && i.name === partition.name))
          report('warning', 'MOD006', l10n.t('The interface partition "{0}{1}" is not exported by the primary interface: add export import {1};', entry.name, partition.name), entry.interface, primary.line);
    }
    entry.imports.sort();
  }
  for (const entry of modules.values())
    for (const imported of entry.imports) {
      const target = modules.get(imported);
      if (target && !target.importedBy.includes(entry.name)) target.importedBy.push(entry.name);
    }
  // Topological order and cycles (an import cycle cannot build).
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string, trail: string[]) => {
    const current = state.get(name);
    if (current === 'done') return;
    if (current === 'visiting') {
      const cycle = [...trail.slice(trail.indexOf(name)), name];
      const file = modules.get(name)?.interface ?? '';
      report('error', 'C7568', l10n.t('Module import cycle: {0}.', cycle.join(' → ')), file);
      return;
    }
    state.set(name, 'visiting');
    for (const imported of modules.get(name)?.imports ?? []) if (modules.has(imported)) visit(imported, [...trail, name]);
    state.set(name, 'done');
    order.push(name);
  };
  for (const name of [...modules.keys()].sort()) visit(name, []);
  const usesModules = sources.some(s => s.unit.module || s.unit.imports.length);
  if (usesModules && !['stdcpp20', 'stdcpp23', 'stdcpplatest'].includes(settings.languageStandard ?? '')) {
    const first = sources.find(s => s.unit.module || s.unit.imports.length)!;
    report('error', 'C2429', l10n.t('C++ modules need the ISO C++20 language standard or later (C++ Language Standard = /std:c++20).'), first.path, first.unit.line || first.unit.imports[0]?.line || 0);
  }
  return {
    modules: [...modules.values()].sort((a, b) => a.name.localeCompare(b.name)),
    headerUnits: [...headerUnits].map(([name, files]) => ({ name, files: [...files] })).sort((a, b) => a.name.localeCompare(b.name)),
    order,
    diagnostics
  };
}

// ===== Filters =====

export interface FilterMask { name: string; extensions?: string | null }
export interface FilteredFile { path: string; type: string; filter: string | null }

/** Whether a file matches the Extensions of a filter ("cpp;c;cxx", ".h", "*.txt", "resource?.rc"). */
export function matchesMasks(file: string, extensions: string | null | undefined): boolean {
  const name = path.basename(file).toLowerCase();
  const extension = path.extname(name).slice(1);
  return list(extensions).some(mask => {
    const value = mask.toLowerCase();
    if (/[*?]/.test(value)) {
      const pattern = new RegExp(`^${value.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
      return pattern.test(name);
    }
    return value.replace(/^\./, '') === extension;
  });
}

/**
 * "Sort files by extension masks": the filter of each file becomes the first filter (in file order) whose Extensions
 * match it; files already in a matching filter and files no filter matches stay where they are.
 * Returns the files whose filter changes, with their new filter.
 */
export function sortByMasks(filters: FilterMask[], files: FilteredFile[]): FilteredFile[] {
  const changes: FilteredFile[] = [];
  for (const file of files) {
    const current = filters.find(f => file.filter && f.name.toLowerCase() === file.filter.toLowerCase());
    if (current && matchesMasks(file.path, current.extensions)) continue;
    const target = filters.find(f => matchesMasks(file.path, f.extensions));
    if (target && target.name !== file.filter) changes.push({ ...file, filter: target.name });
  }
  return changes;
}
