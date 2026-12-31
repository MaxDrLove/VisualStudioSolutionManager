// Design-Time Build Inspector (project): the evaluation of a project as the IDE's design-time builds see it, for a
// solution configuration and target framework (properties with evaluated and unevaluated values, defining file:line
// and kind; items by type with metadata; item definitions; imports; targets with their dependencies), and "Run
// Design-Time Build", which runs the chosen design-time targets like Visual Studio (DesignTimeBuild=true,
// BuildingProject=false, SkipCompilerExecution=true) and shows their outputs, durations and errors.
import * as path from 'node:path';
import { Inspection } from '../../core/Diagnostics';
import { l10n } from '../../core/l10n';
import { errorText } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { openWithDesigner } from '../../windows/editors';
import { CLOSE, Window } from '../../windows/Window';
import { openLocation, request } from './common';

export interface DesignTimeEvaluation {
  project: string;
  name: string;
  configuration: { configurationName: string; platform: string };
  framework: string | null;
  frameworks: string[];
  candidates: string[];
  inspection: Inspection;
}

export interface DesignTimeBuild {
  project: string;
  log: string | null;
  exitCode: number;
  succeeded: boolean;
  duration: number;
  engine: string;
  commandLine: string;
  globals: [string, string][];
  targets: { name: string; id: number | null; ran: boolean; failed: boolean; duration: number | null; errors: number; warnings: number;
    outputs: { type: string; include: string; metadata: [string, string][] }[]; outputCount: number }[];
  executed: { id: number; name: string; duration: number | null; failed: boolean; file: string | null }[];
  messages: { severity: string; code: string | null; message: string; file: string | null; line: number; column: number }[];
  problem: string | null;
}

