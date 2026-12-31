// C/C++ IntelliSense from the project systems, like in Visual Studio: MS Solution Manager registers with the C/C++
// extension (ms-vscode.cpptools) as a custom configuration provider (documented vscode-cpptools API, version 6), so the
// include paths, defines, language standard, compiler and Windows SDK of
// - Visual C++ projects (.vcxproj) of the solutions: MSBuild evaluation for the active solution configuration,
// - CMake folder projects: File API compile groups of the selected configuration,
// drive IntelliSense. The C/C++ extension asks once per folder whether to use MS Solution Manager
// (C_Cpp.default.configurationProvider, which stores the extension id drlove.drlove-solution-manager).
// Configurations are computed on demand and cached; the C/C++ extension is notified when project files, the active
// configuration or a CMake configure change them. drlove.cppIntelliSense = false unregisters the provider.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { FolderProject, readCMakeCache } from './core/BuildSystems';
import {
  BrowseConfiguration, browseConfiguration, cmakeIndex, fileKey, isNativeSource, msvcConfiguration, MsvcProject, msvcProperties, SourceFileConfiguration
} from './core/IntelliSense';
import { evaluateProperties } from './core/SolutionParser';
import { FolderProjects } from './views/FolderProjects';
import { configurationLabel, isUnloaded, SolutionExplorer } from './views/SolutionExplorer';

// Interfaces of the vscode-cpptools API (https://github.com/microsoft/vscode-cpptools-api) used here.
interface CppToolsApi extends vscode.Disposable {
  registerCustomConfigurationProvider(provider: CustomConfigurationProvider): void;
  notifyReady(provider: CustomConfigurationProvider): void;
  didChangeCustomConfiguration(provider: CustomConfigurationProvider): void;
  didChangeCustomBrowseConfiguration(provider: CustomConfigurationProvider): void;
}
interface CustomConfigurationProvider extends vscode.Disposable {
  readonly name: string;
  readonly extensionId: string;
  canProvideConfiguration(uri: vscode.Uri, token?: vscode.CancellationToken): Thenable<boolean>;
  provideConfigurations(uris: vscode.Uri[], token?: vscode.CancellationToken): Thenable<{ uri: vscode.Uri; configuration: SourceFileConfiguration }[]>;
  canProvideBrowseConfiguration(token?: vscode.CancellationToken): Thenable<boolean>;
  provideBrowseConfiguration(token?: vscode.CancellationToken): Thenable<BrowseConfiguration | null>;
  canProvideBrowseConfigurationsPerFolder(token?: vscode.CancellationToken): Thenable<boolean>;
  provideFolderBrowseConfiguration(uri: vscode.Uri, token?: vscode.CancellationToken): Thenable<BrowseConfiguration | null>;
}

const cpptools = 'ms-vscode.cpptools';
const apiVersion = 6;
// Project files and MSBuild imports whose changes alter the evaluated compiler settings (build outputs excluded).
const projectFiles = '**/*.{vcxproj,props,targets}';
const outputs = /[\\/](bin|obj|\.vs|\.git|node_modules|vcpkg_installed)[\\/]/i;

/** Configurations of the files of one project. */
interface ProjectEntry {
  /** Source folder of the project. */
  directory: string;
  /** Configuration of each file of the project (key: fileKey). */
  files: Map<string, SourceFileConfiguration>;
  /** Configuration of the other C++ files of the project folder (headers), and of its other C files. */
  fallback?: SourceFileConfiguration;
  fallbackC?: SourceFileConfiguration;
}

type Candidate = { kind: 'cmake'; project: FolderProject; directory: string } | { kind: 'msbuild'; solution: string; project: string; directory: string };

