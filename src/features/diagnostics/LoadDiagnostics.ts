// Project Load Diagnostics window (solution or project): how each project of the solution loads, like Visual Studio's
// project system diagnostics. The project list shows the load status, evaluation time, SDKs, evaluation errors and
// restore state of every project (analyzed in the background); the selected project shows its SDK resolution and
// global.json, the MSBuild instance and toolset, the import chain with conditions, the evaluation messages with
// navigation, the restore state and the suggested fixes.
import * as path from 'node:path';
import { buildRunner } from '../../builds';
import { DiagnosticEnvironment, globalJsonStatus, LoadResult, loadSuggestions, restoreStatus } from '../../core/Diagnostics';
import { l10n } from '../../core/l10n';
import { ProjectInfo } from '../../core/SolutionParser';
import { errorText } from '../../ui';
import { configurationLabel, isUnloaded, SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { downloadSdk, openLocation, request } from './common';

type Status = 'notAnalyzed' | 'pending' | 'analyzing' | 'loaded' | 'partial' | 'failed' | 'error' | 'unloaded' | 'missing' | 'unsupported' | 'shared';

interface Row {
  path: string;
  name: string;
  status: Status;
  loadable: boolean;
  evaluationMs: number | null;
  totalMs: number | null;
  errors: number;
  warnings: number;
  restore: string | null;
  sdks: string;
  message: string | null;
}

const sessions = new Map<string, { show: (project?: string) => Promise<void>; window: Window }>();

/** Opens (or reveals) the window of a solution; with a project, selects and analyzes that project only. */
export async function openLoadDiagnostics(explorer: SolutionExplorer, solution: string, project?: string): Promise<Window> {
  const key = `loadDiagnostics:${solution.toLowerCase()}`;
  const existing = sessions.get(key);
  if (existing && Window.all.get(key) === existing.window) {
    existing.window.panel?.reveal();
    await existing.show(project);
    return existing.window;
  }
  if (!await explorer.approve(solution)) throw new Error(l10n.t('Operation cancelled.'));

  const lower = (file: string) => file.toLowerCase();
  const results = new Map<string, LoadResult>();
  const failures = new Map<string, string>();
  const running = new Set<string>();
  const queue: string[] = [];
  let selected = project;
  let environment: DiagnosticEnvironment | undefined;
  let environmentError: string | undefined;
  let window: Window;

  const status = (entry: ProjectInfo, unloaded: boolean): Status => {
    if (!entry.exists) return 'missing';
    if (!entry.supported || /[\\/]$/.test(entry.path)) return 'unsupported';
    if (/\.shproj$/i.test(entry.path)) return 'shared';
    if (unloaded) return 'unloaded';
    const k = lower(entry.path);
    if (running.has(k)) return 'analyzing';
    const result = results.get(k);
    if (result) return result.inspection.status as Status;
    if (failures.has(k)) return 'error';
    return queue.includes(k) ? 'pending' : 'notAnalyzed';
  };

  const analyze = async (file: string) => {
    const k = lower(file);
    running.add(k);
    try {
      if (!await explorer.approve(file)) throw new Error(l10n.t('Operation cancelled.'));
      results.set(k, await request<LoadResult>(explorer, solution, 'loadDiagnostics', { project: file }));
      failures.delete(k);
    } catch (error) {
      results.delete(k);
      failures.set(k, errorText(error));
    } finally {
      running.delete(k);
    }
  };

  const loadEnvironment = async () => {
    try {
      environment = await request<DiagnosticEnvironment>(explorer, solution, 'diagnosticEnvironment');
      environmentError = undefined;
    } catch (error) {
      environmentError = errorText(error);
    }
  };

  // Analyzes the queued projects one at a time in the background, refreshing the window after each one.
  let pumping = false;
  const pump = async () => {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length && !window.closed) {
        const next = queue[0];
        await analyze(next);
        queue.shift();
        void window.reload();
      }
    } finally {
      pumping = false;
    }
  };

  const loadable = async () => {
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    return info.projects.filter(p => p.exists && p.supported && !/\.shproj$/i.test(p.path) && !isUnloaded(settings, p)).map(p => p.path);
  };

  const enqueue = (files: string[]) => {
    for (const file of files) if (!queue.includes(lower(file))) queue.push(lower(file));
    void pump();
  };

  const load = async () => {
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    const rows: Row[] = info.projects.map(entry => {
      const result = results.get(lower(entry.path));
      const state = status(entry, isUnloaded(settings, entry));
      const messages = result?.inspection.messages ?? [];
      return {
        path: entry.path, name: entry.name, status: state,
        loadable: !['missing', 'unsupported', 'shared', 'unloaded'].includes(state),
        evaluationMs: result ? result.inspection.evaluationMs : null, totalMs: result ? result.totalMs : null,
        errors: messages.filter(m => m.severity === 'error').length + (result?.restore.messages.filter(m => m.severity === 'error').length ?? 0),
        warnings: messages.filter(m => m.severity === 'warning').length + (result?.restore.messages.filter(m => m.severity === 'warning').length ?? 0),
        restore: result ? restoreStatus(result.restore) : null,
        sdks: result ? result.inspection.sdks.map(s => s.version ? `${s.name}/${s.version}` : s.name).join(', ') : '',
        message: failures.get(lower(entry.path)) ?? null
      };
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!selected || !rows.some(r => lower(r.path) === lower(selected!))) selected = rows.find(r => r.loadable)?.path ?? rows[0]?.path;
    const current = selected ? results.get(lower(selected)) : undefined;
    const installed = environment?.sdks.map(s => s.version) ?? [];
    return {
      solution: path.basename(solution),
      configuration: configurationLabel(info.active),
      projects: rows,
      selected: selected ?? null,
      analyzing: running.size > 0 || queue.length > 0,
      details: current ?? null,
      failure: selected ? failures.get(lower(selected)) ?? null : null,
      suggestions: current ? loadSuggestions(current, installed) : [],
      globalJson: current?.globalJson ? globalJsonStatus(current.globalJson, installed) ?? null : null,
      restoreStatus: current ? restoreStatus(current.restore) : null,
      environment: environment ?? null,
      environmentError: environmentError ?? null
    };
  };

  const show = async (target?: string) => {
    if (target) {
      selected = target;
      if (!results.has(lower(target)) && !running.has(lower(target))) enqueue([target]);
    } else {
      enqueue(await loadable());
    }
    await window.reload();
  };

  window = Window.open(key, l10n.t('Project Load Diagnostics — {0}', path.basename(solution)), explorer, {
    page: 'loadDiagnostics',
    strings: {
      title: l10n.t('Project Load Diagnostics'), projects: l10n.t('Projects'), project: l10n.t('Project'), status: l10n.t('Status'),
      evaluation: l10n.t('Evaluation'), total: l10n.t('Total'), sdks: l10n.t('SDKs'), errors: l10n.t('Errors'), warnings: l10n.t('Warnings'),
      restore: l10n.t('Restore'), analyzeAll: l10n.t('Analyze All Projects'), reanalyze: l10n.t('Reanalyze'), analyzing: l10n.t('Analyzing...'),
      overview: l10n.t('Overview'), imports: l10n.t('Imports'), messages: l10n.t('Messages'), environment: l10n.t('Environment'),
      suggestions: l10n.t('Suggested Fixes'), noSuggestions: l10n.t('No problem found: the project loads and is restored.'),
      configuration: l10n.t('Configuration'), language: l10n.t('Language'), sdkStyle: l10n.t('SDK-style project'), yes: l10n.t('Yes'), no: l10n.t('No'),
      engine: l10n.t('Evaluated by'), msbuild: l10n.t('MSBuild'), toolset: l10n.t('Tools version'), vsVersion: l10n.t('Visual Studio version'),
      netSdk: l10n.t('.NET SDK used by MSBuild'), cliSdk: l10n.t('.NET SDK selected by dotnet'), globalJson: l10n.t('global.json'),
      noGlobalJson: l10n.t('No global.json: the latest installed SDK is used.'), resolvedSdks: l10n.t('Resolved MSBuild project SDKs'),
      name: l10n.t('Name'), version: l10n.t('Version'), location: l10n.t('Location'), frameworks: l10n.t('Target frameworks'),
      platformToolset: l10n.t('C++ toolset'), windowsSdk: l10n.t('Windows SDK'), assetsFile: l10n.t('Restore output'), lastRestore: l10n.t('Last restore'),
      restoreStyle: l10n.t('Restore style'), missingFrameworks: l10n.t('Frameworks not restored'), newerInputs: l10n.t('Changed since the last restore'),
      missingPackages: l10n.t('Missing package files'), restoreResult: l10n.t('Last restore result'), succeeded: l10n.t('Succeeded'), failed: l10n.t('Failed'),
      packagesConfig: l10n.t('packages.config'), restoreMessages: l10n.t('NuGet messages'), noMessages: l10n.t('No errors or warnings.'),
      importer: l10n.t('Imported by'), condition: l10n.t('Condition'), showSkipped: l10n.t('Show imports skipped by their condition'),
      importStatus_project: l10n.t('Project'), importStatus_imported: l10n.t('Imported'), importStatus_condition: l10n.t('Condition is false'),
      importStatus_noMatch: l10n.t('No file matches'), importStatus_empty: l10n.t('Empty path'), importStatus_missing: l10n.t('Not imported'),
      importsHint: l10n.t('{0} imported files, {1} skipped. Directory.Build.props/targets, Directory.Packages.props and SDK imports are highlighted.'),
      noImportEvents: l10n.t('Imports skipped by their condition are not available for this evaluation.'),
      filter: l10n.t('Filter'), code: l10n.t('Code'), message: l10n.t('Message'), file: l10n.t('File'), severity: l10n.t('Severity'),
      installedSdks: l10n.t('Installed .NET SDKs'), msbuildInstances: l10n.t('MSBuild instances'), inProcess: l10n.t('.NET SDK MSBuild (in-process)'),
      native: l10n.t('Visual Studio MSBuild'), frameworkPacks: l10n.t('.NET Framework targeting packs'), toolsets: l10n.t('C++ toolsets'),
      windowsSdks: l10n.t('Windows SDKs'), platforms: l10n.t('C++ platforms'), notFound: l10n.t('Not found'),
      status_notAnalyzed: l10n.t('Not analyzed'), status_pending: l10n.t('Pending'), status_analyzing: l10n.t('Analyzing...'),
      status_loaded: l10n.t('Loaded'), status_partial: l10n.t('Loaded with errors'), status_failed: l10n.t('Load failed'), status_error: l10n.t('Error'),
      status_unloaded: l10n.t('Unloaded'), status_missing: l10n.t('Missing'), status_unsupported: l10n.t('Not an MSBuild project'), status_shared: l10n.t('Shared project'),
      restore_ok: l10n.t('Up to date'), restore_missing: l10n.t('Not restored'), restore_outdated: l10n.t('Out of date'), restore_failed: l10n.t('Failed'),
      restore_none: l10n.t('Not used'), selectProject: l10n.t('Select a project to see how it loads.'), ms: l10n.t('{0} ms'), seconds: l10n.t('{0} s'),
      openFile: l10n.t('Open'), notLoadable: l10n.t('This project is not evaluated: {0}.'), severity_error: l10n.t('Error'),
      severity_warning: l10n.t('Warning'), severity_info: l10n.t('Message'), close: l10n.t('Close')
    },
    load,
    actions: {
      select: async ({ project: file }: { project: string }) => {
        selected = file;
        if (!results.has(lower(file)) && !failures.has(lower(file)) && !running.has(lower(file))) {
          const row = (await load()).projects.find(r => lower(r.path) === lower(file));
          if (row?.loadable) await analyze(file);
        }
      },
      analyze: async ({ project: file }: { project: string }) => {
        await analyze(file);
      },
      analyzeAll: async () => {
        await loadEnvironment();
        for (const file of await loadable()) await analyze(file);
      },
      restore: async ({ project: file }: { project: string }) => {
        if (!buildRunner) throw new Error(l10n.t('Builds are not available.'));
        if (await buildRunner(solution, file, 'Restore')) await analyze(file);
      },
      open: ({ file, line, column }: { file: string; line?: number; column?: number }) => openLocation(file, line, column),
      download: async () => { await downloadSdk(); },
      close: () => CLOSE
    },
    free: ['select', 'analyze', 'analyzeAll', 'open', 'download', 'close']
  });
  sessions.set(key, { show, window });
  window.panel?.onDidDispose(() => {
    if (sessions.get(key)?.window === window) sessions.delete(key);
    queue.length = 0;
  });
  void loadEnvironment().then(() => window.reload());
  await show(project);
  return window;
}
