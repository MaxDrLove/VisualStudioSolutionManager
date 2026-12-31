// Code coverage of test runs, like Visual Studio's "Analyze Code Coverage": the run settings that turn on a coverage data
// collector (Microsoft Code Coverage, which Microsoft.NET.Test.Sdk brings with the Microsoft.CodeCoverage package and
// Visual Studio's test platform has for C++ tests, or coverlet when only coverlet.collector is referenced), and the
// Cobertura reports they write, read into the line, branch and method coverage of each source file. Pure module (no
// vscode import): used by src/testing.ts and the tests.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withTestAdaptersPaths } from './VsTest';

/** Line of a source file: how many times it ran, and the conditions of a branching line. */
export interface CoverageLine {
  /** 1-based. */
  line: number;
  hits: number;
  branches?: { covered: number; total: number };
}

/** Method of a source file, with its first and last 1-based lines and how many times its lines ran (at most). */
export interface CoverageMethod {
  name: string;
  start: number;
  end: number;
  hits: number;
}

export interface CoverageFile {
  file: string;
  /** Sorted by line. */
  lines: CoverageLine[];
  /** Sorted by first line. */
  methods: CoverageMethod[];
}

/** Coverage collectors available for a test project. */
export interface CoverageCollectors {
  /**
   * Folder of Microsoft Code Coverage (TraceDataCollectorDirectoryPath of the Microsoft.CodeCoverage package), or true
   * when the test platform comes with it (Visual Studio's).
   */
  microsoft?: string | true;
  /** coverlet.collector is in the test output. */
  coverlet?: boolean;
  /** Native code (C++ tests): Microsoft Code Coverage instruments it, statically and dynamically, unless the settings say otherwise. */
  native?: boolean;
}

const microsoft = { name: 'Code Coverage', uri: 'datacollector://microsoft/codecoverage/2.0' };
const coverlet = { name: 'XPlat Code Coverage', uri: 'datacollector://microsoft/coverletcodecoverage/1.0' };
const nativeFlags = ['EnableStaticNativeInstrumentation', 'EnableDynamicNativeInstrumentation'];

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const unescapeXml = (value: string) => value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => name[0] !== '#' ? entities[name] ?? whole
  : String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)));
// Windows paths (on Windows, or with a drive letter in reports from Windows) compare without case.
const fileId = (file: string) => process.platform === 'win32' || /^[a-z]:[\\/]/i.test(file) ? file.toLowerCase() : file;

function attributes(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) result[match[1]] = unescapeXml(match[2] ?? match[3]);
  return result;
}

// ---- Run settings ---------------------------------------------------------------------------------------------------

/**
 * Adds code coverage to run settings, in the Cobertura format: a coverage collector already configured (by the project's
 * .runsettings file) is kept, otherwise Microsoft Code Coverage is added (its folder joins the TestAdaptersPaths), or
 * coverlet. For native code, Microsoft Code Coverage instruments the C++ binaries. Undefined when no collector is available.
 */
