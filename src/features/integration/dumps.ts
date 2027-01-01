// Dump files, like Visual Studio's Minidump File Summary and Save Dump As:
// - Dump Summary: read-only designer of *.dmp, *.mdmp and *.hdmp files (core/Minidump.ts) with the process, system,
//   exception, modules and threads, and Debug with Native Only (C/C++ debugger: cppvsdbg dumpPath on Windows, cppdbg
//   coreDumpPath on Linux), the .NET analyses of dotnet-dump (exception and stack, managed threads, heap statistics;
//   the tool is installed on request into the extension's storage), Open in Visual Studio and Copy All;
// - Create Dump File...: a dump of a running process, then opened in the Dump Summary. .NET processes write their own
//   dump through their runtime's diagnostics IPC (any OS; mini, heap, triage or full like dotnet-dump collect); other
//   processes on Windows through MiniDumpWriteDump in the .NET helper.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { visualStudioInstallations } from '../../core/BuildSystems';
import { run } from '../../core/Cli';
import { diagnosticPorts, dotnetDumpTypes, findTool, installTools, processInfo, processName, toolEnvironment, writeDotnetDump } from '../../core/DiagnosticTools';
import { l10n } from '../../core/l10n';
import { debuggerExtension } from '../../core/Launch';
import { analyzeArguments, DumpSummary, dumpDebugConfiguration, dumpReport, nativeDumpFlags, readDumpFile, summaryRows } from '../../core/Minidump';
import { listProcesses } from '../../core/Processes';
import { invoke } from '../../core/SolutionParser';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { openWithDesigner, registerReadonlyEditor } from '../../windows/editors';
import { WindowSpec } from '../../windows/Window';

export const dumpViewType = 'ms.dumpSummary';
type DumpType = 'mini' | 'heap' | 'triage' | 'full';

