import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseBuildLine } from './core/BuildOutput';
import { debugConfiguration, debuggerExtension, defaultLaunchSettings, launchPlan, launchSettingsPath, LaunchProfile, readProfiles, supportedProfile } from './core/Launch';
import { build, Configuration, evaluateProject, Settings, StartupEntry, Target } from './core/SolutionParser';
import { configurationLabel, isUnloaded, same, SolutionExplorer, SolutionNode } from './views/SolutionExplorer';
import { confirm, currentSolution, need, register } from './ui';

function profileFor(project: string, settings: Settings): LaunchProfile | undefined {
  let profiles: LaunchProfile[] = [];
  try { profiles = readProfiles(project); } catch { /* invalid launchSettings.json: ignored like dotnet run --no-launch-profile */ }
  const name = settings.profiles?.[project];
  return profiles.find(p => p.name === name && supportedProfile(p)) ?? profiles.find(supportedProfile);
}

export function registerBuilds(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const output = vscode.window.createOutputChannel('Dr.Love — Build');
  const diagnostics = vscode.languages.createDiagnosticCollection('drlove');
  let running: AbortController | undefined;
  context.subscriptions.push(output, diagnostics, { dispose: () => running?.abort() });

  const report = (line: string, owner: string) => {
    const message = parseBuildLine(line, owner);
    if (!message) return;
    const uri = vscode.Uri.file(message.file);
    const position = new vscode.Position(message.line, message.column);
    const entry = new vscode.Diagnostic(new vscode.Range(position, position.translate(0, 1)), message.message,
      message.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
    entry.code = message.code;
    entry.source = 'Dr.Love';
    const existing = diagnostics.get(uri) ?? [];
    if (!existing.some(d => d.message === entry.message && d.range.isEqual(entry.range) && d.code === entry.code))
      diagnostics.set(uri, [...existing, entry]);
  };

  // Builds the solution or one project with Visual Studio's output conventions. Returns false when cancelled
  // (or a file was not approved), true on success; throws on failure. Errors and warnings go to the Problems panel.
  const runBuild = async (solution: string, project: string | undefined, target: Target,
    options: { projectOnly?: boolean; settings?: Settings; clear?: boolean } = {}): Promise<boolean> => {
    const settings = options.settings ?? explorer.settings(solution);
    if (!await explorer.approve(solution)) return false;
    const info = await explorer.info(solution);
    for (const entry of info.projects) {
      if (entry.exists && !isUnloaded(settings, entry) && !await explorer.approve(entry.path)) return false;
    }
    if (vscode.workspace.getConfiguration('drlove').get<boolean>('saveBeforeBuild', true) &&
      vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled) && !await vscode.workspace.saveAll(false))
      throw new Error('Some files could not be saved. Operation cancelled.');
    const selected = project ? info.projects.find(p => same(p.path, project)) : undefined;
    if (project && !selected) throw new Error('The project is no longer part of this solution.');
    const active = settings.active ?? info.active;
    const scope = project ?? solution;
    const label = `${target}${options.projectOnly ? ' (Project Only)' : ''} — ${path.basename(scope)} · ${configurationLabel(project ? selected!.mapping : active)}`;
    if (options.clear !== false) {
      output.clear();
      diagnostics.clear();
    }
    output.show(true);
    output.appendLine(`========== ${label} ==========`);
    const controller = new AbortController();
    running = controller;
    await vscode.commands.executeCommand('setContext', 'drlove.building', true);
    const started = Date.now();
    try {
      const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: label, cancellable: true }, async (_, token) => {
        const subscription = token.onCancellationRequested(() => controller.abort());
        try {
          return await build(solution, project, target, settings, line => {
            output.appendLine(line);
            report(line, scope);
          }, controller.signal, options.projectOnly);
        } finally { subscription.dispose(); }
      });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (controller.signal.aborted) {
        output.appendLine(`========== Operation cancelled (${seconds} s) ==========`);
        return false;
      }
      if (code !== 0) {
        output.appendLine(`========== Failed (exit code ${code}, ${seconds} s) ==========`);
        throw new Error(`${label} failed. See the Problems and Output panels.`);
      }
      output.appendLine(`========== Succeeded (${seconds} s) ==========`);
      return true;
    } finally {
      running = undefined;
      await vscode.commands.executeCommand('setContext', 'drlove.building', false);
    }
  };

  const scopeOf = async (node: SolutionNode | undefined) => {
    if (node && !['solution', 'project'].includes(node.kind)) throw new Error('Select a solution or a project.');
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
  r('buildSolution', async () => {
    await runBuild(await currentSolution(explorer), undefined, 'Build');
  });
  r('rebuildSolution', async () => {
    await runBuild(await currentSolution(explorer), undefined, 'Rebuild');
  });
  r('cleanSolution', async () => {
    await runBuild(await currentSolution(explorer), undefined, 'Clean');
  });
  context.subscriptions.push(vscode.commands.registerCommand('drlove.cancelBuild', () => running?.abort()));

  r('batchBuild', async node => {
    const solution = await currentSolution(explorer, node);
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    const active = configurationLabel(settings.active ?? info.active);
    const picked = await vscode.window.showQuickPick(info.buildTypes.flatMap(configurationName => info.platforms.map(platform => {
      const value: Configuration = { configurationName, platform };
      return { label: configurationLabel(value), value, picked: configurationLabel(value) === active };
    })), { title: 'Batch Build: Select Configurations', canPickMany: true });
    if (!picked?.length) return;
    const target = await vscode.window.showQuickPick([
      { label: 'Build', value: 'Build' as Target }, { label: 'Rebuild', value: 'Rebuild' as Target }, { label: 'Clean', value: 'Clean' as Target }
    ], { title: 'Batch Build: Select Action' });
    if (!target) return;
    const failures: string[] = [];
    output.clear();
    diagnostics.clear();
    for (const [index, choice] of picked.entries()) {
      try {
        if (!await runBuild(solution, undefined, target.value, { settings: { ...settings, active: choice.value }, clear: false })) return;
      } catch {
        failures.push(choice.label);
      }
      if (index < picked.length - 1) output.appendLine('');
    }
    output.appendLine(`Batch Build: ${picked.length - failures.length} succeeded, ${failures.length} failed.`);
    if (failures.length) throw new Error(`Batch Build failed for ${failures.join(', ')}.`);
    void vscode.window.showInformationMessage(`Batch Build succeeded (${picked.length} configuration${picked.length === 1 ? '' : 's'}).`);
  });

  // ===== Start, debug and launch profiles =====
  // Builds, then starts each startup project: under the debugger (F5) or as a VS Code task (Ctrl+F5).
  const launch = async (solution: string, entries: StartupEntry[], debug: boolean) => {
    const settings = explorer.settings(solution);
    if (!entries.length) throw new Error('No startup project.');
    const ok = entries.length === 1 ? await runBuild(solution, entries[0].project, 'Build') : await runBuild(solution, undefined, 'Build');
    if (!ok) return;
    for (const entry of entries) {
      const project = entry.project;
      const evaluation = await evaluateProject(solution, project, settings);
      if (!evaluation.executable || !evaluation.targetPath) throw new Error(`${path.basename(project)} does not produce an executable.`);
      if (!fs.existsSync(evaluation.targetPath)) throw new Error(`Build output not found: ${evaluation.targetPath}`);
      const profile = profileFor(project, settings);
      const name = path.basename(project, path.extname(project));
      let withDebugger = debug && entry.action === 'start';
      if (withDebugger) {
        const extension = debuggerExtension(evaluation.language);
        if (!vscode.extensions.getExtension(extension.id)) {
          const choice = await vscode.window.showWarningMessage(`Debugging ${name} requires the ${extension.label} extension.`,
            { modal: true }, 'Install Extension', 'Start Without Debugging');
          if (choice === 'Install Extension') {
            await vscode.commands.executeCommand('workbench.extensions.installExtension', extension.id);
            void vscode.window.showInformationMessage('Extension installed. Start debugging again (F5).');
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
          throw new Error(`Unable to start the debugger for ${name}.`);
        continue;
      }
      const plan = launchPlan(project, evaluation, profile);
      const task = new vscode.Task({ type: 'drlove', project }, vscode.TaskScope.Workspace, name, 'Dr.Love',
        new vscode.ProcessExecution(plan.command, plan.args, { cwd: plan.cwd, env: plan.env }), []);
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true };
      await vscode.tasks.executeTask(task);
      if (plan.url) setTimeout(() => void vscode.env.openExternal(vscode.Uri.parse(plan.url!)), 2500);
    }
  };

  const startup = async (node: SolutionNode | undefined, debug: boolean) => {
    if (explorer.busy) throw new Error('A Dr.Love operation is already running.');
    const solution = await currentSolution(explorer, node);
    const entries = explorer.settings(solution).startup ?? [];
    if (!entries.length) {
      const choice = await vscode.window.showWarningMessage('No startup project is set.', { modal: true },
        'Choose Project', 'Multiple Startup Projects...');
      if (choice) await vscode.commands.executeCommand(choice === 'Choose Project' ? 'drlove.chooseStartup' : 'drlove.setStartupProjects',
        node?.kind === 'solution' ? node : undefined);
      return;
    }
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    for (const entry of entries) {
      const project = info.projects.find(p => same(p.path, entry.project));
      if (!project) throw new Error(`Startup project is not in the solution: ${entry.project}`);
      if (isUnloaded(settings, project)) throw new Error(`Startup project is unloaded: ${project.name}`);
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
      .map(p => ({ label: p.name, description: p.path, project: p.path })), { title: 'Startup Project' });
    if (!picked) return;
    if (!await explorer.approve(picked.project)) return;
    const evaluation = await evaluateProject(solution, picked.project, settings);
    if (!evaluation.executable) throw new Error('The startup project must produce an executable.');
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
      ...profiles.map(p => ({ label: p.name, description: `${p.commandName}${p.name === current ? ' · current' : ''}`,
        detail: supportedProfile(p) ? p.applicationUrl ?? p.commandLineArgs ?? '' : 'Not supported by Dr.Love (IIS, Docker...)', profile: p })),
      { label: '$(go-to-file) Open launchSettings.json', profile: undefined }
    ], { title: `Launch Profile — ${target.name}` });
    if (!picked) return;
    if (!picked.profile) {
      await vscode.commands.executeCommand('drlove.openLaunchSettings', target);
      return;
    }
    if (!supportedProfile(picked.profile)) throw new Error('This launch profile type is not supported.');
    await explorer.configure(target.solution, { ...settings, profiles: { ...settings.profiles, [project]: picked.profile.name } });
  }, false);

  r('openLaunchSettings', async node => {
    const target = need(node, 'project');
    const project = target.project!.path;
    if (target.language === 'cpp') throw new Error('C++ projects use the Debugging page of the project properties.');
    const file = launchSettingsPath(project);
    if (!fs.existsSync(file)) {
      if (!await confirm('Create launchSettings.json?', file, 'Create')) return;
      if (!await explorer.approve(project)) return;
      const evaluation = await evaluateProject(target.solution, project, explorer.settings(target.solution));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, defaultLaunchSettings(project, evaluation));
      explorer.refresh();
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  });
}
