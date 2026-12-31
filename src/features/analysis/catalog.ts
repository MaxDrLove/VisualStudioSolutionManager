// Shared helpers of the analysis windows: the analyzer catalog and source generator results computed by the .NET helper
// (core/Features/Analysis), analyzer config files read and written like Visual Studio (BOM and line endings kept,
// write approval and unsaved-changes checks), and the projects an EditorConfig or rule set file applies to.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke } from '../../core/SolutionParser';
import { checkSaved } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { l10n } from '../../core/l10n';

export interface RuleEntry {
  id: string;
  title: string;
  category: string;
  defaultSeverity: string;
  enabledByDefault: boolean;
  helpLink: string | null;
  description: string;
  message: string;
  configurable: boolean;
  /** Effective severity for the project's source files: error, warning, suggestion, silent, none. */
  effective: string;
  /** Where the effective severity comes from: default, config, category, bulk, noWarn, warningsAsErrors... */
  source: string;
  sourceFile: string | null;
  promoted: boolean;
}

export interface AnalyzerAssembly {
  path: string;
  name: string;
  version: string | null;
  /** SDK, Framework, NuGet, Project (explicit Analyzer item) or File. */
  origin: string;
  package: string | null;
  packageVersion: string | null;
  explicit: boolean;
  analyzers: number;
  generators: number;
  errors: string[];
  rules: RuleEntry[];
}

export interface ConfigEntry {
  path: string;
  global: boolean;
  level: number;
  /** Written by the build or shipped by the SDK and packages (not meant to be edited). */
  generated: boolean;
}

export interface Catalog {
  project: string;
  language: 'cs' | 'vb';
  configuration: string;
  platform: string;
  targetFramework: string;
  assemblies: AnalyzerAssembly[];
  configs: ConfigEntry[];
  ruleSet: string | null;
  generalOption: string;
  noWarn: string[];
  warningsAsErrors: string[];
  warningsNotAsErrors: string[];
}

export interface GeneratedFile {
  hintName: string;
  path: string;
  length: number;
  text: string;
}

export interface GeneratorEntry {
  type: string;
  name: string;
  files: GeneratedFile[];
  error: string | null;
  diagnostics: string[];
}

export interface GeneratorAssembly {
  path: string;
  name: string;
  version: string | null;
  origin: string;
  package: string | null;
  packageVersion: string | null;
  generators: GeneratorEntry[];
  errors: string[];
}

export interface GeneratorsResult {
  project: string;
  language: 'cs' | 'vb';
  configuration: string;
  platform: string;
  targetFramework: string;
  assemblies: GeneratorAssembly[];
  errors: string[];
  milliseconds: number;
}

const catalogs = new Map<string, Catalog>();

/** Rule catalog of a project (design-time build of the active configuration; `refresh` bypasses the helper's cache). */
export async function readCatalog(explorer: SolutionExplorer, solution: string, project: string, refresh = false): Promise<Catalog> {
  const catalog = await invoke<Catalog>(solution, { action: 'analyzerCatalog', project, data: { refresh } }, explorer.settings(solution));
  catalogs.set(project.toLowerCase(), catalog);
  return catalog;
}

/** Last catalog read for a project (designers show rule titles without building the project again). */
export function cachedCatalog(project: string): Catalog | undefined {
  return catalogs.get(project.toLowerCase());
}

/** Runs the source generators of a project in the helper (nothing is written to disk). */
export function readGenerators(explorer: SolutionExplorer, solution: string, project: string, refresh = false): Promise<GeneratorsResult> {
  return invoke<GeneratorsResult>(solution, { action: 'sourceGenerators', project, data: { refresh } }, explorer.settings(solution));
}

export type CatalogRule = RuleEntry & { assembly: string };

