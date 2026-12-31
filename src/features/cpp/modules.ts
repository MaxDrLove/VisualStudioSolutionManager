// C++ Modules: module interface units, partitions and implementation units of a C++ project (export module X;),
// their imports as a module dependency view (build order, importers, header units), the module settings per
// configuration (C++ Language Standard, Scan Sources for Module Dependencies, Build ISO C++23 Standard Library
// Modules...), Compile As per source and "New Module Interface Unit" (.ixx). Diagnostics also go to the Problems view.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CppDiagnostic, moduleGraph, ModuleGraph, ModuleUnit, parseModuleUnit } from '../../core/CppAnalysis';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { cppEdit, cppRead, lower, openFile, projectName, publish, reveal } from './common';

type Values = Record<string, string | null | undefined>;

interface ModulesData {
  project: string;
  directory: string;
  configurations: {
    name: string;
    literal: Values;
    evaluated: Values | null;
    toolset?: string | null;
    files: { path: string; type: string; compileAs: string | null }[];
    evaluatedCompileAs?: Record<string, string | null> | null;
  }[];
}

export interface ModulesState {
  project: string;
  name: string;
  directory: string;
  configurations: {
    name: string;
    literal: Values;
    evaluated: Values | null;
    toolset?: string | null;
    sources: { path: string; type: string; compileAs: string | null; evaluatedCompileAs: string | null; unit: ModuleUnit }[];
    graph: ModuleGraph;
  }[];
  diagnostics: CppDiagnostic[];
}

// Sources that can hold module declarations or imports.
const SOURCE = /\.(ixx|cppm|mpp|mxx|cxxm|ccm|c\+\+m|cpp|cxx|cc|c\+\+|h|hpp|hxx|hh)$/i;

export async function loadModules(explorer: SolutionExplorer, solution: string, project: string): Promise<ModulesState> {
  const data = await cppRead<ModulesData>(explorer, solution, 'cppModules', project);
  const units = new Map<string, ModuleUnit>();
  const unitOf = (file: string) => {
    const key = lower(file);
    let unit = units.get(key);
    if (!unit) {
      let text = '';
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        // Missing files have no declarations.
      }
      units.set(key, unit = parseModuleUnit(text));
    }
    return unit;
  };
  const merged = new Map<string, CppDiagnostic>();
  const configurations = data.configurations.map(configuration => {
    const evaluatedCompileAs = new Map(Object.entries(configuration.evaluatedCompileAs ?? {}).map(([file, value]) => [lower(file), value]));
    const sources = configuration.files.filter(file => file.type === 'ClCompile' && SOURCE.test(file.path) || file.type === 'ClInclude' && evaluatedCompileAs.has(lower(file.path)))
      .map(file => ({
        ...file,
        evaluatedCompileAs: evaluatedCompileAs.get(lower(file.path)) ?? file.compileAs,
        unit: unitOf(file.path)
      }));
    const settings = configuration.evaluated ?? configuration.literal;
    const graph = moduleGraph(sources.filter(s => s.type === 'ClCompile').map(s => ({ path: s.path, compileAs: s.evaluatedCompileAs, unit: s.unit })), {
      languageStandard: settings.LanguageStandard, scanSourceForModuleDependencies: settings.ScanSourceForModuleDependencies,
      buildStlModules: settings.BuildStlModules, configuration: configuration.name
    });
    for (const diagnostic of graph.diagnostics) {
      const id = `${diagnostic.code}\0${lower(diagnostic.file)}\0${diagnostic.line}\0${diagnostic.message}`;
      const existing = merged.get(id);
      if (existing) existing.configurations.push(configuration.name);
      else merged.set(id, { ...diagnostic, configurations: [...diagnostic.configurations] });
    }
    return { name: configuration.name, literal: configuration.literal, evaluated: configuration.evaluated, toolset: configuration.toolset, sources, graph };
  });
  const order = { error: 0, warning: 1, info: 2 };
  const diagnostics = [...merged.values()].sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  publish('modules', project, diagnostics);
  return { project, name: projectName(project), directory: data.directory, configurations, diagnostics };
}