const inside = (file: string, directory: string) => {
  const relative = path.relative(directory, file);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** The custom configuration provider (see the header of this file). */
export class CppConfigurations implements CustomConfigurationProvider {
  readonly name = 'MS Solution Manager';
  private readonly entries = new Map<string, Promise<ProjectEntry | undefined>>();
  private readonly resolved = new Map<string, ProjectEntry>();
  /** Content signature of the CMake project entries served so far (key: fileKey of the project folder). */
  private readonly signatures = new Map<string, string>();
  private projects?: Promise<{ solution: string; project: string }[]>;
  /** Visual C++ projects of the solutions with their active configurations, when MSBuild configurations were served. */
  private snapshot?: string;

  constructor(readonly extensionId: string, private readonly explorer: SolutionExplorer, private readonly folders: FolderProjects,
    private readonly notify: (browse: boolean) => void) {}

  async canProvideConfiguration(uri: vscode.Uri): Promise<boolean> {
    return uri.scheme === 'file' && !!await this.configuration(uri.fsPath).catch(() => undefined);
  }

  async provideConfigurations(uris: vscode.Uri[], token?: vscode.CancellationToken): Promise<{ uri: vscode.Uri; configuration: SourceFileConfiguration }[]> {
    const items: { uri: vscode.Uri; configuration: SourceFileConfiguration }[] = [];
    for (const uri of uris) {
      if (token?.isCancellationRequested) break;
      const configuration = uri.scheme === 'file' ? await this.configuration(uri.fsPath).catch(() => undefined) : undefined;
      if (configuration) items.push({ uri, configuration });
    }
    return items;
  }

  async canProvideBrowseConfiguration(): Promise<boolean> {
    return true;
  }

  /** Source folders and include paths of the projects whose configurations were computed (the list grows on demand). */
  async provideBrowseConfiguration(): Promise<BrowseConfiguration | null> {
    const entries = [...this.resolved.values()];
    const configurations = entries.flatMap(entry => [entry.fallback, entry.fallbackC, ...entry.files.values()].filter(Boolean) as SourceFileConfiguration[]);
    return browseConfiguration(new Set(configurations), entries.map(entry => entry.directory)) ?? null;
  }

  async canProvideBrowseConfigurationsPerFolder(): Promise<boolean> {
    return false;
  }

  async provideFolderBrowseConfiguration(): Promise<BrowseConfiguration | null> {
    return null;
  }

  dispose(): void {
    this.entries.clear();
    this.resolved.clear();
  }

  /** Whether the workspace has projects to configure: CMake folder projects or Visual C++ projects in its solutions. */
  async hasProjects(): Promise<boolean> {
    return (await this.folders.all()).some(project => project.buildSystem === 'cmake') || (await this.vcxprojects()).length > 0;
  }

  /**
   * Configuration of a C/C++ file: of the project that lists it (the deepest project folder first, then the projects
   * already read, for sources outside their folder), else the fallback of the deepest project folder that contains it.
   */
  async configuration(file: string): Promise<SourceFileConfiguration | undefined> {
    if (!isNativeSource(file) || !vscode.workspace.isTrusted) return undefined;
    const key = fileKey(file);
    const owners: ProjectEntry[] = [];
    for (const candidate of await this.candidates(file)) {
      const entry = await this.entry(candidate);
      if (!entry) continue;
      const exact = entry.files.get(key);
      if (exact) return exact;
      owners.push(entry);
    }
    for (const entry of this.resolved.values()) {
      const exact = entry.files.get(key);
      if (exact) return exact;
    }
    const owner = owners[0];
    return owner && (/\.c$/i.test(file) ? owner.fallbackC ?? owner.fallback : owner.fallback);
  }

  /** CMake and Visual C++ projects whose folder contains the file, the deepest first; only trusted, workspace projects. */
  private async candidates(file: string): Promise<Candidate[]> {
    const list: Candidate[] = [];
    for (const project of await this.folders.all())
      if (project.buildSystem === 'cmake' && inside(file, project.directory)) list.push({ kind: 'cmake', project, directory: project.directory });
    for (const { solution, project } of await this.vcxprojects())
      if (inside(file, path.dirname(project)) && vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project)))
        list.push({ kind: 'msbuild', solution, project, directory: path.dirname(project) });
    return list.sort((a, b) => b.directory.length - a.directory.length);
  }

  /** Loaded Visual C++ projects of the workspace solutions (the current solution first: it decides the configuration of shared projects). */
  private vcxprojects(): Promise<{ solution: string; project: string }[]> {
    this.projects ??= (async () => {
      const found = new Map<string, { solution: string; project: string }>();
      const solutions = await this.explorer.solutions();
      const current = this.explorer.current;
      for (const solution of [...solutions].sort((a, b) => Number(b === current) - Number(a === current))) {
        const info = await this.explorer.info(solution).catch(() => undefined);
        if (!info) continue;
        const settings = this.explorer.settings(solution);
        for (const project of info.projects)
          if (/\.vcxproj$/i.test(project.path) && project.exists && !isUnloaded(settings, project) && !found.has(fileKey(project.path)))
            found.set(fileKey(project.path), { solution, project: project.path });
      }
      return [...found.values()];
    })();
    return this.projects;
  }

  private entryKey(candidate: Candidate): string {
    if (candidate.kind === 'cmake') return `cmake\0${fileKey(candidate.directory)}`;
    const active = this.explorer.settings(candidate.solution).active;
    return `msbuild\0${candidate.solution}\0${fileKey(candidate.project)}\0${active ? configurationLabel(active) : ''}`;
  }

  private entry(candidate: Candidate): Promise<ProjectEntry | undefined> {
    const key = this.entryKey(candidate);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = (candidate.kind === 'cmake' ? this.cmakeEntry(candidate.project) : this.msbuildEntry(candidate.solution, candidate.project))
        .catch(error => {
          console.warn(`MS IntelliSense: ${candidate.kind === 'cmake' ? candidate.directory : candidate.project}: ${error instanceof Error ? error.message : error}`);
          return undefined;
        })
        .then(result => {
          if (this.entries.get(key) !== entry) return result;
          if (result) {
            const known = this.resolved.has(key);
            this.resolved.set(key, result);
            // The C/C++ extension stops waiting for slow answers (first MSBuild evaluation): it asks again once notified.
            if (!known) this.notify(false);
          }
          if (candidate.kind === 'cmake') this.signatures.set(fileKey(candidate.directory), signature(result));
          return result;
        });
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Configurations of a CMake project for its selected configuration (File API compile groups), once configured. */
  private async cmakeEntry(project: FolderProject): Promise<ProjectEntry | undefined> {
    const list = await this.folders.targets(project);
    if (!list.configured || !list.targets.length) return undefined;
    const cache = list.buildDirectory ? readCMakeCache(list.buildDirectory) : undefined;
    const index = cmakeIndex(list.targets, list.compilers, { windowsSdkVersion: cache?.CMAKE_VS_WINDOWS_TARGET_PLATFORM_VERSION || undefined });
    if (!index.files.size) return undefined;
    const c = [...index.files.values()].find(configuration => /^(c|gnu)\d/.test(configuration.standard ?? ''));
    return { directory: project.directory, files: index.files, fallback: index.fallback, fallbackC: c };
  }

  /** Configurations of a Visual C++ project for the active configuration of its solution (MSBuild evaluation). */
  private async msbuildEntry(solution: string, project: string): Promise<ProjectEntry | undefined> {
    const evaluation = await evaluateProperties(solution, project, this.explorer.settings(solution), msvcProperties);
    const model: MsvcProject = { directory: path.dirname(project), properties: evaluation.properties, clCompile: evaluation.definitions.ClCompile ?? {} };
    const checked = new Map<string, boolean>();
    const exists = (file: string) => {
      let result = checked.get(file);
      if (result === undefined) checked.set(file, result = fs.existsSync(file));
      return result;
    };
    const cpp = msvcConfiguration(model, 'file.cpp', { exists });
    const c = msvcConfiguration(model, 'file.c', { exists });
    const files = new Map<string, SourceFileConfiguration>();
    for (const file of evaluation.files)
      if (isNativeSource(file.path)) files.set(fileKey(file.path), /\.c$/i.test(file.path) ? c : cpp);
    this.snapshot ??= await this.projectsSnapshot();
    return { directory: model.directory, files, fallback: cpp, fallbackC: c };
  }

  /** Visual C++ projects and the active configuration of their solutions. */
  private async projectsSnapshot(): Promise<string> {
    const list = await this.vcxprojects();
    return JSON.stringify(list.map(({ solution, project }) => {
      const active = this.explorer.settings(solution).active;
      return [solution, project, active ? configurationLabel(active) : ''];
    }));
  }

  /**
   * After a refresh of the solutions: when their Visual C++ projects or active configurations changed, the MSBuild
   * configurations are computed again.
   */
  async solutionsChanged(): Promise<void> {
    this.projects = undefined;
    if (this.snapshot === undefined) return;
    const snapshot = await this.projectsSnapshot();
    if (snapshot === this.snapshot) return;
    this.snapshot = snapshot;
    this.forget('msbuild');
    this.notify(false);
  }

  /** A project file or MSBuild import changed: the MSBuild configurations are computed again. */
  projectFilesChanged(): void {
    if (![...this.entries.keys()].some(key => key.startsWith('msbuild\0'))) return;
    this.forget('msbuild');
    this.notify(false);
  }

  /** After a configure, build or configuration change of folder projects: notifies when served CMake configurations changed. */
  async foldersChanged(): Promise<void> {
    if (!this.signatures.size) return;
    const before = new Map(this.signatures);
    this.forget('cmake');
    let changed = false;
    for (const project of await this.folders.all()) {
      const key = fileKey(project.directory);
      if (project.buildSystem !== 'cmake' || !before.has(key)) continue;
      await this.entry({ kind: 'cmake', project, directory: project.directory });
      if (this.signatures.get(key) !== before.get(key)) changed = true;
    }
    if (changed) this.notify(false);
  }

  private forget(kind: Candidate['kind']): void {
    for (const key of [...this.entries.keys()])
      if (key.startsWith(`${kind}\0`)) {
        this.entries.delete(key);
        this.resolved.delete(key);
      }
    if (kind === 'cmake') this.signatures.clear();
  }
}

