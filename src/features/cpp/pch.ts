// Precompiled headers: the Precompiled Headers manager (project-level Use / Create / Not Using, header and .pch per
// configuration, per-file overrides, "Set Up Precompiled Header") and the PCH Diagnostics report (analysis in
// src/core/CppAnalysis.ts, results in the window and the Problems view).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { analyzePch, CppDiagnostic, needsPchInclude, PchInput } from '../../core/CppAnalysis';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { cppEdit, cppRead, lower, openFile, projectName, publish, reveal } from './common';

type Values = Record<string, string | null | undefined>;

export interface PchState {
  project: string;
  directory: string;
  headers: string[];
  configurations: {
    name: string;
    literal: Values;
    evaluated: Values | null;
    properties?: Values | null;
    files: { path: string; literal: Values; evaluated: Values | null }[];
    others?: { path: string; evaluated: Values }[] | null;
  }[];
}

const read = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

const isC = (file: string, metadata: Values) =>
  metadata.CompileAs === 'CompileAsC' || (!metadata.CompileAs || metadata.CompileAs === 'Default') && /\.c$/i.test(file);

// Effective setting of a file: evaluated when MSBuild ran, else the file's literal value over the project's.
function effective(configuration: PchState['configurations'][number], file: PchState['configurations'][number]['files'][number]): Values {
  if (file.evaluated) return file.evaluated;
  const values: Values = {};
  for (const name of Object.keys(configuration.literal)) values[name] = file.literal[name] ?? configuration.literal[name];
  values.PrecompiledHeaderFile ??= 'pch.h';
  return values;
}

/** Input of analyzePch from the cppPch data (evaluated metadata of every ClCompile item per configuration). */
export function pchInput(state: PchState): PchInput {
  return {
    project: state.project,
    configurations: state.configurations.map(configuration => ({
      name: configuration.name,
      project: configuration.evaluated ?? configuration.literal,
      files: [...configuration.files.map(file => ({ path: file.path, metadata: effective(configuration, file) })),
        ...(configuration.others ?? []).map(file => ({ path: file.path, metadata: file.evaluated }))]
    })),
    read,
    exists: file => fs.existsSync(file)
  };
}

// Sources that use the precompiled header in some configuration without including it first (nor forcing it).
function missingIncludes(state: PchState): { path: string; header: string }[] {
  const missing = new Map<string, { path: string; header: string }>();
  for (const configuration of state.configurations) {
    for (const file of configuration.files) {
      const values = effective(configuration, file);
      const header = values.PrecompiledHeaderFile;
      if (values.PrecompiledHeader !== 'Use' || !header || (values.ExcludedFromBuild ?? '').toLowerCase() === 'true' || missing.has(lower(file.path))) continue;
      if ((values.ForcedIncludeFiles ?? '').split(';').some(f => f.trim() && path.basename(f.trim()).toLowerCase() === path.basename(header).toLowerCase())) continue;
      const text = read(file.path);
      if (text !== undefined && needsPchInclude(text, header)) missing.set(lower(file.path), { path: file.path, header });
    }
  }
  return [...missing.values()];
}