/** Arguments of ms.createDump for scripts and tests: they skip the process list, the dump type and the save dialog. */
export interface CreateDumpArguments {
  processId?: number;
  type?: DumpType;
  file?: string;
  /** false: the dump is not opened in the Dump Summary. */
  open?: boolean;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function dumpSpec(context: vscode.ExtensionContext, uri: vscode.Uri): WindowSpec<unknown> {
  const file = uri.fsPath;
  const toolFolder = path.join(context.globalStorageUri.fsPath, 'dotnet-tools');
  let summary: DumpSummary | undefined;
  let failure = '';
  let modified: Date | undefined;
  let installing = false;
  const analysis = { running: '', name: '', output: '', error: '' };
  const parse = () => {
    try {
      modified = fs.statSync(file).mtime;
      summary = readDumpFile(file);
      failure = '';
    } catch (error) {
      summary = undefined;
      failure = errorText(error);
    }
  };
  parse();
  const need = () => {
    if (!summary) throw new Error(failure || l10n.t('This file is not a minidump or a core dump.'));
    return summary;
  };
  const dotnetDump = () => findTool('dotnet-dump', toolFolder);

  return {
    page: 'dumpSummary',
    strings: {
      summary: l10n.t('Summary'), modules: l10n.t('Modules'), threads: l10n.t('Threads'), managed: l10n.t('.NET'), filter: l10n.t('Filter'),
      name: l10n.t('Name'), version: l10n.t('Version'), path: l10n.t('Path'), base: l10n.t('Base Address'), symbols: l10n.t('Symbol File'),
      id: l10n.t('ID'), priority: l10n.t('Priority'), suspended: l10n.t('Suspended'), exceptionThread: l10n.t('Exception thread'),
      unloaded: l10n.t('Unloaded modules'), debugNative: l10n.t('Debug with Native Only'), visualStudio: l10n.t('Open in Visual Studio'),
      copy: l10n.t('Copy All'), reveal: l10n.t('Reveal in File Explorer'), refresh: l10n.t('Refresh'),
      noException: l10n.t('No exception: the dump was written on demand, not by a crash.'),
      analyses: l10n.t('dotnet-dump runs these SOS commands on the dump and shows their output.'),
      exception: l10n.t('Exception and Stack'), clrthreads: l10n.t('Managed Threads'), heap: l10n.t('Heap Statistics'),
      terminal: l10n.t('Open dotnet-dump Terminal'), install: l10n.t('Install dotnet-dump'), installing: l10n.t('Installing {0}...', 'dotnet-dump'),
      missing: l10n.t('The .NET analyses use dotnet-dump, Microsoft\'s .NET dump analyzer: install it into MS Solution Manager\'s storage (the global tool or the one on PATH is used when installed).'),
      running: l10n.t('Running {0}...', '{0}'),
      heapMissing: l10n.t('This dump has no heap: the .NET analyses need a dump with heap or a full dump.'),
      unreadable: l10n.t('The dump cannot be read: {0}', '{0}')
    },
    load: async () => ({
      file, name: path.basename(file), summary, failure,
      rows: summary ? summaryRows(file, summary, modified) : [],
      native: !!summary && !!dumpDebugConfiguration(file, summary),
      visualStudio: process.platform === 'win32' && summary?.format === 'minidump',
      dotnetDump: !!dotnetDump(), installing, analysis: { ...analysis }
    }),
    actions: {
      refresh: () => parse(),
      copy: async () => {
        const text = dumpReport(file, need(), modified);
        await vscode.env.clipboard.writeText(text);
        return text;
      },
      reveal: () => vscode.commands.executeCommand('revealFileInOS', uri),
      debugNative: async () => {
        const configuration = dumpDebugConfiguration(file, need());
        if (!configuration) throw new Error(l10n.t('This dump cannot be debugged on this system.'));
        const extension = debuggerExtension('cpp');
        if (!vscode.extensions.getExtension(extension.id)) {
          const install = l10n.t('Install Extension');
          if (await vscode.window.showWarningMessage(l10n.t('Debugging a dump requires the {0} extension.', extension.label), { modal: true }, install) === install)
            await vscode.commands.executeCommand('workbench.extensions.installExtension', extension.id);
          return undefined;
        }
        if (!await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], configuration as vscode.DebugConfiguration))
          throw new Error(l10n.t('The debugger could not open {0}.', path.basename(file)));
        return configuration;
      },
      visualStudio: async () => {
        const ides = (await visualStudioInstallations()).filter(vs => vs.devenv).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
        if (!ides.length) throw new Error(l10n.t('Visual Studio was not found. Install Visual Studio 2026, 2022 or 2019 (the Build Tools do not include the IDE).'));
        await new Promise<void>((resolve, reject) => {
          const child = spawn(ides[0].devenv!, [file], { cwd: path.dirname(file), detached: true, stdio: 'ignore' });
          child.once('error', reject);
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        });
      },
      install: async () => {
        installing = true;
        try {
          await installTools(['dotnet-dump'], toolFolder);
        } finally {
          installing = false;
        }
      },
      analyze: async ({ name }: { name: string }) => {
        const tool = dotnetDump();
        if (!tool) throw new Error(l10n.t('{0} is not installed.', 'dotnet-dump'));
        Object.assign(analysis, { running: name, name, output: '', error: '' });
        try {
          const result = await run(tool, analyzeArguments(file, name), path.dirname(file), 300000, toolEnvironment());
          analysis.output = [result.stdout, result.stderr].filter(text => text.trim()).join('\n').trim();
          if (result.code !== 0) analysis.error = l10n.t('dotnet-dump exited with code {0}.', result.code);
        } finally {
          analysis.running = '';
        }
        return analysis.output;
      },
      terminal: () => {
        const tool = dotnetDump();
        if (!tool) throw new Error(l10n.t('{0} is not installed.', 'dotnet-dump'));
        vscode.window.createTerminal({ name: `dotnet-dump — ${path.basename(file)}`, shellPath: tool, shellArgs: ['analyze', file], env: toolEnvironment(), cwd: path.dirname(file) }).show();
      }
    },
    free: ['refresh', 'copy', 'reveal', 'debugNative', 'visualStudio', 'install', 'analyze', 'terminal']
  };
}

type ProcessItem = vscode.QuickPickItem & { pid: number; name: string; port?: string };