/** Opens (or reveals) the inspector of a project. */
export async function openDesignTimeInspector(explorer: SolutionExplorer, solution: string, project: string): Promise<Window> {
  const key = `designTime:${project.toLowerCase()}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
  const info = await explorer.info(solution);
  let scope = { configurationName: info.active.configurationName, platform: info.active.platform };
  let framework: string | null = null;
  const evaluations = new Map<string, Promise<DesignTimeEvaluation>>();
  let evaluation: DesignTimeEvaluation | undefined;
  let failure: string | undefined;
  let build: DesignTimeBuild | undefined;
  let buildFailure: string | undefined;

  const evaluate = async (refresh = false) => {
    const cacheKey = `${scope.configurationName}|${scope.platform}|${framework ?? ''}`;
    if (refresh) evaluations.delete(cacheKey);
    let pending = evaluations.get(cacheKey);
    if (!pending) {
      pending = request<DesignTimeEvaluation>(explorer, solution, 'designTimeEvaluate', { project, scope, data: { framework } });
      evaluations.set(cacheKey, pending);
      pending.catch(() => evaluations.delete(cacheKey));
    }
    try {
      evaluation = await pending;
      failure = undefined;
    } catch (error) {
      evaluation = undefined;
      failure = errorText(error);
    }
  };

  // The first evaluation runs in the background: the window shows "Evaluating..." meanwhile.
  let evaluating: Promise<void> | undefined;
  let window: Window;
  const load = async () => {
    const current = await explorer.info(solution);
    if (!evaluation && !failure && !evaluating) evaluating = evaluate().finally(() => { evaluating = undefined; void window.reload(); });
    return {
      project, name: path.basename(project), solution: path.basename(solution),
      configurations: current.buildTypes, platforms: current.platforms, scope, framework, evaluating: !!evaluating,
      evaluation: evaluation ?? null, failure: failure ?? null, build: build ?? null, buildFailure: buildFailure ?? null
    };
  };

  window = Window.open(key, l10n.t('Design-Time Build — {0}', path.basename(project)), explorer, {
    page: 'designTime',
    strings: {
      title: l10n.t('Design-Time Build Inspector'), configuration: l10n.t('Configuration'), platform: l10n.t('Platform'), framework: l10n.t('Target framework'),
      allFrameworks: l10n.t('(outer build: all target frameworks)'), refresh: l10n.t('Re-evaluate'), properties: l10n.t('Properties'), items: l10n.t('Items'),
      definitions: l10n.t('Item Definitions'), imports: l10n.t('Imports'), targets: l10n.t('Targets'), designTimeBuild: l10n.t('Design-Time Build'),
      filter: l10n.t('Search'), name: l10n.t('Name'), value: l10n.t('Value'), unevaluated: l10n.t('Unevaluated value'), definedIn: l10n.t('Defined in'),
      kind: l10n.t('Kind'), condition: l10n.t('Condition'), history: l10n.t('Previous definitions (overridden)'), include: l10n.t('Include'),
      metadata: l10n.t('Metadata'), type: l10n.t('Item type'), dependsOn: l10n.t('DependsOnTargets'), before: l10n.t('BeforeTargets'), after: l10n.t('AfterTargets'),
      inputs: l10n.t('Inputs'), outputs: l10n.t('Outputs'), returns: l10n.t('Returns'), tasks: l10n.t('Tasks'), showImported: l10n.t('Show imported'),
      showReserved: l10n.t('Show global, environment and reserved properties'), kind_project: l10n.t('Project'), kind_imported: l10n.t('Imported'),
      kind_global: l10n.t('Global'), kind_environment: l10n.t('Environment'), kind_reserved: l10n.t('Reserved'), kind_toolset: l10n.t('Toolset'),
      importStatus_project: l10n.t('Project'), importStatus_imported: l10n.t('Imported'), importStatus_condition: l10n.t('Condition is false'),
      importStatus_noMatch: l10n.t('No file matches'), importStatus_empty: l10n.t('Empty path'), importStatus_missing: l10n.t('Not imported'),
      showSkipped: l10n.t('Show imports skipped by their condition'), importer: l10n.t('Imported by'),
      runTargets: l10n.t('Design-time targets to run'), customTargets: l10n.t('Other targets (separated by ;)'), run: l10n.t('Run Design-Time Build'),
      noCandidates: l10n.t('This project defines no known design-time target.'), succeeded: l10n.t('Succeeded'), failed: l10n.t('Failed'),
      duration: l10n.t('Duration'), exitCode: l10n.t('Exit code'), engine: l10n.t('MSBuild'), commandLine: l10n.t('Command line'), openLog: l10n.t('Open Binary Log'),
      requested: l10n.t('Requested targets'), executed: l10n.t('Executed targets'), ran: l10n.t('Ran'), notRun: l10n.t('Not run'), errors: l10n.t('Errors'),
      warnings: l10n.t('Warnings'), outputCount: l10n.t('Outputs'), messages: l10n.t('Messages'), globals: l10n.t('Global properties'), noMessages: l10n.t('No errors or warnings.'),
      targetOutputs: l10n.t('Outputs of {0}'), noOutputs: l10n.t('This target returned no items.'), notRunYet: l10n.t('Choose the design-time targets and run them: they run like in Visual Studio (no compilation, no project reference builds) and are recorded in a binary log.'),
      evaluating: l10n.t('Evaluating...'), evaluated: l10n.t('Evaluated in {0} ms by {1}'), native: l10n.t('Visual Studio MSBuild'), inProcess: l10n.t('.NET SDK MSBuild'),
      messagesCount: l10n.t('{0} evaluation messages'), shown: l10n.t('{0} of {1}'), severity_error: l10n.t('Error'), severity_warning: l10n.t('Warning'), severity_info: l10n.t('Message'),
      code: l10n.t('Code'), message: l10n.t('Message'), file: l10n.t('File'), severity: l10n.t('Severity'), close: l10n.t('Close')
    },
    load,
    actions: {
      configure: async (args: { configurationName?: string; platform?: string; framework?: string | null }) => {
        scope = { configurationName: args.configurationName ?? scope.configurationName, platform: args.platform ?? scope.platform };
        if (args.framework !== undefined) framework = args.framework || null;
        build = undefined;
        buildFailure = undefined;
        await evaluate();
      },
      refresh: () => evaluate(true),
      run: async ({ targets }: { targets: string[] }) => {
        if (!await explorer.approve(project)) return;
        try {
          build = await request<DesignTimeBuild>(explorer, solution, 'designTimeBuild', { project, scope, data: { targets, framework } });
          buildFailure = undefined;
        } catch (error) {
          build = undefined;
          buildFailure = errorText(error);
        }
      },
      open: ({ file, line, column }: { file: string; line?: number; column?: number }) => openLocation(file, line, column),
      openLog: async () => { if (build?.log) await openWithDesigner(build.log, 'drlove.binlog'); },
      close: () => CLOSE
    },
    free: ['configure', 'refresh', 'open', 'openLog', 'close']
  });
  return window;
}
