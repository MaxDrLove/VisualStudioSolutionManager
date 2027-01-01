// Commands of the Folder Projects view (src/views/FolderProjects.ts): Configure, Build, Rebuild, Clean and Run Tests
// of CMake, Meson, Ninja and Make projects, Build / Start / Debug of a target, Select Configuration (or CMake preset),
// Delete Cache and Reconfigure, Edit CMake Presets, Open Build File, New CMake Project. Builds share the "MS — Build" output, the Problems panel and Cancel
// Build with solution builds, and run the installed tools (src/core/BuildSystems.ts).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BuildServices } from './builds';
import { CMakeMessages, trackMakeDirectory } from './core/BuildOutput';
import {
  cmakeBuildDirectory, commandLine, configurations, discoverTools, FolderAction, FolderProject, MissingToolError, missingToolMessage,
  nativeDebugConfiguration, planFolderAction, runSteps, targetProgram, Tool, Tools, toolSetting
} from './core/BuildSystems';
import { debuggerExtension } from './core/Launch';
import { l10n } from './core/l10n';
import { cmakeProject } from './core/Templates';
import { newPresetsFile } from './core/CMakePresets';
import { cmakePresetsViewType } from './features/cpp/cmakePresets';
import { openWithDesigner } from './windows/editors';
import { askName, confirm, errorText } from './ui';
import { FolderNode, FolderProjects } from './views/FolderProjects';
import { SolutionExplorer } from './views/SolutionExplorer';
import { setting, affects } from './renamed';

const buildFiles = '**/{CMakeLists.txt,CMakePresets.json,CMakeUserPresets.json,meson.build,build.ninja,Makefile,makefile,GNUmakefile}';
// Build folders change on every configure or build: they never trigger a rescan.
const generated = /[\\/](build|builddir|out|CMakeFiles|\.cmake|_deps|node_modules|\.git)[\\/]/i;

