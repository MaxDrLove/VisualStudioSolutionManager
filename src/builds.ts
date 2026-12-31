import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BuildMessage, createdPackage, parseBuildLine } from './core/BuildOutput';
import { debugConfiguration, debuggerExtension, defaultLaunchSettings, launchPlan, launchSettingsPath, LaunchProfile, readProfiles, supportedProfile } from './core/Launch';
import { build, Configuration, evaluateProject, Settings, StartupEntry, Target } from './core/SolutionParser';
import { configurationLabel, isUnloaded, same, SolutionExplorer, SolutionNode } from './views/SolutionExplorer';
import { confirm, currentSolution, need, register } from './ui';
import { openBatchBuild } from './windows/BatchBuild';
import { useWindows } from './windows/Window';
import { l10n } from './core/l10n';

// Display names of the MSBuild targets (the Target values themselves are passed to MSBuild untranslated).
const targetLabels: Record<Target, string> = {
  Build: l10n.t('Build'), Rebuild: l10n.t('Rebuild'), Clean: l10n.t('Clean'), Restore: l10n.t('Restore'), Publish: l10n.t('Publish'), Test: l10n.t('Test'),
  Pack: l10n.t('Pack')
};

function profileFor(project: string, settings: Settings): LaunchProfile | undefined {
  let profiles: LaunchProfile[] = [];
  try { profiles = readProfiles(project); } catch { /* invalid launchSettings.json: ignored like dotnet run --no-launch-profile */ }
  const name = settings.profiles?.[project];
  return profiles.find(p => p.name === name && supportedProfile(p)) ?? profiles.find(supportedProfile);
}

/** Build output channel, Problems entries and Cancel Build, shared by solution builds and folder project builds. */
export interface BuildServices {
  output: vscode.OutputChannel;
  diagnostics: vscode.DiagnosticCollection;
  /** Adds a problem to the Problems panel (once). */
  add(message: BuildMessage): void;
  /** Adds the problem printed on a line of build output, if any (MSBuild, MSVC, GCC and Clang formats). */
  report(line: string, owner: string): void;
  /** Registers what Cancel Build (drlove.cancelBuild, Ctrl+Break) stops, until disposed. */
  onCancel(cancel: () => void): vscode.Disposable;
  /** Builds a solution or one project (with its dependencies) like the Build command: false when cancelled, throws on failure. */
  build(solution: string, project?: string): Promise<boolean>;
  /** Fired after each successful Build or Rebuild of a solution or project (test discovery). */
  onDidBuild: vscode.Event<{ solution: string; project?: string }>;
}

export type BuildOptions = {
  projectOnly?: boolean; settings?: Settings; clear?: boolean; binaryLog?: string;
  /** Receives every output line (e.g. to find the packages created by Pack). */
  onOutput?: (line: string) => void;
};

// Build entry point for the feature areas (e.g. diagnostics: Build with Binary Log), set by registerBuilds.
export let buildRunner: ((solution: string, project: string | undefined, target: Target, options?: BuildOptions) => Promise<boolean>) | undefined;