/** Rules of a catalog without duplicates (the same ID can be reported by several assemblies), with their assembly. */
export function catalogRules(catalog: Catalog): CatalogRule[] {
  const seen = new Set<string>();
  const rules: CatalogRule[] = [];
  for (const assembly of catalog.assemblies) {
    for (const rule of assembly.rules) {
      if (seen.has(rule.id.toUpperCase())) continue;
      seen.add(rule.id.toUpperCase());
      rules.push({ ...rule, assembly: assembly.name });
    }
  }
  return rules;
}

const encodings: [Buffer, BufferEncoding][] = [[Buffer.from([0xef, 0xbb, 0xbf]), 'utf8'], [Buffer.from([0xff, 0xfe]), 'utf16le']];

/** Text of a file and the encoding of its byte order mark ('' when absent or when the file does not exist). */
export function readTextFile(file: string): { text: string; bom: string; exists: boolean } {
  if (!fs.existsSync(file)) return { text: '', bom: '', exists: false };
  const bytes = fs.readFileSync(file);
  for (const [mark, encoding] of encodings) {
    if (bytes.subarray(0, mark.length).equals(mark)) return { text: bytes.subarray(mark.length).toString(encoding), bom: encoding, exists: true };
  }
  return { text: bytes.toString('utf8'), bom: '', exists: true };
}

/**
 * Writes a text file edited by a window: asks for write approval, refuses files with unsaved changes, keeps the BOM
 * and encoding, then refreshes Solution Explorer. Returns false when approval was declined.
 */
export async function writeTextFile(explorer: SolutionExplorer, file: string, update: (text: string, exists: boolean) => string): Promise<boolean> {
  if (!await explorer.approve(file)) return false;
  checkSaved([file]);
  const { text, bom, exists } = readTextFile(file);
  const updated = update(text, exists);
  if (exists && updated === text) return true;
  const encoding = (bom || 'utf8') as BufferEncoding;
  const mark = encodings.find(([, e]) => e === bom)?.[0];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, mark ? Buffer.concat([mark, Buffer.from(updated, encoding)]) : Buffer.from(updated, encoding));
  explorer.refresh();
  return true;
}

/** End of line used for new files: the files.eol setting, else the platform's. */
export function defaultEol(): string {
  const eol = vscode.workspace.getConfiguration('files').get<string>('eol', 'auto');
  return eol === '\n' || eol === '\r\n' ? eol : process.platform === 'win32' ? '\r\n' : '\n';
}

/** Whether `child` is `parent` or inside it. */
export function inside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return !relative || !relative.startsWith('..') && !path.isAbsolute(relative);
}

export interface FolderProject {
  solution: string;
  project: string;
  name: string;
}

/**
 * C# and Visual Basic projects of the open solutions that a file in `folder` applies to (projects under the folder,
 * or containing it), the closest first.
 */
export async function projectsFor(explorer: SolutionExplorer, folder: string): Promise<FolderProject[]> {
  const result: FolderProject[] = [];
  for (const solution of await explorer.solutions()) {
    let info;
    try {
      info = await explorer.info(solution);
    } catch {
      continue;
    }
    for (const project of info.projects) {
      if (!project.exists || !/\.(cs|vb)proj$/i.test(project.path)) continue;
      const directory = path.dirname(project.path);
      if ((inside(directory, folder) || inside(folder, directory)) && !result.some(p => p.project.toLowerCase() === project.path.toLowerCase()))
        result.push({ solution, project: project.path, name: project.name });
    }
  }
  const depth = (p: string) => p.split(/[\\/]/).filter(Boolean).length;
  const distance = (p: FolderProject) => Math.abs(depth(path.dirname(p.project)) - depth(folder));
  return result.sort((a, b) => distance(a) - distance(b) || a.name.localeCompare(b.name));
}

/** Severity names shown in the windows (Visual Studio wording), by EditorConfig value. */
export function severityLabels(): Record<string, string> {
  return {
    error: l10n.t('Error'), warning: l10n.t('Warning'), suggestion: l10n.t('Suggestion'), silent: l10n.t('Silent'),
    none: l10n.t('None'), default: l10n.t('Default')
  };
}