async function createDump(args: CreateDumpArguments): Promise<string | undefined> {
  const ports = diagnosticPorts();
  let item: ProcessItem | undefined;
  if (typeof args.processId === 'number') {
    const pid = args.processId;
    const port = ports.find(p => p.pid === pid)?.port;
    const name = port ? processName(await processInfo(port)) : (await listProcesses()).find(p => p.pid === pid)?.name;
    if (!name) throw new Error(l10n.t('Process {0} is not running.', pid));
    item = { label: name, pid, name, port };
  } else {
    // .NET processes first (their runtime writes the dump), then on Windows every other process.
    const items = (async () => {
      const dotnet = await Promise.all(ports.filter(p => p.pid !== process.pid).map(async (p): Promise<ProcessItem | undefined> => {
        try {
          const info = await processInfo(p.port, 2000);
          const name = processName(info) || `PID ${p.pid}`;
          return { label: name, description: `PID ${p.pid} · .NET ${info.runtimeVersion}`.trim(), detail: info.commandLine, pid: p.pid, name, port: p.port };
        } catch {
          return undefined;
        }
      }));
      const list = dotnet.filter((entry): entry is ProcessItem => !!entry);
      if (process.platform === 'win32') {
        for (const entry of await listProcesses()) {
          if (entry.pid !== process.pid && !list.some(i => i.pid === entry.pid)) list.push({ label: entry.name, description: `PID ${entry.pid}`, pid: entry.pid, name: entry.name });
        }
      }
      return list;
    })();
    item = await vscode.window.showQuickPick(items, { title: l10n.t('Create Dump File'), placeHolder: l10n.t('Process name or PID'), matchOnDescription: true, matchOnDetail: true });
    if (!item) return undefined;
  }
  const chosen: ProcessItem = item;
  if (!chosen.port && process.platform !== 'win32') throw new Error(l10n.t('Only .NET processes can be dumped on this system.'));

  const types: (vscode.QuickPickItem & { type: DumpType })[] = [
    { label: l10n.t('Minidump'), detail: l10n.t('Threads, stacks and modules.'), type: 'mini' },
    { label: l10n.t('Minidump with Heap'), detail: l10n.t('Also the memory the process allocated (the .NET heap): needed by the .NET analyses.'), type: 'heap' },
    { label: l10n.t('Full Dump'), detail: l10n.t('All the memory of the process.'), type: 'full' },
    ...chosen.port ? [{ label: l10n.t('Triage Dump'), detail: l10n.t('Minidump without the data of the user (paths, environment).'), type: 'triage' as const }] : []
  ];
  const type = args.type ?? (await vscode.window.showQuickPick(chosen.port ? [types[1], types[0], ...types.slice(2)] : types,
    { title: l10n.t('Create Dump File — {0} ({1})', chosen.name, chosen.pid) }))?.type;
  if (!type) return undefined;
  if (type === 'triage' && !chosen.port) throw new Error(l10n.t('Triage dumps are written by the .NET runtime only.'));

  let file = args.file;
  if (!file) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..*$/, '');
    const picked = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), `${chosen.name.replace(/[^\w.-]+/g, '_')}_${chosen.pid}_${stamp}.dmp`)),
      filters: { [l10n.t('Dump files')]: ['dmp'] }, title: l10n.t('Create Dump File')
    });
    file = picked?.fsPath;
    if (!file) return undefined;
  }
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { force: true });
  const port = chosen.port;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Writing the dump of {0} ({1})...', chosen.name, chosen.pid) }, async () => {
    if (port) await writeDotnetDump(port, target, dotnetDumpTypes[type]);
    else await invoke(target, { action: 'writeDump', data: { pid: chosen.pid, file: target, flags: nativeDumpFlags[type === 'triage' ? 'mini' : type] } });
  });
  if (!fs.existsSync(target)) throw new Error(l10n.t('The dump of {0} was not written.', chosen.name));
  if (args.open !== false) await openWithDesigner(target, dumpViewType);
  return target;
}

export function registerDumps(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerReadonlyEditor(context, explorer, dumpViewType, uri => dumpSpec(context, uri));
  const command = (id: string, handler: (args?: unknown) => Promise<unknown>) => context.subscriptions.push(vscode.commands.registerCommand(id, async (args?: unknown) => {
    try {
      return await handler(args);
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      return undefined;
    }
  }));
  command('ms.createDump', args => createDump(args && typeof args === 'object' && !Array.isArray(args) ? args as CreateDumpArguments : {}));
  command('ms.openDump', async args => {
    let file = args instanceof vscode.Uri ? args.fsPath : typeof args === 'string' ? args : undefined;
    if (!file) {
      const chosen = await vscode.window.showOpenDialog({
        canSelectMany: false, title: l10n.t('Open Dump File'), filters: { [l10n.t('Dump files')]: ['dmp', 'mdmp', 'hdmp', 'core'], [l10n.t('All Files')]: ['*'] }
      });
      file = chosen?.[0]?.fsPath;
    }
    if (file) await openWithDesigner(file, dumpViewType);
    return file;
  });
}