export function registerBuilds(context: vscode.ExtensionContext, explorer: SolutionExplorer): BuildServices {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const output = vscode.window.createOutputChannel('MS — Build');
  const diagnostics = vscode.languages.createDiagnosticCollection('drlove');
  let running: AbortController | undefined;
  const cancellers = new Set<() => void>();
  const built = new vscode.EventEmitter<{ solution: string; project?: string }>();
  context.subscriptions.push(output, diagnostics, built, { dispose: () => running?.abort() });

  const add = (message: BuildMessage) => {
    const uri = vscode.Uri.file(message.file);
    const position = new vscode.Position(message.line, message.column);
    const entry = new vscode.Diagnostic(new vscode.Range(position, position.translate(0, 1)), message.message,
      message.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
    if (message.code) entry.code = message.code;
    entry.source = 'MS';
    const existing = diagnostics.get(uri) ?? [];
    if (!existing.some(d => d.message === entry.message && d.range.isEqual(entry.range) && d.code === entry.code))
      diagnostics.set(uri, [...existing, entry]);
  };
  const report = (line: string, owner: string) => {
    const message = parseBuildLine(line, owner);
    if (message) add(message);
  };

  // Builds the solution or one project with Visual Studio's output conventions. Returns false when cancelled
  // (or a file was not approved), true on success; throws on failure. Errors and warnings go to the Problems panel.
  // `binaryLog` records the build in that MSBuild binary log (-bl).
  const runBuild = async (solution: string, project: string | undefined, target: Target,
    options: BuildOptions = {}): Promise<boolean> => {
    const settings = options.settings ?? explorer.settings(solution);
    if (!await explorer.approve(solution)) return false;
    const info = await explorer.info(solution);
    for (const entry of info.projects) {
      if (entry.exists && !isUnloaded(settings, entry) && !await explorer.approve(entry.path)) return false;
    }
    if (vscode.workspace.getConfiguration('drlove').get<boolean>('saveBeforeBuild', true) &&
      vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled) && !await vscode.workspace.saveAll(false))
      throw new Error(l10n.t('Some files could not be saved. Operation cancelled.'));
    const selected = project ? info.projects.find(p => same(p.path, project)) : undefined;
    if (project && !selected) throw new Error(l10n.t('The project is no longer part of this solution.'));
    const active = settings.active ?? info.active;
    const scope = project ?? solution;
    const action = options.projectOnly ? l10n.t('{0} (Project Only)', targetLabels[target]) : targetLabels[target];
    const label = `${action} — ${path.basename(scope)} · ${configurationLabel(project ? selected!.mapping : active)}`;
    if (options.clear !== false) {
      output.clear();
      diagnostics.clear();
    }
    output.show(true);
    output.appendLine(`========== ${label} ==========`);
    const controller = new AbortController();
    running = controller;
    await explorer.setBuilding(true);
    const started = Date.now();
    try {
      const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: label, cancellable: true }, async (_, token) => {
        const subscription = token.onCancellationRequested(() => controller.abort());
        try {
          return await build(solution, project, target, settings, line => {
            output.appendLine(line);
            report(line, scope);
            options.onOutput?.(line);
          }, controller.signal, options.projectOnly, options.binaryLog ? { binaryLog: options.binaryLog } : undefined);
        } finally { subscription.dispose(); }
      });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (controller.signal.aborted) {
        output.appendLine(`========== ${l10n.t('Operation cancelled ({0} s)', seconds)} ==========`);
        return false;
      }
      if (code !== 0) {
        output.appendLine(`========== ${l10n.t('Failed (exit code {0}, {1} s)', code, seconds)} ==========`);
        throw new Error(l10n.t('{0} failed. See the Problems and Output panels.', label));
      }
      output.appendLine(`========== ${l10n.t('Succeeded ({0} s)', seconds)} ==========`);
      if (target === 'Build' || target === 'Rebuild') built.fire({ solution, project });
      return true;
    } finally {
      running = undefined;
      await explorer.setBuilding(false);
    }
  };
  buildRunner = runBuild;

  const scopeOf = async (node: SolutionNode | undefined) => {
    if (node && !['solution', 'project'].includes(node.kind)) throw new Error(l10n.t('Select a solution or a project.'));
    const solution = await currentSolution(explorer, node);
    return { solution, project: node?.kind === 'project' ? node.project!.path : undefined };
  };

  const targets: Record<string, Target> = { build: 'Build', rebuild: 'Rebuild', clean: 'Clean', restore: 'Restore', publish: 'Publish', test: 'Test' };
  for (const [command, target] of Object.entries(targets)) {
    r(command, async node => {
      const { solution, project } = await scopeOf(node);
      await runBuild(solution, project, target);
    });
  }
  for (const [command, target] of [['buildProjectOnly', 'Build'], ['rebuildProjectOnly', 'Rebuild'], ['cleanProjectOnly', 'Clean']] as const) {
    r(command, async node => {
      const project = need(node, 'project');
      await runBuild(project.solution, project.project!.path, target, { projectOnly: true });
    });
  }
  // Pack (dotnet pack, or Visual Studio MSBuild -t:Pack): SDK-style .NET projects, in the configuration the project builds
  // in for the active solution configuration. Projects with IsPackable=false build without creating a package.
  r('pack', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    if (!['cs', 'vb', 'fs'].includes(target.language)) throw new Error(l10n.t('Pack applies to .NET projects.'));
    if (!await explorer.approve(project)) return;
    const evaluation = await explorer.evaluation(target.solution, project);
    if (!evaluation.sdkStyle) throw new Error(l10n.t('Pack requires an SDK-style project; use nuget pack with a .nuspec file for this project.'));
    const packages: string[] = [];
    const done = await runBuild(target.solution, project, 'Pack', {
      onOutput: line => {
        const file = createdPackage(line);
        if (file) packages.push(file);
      }
    });
    if (!done) return;
    const nupkg = packages.find(file => /\.nupkg$/i.test(file));
    if (!nupkg) {
      void vscode.window.showInformationMessage(l10n.t('{0} is not packable (IsPackable is false): no NuGet package was created.', target.name));
      return;
    }
    output.appendLine(l10n.t('Package created: {0}', nupkg));
    const reveal = l10n.t('Open Containing Folder');
    // Not awaited: the notification must not keep the explorer busy.
    void vscode.window.showInformationMessage(l10n.t('Package created: {0}', path.basename(nupkg)), reveal).then(choice => {
      if (choice === reveal) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(nupkg));
    });
  });
  r('buildSolution', async () => {
    await runBuild(await currentSolution(explorer), undefined, 'Build');
  });
  r('rebuildSolution', async () => {
    await runBuild(await currentSolution(explorer), undefined, 'Rebuild');
  });
  r('cleanSolution', async () => {
    await runBuild(await currentSolution(explorer), undefined, 'Clean');
  });
  context.subscriptions.push(vscode.commands.registerCommand('drlove.cancelBuild', () => {
    running?.abort();
    for (const cancel of cancellers) cancel();
  }));

  // Builds the solution once per configuration (Batch Build). Returns false when cancelled; throws when some failed.
  const batch = async (solution: string, configurations: Configuration[], target: Target): Promise<boolean> => {
    const settings = explorer.settings(solution);
    const failures: string[] = [];
    output.clear();
    diagnostics.clear();
    for (const [index, configuration] of configurations.entries()) {
      try {
        if (!await runBuild(solution, undefined, target, { settings: { ...settings, active: configuration }, clear: false })) return false;
      } catch {
        failures.push(configurationLabel(configuration));
      }
      if (index < configurations.length - 1) output.appendLine('');
    }
    output.appendLine(l10n.t('Batch Build: {0} succeeded, {1} failed.', configurations.length - failures.length, failures.length));
    if (failures.length) throw new Error(l10n.t('Batch Build failed for {0}.', failures.join(', ')));
    void vscode.window.showInformationMessage(configurations.length === 1
      ? l10n.t('Batch Build succeeded ({0} configuration).', configurations.length)
      : l10n.t('Batch Build succeeded ({0} configurations).', configurations.length));
    return true;
  };

  r('batchBuild', async node => {
    const solution = await currentSolution(explorer, node);
    if (useWindows()) {
      await openBatchBuild(explorer, solution, batch);
      return;
    }
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    const active = configurationLabel(settings.active ?? info.active);
    const picked = await vscode.window.showQuickPick(info.buildTypes.flatMap(configurationName => info.platforms.map(platform => {
      const value: Configuration = { configurationName, platform };
      return { label: configurationLabel(value), value, picked: configurationLabel(value) === active };
    })), { title: l10n.t('Batch Build: Select Configurations'), canPickMany: true });
    if (!picked?.length) return;
    const target = await vscode.window.showQuickPick([
      { label: targetLabels.Build, value: 'Build' as Target }, { label: targetLabels.Rebuild, value: 'Rebuild' as Target },
      { label: targetLabels.Clean, value: 'Clean' as Target }
    ], { title: l10n.t('Batch Build: Select Action') });
    if (!target) return;
    await batch(solution, picked.map(p => p.value), target.value);
  });

  // ===== Start, debug and launch profiles =====
  // Builds, then starts each startup project: under the debugger (F5) or as a VS Code task (Ctrl+F5).
  const launch = async (solution: string, entries: StartupEntry[], debug: boolean) => {
    const settings = explorer.settings(solution);
    if (!entries.length) throw new Error(l10n.t('No startup project.'));
    const ok = entries.length === 1 ? await runBuild(solution, entries[0].project, 'Build') : await runBuild(solution, undefined, 'Build');
    if (!ok) return;
    for (const entry of entries) {
      const project = entry.project;
      const evaluation = await evaluateProject(solution, project, settings);
      if (!evaluation.executable || !evaluation.targetPath) throw new Error(l10n.t('{0} does not produce an executable.', path.basename(project)));
      if (!fs.existsSync(evaluation.targetPath)) throw new Error(l10n.t('Build output not found: {0}', evaluation.targetPath));
      const profile = profileFor(project, settings);
      const name = path.basename(project, path.extname(project));
      let withDebugger = debug && entry.action === 'start';
      if (withDebugger) {
        const extension = debuggerExtension(evaluation.language);
        if (!vscode.extensions.getExtension(extension.id)) {
          const install = l10n.t('Install Extension');
          const choice = await vscode.window.showWarningMessage(l10n.t('Debugging {0} requires the {1} extension.', name, extension.label),
            { modal: true }, install, l10n.t('Start Without Debugging'));
          if (choice === install) {
            await vscode.commands.executeCommand('workbench.extensions.installExtension', extension.id);
            void vscode.window.showInformationMessage(l10n.t('Extension installed. Start debugging again (F5).'));
            return;
          }
          if (!choice) return;
          withDebugger = false;
        }
      }
      if (withDebugger) {
        const configuration = debugConfiguration(project, evaluation, profile);
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project));
        if (!await vscode.debug.startDebugging(folder, configuration as vscode.DebugConfiguration))
          throw new Error(l10n.t('Unable to start the debugger for {0}.', name));
        continue;
      }
      const plan = launchPlan(project, evaluation, profile);
      const task = new vscode.Task({ type: 'drlove', project }, vscode.TaskScope.Workspace, name, 'MS',
        new vscode.ProcessExecution(plan.command, plan.args, { cwd: plan.cwd, env: plan.env }), []);
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true };
      await vscode.tasks.executeTask(task);
      if (plan.url) setTimeout(() => void vscode.env.openExternal(vscode.Uri.parse(plan.url!)), 2500);
    }
  };

  const startup = async (node: SolutionNode | undefined, debug: boolean) => {
    if (explorer.busy) throw new Error(l10n.t('MS Solution Manager is already running an operation.'));
    const solution = await currentSolution(explorer, node);
    const entries = explorer.settings(solution).startup ?? [];
    if (!entries.length) {
      const chooseProject = l10n.t('Choose Project');
      const choice = await vscode.window.showWarningMessage(l10n.t('No startup project is set.'), { modal: true },
        chooseProject, l10n.t('Multiple Startup Projects...'));
      if (choice) await vscode.commands.executeCommand(choice === chooseProject ? 'drlove.chooseStartup' : 'drlove.setStartupProjects',
        node?.kind === 'solution' ? node : undefined);
      return;
    }
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    for (const entry of entries) {
      const project = info.projects.find(p => same(p.path, entry.project));
      if (!project) throw new Error(l10n.t('Startup project is not in the solution: {0}', entry.project));
      if (isUnloaded(settings, project)) throw new Error(l10n.t('Startup project is unloaded: {0}', project.name));
    }
    explorer.busy = true;
    try {
      await launch(solution, entries, debug);
    } finally {
      explorer.busy = false;
    }
  };
  r('debugStartup', node => startup(node, true), false);
  r('runStartup', node => startup(node, false), false);
  r('debugProject', async node => {
    const target = need(node, 'project');
    await launch(target.solution, [{ project: target.project!.path, action: 'start' }], true);
  });
  r('runProject', async node => {
    const target = need(node, 'project');
    await launch(target.solution, [{ project: target.project!.path, action: 'run' }], false);
  });

  r('chooseStartup', async node => {
    const solution = await currentSolution(explorer, node);
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    const picked = await vscode.window.showQuickPick(info.projects.filter(p => p.exists && p.supported && !isUnloaded(settings, p))
      .map(p => ({ label: p.name, description: p.path, project: p.path })), { title: l10n.t('Startup Project') });
    if (!picked) return;
    if (!await explorer.approve(picked.project)) return;
    const evaluation = await evaluateProject(solution, picked.project, settings);
    if (!evaluation.executable) throw new Error(l10n.t('The startup project must produce an executable.'));
    await explorer.configure(solution, { ...settings, startup: [{ project: picked.project, action: 'start' }] });
  });

  r('selectLaunchProfile', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    const settings = explorer.settings(target.solution);
    if (target.language === 'cpp') {
      await vscode.commands.executeCommand('drlove.projectProperties', target);
      return;
    }
    const profiles = readProfiles(project);
    const current = profileFor(project, settings)?.name;
    const picked = await vscode.window.showQuickPick([
      ...profiles.map(p => ({ label: p.name, description: p.name === current ? l10n.t('{0} · current', p.commandName) : p.commandName,
        detail: supportedProfile(p) ? p.applicationUrl ?? p.commandLineArgs ?? '' : l10n.t('Not supported by MS Solution Manager (IIS, Docker...)'), profile: p })),
      { label: `$(go-to-file) ${l10n.t('Open {0}', 'launchSettings.json')}`, profile: undefined }
    ], { title: l10n.t('Launch Profile — {0}', target.name) });
    if (!picked) return;
    if (!picked.profile) {
      await vscode.commands.executeCommand('drlove.openLaunchSettings', target);
      return;
    }
    if (!supportedProfile(picked.profile)) throw new Error(l10n.t('This launch profile type is not supported.'));
    await explorer.configure(target.solution, { ...settings, profiles: { ...settings.profiles, [project]: picked.profile.name } });
  }, false);

  r('openLaunchSettings', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    if (target.language === 'cpp') throw new Error(l10n.t('C++ projects use the Debugging page of the project properties.'));
    const file = launchSettingsPath(project);
    if (!fs.existsSync(file)) {
      if (!await confirm(l10n.t('Create {0}?', 'launchSettings.json'), file, l10n.t('Create'))) return;
      if (!await explorer.approve(project)) return;
      const evaluation = await evaluateProject(target.solution, project, explorer.settings(target.solution));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, defaultLaunchSettings(project, evaluation));
      explorer.refresh();
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  });

  return {
    output, diagnostics, add, report,
    onCancel: cancel => {
      cancellers.add(cancel);
      return new vscode.Disposable(() => cancellers.delete(cancel));
    },
    build: (solution, project) => runBuild(solution, project, 'Build'),
    onDidBuild: built.event
  };
}