export function coverageRunSettings(settings: string, collectors: CoverageCollectors): string | undefined {
  let text = settings.replace(/<RunSettings(\s[^>]*)?\/>/, '<RunSettings$1></RunSettings>');
  if (!/<\/RunSettings>/.test(text)) return undefined;
  const elements = [...text.matchAll(/<DataCollector\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>([\s\S]*?)<\/DataCollector>)/g)];
  const configured = (collector: { name: string; uri: string }) => elements.find(element => {
    const values = attributes(element[1]);
    return values.friendlyName?.toLowerCase() === collector.name.toLowerCase() || values.uri?.toLowerCase() === collector.uri;
  });
  const configuredMicrosoft = configured(microsoft);
  const existing = configuredMicrosoft ?? configured(coverlet);
  const kind = existing ? (configuredMicrosoft ? 'microsoft' : 'coverlet') : collectors.microsoft ? 'microsoft' : collectors.coverlet ? 'coverlet' : undefined;
  if (!kind) return undefined;
  // Native instrumentation flags that the settings do not set already.
  const instrumentation = (configuration: string) => collectors.native && kind === 'microsoft'
    ? nativeFlags.filter(flag => !new RegExp(`<${flag}\\b`).test(configuration)).map(flag => `<${flag}>True</${flag}>`).join('') : '';
  if (existing) {
    const [whole, opening, , content = ''] = existing;
    let inner = content;
    const format = /<Format>([^<]*)<\/Format>/.exec(inner);
    if (kind === 'microsoft' && format) inner = inner.replace(format[0], '<Format>Cobertura</Format>');
    else if (kind === 'coverlet' && format && !/\bcobertura\b/i.test(format[1])) inner = inner.replace(format[0], () => `<Format>${format[1].trim()},cobertura</Format>`);
    else if (kind === 'microsoft' && /<Configuration\s*\/>/.test(inner)) inner = inner.replace(/<Configuration\s*\/>/, '<Configuration><Format>Cobertura</Format></Configuration>');
    else if (kind === 'microsoft' && /<Configuration\b[^>]*>/.test(inner)) inner = inner.replace(/<Configuration\b[^>]*>/, tag => `${tag}<Format>Cobertura</Format>`);
    else if (kind === 'microsoft') inner = `<Configuration><Format>Cobertura</Format></Configuration>${inner}`;
    const flags = instrumentation(inner);
    if (flags && /<CodeCoverage\s*\/>/.test(inner)) inner = inner.replace(/<CodeCoverage\s*\/>/, () => `<CodeCoverage>${flags}</CodeCoverage>`);
    else if (flags && /<CodeCoverage\b[^>]*>/.test(inner)) inner = inner.replace(/<CodeCoverage\b[^>]*>/, tag => `${tag}${flags}`);
    else if (flags) inner = inner.replace('<Format>Cobertura</Format>', () => `<Format>Cobertura</Format><CodeCoverage>${flags}</CodeCoverage>`);
    text = text.replace(whole, () => `<DataCollector${opening}>${inner}</DataCollector>`);
  } else {
    const flags = instrumentation('');
    const collector = kind === 'microsoft'
      ? `<DataCollector friendlyName="${microsoft.name}"><Configuration><Format>Cobertura</Format>${flags ? `<CodeCoverage>${flags}</CodeCoverage>` : ''}</Configuration></DataCollector>`
      : `<DataCollector friendlyName="${coverlet.name}"><Configuration><Format>cobertura</Format></Configuration></DataCollector>`;
    if (/<\/DataCollectors>/.test(text)) text = text.replace(/<\/DataCollectors>/, () => `${collector}</DataCollectors>`);
    else if (/<DataCollectors\s*\/>/.test(text)) text = text.replace(/<DataCollectors\s*\/>/, () => `<DataCollectors>${collector}</DataCollectors>`);
    else if (/<DataCollectionRunSettings\s*\/>/.test(text))
      text = text.replace(/<DataCollectionRunSettings\s*\/>/, () => `<DataCollectionRunSettings><DataCollectors>${collector}</DataCollectors></DataCollectionRunSettings>`);
    else if (/<DataCollectionRunSettings\b[^>]*>/.test(text)) text = text.replace(/<DataCollectionRunSettings\b[^>]*>/, tag => `${tag}<DataCollectors>${collector}</DataCollectors>`);
    else text = text.replace(/<\/RunSettings>/, () => `<DataCollectionRunSettings><DataCollectors>${collector}</DataCollectors></DataCollectionRunSettings></RunSettings>`);
  }
  // Microsoft Code Coverage is not in the test output: the test platform finds it in its package folder.
  const folder = kind === 'microsoft' && typeof collectors.microsoft === 'string' ? collectors.microsoft : undefined;
  return folder ? withTestAdaptersPaths(text, [folder]) : text;
}

// ---- Cobertura reports ----------------------------------------------------------------------------------------------

/**
 * Coverage of each source file of a Cobertura report (Microsoft Code Coverage, coverlet, gcovr, ReportGenerator...).
 * File names relative to the report's <source> folders are resolved against the first one where the file exists. A file
 * shared by several classes (partial or nested classes, lambdas) gets their lines together.
 */
