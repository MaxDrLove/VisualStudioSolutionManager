// Diagnostic Tools window, like Visual Studio's Diagnostic Tools window and Performance Profiler, for the running .NET
// processes: .NET counters with live graphs (CPU, working set, GC heap, allocation rate, collections, exceptions, thread
// pool), CPU usage by method sampled with dotnet-trace (Just My Code, Go to Source), memory usage snapshots of the GC
// heap taken with dotnet-gcdump, each compared with the previous one, and the .NET Async and Database tools: the
// asynchronous activities (async methods, Task.Delay, Task.WhenAll...) and the database commands (Entity Framework Core,
// SqlClient) traced with dotnet-trace. The tools are Microsoft's .NET diagnostic tools:
// global tools or tools on PATH when installed, else installed from the window into the extension's storage. Processes
// come from the runtimes' diagnostic ports; those of the solution's projects come first. Collections run in the
// background, so the window stays usable. See src/core/DiagnosticTools.ts and src/core/EventReports.ts.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  collectCpuTrace, collectEventTrace, CounterSample, CountersCollector, CpuTrace, diagnosticPorts, DiagnosticTool, diagnosticTools, DotnetProcess,
  externalModule, findTool, HeapReport, heapDiff, installTools, isRunning, processInfo, processName, sourceSymbol, speedscopeFile, summaryKeys,
  takeHeapSnapshot, toolEnvironment
} from '../../core/DiagnosticTools';
import {
  asyncProviders, asyncReport, AsyncReport, databaseProviders, databaseReport, DatabaseReport, diagnosticSourceProvider, tplProvider
} from '../../core/EventReports';
import { l10n } from '../../core/l10n';
import { helperAssembly } from '../../core/SolutionParser';
import { errorText } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';

type Tab = 'counters' | 'cpu' | 'memory' | 'async' | 'database';
const tabs: readonly Tab[] = ['counters', 'cpu', 'memory', 'async', 'database'];
const durations = [5, 10, 30, 60];
/** Tools reading a trace of some providers: .NET Async and Database. */
type EventTool = 'async' | 'database';
const eventTools: readonly EventTool[] = ['async', 'database'];

/** Arguments of ms.diagnosticTools for scripts and tests: the process to select and the tab to show. */
export interface DiagnosticToolsArguments {
  processId?: number;
  tab?: Tab;
}

interface ProcessEntry {
  pid: number;
  name: string;
  commandLine: string;
  runtime: string;
  arch: string;
  /** 2 for a startup project of the solution, 1 for another of its projects, 0 for other processes. */
  rank: number;
}

interface Snapshot {
  id: number;
  time: number;
  file: string;
  report: HeapReport;
}

// Samples kept for the graphs (one every three seconds or so), and rows sent to the page.
const historyLength = 60;
const functionLimit = 2000;
const typeLimit = 3000;
const rowLimit = 2000;
// Events read from a trace of the .NET Async or Database tool (a busy service starts many thousands of activities a second).
const eventLimit = 400000;

// Names of the programs of the current solution, in lower case: the startup projects (with their assembly names when
// their evaluation is at hand) and every project.
async function projectNames(explorer: SolutionExplorer): Promise<{ startup: Set<string>; projects: Set<string> }> {
  const startup = new Set<string>();
  const projects = new Set<string>();
  try {
    const solutions = await explorer.solutions();
    const solution = explorer.current && solutions.includes(explorer.current) ? explorer.current : solutions[0];
    if (!solution) return { startup, projects };
    for (const project of (await explorer.info(solution)).projects) projects.add(path.parse(project.path).name.toLowerCase());
    for (const entry of explorer.settings(solution).startup ?? []) {
      startup.add(path.parse(entry.project).name.toLowerCase());
      // Projects outside the workspace need an approval to be evaluated: their project name is enough here.
      if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry.project))) continue;
      const evaluation = await Promise.race([explorer.evaluation(solution, entry.project), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 5000))]);
      if (evaluation?.targetPath) startup.add(path.parse(evaluation.targetPath).name.toLowerCase());
    }
  } catch {
    // No solution or a project that does not load: no preferred process.
  }
  return { startup, projects };
}