export async function openModules(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `cppModules:${lower(project)}`;
  const existing = reveal(key);
  if (existing) return existing;
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  const edit = (data: Record<string, unknown>, files: string[] = []) =>
    cppEdit<{ success: true; path?: string }>(explorer, solution, 'cppEditModules', project, data, files, l10n.t('Updating C++ module settings...'));
  return Window.open(key, l10n.t('C++ Modules - {0}', name), explorer, {
    page: 'cppModules',
    strings: {
      title: l10n.t('C++ Modules - {0}', name), configuration: l10n.t('Configuration'), all: l10n.t('All Configurations'),
      modules: l10n.t('Modules'), sources: l10n.t('Sources'), settings: l10n.t('Settings'), problems: l10n.t('Problems'),
      newModule: l10n.t('New Module Interface Unit...'), refresh: l10n.t('Refresh'), open: l10n.t('Open'),
      languageStandard: l10n.t('C++ Language Standard'), scan: l10n.t('Scan Sources for Module Dependencies'),
      buildStl: l10n.t('Build ISO C++23 Standard Library Modules'), enableModules: l10n.t('Enable Experimental C++ Standard Library Modules'),
      translate: l10n.t('Translate Includes to Imports'), compileAs: l10n.t('Compile As'), file: l10n.t('File'), kind: l10n.t('Unit'),
      module: l10n.t('Module'), imports: l10n.t('Imports'), importedBy: l10n.t('Imported by'), partitions: l10n.t('Partitions'),
      implementations: l10n.t('Implementation units'), primary: l10n.t('Primary interface'), buildOrder: l10n.t('Build order'),
      headerUnits: l10n.t('Header units'), none: l10n.t('(none)'), noModules: l10n.t('No module declared in this project.'),
      noProblems: l10n.t('No problem found.'), effective: l10n.t('Effective'), toolset: l10n.t('Platform Toolset'),
      interface: l10n.t('Interface'), interfacePartition: l10n.t('Interface partition'), internalPartition: l10n.t('Internal partition'),
      implementation: l10n.t('Implementation'), plain: l10n.t('—'), yes: l10n.t('Yes'), no: l10n.t('No'),
      default: l10n.t('Default'), cpp14: l10n.t('ISO C++14 Standard (/std:c++14)'), cpp17: l10n.t('ISO C++17 Standard (/std:c++17)'),
      cpp20: l10n.t('ISO C++20 Standard (/std:c++20)'), cpp23: l10n.t('ISO C++23 Standard (/std:c++23)'), latest: l10n.t('Preview - Features from the Latest C++ Working Draft (/std:c++latest)'),
      compileDefault: l10n.t('Default'), compileC: l10n.t('Compile as C Code (/TC)'), compileCpp: l10n.t('Compile as C++ Code (/TP)'),
      compileModule: l10n.t('Compile as C++ Module Code (/interface)'), compilePartition: l10n.t('Compile as C++ Module Internal Partition (/internalPartition)'),
      compileHeaderUnit: l10n.t('Compile as C++ Header Unit (/exportHeader)'), newTitle: l10n.t('New Module Interface Unit'),
      moduleName: l10n.t('Module name (name or name:partition)'), fileName: l10n.t('File'), setStandard: l10n.t('Set C++ Language Standard to ISO C++20 when older'),
      create: l10n.t('Add'), invalidModule: l10n.t('Enter a module name such as math or math.core:part.'),
      created: l10n.t('{0} created.', '{0}'), line: l10n.t('Line'), code: l10n.t('Code'), description: l10n.t('Description'), configurations: l10n.t('Configurations')
    },
    load: () => loadModules(explorer, solution, project),
    actions: {
      settings: ({ configurations, values }: { configurations: string[]; values: Values }) => edit({ operation: 'settings', configurations, values }),
      compileAs: ({ file, value, configurations }: { file: string; value: string | null; configurations: string[] }) =>
        edit({ operation: 'compileAs', file, value, configurations }),
      newModule: async ({ name: module, file, standard, configurations }: { name: string; file?: string; standard?: string; configurations: string[] }) => {
        const target = path.resolve(directory, file || `${module.replace(':', '-')}.ixx`);
        const result = await edit({ operation: 'newModule', name: module, file: target, standard, configurations }, [target]);
        if (result.path) await openFile(result.path);
        return result.path;
      },
      open: ({ file, line }: { file: string; line?: number }) => openFile(file, line ?? 0),
      refresh: () => explorer.refresh()
    },
    free: ['open', 'refresh']
  });
}