export function parseCobertura(xml: string, exists: (file: string) => boolean = fs.existsSync): CoverageFile[] {
  const sources = [...xml.matchAll(/<source>([^<]*)<\/source>/g)].map(match => unescapeXml(match[1]).trim()).filter(Boolean);
  const absolute = (name: string) => path.isAbsolute(name) || path.win32.isAbsolute(name);
  const resolve = (name: string) => {
    if (absolute(name) || !sources.length) return name;
    const candidates = sources.map(source => path.join(source, name));
    return candidates.find(exists) ?? candidates[0];
  };
  const files = new Map<string, { file: string; lines: Map<number, CoverageLine>; methods: CoverageMethod[] }>();
  let owner: { name: string; file?: string; lines: CoverageLine[]; methodLines: CoverageLine[]; methods: CoverageMethod[] } | undefined;
  let method: { name: string; lines: CoverageLine[] } | undefined;
  const closeMethod = () => {
    if (owner && method?.lines.length) {
      const numbers = method.lines.map(line => line.line);
      owner.methods.push({ name: method.name, start: Math.min(...numbers), end: Math.max(...numbers), hits: Math.max(...method.lines.map(line => line.hits)) });
      owner.methodLines.push(...method.lines);
    }
    method = undefined;
  };
  const closeClass = () => {
    closeMethod();
    if (owner?.file) {
      const file = resolve(owner.file);
      const id = fileId(file);
      const entry = files.get(id) ?? { file, lines: new Map<number, CoverageLine>(), methods: [] };
      files.set(id, entry);
      // Lines are listed in the class, and again in their method; reports with method lines only use those.
      for (const line of owner.lines.length ? owner.lines : owner.methodLines) addLine(entry.lines, line);
      entry.methods.push(...owner.methods);
    }
    owner = undefined;
  };
  for (const [, closing, name, rest, empty] of xml.matchAll(/<(\/?)([\w:-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    if (closing) {
      if (name === 'method') closeMethod();
      else if (name === 'class') closeClass();
      continue;
    }
    const values = attributes(rest);
    if (name === 'class') {
      closeClass();
      const className = values.name ?? '';
      // Namespace left out: "Probe.Tests.MathTests/<>c" shows as "MathTests/<>c".
      const nested = className.indexOf('/');
      owner = { name: className.slice(className.lastIndexOf('.', nested < 0 ? undefined : nested) + 1), file: values.filename, lines: [], methodLines: [], methods: [] };
      if (empty) closeClass();
    } else if (name === 'method' && owner) {
      closeMethod();
      method = { name: `${owner.name}.${values.name ?? ''}${values.signature ?? ''}`, lines: [] };
      if (empty) closeMethod();
    } else if (name === 'line' && owner) {
      const number = Number(values.number);
      if (!Number.isInteger(number) || number < 1) continue;
      const line: CoverageLine = { line: number, hits: Math.max(0, Number(values.hits) || 0) };
      const condition = /\((\d+)\s*\/\s*(\d+)\)/.exec(values['condition-coverage'] ?? '');
      if (values.branch?.toLowerCase() === 'true' && condition && Number(condition[2]) > 0)
        line.branches = { covered: Number(condition[1]), total: Number(condition[2]) };
      (method ? method.lines : owner.lines).push(line);
    }
  }
  closeClass();
  return [...files.values()].map(entry => ({
    file: entry.file, lines: [...entry.lines.values()].sort((a, b) => a.line - b.line), methods: entry.methods.sort((a, b) => a.start - b.start)
  }));
}

// A line listed twice (by several classes or reports) ran as many times as all of them say; its conditions are the most
// complete of them.
function addLine(lines: Map<number, CoverageLine>, line: CoverageLine): void {
  const known = lines.get(line.line);
  if (!known) {
    const copy: CoverageLine = { line: line.line, hits: line.hits };
    if (line.branches) copy.branches = { ...line.branches };
    lines.set(line.line, copy);
    return;
  }
  known.hits += line.hits;
  if (line.branches && (!known.branches || line.branches.total > known.branches.total
    || line.branches.total === known.branches.total && line.branches.covered > known.branches.covered)) known.branches = { ...line.branches };
}

/** Coverage of several reports (several test projects, or test hosts) together, by source file. */
export function mergeCoverage(reports: CoverageFile[][]): CoverageFile[] {
  const files = new Map<string, { file: string; lines: Map<number, CoverageLine>; methods: Map<string, CoverageMethod> }>();
  for (const report of reports)
    for (const coverage of report) {
      const id = fileId(coverage.file);
      const entry = files.get(id) ?? { file: coverage.file, lines: new Map<number, CoverageLine>(), methods: new Map<string, CoverageMethod>() };
      files.set(id, entry);
      for (const line of coverage.lines) addLine(entry.lines, line);
      for (const method of coverage.methods) {
        const key = `${method.start}:${method.name}`;
        const known = entry.methods.get(key);
        if (known) known.hits += method.hits;
        else entry.methods.set(key, { ...method });
      }
    }
  return [...files.values()].map(entry => ({
    file: entry.file, lines: [...entry.lines.values()].sort((a, b) => a.line - b.line), methods: [...entry.methods.values()].sort((a, b) => a.start - b.start)
  }));
}