// MS Solution Manager's helper and the diagnostic tools themselves are left out of the process list.
function hidden(info: DotnetProcess): boolean {
  const name = processName(info).toLowerCase();
  return info.pid === process.pid || info.commandLine.toLowerCase().includes(helperAssembly.toLowerCase()) || [...diagnosticTools, 'dotnet-dump'].some(tool => tool === name);
}

export async function openDiagnosticTools(explorer: SolutionExplorer, storage: string, args: DiagnosticToolsArguments = {}): Promise<Window> {
  const key = 'diagnosticTools';
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    if (args.processId !== undefined) await existing.invoke('select', { pid: args.processId });
    if (args.tab) await existing.invoke('tab', { tab: args.tab });
    return existing;
  }
  const toolFolder = path.join(storage, 'dotnet-tools');
  // Counters, traces and snapshots of this window: deleted when it closes (Save Trace / Save Snapshot keep copies).
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-diagnostics-'));
  const env = toolEnvironment();
  const names = projectNames(explorer);
  let tab: Tab = args.tab && tabs.includes(args.tab) ? args.tab : 'counters';
  let processes: ProcessEntry[] = [];
  let listed = 0;
  let listing: Promise<void> | undefined;
  let pid = args.processId;
  // The selected process as last listed: it stays shown with its results after it exits.
  let selected: ProcessEntry | undefined;
  // Results of a background task started before another process was selected are dropped.
  let generation = 0;
  let timer: NodeJS.Timeout | undefined;
  const install = { running: false, tool: '', error: '' };
  const counters = { collector: undefined as CountersCollector | undefined, providers: 'System.Runtime', error: '', samples: [] as CounterSample[] };
  const cpu = { controller: undefined as AbortController | undefined, seconds: 10, started: 0, error: '', result: undefined as CpuTrace | undefined };
  const memory = { controller: undefined as AbortController | undefined, error: '', snapshots: [] as Snapshot[], selected: 0, next: 1 };
  const traced = () => ({ controller: undefined as AbortController | undefined, seconds: 10, started: 0, error: '', trace: undefined as string | undefined });
  const traces = {
    async: { ...traced(), report: undefined as AsyncReport | undefined },
    database: { ...traced(), report: undefined as DatabaseReport | undefined }
  };

  // Lists the .NET processes again (at most every two seconds unless forced).
  const refresh = (force = false): Promise<void> => {
    if (listing) return listing;
    if (!force && Date.now() - listed < 2000) return Promise.resolve();
    listing = (async () => {
      const infos = await Promise.all(diagnosticPorts().map(port => processInfo(port.port, 2000).catch(() => undefined)));
      const { startup, projects } = await names;
      processes = infos.filter((info): info is DotnetProcess => !!info && !hidden(info)).map(info => {
        const name = processName(info);
        const lower = name.toLowerCase();
        return { pid: info.pid, name, commandLine: info.commandLine, runtime: info.runtimeVersion, arch: info.arch, rank: startup.has(lower) ? 2 : projects.has(lower) ? 1 : 0 };
      }).sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name) || a.pid - b.pid);
      // Until a process is chosen, the process of a startup project (or of another project of the solution) is selected.
      if (pid === undefined) pid = processes.find(p => p.rank > 0)?.pid;
      selected = processes.find(p => p.pid === pid) ?? (selected?.pid === pid ? selected : undefined);
      listed = Date.now();
    })().finally(() => { listing = undefined; });
    return listing;
  };

  const tool = (name: DiagnosticTool) => {
    const file = findTool(name, toolFolder);
    if (!file) throw new Error(l10n.t('{0} is not installed: click Install to install the .NET diagnostic tools.', name));
    return file;
  };
  const target = () => {
    if (pid === undefined) throw new Error(l10n.t('Select a .NET process first.'));
    if (!isRunning(pid)) throw new Error(l10n.t('The process {0} has exited.', pid));
    return pid;
  };
  const stopTimer = () => {
    clearInterval(timer);
    timer = undefined;
  };
  // The page shows the progress of the running trace collections: it is redrawn every second while one runs.
  const tick = () => {
    if (cpu.controller || eventTools.some(name => traces[name].controller)) timer ??= setInterval(() => void win.reload(), 1000);
    else stopTimer();
  };
  // Stops the collections and forgets the results (another process is selected, or the window closes).
  const reset = () => {
    generation++;
    counters.collector?.stop();
    cpu.controller?.abort();
    memory.controller?.abort();
    for (const name of eventTools) traces[name].controller?.abort();
    stopTimer();
    Object.assign(counters, { collector: undefined, error: '', samples: [] });
    Object.assign(cpu, { controller: undefined, error: '', result: undefined });
    Object.assign(memory, { controller: undefined, error: '', snapshots: [], selected: 0, next: 1 });
    for (const name of eventTools) Object.assign(traces[name], { controller: undefined, error: '', trace: undefined, report: undefined });
  };
  const defaultFolder = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
  const remove = (...files: string[]) => {
    for (const file of files) fs.rm(file, { force: true }, () => undefined);
  };

  const win: Window = Window.open(key, l10n.t('Diagnostic Tools'), explorer, {
    page: 'diagnosticTools',
    strings: {
      title: l10n.t('Diagnostic Tools'), process: l10n.t('Process'), refresh: l10n.t('Refresh'), processLabel: l10n.t('{0} (PID {1})', '{0}', '{1}'),
      runtime: l10n.t('.NET {0}', '{0}'), exited: l10n.t('exited'),
      noProcess: l10n.t('No .NET process is running: start the application, then click Refresh.'),
      selectProcess: l10n.t('Select a .NET process to collect its counters, CPU usage and memory usage.'),
      processExited: l10n.t('The process has exited: its results stay shown until another process is selected.'),
      missing: l10n.t('Not installed: {0}. Install downloads the .NET diagnostic tools from nuget.org with the .NET SDK into MS Solution Manager\'s storage.', '{0}'),
      install: l10n.t('Install'), installing: l10n.t('Installing {0}...', '{0}'),
      counters: l10n.t('.NET Counters'), cpuUsage: l10n.t('CPU Usage'), memoryUsage: l10n.t('Memory Usage'),
      providers: l10n.t('Counters'), providersHint: l10n.t('Counter providers separated with commas (meters or event sources), such as System.Runtime, Microsoft.AspNetCore.Hosting.'),
      start: l10n.t('Start'), stop: l10n.t('Stop'), collecting: l10n.t('Collecting the counters of {0}...', '{0}'), waiting: l10n.t('Waiting for the first values...'),
      startHint: l10n.t('Click Start to collect the .NET counters of the process.'),
      cpu: l10n.t('CPU (% of all processors)'), workingSet: l10n.t('Working set (MB)'), gcHeap: l10n.t('GC heap size (MB)'),
      allocationRate: l10n.t('Allocation rate (MB/s)'), gcCount: l10n.t('Garbage collections (/s)'), exceptions: l10n.t('Exceptions (/s)'),
      threadPoolThreads: l10n.t('Thread pool threads'), provider: l10n.t('Provider'), counter: l10n.t('Counter'), tags: l10n.t('Tags'), value: l10n.t('Value'),
      duration: l10n.t('Duration'), seconds: l10n.t('{0} s', '{0}'), collect: l10n.t('Collect'),
      collectingCpu: l10n.t('Collecting CPU samples: {0} of {1} seconds...', '{0}', '{1}'), showExternal: l10n.t('Show external code'),
      filter: l10n.t('Filter'), saveTrace: l10n.t('Save Trace...'), goToSource: l10n.t('Go to Source'),
      cpuSummary: l10n.t('{0} threads over {1} s: {2} ms of CPU in .NET code, {3} ms in native code or waiting.', '{0}', '{1}', '{2}', '{3}'),
      cpuHint: l10n.t('Click Collect to sample the CPU usage of the process for the selected duration.'),
      function: l10n.t('Function'), totalCpu: l10n.t('Total CPU (ms)'), totalPercent: l10n.t('Total CPU (%)'), selfCpu: l10n.t('Self CPU (ms)'),
      selfPercent: l10n.t('Self CPU (%)'), module: l10n.t('Module'), noFunctions: l10n.t('No function to show.'),
      takeSnapshot: l10n.t('Take Snapshot'), takingSnapshot: l10n.t('Taking a snapshot...'),
      snapshotHint: l10n.t('Taking a snapshot runs a full garbage collection in the process.'), showExternalTypes: l10n.t('Show external types'),
      saveSnapshot: l10n.t('Save Snapshot...'), snapshot: l10n.t('Snapshot #{0}', '{0}'), objects: l10n.t('Objects: {0}', '{0}'), heapSize: l10n.t('Heap size: {0}', '{0}'),
      noSnapshots: l10n.t('Click Take Snapshot to see the objects of the GC heap by type; take another one later to compare them.'),
      objectType: l10n.t('Object Type'), count: l10n.t('Count'), countDiff: l10n.t('Count Diff.'), size: l10n.t('Size (Bytes)'), sizeDiff: l10n.t('Size Diff. (Bytes)'),
      countsOnly: l10n.t('This snapshot has no sizes by type (its file format is not recognized): object counts come from the report of dotnet-gcdump.'),
      noTypes: l10n.t('No type to show.'),
      asyncTab: l10n.t('.NET Async'), databaseTab: l10n.t('Database'),
      collectingAsync: l10n.t('Collecting the asynchronous activities: {0} of {1} seconds...', '{0}', '{1}'),
      collectingDatabase: l10n.t('Collecting the database commands: {0} of {1} seconds...', '{0}', '{1}'),
      asyncHint: l10n.t('Click Collect to trace the asynchronous activities of the process (async methods, Task.Delay, Task.WhenAll...) for the selected duration.'),
      databaseHint: l10n.t('Click Collect to trace the database commands that the process runs with Entity Framework Core or SqlClient for the selected duration.'),
      asyncSummary: l10n.t('{0} asynchronous activities started over {1} s: {2} completed, {3} canceled, {4} faulted, {5} still running.',
        '{0}', '{1}', '{2}', '{3}', '{4}', '{5}'),
      databaseSummary: l10n.t('{0} database commands over {1} s: {2} ms in total, {3} failed.', '{0}', '{1}', '{2}', '{3}'),
      noDatabaseCommands: l10n.t('No database command was run during the collection. The Database tool reports the commands run with Entity Framework Core and SqlClient (Microsoft.Data.SqlClient, System.Data.SqlClient).'),
      truncatedEvents: l10n.t('The trace has more events than can be read: {0} were left out.', '{0}'),
      longestActivities: l10n.t('The {0} longest activities are shown.', '{0}'), firstCommands: l10n.t('The first {0} commands are shown.', '{0}'),
      view: l10n.t('View'), operationsView: l10n.t('Operations'), activitiesView: l10n.t('Activities'), queriesView: l10n.t('Queries'), commandsView: l10n.t('Commands'),
      nameColumn: l10n.t('Name'), totalMs: l10n.t('Total (ms)'), averageMs: l10n.t('Average (ms)'), maximumMs: l10n.t('Maximum (ms)'),
      startMs: l10n.t('Start (ms)'), durationMs: l10n.t('Duration (ms)'), statusColumn: l10n.t('Status'), threadColumn: l10n.t('Thread'), timeline: l10n.t('Timeline'),
      completed: l10n.t('Completed'), canceled: l10n.t('Canceled'), faulted: l10n.t('Faulted'), stillRunning: l10n.t('Running'),
      queryColumn: l10n.t('Query'), databaseColumn: l10n.t('Database'), serverColumn: l10n.t('Server'), sourceColumn: l10n.t('Source'),
      errorColumn: l10n.t('Error'), errorsColumn: l10n.t('Errors'), openQuery: l10n.t('Open Query'),
      noActivities: l10n.t('No asynchronous activity to show.'), noCommands: l10n.t('No database command to show.')
    },
    load: async () => {
      await refresh();
      const options = processes.map(p => ({ pid: p.pid, name: p.name, runtime: p.runtime, arch: p.arch, commandLine: p.commandLine, project: p.rank > 0, exited: false }));
      if (pid !== undefined && !processes.some(p => p.pid === pid)) {
        options.push({ pid, name: selected?.name ?? '', runtime: selected?.runtime ?? '', arch: selected?.arch ?? '', commandLine: selected?.commandLine ?? '', project: false, exited: true });
      }
      const last = counters.samples[counters.samples.length - 1];
      const report = cpu.result?.report;
      const index = memory.snapshots.findIndex(s => s.id === memory.selected);
      const snapshot = memory.snapshots[index];
      const asyncResult = traces.async.report;
      const databaseResult = traces.database.report;
      const progress = (state: { controller?: AbortController; seconds: number; started: number; error: string }) => ({
        running: !!state.controller, seconds: state.seconds, durations, error: state.error,
        elapsed: state.controller ? Math.min(state.seconds, Math.floor((Date.now() - state.started) / 1000)) : 0
      });
      return {
        tab,
        missing: diagnosticTools.filter(name => !findTool(name, toolFolder)),
        install: { ...install },
        processes: options,
        pid: pid ?? null,
        exited: pid !== undefined && !isRunning(pid),
        counters: {
          running: !!counters.collector, providers: counters.providers, error: counters.error, capacity: historyLength,
          summary: last?.summary ?? {},
          history: Object.fromEntries(summaryKeys.map(k => [k, counters.samples.map(s => s.summary[k] ?? null)])),
          values: (last?.values ?? []).map(v => ({ provider: v.provider, name: v.name, tags: v.tags, value: v.value }))
            .sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name) || a.tags.localeCompare(b.tags))
        },
        cpu: {
          running: !!cpu.controller, seconds: cpu.seconds, durations, error: cpu.error,
          elapsed: cpu.controller ? Math.min(cpu.seconds, Math.floor((Date.now() - cpu.started) / 1000)) : 0,
          report: report ? {
            cpuTime: report.cpuTime, unmanagedTime: report.unmanagedTime, threads: report.threads, duration: report.duration,
            functions: report.functions.slice(0, functionLimit).map(f => ({ ...f, external: externalModule(f.module) }))
          } : null
        },
        memory: {
          running: !!memory.controller, error: memory.error, selected: memory.selected,
          snapshots: memory.snapshots.map((s, i) => {
            const before = memory.snapshots[i - 1]?.report;
            return {
              id: s.id, time: s.time, size: s.report.size, objects: s.report.objects, sizes: s.report.sizes,
              sizeDiff: before ? s.report.size - before.size : null, objectsDiff: before ? s.report.objects - before.objects : null
            };
          }),
          sizes: snapshot?.report.sizes ?? true,
          types: snapshot ? heapDiff(snapshot.report, memory.snapshots[index - 1]?.report).slice(0, typeLimit)
            .map(t => ({ ...t, external: externalModule(t.module.replace(/\.(dll|exe)$/i, '')) })) : []
        },
        async: {
          ...progress(traces.async),
          report: asyncResult ? {
            duration: asyncResult.duration, count: asyncResult.count, truncated: asyncResult.truncated,
            totals: Object.fromEntries((['completed', 'canceled', 'faulted', 'running'] as const)
              .map(key => [key, asyncResult.operations.reduce((sum, operation) => sum + operation[key], 0)])),
            operations: asyncResult.operations.slice(0, rowLimit), activities: asyncResult.activities.slice(0, rowLimit)
          } : null
        },
        database: {
          ...progress(traces.database),
          report: databaseResult ? {
            duration: databaseResult.duration, count: databaseResult.count, truncated: databaseResult.truncated,
            total: databaseResult.queries.reduce((sum, query) => sum + query.total, 0),
            errors: databaseResult.queries.reduce((sum, query) => sum + query.errors, 0),
            queries: databaseResult.queries.slice(0, rowLimit), commands: databaseResult.commands.slice(0, rowLimit)
          } : null
        }
      };
    },
    actions: {
      tab: ({ tab: value }: { tab: Tab }) => {
        if (tabs.includes(value)) tab = value;
      },
      refresh: () => refresh(true),
      select: ({ pid: value }: { pid: number | null }) => {
        const next = value === null || value === undefined ? undefined : Number(value);
        if (next === pid) return;
        reset();
        pid = next;
        selected = processes.find(p => p.pid === next);
      },
      // Installs the missing tools in the background, one after the other.
      install: () => {
        const missing = diagnosticTools.filter(name => !findTool(name, toolFolder));
        if (install.running || !missing.length) return;
        Object.assign(install, { running: true, tool: '', error: '' });
        void installTools(missing, toolFolder, name => {
          install.tool = name;
          void win.reload();
        }).catch(error => { install.error = errorText(error); }).finally(() => {
          Object.assign(install, { running: false, tool: '' });
          void win.reload();
        });
      },
      startCounters: ({ providers }: { providers?: string } = {}) => {
        const file = tool('dotnet-counters');
        const id = target();
        counters.collector?.stop();
        Object.assign(counters, { providers: String(providers ?? counters.providers).trim() || 'System.Runtime', error: '', samples: [] });
        const collector = new CountersCollector(file, id, counters.providers, fs.mkdtempSync(path.join(work, 'counters-')), env, sample => {
          if (counters.collector !== collector) return;
          counters.samples.push(sample);
          if (counters.samples.length > historyLength) counters.samples.splice(0, counters.samples.length - historyLength);
          void win.reload();
        });
        counters.collector = collector;
        collector.done.catch(error => {
          if (counters.collector === collector) counters.error = errorText(error);
        }).finally(() => {
          if (counters.collector === collector) counters.collector = undefined;
          void win.reload();
        });
      },
      stopCounters: () => {
        counters.collector?.stop();
        counters.collector = undefined;
      },
      collectCpu: ({ seconds }: { seconds?: number } = {}) => {
        if (cpu.controller) return;
        const file = tool('dotnet-trace');
        const id = target();
        if (durations.includes(Number(seconds))) cpu.seconds = Number(seconds);
        const controller = new AbortController();
        const started = generation;
        Object.assign(cpu, { controller, started: Date.now(), error: '' });
        tick();
        void collectCpuTrace(file, id, path.join(work, `cpu-${Date.now()}.nettrace`), cpu.seconds, env, controller.signal).then(result => {
          if (started !== generation) return remove(result.trace, result.speedscope);
          if (cpu.result) remove(cpu.result.trace, cpu.result.speedscope);
          cpu.result = result;
        }, error => {
          if (started === generation && !controller.signal.aborted) cpu.error = errorText(error);
        }).finally(() => {
          if (cpu.controller === controller) cpu.controller = undefined;
          tick();
          void win.reload();
        });
      },
      cancelCpu: () => cpu.controller?.abort(),
      // .NET Async and Database: a trace of the tool's providers for the chosen duration, read when it ends.
      collectEvents: ({ tool: name, seconds }: { tool: EventTool; seconds?: number }) => {
        if (!eventTools.includes(name) || traces[name].controller) return;
        const state = traces[name];
        const file = tool('dotnet-trace');
        const id = target();
        if (durations.includes(Number(seconds))) state.seconds = Number(seconds);
        const controller = new AbortController();
        const started = generation;
        Object.assign(state, { controller, started: Date.now(), error: '' });
        tick();
        const output = path.join(work, `${name}-${Date.now()}.nettrace`);
        const [providers, provider] = name === 'async' ? [asyncProviders, tplProvider] : [databaseProviders, diagnosticSourceProvider];
        void (async () => {
          try {
            const trace = await collectEventTrace(file, id, output, state.seconds, providers, [provider], env, controller.signal, eventLimit);
            if (started !== generation) return remove(output);
            if (name === 'async') traces.async.report = asyncReport(trace);
            else traces.database.report = databaseReport(trace);
            if (state.trace) remove(state.trace);
            state.trace = output;
          } catch (error) {
            remove(output);
            if (started === generation && !controller.signal.aborted) state.error = errorText(error);
          } finally {
            if (state.controller === controller) state.controller = undefined;
            tick();
            void win.reload();
          }
        })();
      },
      cancelEvents: ({ tool: name }: { tool: EventTool }) => {
        if (eventTools.includes(name)) traces[name].controller?.abort();
      },
      takeSnapshot: () => {
        if (memory.controller) return;
        const file = tool('dotnet-gcdump');
        const id = target();
        const controller = new AbortController();
        const started = generation;
        const number = memory.next++;
        const output = path.join(work, `snapshot-${number}.gcdump`);
        Object.assign(memory, { controller, error: '' });
        void takeHeapSnapshot(file, id, output, env, controller.signal).then(report => {
          if (started !== generation) return remove(output);
          memory.snapshots.push({ id: number, time: Date.now(), file: output, report });
          memory.selected = number;
        }, error => {
          if (started === generation && !controller.signal.aborted) memory.error = errorText(error);
        }).finally(() => {
          if (memory.controller === controller) memory.controller = undefined;
          void win.reload();
        });
      },
      cancelSnapshot: () => memory.controller?.abort(),
      selectSnapshot: ({ id }: { id: number }) => {
        if (memory.snapshots.some(s => s.id === Number(id))) memory.selected = Number(id);
      },
      // Copies of the trace (with its speedscope conversion) and of the snapshots, which open in Visual Studio and PerfView.
      saveTrace: async () => {
        const result = cpu.result;
        if (!result) throw new Error(l10n.t('Collect the CPU usage first.'));
        const uri = await vscode.window.showSaveDialog({
          title: l10n.t('Save Trace'), defaultUri: vscode.Uri.file(path.join(defaultFolder(), `${selected?.name || 'trace'}.nettrace`)),
          filters: { [l10n.t('Trace files')]: ['nettrace'] }
        });
        if (!uri) return;
        fs.copyFileSync(result.trace, uri.fsPath);
        fs.copyFileSync(result.speedscope, speedscopeFile(uri.fsPath));
      },
      saveSnapshot: async ({ id }: { id: number }) => {
        const snapshot = memory.snapshots.find(s => s.id === Number(id));
        if (!snapshot) throw new Error(l10n.t('Take a snapshot first.'));
        const uri = await vscode.window.showSaveDialog({
          title: l10n.t('Save Snapshot'), defaultUri: vscode.Uri.file(path.join(defaultFolder(), `${selected?.name || 'heap'}-${snapshot.id}.gcdump`)),
          filters: { [l10n.t('GC heap dumps')]: ['gcdump'] }
        });
        if (uri) fs.copyFileSync(snapshot.file, uri.fsPath);
      },
      saveEvents: async ({ tool: name }: { tool: EventTool }) => {
        const trace = eventTools.includes(name) ? traces[name].trace : undefined;
        if (!trace) throw new Error(l10n.t('Collect a trace first.'));
        const uri = await vscode.window.showSaveDialog({
          title: l10n.t('Save Trace'), defaultUri: vscode.Uri.file(path.join(defaultFolder(), `${selected?.name || 'trace'}-${name}.nettrace`)),
          filters: { [l10n.t('Trace files')]: ['nettrace'] }
        });
        if (uri) fs.copyFileSync(trace, uri.fsPath);
      },
      // A database command in an untitled SQL editor, to read, format or copy it.
      openQuery: async ({ text }: { text: string }) => {
        const document = await vscode.workspace.openTextDocument({ language: 'sql', content: String(text ?? '') });
        await vscode.window.showTextDocument(document, { preview: true });
      },
      // Opens the method with the workspace symbols of the language extensions (C# Dev Kit / C# for C# code): a local
      // function, else the method it is declared in. `label` names it in the error message.
      goToSource: async ({ name, label }: { name: string; label?: string }) => {
        const { methods, type } = sourceSymbol(String(name ?? ''));
        for (const method of methods) {
          const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[] | undefined>('vscode.executeWorkspaceSymbolProvider', method) ?? [];
          const named = symbols.filter(s => s.name === method || s.name.startsWith(`${method}(`) || s.name.startsWith(`${method}<`));
          const match = named.find(s => type && (s.containerName ?? '').split(/[.+]/).includes(type)) ?? named[0];
          if (match) {
            await vscode.window.showTextDocument(match.location.uri, { selection: match.location.range, preview: true });
            return;
          }
        }
        throw new Error(l10n.t('No source was found for {0} in the workspace.', label || name));
      }
    },
    free: ['tab', 'refresh', 'select', 'install', 'startCounters', 'stopCounters', 'collectCpu', 'cancelCpu', 'takeSnapshot', 'cancelSnapshot',
      'selectSnapshot', 'saveTrace', 'saveSnapshot', 'goToSource', 'collectEvents', 'cancelEvents', 'saveEvents', 'openQuery']
  });
  win.panel?.onDidDispose(() => {
    reset();
    // The stopped tools can hold their files for a moment.
    setTimeout(() => fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }, () => undefined), 2000);
  });
  return win;
}

export function registerDiagnosticTools(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  context.subscriptions.push(vscode.commands.registerCommand('ms.diagnosticTools', async (args?: DiagnosticToolsArguments) => {
    try {
      return await openDiagnosticTools(explorer, context.globalStorageUri.fsPath, args && typeof args === 'object' && !Array.isArray(args) ? args : {});
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      return undefined;
    }
  }));
}