export function registerFolderProjects(context: vscode.ExtensionContext, explorer: SolutionExplorer, services: BuildServices): FolderProjects {
  let found: Promise<Tools> | undefined;
  const tools = () => found ??= discoverTools({ overrides: folderToolOverrides() }).catch(error => {
    found = undefined;
    throw error;
  });
  const provider = new FolderProjects(context.workspaceState, tools, (project, action, target) => execute(project, action, target));
  const view = vscode.window.createTreeView('msFolderProjects', { treeDataProvider: provider, showCollapseAll: true });
  context.subscriptions.push(view);
  void provider.all();

  const labels: Record<FolderAction, () => string> = {
    configure: () => l10n.t('Configure'), build: () => l10n.t('Build'), rebuild: () => l10n.t('Rebuild'), clean: () => l10n.t('Clean'), test: () => l10n.t('Test')
  };

  // Runs Configure / Build / Rebuild / Clean / Test like a solution build: output, Problems, progress and Cancel Build.
  // Returns false when cancelled; throws when the build fails.
  const execute = async (project: FolderProject, action: FolderAction, target?: string): Promise<boolean> => {
    if (explorer.busy) throw new Error(l10n.t('MS Solution Manager is already running an operation.'));
    const steps = planFolderAction(project, action, { tools: await tools(), settings: provider.settings(project), presets: provider.presets(project), target });
    const configuration = provider.configurationLabel(project);
    const label = `${labels[action]()}${target ? ` ${target}` : ''} — ${provider.label(project)}${configuration ? ` · ${configuration}` : ''}`;
    if (!steps.length) {
      void vscode.window.showInformationMessage(l10n.t('{0}: nothing to do, the project is not configured yet.', label));
      return true;
    }
    if (setting<boolean>('saveBeforeBuild', true) &&
      vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled) && !await vscode.workspace.saveAll(false))
      throw new Error(l10n.t('Some files could not be saved. Operation cancelled.'));
    const { output } = services;
    output.clear();
    services.diagnostics.clear();
    output.show(true);
    output.appendLine(`========== ${label} ==========`, 'title');
    explorer.busy = true;
    await explorer.setBuilding(true);
    const controller = new AbortController();
    const cancel = services.onCancel(() => controller.abort());
    const started = Date.now();
    try {
      const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: label, cancellable: true }, async (_, token) => {
        const subscription = token.onCancellationRequested(() => controller.abort());
        // CMake problems span several lines; recursive makes change the folder that relative paths start from.
        let messages = new CMakeMessages(project.directory);
        const directories: string[] = [];
        const flush = () => {
          const last = messages.end();
          if (last) services.add(last);
        };
        try {
          return await runSteps(steps, {
            signal: controller.signal,
            onStep: step => {
              flush();
              messages = new CMakeMessages(project.directory);
              directories.length = 0;
              output.appendLine(`> ${commandLine(step)}`);
            },
            onLine: (line, step) => {
              output.appendLine(line);
              if (trackMakeDirectory(directories, line)) return;
              services.report(line, path.join(directories[directories.length - 1] ?? step.cwd, path.basename(project.file)));
              const message = messages.push(line);
              if (message) services.add(message);
            }
          });
        } finally {
          flush();
          subscription.dispose();
        }
      });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (controller.signal.aborted) {
        output.appendLine(`========== ${l10n.t('Operation cancelled ({0} s)', seconds)} ==========`, 'cancelled');
        return false;
      }
      if (code !== 0) {
        output.appendLine(`========== ${l10n.t('Failed (exit code {0}, {1} s)', code, seconds)} ==========`, 'failure');
        throw new Error(l10n.t('{0} failed. See the Problems and Output panels.', label));
      }
      output.appendLine(`========== ${l10n.t('Succeeded ({0} s)', seconds)} ==========`, 'success');
      return true;
    } finally {
      cancel.dispose();
      explorer.busy = false;
      await explorer.setBuilding(false);
      provider.refresh(project);
    }
  };

  const pick = async (node: FolderNode | undefined): Promise<FolderProject> => {
    if (node) return node.project;
    const selected = view.selection[0];
    if (selected) return selected.project;
    const projects = await provider.all();
    if (projects.length === 1) return projects[0];
    if (!projects.length) throw new Error(l10n.t('No CMake, Meson, Ninja or Make project was found in the workspace folders.'));
    const choice = await vscode.window.showQuickPick(projects.map(project => ({ label: provider.label(project), description: project.name, project })),
      { title: l10n.t('Select Folder Project') });
    if (!choice) throw new vscode.CancellationError();
    return choice.project;
  };

  const showError = async (error: unknown) => {
    if (error instanceof vscode.CancellationError) return;
    if (error instanceof MissingToolError) {
      const key = toolSetting(error.tool);
      const override = setting<string>(`${error.tool}Path`, '');
      const open = l10n.t('Open Settings');
      if (await vscode.window.showErrorMessage(`MS: ${missingToolMessage(error.tool, process.platform, override)}`, open) === open)
        await vscode.commands.executeCommand('workbench.action.openSettings', key);
      return;
    }
    void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
  };

  const command = (name: string, handler: (node: FolderNode | undefined) => Promise<unknown>) =>
    context.subscriptions.push(vscode.commands.registerCommand(`ms.${name}`, async (arg?: unknown) => {
      try {
        await handler(arg instanceof FolderNode ? arg : undefined);
      } catch (error) {
        await showError(error);
      }
    }));

  command('folderRefresh', async () => provider.rescan());
  for (const [name, action] of [['folderConfigure', 'configure'], ['folderBuild', 'build'], ['folderRebuild', 'rebuild'], ['folderClean', 'clean'],
    ['folderTest', 'test']] as const)
    command(name, async node => execute(await pick(node), action));
  command('folderBuildTarget', async node => {
    if (!node?.target) throw new Error(l10n.t('Select a target in Folder Projects.'));
    await execute(node.project, 'build', node.target.name);
  });

  // Builds the target, then starts its program under the debugger (cppvsdbg, or gdb/lldb) or in a terminal.
  const start = async (node: FolderNode | undefined, debug: boolean) => {
    const target = node?.target;
    if (!node || !target || !targetProgram(target)) throw new Error(l10n.t('Select an executable target in Folder Projects.'));
    if (!await execute(node.project, 'build', target.name)) return;
    const list = await provider.targets(node.project);
    const program = targetProgram(list.targets.find(entry => entry.name === target.name) ?? target)!;
    if (!fs.existsSync(program)) throw new Error(l10n.t('Build output not found: {0}', program));
    if (debug) {
      const extension = debuggerExtension('cpp');
      if (!vscode.extensions.getExtension(extension.id)) {
        const install = l10n.t('Install Extension');
        const choice = await vscode.window.showWarningMessage(l10n.t('Debugging {0} requires the {1} extension.', target.name, extension.label),
          { modal: true }, install, l10n.t('Start Without Debugging'));
        if (choice === install) {
          await vscode.commands.executeCommand('workbench.extensions.installExtension', extension.id);
          void vscode.window.showInformationMessage(l10n.t('Extension installed. Start debugging again (F5).'));
          return;
        }
        if (!choice) return;
        debug = false;
      }
    }
    if (debug) {
      const compiler = list.compilers?.CXX ?? list.compilers?.C;
      const configuration = nativeDebugConfiguration(program, { name: target.name, compiler: compiler?.id, compilerPath: compiler?.path });
      if (!await vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(vscode.Uri.file(node.project.directory)), configuration as vscode.DebugConfiguration))
        throw new Error(l10n.t('Unable to start the debugger for {0}.', target.name));
      return;
    }
    const task = new vscode.Task({ type: 'ms', project: program }, vscode.TaskScope.Workspace, target.name, 'MS',
      new vscode.ProcessExecution(program, [], { cwd: path.dirname(program) }), []);
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true };
    await vscode.tasks.executeTask(task);
  };
  command('folderDebug', node => start(node, true));
  command('folderRun', node => start(node, false));

  command('folderSelectConfiguration', async node => {
    const project = await pick(node);
    const settings = provider.settings(project);
    if (project.buildSystem !== 'cmake' && project.buildSystem !== 'meson') {
      void vscode.window.showInformationMessage(l10n.t('{0} projects have no configurations: their build file decides what is built.', project.name));
      return;
    }
    const presets = provider.presets(project);
    if (presets.length) {
      const none = { label: l10n.t('No preset'), description: settings.preset ? undefined : l10n.t('current'),
        detail: l10n.t('CMake default generator, build folder "build"'), preset: undefined as string | undefined };
      const picked = await vscode.window.showQuickPick([
        ...presets.map(preset => ({ label: preset.displayName ?? preset.name, description: preset.name === settings.preset ? l10n.t('{0} · current', preset.name) : preset.name,
          detail: [preset.generator, preset.binaryDir].filter(Boolean).join(' · '), preset: preset.name as string | undefined })), none
      ], { title: l10n.t('CMake Preset — {0}', provider.label(project)) });
      if (!picked) return;
      if (picked.preset) {
        await provider.configure(project, { ...settings, preset: picked.preset });
        return;
      }
    }
    const current = settings.configuration ?? 'Debug';
    const picked = await vscode.window.showQuickPick(configurations.map(name => ({ label: name, description: name === current ? l10n.t('current') : undefined })),
      { title: l10n.t('Configuration — {0}', provider.label(project)) });
    if (picked) await provider.configure(project, { ...settings, preset: undefined, configuration: picked.label });
  });

  // Visual Studio's "Delete Cache and Reconfigure": removes CMakeCache.txt and CMakeFiles of the build folder only.
  command('folderDeleteCache', async node => {
    const project = await pick(node);
    if (project.buildSystem !== 'cmake') throw new Error(l10n.t('Only CMake projects have a cache.'));
    const build = cmakeBuildDirectory(project, provider.settings(project), provider.preset(project));
    const cache = path.join(build, 'CMakeCache.txt');
    if (fs.existsSync(cache)) {
      if (!await confirm(l10n.t('Delete the CMake cache of {0}?', provider.label(project)),
        l10n.t('{0} and {1} are deleted, then the project is configured again.', cache, path.join(build, 'CMakeFiles')), l10n.t('Delete'))) return;
      fs.rmSync(cache, { force: true });
      fs.rmSync(path.join(build, 'CMakeFiles'), { recursive: true, force: true });
    }
    await execute(project, 'configure');
  });

  // CMake Presets editor: CMakePresets.json of the project, created with a default configure preset when missing.
  command('folderEditPresets', async node => {
    const project = await pick(node);
    if (project.buildSystem !== 'cmake') throw new Error(l10n.t('Only CMake projects have presets.'));
    const file = path.join(project.directory, 'CMakePresets.json');
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, newPresetsFile());
      void vscode.window.showInformationMessage(l10n.t('{0} was created with a default configure preset.', file));
    }
    await openWithDesigner(file, cmakePresetsViewType);
  });
  command('folderOpenBuildFile', async node => {
    const project = await pick(node);
    const definedIn = node?.target?.definedIn;
    const candidate = definedIn ? path.join(definedIn, path.basename(project.file)) : project.file;
    await vscode.window.showTextDocument(vscode.Uri.file(fs.existsSync(candidate) ? candidate : project.file));
  });

  // New CMake Project (the Visual Studio template of cmakeProject): name and location (in the given folder, else the first
  // workspace folder), files created without replacing any, CMakeLists.txt opened. The project then appears in Folder
  // Projects; a project created outside the workspace is offered to be opened in a new window.
  context.subscriptions.push(vscode.commands.registerCommand('ms.newCMakeProject', async (parent?: unknown) => {
    try {
      const base = typeof parent === 'string' ? parent : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
      const name = await askName(l10n.t('Project Name'), 'CMakeProject1');
      if (!name) return;
      const location = await vscode.window.showInputBox({ title: l10n.t('Project Location'), value: path.join(base, name),
        validateInput: value => fs.existsSync(value) && fs.readdirSync(value).length ? l10n.t('This folder already exists and is not empty.') : undefined });
      if (!location) return;
      for (const [relative, content] of Object.entries(cmakeProject(name))) {
        const file = path.join(location, ...relative.split('/'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, { flag: 'wx' });
      }
      await provider.rescan();
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(location, 'CMakeLists.txt')), { preview: true });
      if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(location))) {
        const open = l10n.t('Open Folder');
        if (await vscode.window.showInformationMessage(l10n.t('{0} is outside the workspace: open its folder to configure, build and test it.', name), open) === open)
          await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(location), { forceNewWindow: true });
      }
    } catch (error) {
      await showError(error);
    }
  }));

  // Build files created or deleted change the projects; edited makefiles, build.ninja and presets change targets.
  let timer: NodeJS.Timeout | undefined;
  const later = (work: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(work, 500);
  };
  const watcher = vscode.workspace.createFileSystemWatcher(buildFiles);
  watcher.onDidCreate(uri => generated.test(uri.fsPath) || later(() => provider.rescan()), undefined, context.subscriptions);
  watcher.onDidDelete(uri => generated.test(uri.fsPath) || later(() => provider.rescan()), undefined, context.subscriptions);
  watcher.onDidChange(uri => generated.test(uri.fsPath) || later(() => provider.refresh()), undefined, context.subscriptions);
  context.subscriptions.push(watcher, { dispose: () => clearTimeout(timer) });
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => provider.rescan()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if ((['cmake', 'ninja', 'make', 'meson'] as Tool[]).some(tool => affects(event, `${tool}Path`))) {
      found = undefined;
      provider.refresh();
    } else if (affects(event, 'cmakeGenerator')) provider.refresh();
  }));
  return provider;
}

/** ms.cmakePath, ms.ninjaPath, ms.makePath and ms.mesonPath. */
export function folderToolOverrides(): Partial<Record<Tool, string>> {
  return Object.fromEntries((['cmake', 'ninja', 'make', 'meson'] as Tool[]).map(tool => [tool, setting<string>(`${tool}Path`, '')]));
}