export async function openPrecompiledHeaders(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `cppPch:${lower(project)}`;
  const existing = reveal(key);
  if (existing) return existing;
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  const load = () => cppRead<PchState>(explorer, solution, 'cppPch', project);
  return Window.open(key, l10n.t('Precompiled Headers - {0}', name), explorer, {
    page: 'cppPch',
    strings: {
      title: l10n.t('Precompiled Headers - {0}', name), configuration: l10n.t('Configuration'), all: l10n.t('All Configurations'),
      projectSettings: l10n.t('Project Settings'), files: l10n.t('Source Files'), precompiledHeader: l10n.t('Precompiled Header'),
      headerFile: l10n.t('Precompiled Header File'), outputFile: l10n.t('Precompiled Header Output File'), forced: l10n.t('Forced Include File'),
      use: l10n.t('Use (/Yu)'), create: l10n.t('Create (/Yc)'), notUsing: l10n.t('Not Using Precompiled Headers'), inherit: l10n.t('<inherit from project>'),
      different: l10n.t('<different options>'), effective: l10n.t('Effective'), file: l10n.t('File'), setup: l10n.t('Set Up Precompiled Header...'),
      diagnose: l10n.t('PCH Diagnostics'), refresh: l10n.t('Refresh'), open: l10n.t('Open'), creates: l10n.t('creates the PCH'),
      missingInclude: l10n.t('does not include the header first'), creator: l10n.t('Created by'), none: l10n.t('(none)'),
      setupTitle: l10n.t('Set Up Precompiled Header'), setupMessage: l10n.t('Creates the header and its source when missing, sets the project to Use the header and the source to Create it.'),
      header: l10n.t('Header file'), source: l10n.t('Source file'), addIncludes: l10n.t('Add #include of the header at the top of the source files ({0})', '{0}'),
      invalidHeader: l10n.t('Enter a header file name (.h, .hpp, .hxx) and a source file name (.cpp, .cxx, .cc).'),
      fixIncludes: l10n.t('Add the missing #include ({0})', '{0}'), evaluating: l10n.t('Effective values are evaluated by MSBuild.'),
      notEvaluated: l10n.t('MSBuild evaluation failed: the effective values are not shown.'), setupDone: l10n.t('Precompiled header set up: {0}', '{0}')
    },
    load: async () => {
      const state = await load();
      return { ...state, name, missing: missingIncludes(state) };
    },
    actions: {
      edit: (data: { scope: 'project' | 'file'; file?: string; configurations: string[]; values: Values }) =>
        cppEdit(explorer, solution, 'cppEditPch', project, data, [], l10n.t('Updating precompiled header settings...')),
      setup: async ({ header, source, includes, configurations }: { header?: string; source?: string; includes?: boolean; configurations: string[] }) => {
        const headerName = header || 'pch.h';
        const sourceName = source || `${path.basename(headerName, path.extname(headerName))}.cpp`;
        const headerPath = path.resolve(directory, headerName);
        const sourcePath = path.resolve(directory, sourceName);
        let targets: string[] = [];
        if (includes) {
          const state = await load();
          const relative = path.relative(directory, headerPath).replace(/\//g, '\\');
          const sources = new Set(state.configurations.flatMap(c => c.files.filter(f => !isC(f.path, f.evaluated ?? f.literal)).map(f => f.path)));
          targets = [...sources].filter(file => lower(file) !== lower(sourcePath) && lower(file) !== lower(headerPath))
            .filter(file => {
              const text = read(file);
              return text !== undefined && needsPchInclude(text, relative);
            });
        }
        await cppEdit(explorer, solution, 'cppSetupPch', project, { header: headerName, source: sourceName, includes: targets, configurations },
          [headerPath, sourcePath, ...targets], l10n.t('Setting up the precompiled header...'));
        return { header: headerPath, source: sourcePath, includes: targets };
      },
      // Adds `#include "<header>"` at the top of the files that use the PCH without including it.
      fixIncludes: async ({ header, files }: { header: string; files: string[] }) => {
        await cppEdit(explorer, solution, 'cppSetupPch', project, { header, includes: files, includesOnly: true }, files,
          l10n.t('Adding #include directives...'));
        return files.length;
      },
      diagnose: async () => void await openPchDiagnostics(explorer, solution, project),
      open: ({ file }: { file: string }) => openFile(file),
      refresh: () => explorer.refresh()
    },
    free: ['open', 'refresh', 'diagnose']
  });
}

export interface PchDiagnosticsState {
  project: string;
  name: string;
  configurations: string[];
  diagnostics: CppDiagnostic[];
  evaluated: boolean;
}

/** Runs the analysis of a project and publishes the result to the Problems view. */
export async function diagnosePch(explorer: SolutionExplorer, solution: string, project: string): Promise<PchDiagnosticsState> {
  const state = await cppRead<PchState>(explorer, solution, 'cppPch', project);
  const diagnostics = analyzePch(pchInput(state));
  publish('pch', project, diagnostics);
  return {
    project, name: projectName(project), configurations: state.configurations.map(c => c.name), diagnostics,
    evaluated: state.configurations.every(c => !!c.evaluated)
  };
}

export async function openPchDiagnostics(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `cppPchDiagnostics:${lower(project)}`;
  const existing = reveal(key);
  if (existing) {
    await existing.reload();
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  return Window.open(key, l10n.t('PCH Diagnostics - {0}', name), explorer, {
    page: 'cppPchDiagnostics',
    strings: {
      title: l10n.t('PCH Diagnostics - {0}', name), errors: l10n.t('Errors'), warnings: l10n.t('Warnings'), messages: l10n.t('Messages'),
      code: l10n.t('Code'), description: l10n.t('Description'), file: l10n.t('File'), line: l10n.t('Line'), configurations: l10n.t('Configurations'),
      all: l10n.t('all'), refresh: l10n.t('Analyze Again'), manager: l10n.t('Precompiled Headers...'), noProblems: l10n.t('No precompiled header problem found.'),
      notEvaluated: l10n.t('MSBuild evaluation failed for some configurations: their literal settings were analyzed.'),
      summary: l10n.t('{0} configuration(s) analyzed.', '{0}')
    },
    load: () => diagnosePch(explorer, solution, project),
    actions: {
      open: ({ file, line }: { file: string; line?: number }) => openFile(file, line ?? 0),
      refresh: () => undefined,
      manager: async () => void await openPrecompiledHeaders(explorer, solution, project)
    },
    free: ['open', 'refresh', 'manager']
  });
}