/** Content of a project entry, to detect changes of CMake configurations. */
function signature(entry: ProjectEntry | undefined): string {
  if (!entry) return '';
  const configurations = [...new Set(entry.files.values())];
  return JSON.stringify([[...entry.files].map(([file, configuration]) => `${file}:${configurations.indexOf(configuration)}`), configurations]);
}

/** Registers the provider with the C/C++ extension when it is installed and the workspace has Visual C++ or CMake projects. */
export function registerIntelliSense(context: vscode.ExtensionContext, explorer: SolutionExplorer, folders: FolderProjects): CppConfigurations {
  let api: CppToolsApi | undefined;
  let connecting = false;
  let timer: NodeJS.Timeout | undefined;
  let browse = false;
  let configurations = false;
  // Notifications are grouped: the C/C++ extension then asks again for the configurations of the open files.
  const notify = (browseOnly: boolean) => {
    browse = true;
    if (!browseOnly) configurations = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (api && configurations) api.didChangeCustomConfiguration(provider);
      if (api && browse) api.didChangeCustomBrowseConfiguration(provider);
      configurations = browse = false;
    }, 1000);
  };
  const provider = new CppConfigurations(context.extension.id, explorer, folders, notify);
  const enabled = () => vscode.workspace.getConfiguration('drlove').get<boolean>('cppIntelliSense', true);

  const connect = async () => {
    if (api || connecting || !enabled() || !vscode.workspace.isTrusted) return;
    const extension = vscode.extensions.getExtension<{ getApi?: (version: number) => CppToolsApi } | undefined>(cpptools);
    if (!extension) return;
    connecting = true;
    try {
      if (!await provider.hasProjects()) return;
      const exports = extension.isActive ? extension.exports : await extension.activate();
      const candidate = exports?.getApi?.(apiVersion);
      if (!candidate || api) return;
      api = candidate;
      api.registerCustomConfigurationProvider(provider);
      api.notifyReady(provider);
    } catch (error) {
      console.warn(`MS IntelliSense: the C/C++ extension API is not available: ${error instanceof Error ? error.message : error}`);
    } finally {
      connecting = false;
    }
  };
  const disconnect = () => {
    api?.dispose();
    api = undefined;
  };

  let refresh: NodeJS.Timeout | undefined;
  const watcher = vscode.workspace.createFileSystemWatcher(projectFiles);
  const changed = (uri: vscode.Uri) => {
    if (!outputs.test(uri.fsPath)) provider.projectFilesChanged();
  };
  watcher.onDidChange(changed, undefined, context.subscriptions);
  watcher.onDidCreate(changed, undefined, context.subscriptions);
  watcher.onDidDelete(changed, undefined, context.subscriptions);
  context.subscriptions.push(
    watcher,
    explorer.onDidChangeTreeData(() => {
      clearTimeout(refresh);
      refresh = setTimeout(() => {
        void provider.solutionsChanged();
        void connect();
      }, 1000);
    }),
    folders.onDidChangeTreeData(() => {
      void provider.foldersChanged();
      void connect();
    }),
    vscode.extensions.onDidChange(() => void connect()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void connect()),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('drlove.cppIntelliSense')) return;
      if (enabled()) void connect();
      else disconnect();
    }),
    provider,
    { dispose: () => {
      clearTimeout(timer);
      clearTimeout(refresh);
      disconnect();
    } }
  );
  void connect();
  return provider;
}
