import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BuildMessage, createdPackage, parseBuildLine, stripAnsi } from './core/BuildOutput';
import { codeCleanup } from './core/CodeStyle';
import { debugConfiguration, debuggerExtension, defaultLaunchSettings, isJavaScriptProject, launchPlan, launchSettingsPath, LaunchProfile, readProfiles, supportedProfile } from './core/Launch';
import { PublishRequest } from './core/Publish';
import {
  build, Configuration, evaluateProject, evaluateProperties, invoke, parseProperties, parseTargets, Settings, StartupEntry, Target, upToDateCheck,
  UpToDateResult
} from './core/SolutionParser';
import { configurationLabel, isUnloaded, same, SolutionExplorer, SolutionNode } from './views/SolutionExplorer';
import { confirm, currentSolution, need, register } from './ui';
import { openBatchBuild } from './windows/BatchBuild';
import { useWindows } from './windows/Window';
import { l10n } from './core/l10n';
import { setting } from './renamed';
import { BuildLog } from './buildLog';

// Display names of the MSBuild targets (the Target values themselves are passed to MSBuild untranslated).
const targetLabels: Record<Target, string> = {
  Build: l10n.t('Build'), Rebuild: l10n.t('Rebuild'), Clean: l10n.t('Clean'), Restore: l10n.t('Restore'), Publish: l10n.t('Publish'), Test: l10n.t('Test'),
  Pack: l10n.t('Pack'), Compile: l10n.t('Compile'), Custom: l10n.t('Run MSBuild Target')
};
const verbosities = ['quiet', 'minimal', 'normal', 'detailed', 'diagnostic'];
// Targets listed first by Run MSBuild Target..., when the project defines them.
const commonTargets = ['Build', 'Rebuild', 'Clean', 'Restore', 'Publish', 'Pack', 'VSTest', 'Test', 'Run', 'GetTargetPath', 'ResolveReferences',
  'GenerateBuildDependencyFile', 'ClCompile', 'Link', 'Lib', 'Midl', 'ResourceCompile'];

export function profileFor(project: string, settings: Settings): LaunchProfile | undefined {
  let profiles: LaunchProfile[] = [];
  try { profiles = readProfiles(project); } catch { /* invalid launchSettings.json: ignored like dotnet run --no-launch-profile */ }
  const name = settings.profiles?.[project];
  return profiles.find(p => p.name === name && supportedProfile(p)) ?? profiles.find(supportedProfile);
}

/** No startup project is set: offers to choose one (F5, Ctrl+F5, Start with Hot Reload). */
export async function askForStartup(node: SolutionNode | undefined): Promise<void> {
  const chooseProject = l10n.t('Choose Project');
  const choice = await vscode.window.showWarningMessage(l10n.t('No startup project is set.'), { modal: true },
    chooseProject, l10n.t('Multiple Startup Projects...'));
  if (choice) await vscode.commands.executeCommand(choice === chooseProject ? 'ms.chooseStartup' : 'ms.setStartupProjects',
    node?.kind === 'solution' ? node : undefined);
}

/** Build output (Output panel or build terminal), Problems entries and Cancel Build, shared by solution builds and folder project builds. */
export interface BuildServices {
  output: BuildLog;
  diagnostics: vscode.DiagnosticCollection;
  /** Adds a problem to the Problems panel (once). */
  add(message: BuildMessage): void;
  /** Adds the problem printed on a line of build output, if any (MSBuild, MSVC, GCC and Clang formats). */
  report(line: string, owner: string): void;
  /** Registers what Cancel Build (ms.cancelBuild, Ctrl+Break) stops, until disposed. */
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
  /** Publish with a publish profile (Publish window): the profile and the configuration, platform, framework and folder it uses. */
  profile?: PublishRequest;
  /** Build Selection: these projects of the solution (selected projects, or the projects of a solution folder), named `label`. */
  selection?: { projects: string[]; label: string };
  /** Compile: this C++ source file of the project, compiled alone. */
  file?: string;
  /** Run MSBuild Target...: the targets and global properties. */
  custom?: { targets: string[]; properties: Record<string, string> };
};

// Build entry point for the feature areas (e.g. diagnostics: Build with Binary Log), set by registerBuilds.
export let buildRunner: ((solution: string, project: string | undefined, target: Target, options?: BuildOptions) => Promise<boolean>) | undefined;

export function registerBuilds(context: vscode.ExtensionContext, explorer: SolutionExplorer): BuildServices {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const output = new BuildLog();
  const diagnostics = vscode.languages.createDiagnosticCollection('ms');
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

  // Fast up-to-date check (ms.fastUpToDateCheck, core/UpToDate.cs): start of the last build of each project in this
  // session, and whether it failed (an input changed during a build, or a failed build, is not up to date), per solution
  // configuration.
  const lastBuilds = new Map<string, { path: string; configuration: string; started: number; failed: boolean }>();
  const buildKey = (configuration: string, file: string) => `${configuration}\0${process.platform === 'win32' ? file.toLowerCase() : file}`;
  const checkUpToDate = async (solution: string, project: string | undefined, settings: Settings, options: BuildOptions, configuration: string) => {
    const entries = [...lastBuilds.values()].filter(e => e.configuration === configuration);
    try {
      return await upToDateCheck(solution, project, settings, {
        selection: options.selection?.projects,
        builtSince: Object.fromEntries(entries.filter(e => !e.failed).map(e => [e.path, e.started])),
        failed: entries.filter(e => e.failed).map(e => e.path)
      }, options.projectOnly);
    } catch (error) {
      output.appendLine(l10n.t('Fast up-to-date check skipped: {0}', error instanceof Error ? error.message : String(error)));
      return undefined;
    }
  };
  // Like Visual Studio's up-to-date check log: why each project builds.
  const reportUpToDate = (result: UpToDateResult) => {
    const current = result.projects.filter(p => p.status === 'upToDate').length;
    const others = result.projects.filter(p => p.status !== 'upToDate');
    if (!others.length) {
      output.appendLine(l10n.t('Fast up-to-date check: all projects are up to date ({0}).', current));
      return;
    }
    output.appendLine(l10n.t('Fast up-to-date check: {0} of {1} projects are up to date.', current, result.projects.length));
    for (const state of others.slice(0, 20)) output.appendLine(`  ${state.name}: ${state.reason ?? ''}`);
    if (others.length > 20) output.appendLine(`  ${l10n.t('... and {0} more.', others.length - 20)}`);
  };
  const recordBuild = (result: UpToDateResult | undefined, configuration: string, started: number, failed: boolean) => {
    for (const state of result?.projects ?? [])
      if (!failed || state.status !== 'upToDate')
        lastBuilds.set(buildKey(configuration, state.path), { path: state.path, configuration, started, failed });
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
    if (setting<boolean>('saveBeforeBuild', true) &&
      vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled) && !await vscode.workspace.saveAll(false))
      throw new Error(l10n.t('Some files could not be saved. Operation cancelled.'));
    const selected = project ? info.projects.find(p => same(p.path, project)) : undefined;
    if (project && !selected) throw new Error(l10n.t('The project is no longer part of this solution.'));
    const active = settings.active ?? info.active;
    const scope = project ?? solution;
    const profile = project && target === 'Publish' ? options.profile : undefined;
    const action = options.projectOnly ? l10n.t('{0} (Project Only)', targetLabels[target])
      : profile ? `${targetLabels[target]} (${profile.profile})`
      : options.custom ? `${targetLabels.Custom}: ${options.custom.targets.join(';')}` : targetLabels[target];
    const configuration = profile ? { configurationName: profile.configuration, platform: profile.platform ?? selected!.mapping.platform }
      : project ? selected!.mapping : active;
    const subject = options.file ? path.basename(options.file) : options.selection?.label ?? path.basename(scope);
    const label = `${action} — ${subject} · ${configurationLabel(configuration)}`;
    if (options.clear !== false) {
      output.clear();
      diagnostics.clear();
    }
    output.show(true);
    output.appendLine(`========== ${label} ==========`, 'title');
    const controller = new AbortController();
    running = controller;
    await explorer.setBuilding(true);
    const started = Date.now();
    // Like Visual Studio's option to stop the build when a project fails: the first error cancels the remaining work.
    const stopOnError = target !== 'Test' && setting<boolean>('stopBuildOnFirstError', false);
    let stopped = false;
    // Builds that MSBuild would find up to date are skipped; a solution build gives MSBuild only the projects that are not
    // up to date (with those depending on them). Builds with a binary log always run MSBuild.
    const fastCheck = target === 'Build' && !options.binaryLog && setting<boolean>('fastUpToDateCheck', true);
    const checkedConfiguration = configurationLabel(active);
    let checked: UpToDateResult | undefined;
    try {
      const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: label, cancellable: true }, async (_, token) => {
        const subscription = token.onCancellationRequested(() => controller.abort());
        try {
          if (fastCheck) {
            checked = await checkUpToDate(solution, project, settings, options, checkedConfiguration);
            if (checked) reportUpToDate(checked);
            if (controller.signal.aborted) return 2;
            if (checked && !checked.build.length) return 0;
          }
          const data: Record<string, unknown> = {};
          if (output.colored) data.colors = true;
          if (options.binaryLog) data.binaryLog = options.binaryLog;
          if (profile) Object.assign(data, { publishProfile: profile.profile, configuration: profile.configuration, platform: profile.platform,
            framework: profile.framework, publishDir: profile.publishDir });
          const verbosity = setting<string>('buildVerbosity', 'minimal');
          if (verbosity !== 'minimal' && verbosities.includes(verbosity)) data.verbosity = verbosity;
          const parallel = setting<number>('maxParallelBuilds', 0);
          if (Number.isInteger(parallel) && parallel > 0) data.maxCpuCount = parallel;
          if (options.selection) data.projects = options.selection.projects;
          if (!project && checked && checked.build.length < checked.roots.length) data.projects = checked.build;
          if (options.file) data.file = options.file;
          if (options.custom) Object.assign(data, { targets: options.custom.targets.join(';'), properties: options.custom.properties });
          return await build(solution, project, target, settings, line => {
            output.appendLine(line);
            const message = parseBuildLine(line, scope);
            if (message) {
              add(message);
              if (stopOnError && message.severity === 'error' && !stopped) {
                stopped = true;
                controller.abort();
              }
            }
            options.onOutput?.(stripAnsi(line));
          }, controller.signal, options.projectOnly, Object.keys(data).length ? data : undefined);
        } finally { subscription.dispose(); }
      });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (stopped) {
        recordBuild(checked, checkedConfiguration, started, true);
        output.appendLine(`========== ${l10n.t('Stopped at the first error ({0} s)', seconds)} ==========`, 'failure');
        throw new Error(l10n.t('{0} failed. See the Problems and Output panels.', label));
      }
      if (controller.signal.aborted) {
        recordBuild(checked, checkedConfiguration, started, true);
        output.appendLine(`========== ${l10n.t('Operation cancelled ({0} s)', seconds)} ==========`, 'cancelled');
        return false;
      }
      if (code !== 0) {
        recordBuild(checked, checkedConfiguration, started, true);
        output.appendLine(`========== ${l10n.t('Failed (exit code {0}, {1} s)', code, seconds)} ==========`, 'failure');
        throw new Error(l10n.t('{0} failed. See the Problems and Output panels.', label));
      }
      if (checked && !checked.build.length)
        output.appendLine(`========== ${l10n.t('{0} up-to-date, nothing to build ({1} s)', checked.projects.length, seconds)} ==========`, 'success');
      else {
        recordBuild(checked, checkedConfiguration, started, false);
        output.appendLine(`========== ${l10n.t('Succeeded ({0} s)', seconds)} ==========`, 'success');
      }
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

  // Build Selection, like Visual Studio: several selected projects, or the projects of solution folders and their subfolders.
  // A single project keeps the project build; other selected items are ignored.
  const selectionOf = async (node: SolutionNode | undefined, nodes: SolutionNode[]) => {
    const picked = (nodes.length > 1 ? nodes : node ? [node] : []).filter(n => n.kind === 'project' || n.kind === 'solutionFolder');
    if (!picked.length || picked.length === 1 && picked[0].kind === 'project') return undefined;
    const solution = picked[0].solution;
    if (picked.some(n => !same(n.solution, solution))) throw new Error(l10n.t('Select projects of a single solution.'));
    const info = await explorer.info(solution);
    const folders = new Set(picked.filter(n => n.kind === 'solutionFolder').map(n => n.folder!));
    for (let grown = true; grown;) {
      grown = false;
      for (const folder of info.folders) {
        if (folder.parent && folders.has(folder.parent) && !folders.has(folder.path)) {
          folders.add(folder.path);
          grown = true;
        }
      }
    }
    const projects = info.projects.filter(p => p.folder && folders.has(p.folder) ||
      picked.some(n => n.kind === 'project' && same(n.project!.path, p.path))).map(p => p.path);
    if (!projects.length) throw new Error(l10n.t('The selection contains no project.'));
    return { solution, projects, label: picked.length === 1 ? picked[0].name : l10n.t('{0} projects', projects.length) };
  };

  const targets: Record<string, Target> = { build: 'Build', rebuild: 'Rebuild', clean: 'Clean', restore: 'Restore', publish: 'Publish', test: 'Test' };
  for (const [command, target] of Object.entries(targets)) {
    r(command, async (node, nodes) => {
      const selection = ['Build', 'Rebuild', 'Clean'].includes(target) ? await selectionOf(node, nodes) : undefined;
      if (selection) {
        await runBuild(selection.solution, undefined, target, { selection });
        return;
      }
      const { solution, project } = await scopeOf(node);
      await runBuild(solution, project, target);
    });
  }
  // Compile (Ctrl+F7): one C++ source file, without linking, like Visual Studio. The file is the selected Solution Explorer
  // item, otherwise the active editor's document.
  r('compileFile', async node => {
    let target = node?.kind === 'file' ? node : undefined;
    if (!target) {
      // A file of the File System view, or the active document: its item in the solution view.
      const document = vscode.window.activeTextEditor?.document;
      const file = node?.kind === 'fsFile' ? node.file : document?.uri.scheme === 'file' ? document.uri.fsPath : undefined;
      if (!file) throw new Error(l10n.t('Open a C++ source file of a project.'));
      target = await explorer.locate(file, false);
    }
    if (target?.kind !== 'file' || !target.project || target.language !== 'cpp' || target.item?.kind !== 'ClCompile')
      throw new Error(l10n.t('Compile applies to the C++ source files (ClCompile items) of loaded projects.'));
    await runBuild(target.solution, target.project.path, 'Compile', { file: target.file! });
  });
  // Run MSBuild Target...: any target of the project, listed by MSBuild without building, with optional global properties.
  // The last targets and properties are remembered per project.
  r('runTarget', async node => {
    const target = need(node, 'project');
    const solution = target.solution;
    const project = target.project!.path;
    const evaluation = await explorer.evaluation(solution, project).catch(() => undefined);
    const framework = evaluation && evaluation.targetFrameworks.length > 1 ? evaluation.targetFramework : undefined;
    const names = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: l10n.t('Listing MSBuild targets...') },
      () => invoke<string[]>(solution, { action: 'projectTargets', project, data: { framework } }, explorer.settings(solution)));
    const remembered = context.workspaceState.get<Record<string, { targets: string; properties: string }>>('ms.runTarget') ?? {};
    const last = Object.entries(remembered).find(([key]) => same(key, project))?.[1];
    const separator = vscode.QuickPickItemKind.Separator;
    const visible = names.filter(n => !n.startsWith('_'));
    const common = commonTargets.filter(n => visible.some(v => v.toLowerCase() === n.toLowerCase()));
    const other = visible.filter(n => !common.some(c => c.toLowerCase() === n.toLowerCase())).sort((a, b) => a.localeCompare(b));
    const typed = l10n.t('Enter Target Names...');
    const choice = await vscode.window.showQuickPick<vscode.QuickPickItem>([
      ...last ? [{ label: l10n.t('Recently Used'), kind: separator }, { label: last.targets, description: last.properties }] : [],
      { label: l10n.t('Common'), kind: separator }, ...common.map(label => ({ label })),
      { label: l10n.t('All Targets'), kind: separator }, ...other.map(label => ({ label })),
      { label: '', kind: separator }, { label: `$(edit) ${typed}`, description: l10n.t('Several targets, or targets starting with "_"') }
    ], { title: l10n.t('Run MSBuild Target: {0}', target.name), placeHolder: l10n.t('Target to run'), matchOnDescription: true });
    if (!choice) return;
    let chosen = choice.label;
    if (chosen === `$(edit) ${typed}`) {
      const text = await vscode.window.showInputBox({
        title: l10n.t('Run MSBuild Target: Target Names'), value: last?.targets, placeHolder: 'Target1;Target2',
        validateInput: value => parseTargets(value) ? undefined : l10n.t('Enter one or more MSBuild target names separated by semicolons.')
      });
      if (!text) return;
      chosen = text;
    }
    const list = parseTargets(chosen);
    if (!list) throw new Error(l10n.t('Enter one or more MSBuild target names separated by semicolons.'));
    const properties = await vscode.window.showInputBox({
      title: l10n.t('Run MSBuild Target: Global Properties'), prompt: l10n.t('Optional: Name=Value pairs separated by semicolons, passed with -property.'),
      value: last?.properties ?? '', placeHolder: 'Name=Value;Name2=Value2',
      validateInput: value => {
        try {
          parseProperties(value);
          return undefined;
        } catch (error) { return (error as Error).message; }
      }
    });
    if (properties === undefined) return;
    await context.workspaceState.update('ms.runTarget', {
      ...Object.fromEntries(Object.entries(remembered).filter(([key]) => !same(key, project))), [project]: { targets: list.join(';'), properties }
    });
    await runBuild(solution, project, 'Custom', { custom: { targets: list, properties: parseProperties(properties) } });
  });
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

  // Run Code Cleanup (Analyze and Code Cleanup): dotnet format of the solution or of a C# / Visual Basic project, which
  // applies the .editorconfig preferences, with the output, progress and Cancel Build of builds. Unsaved documents are saved
  // first: the files are rewritten on disk.
  r('codeCleanup', async node => {
    const { solution, project } = await scopeOf(node);
    if (project && !['cs', 'vb'].includes(node!.language)) throw new Error(l10n.t('Code Cleanup applies to C# and Visual Basic projects.'));
    const target = project ?? solution;
    if (!await explorer.approve(target)) return;
    if (vscode.workspace.textDocuments.some(doc => doc.isDirty && !doc.isUntitled) && !await vscode.workspace.saveAll(false))
      throw new Error(l10n.t('Some files could not be saved. Operation cancelled.'));
    const label = `${l10n.t('Code Cleanup')} — ${path.basename(target)}`;
    output.clear();
    output.show(true);
    output.appendLine(`========== ${label} ==========`, 'title');
    const controller = new AbortController();
    running = controller;
    await explorer.setBuilding(true);
    const started = Date.now();
    try {
      const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: label, cancellable: true }, async (_, token) => {
        const subscription = token.onCancellationRequested(() => controller.abort());
        try {
          return await codeCleanup(target, line => output.appendLine(line), controller.signal);
        } finally { subscription.dispose(); }
      });
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (controller.signal.aborted) {
        output.appendLine(`========== ${l10n.t('Operation cancelled ({0} s)', seconds)} ==========`, 'cancelled');
        return;
      }
      if (code !== 0) {
        output.appendLine(`========== ${l10n.t('Failed (exit code {0}, {1} s)', code, seconds)} ==========`, 'failure');
        throw new Error(l10n.t('{0} failed. See the Problems and Output panels.', label));
      }
      output.appendLine(`========== ${l10n.t('Succeeded ({0} s)', seconds)} ==========`, 'success');
    } finally {
      running = undefined;
      await explorer.setBuilding(false);
    }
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
  context.subscriptions.push(vscode.commands.registerCommand('ms.cancelBuild', () => {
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
    output.appendLine(l10n.t('Batch Build: {0} succeeded, {1} failed.', configurations.length - failures.length, failures.length), failures.length ? 'failure' : 'success');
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
      const script = isJavaScriptProject(project);
      const evaluation = script ? await evaluateProperties(solution, project, settings, ['StartupCommand']) : await evaluateProject(solution, project, settings);
      if (!evaluation.executable || !evaluation.targetPath) throw new Error(l10n.t('{0} does not produce an executable.', path.basename(project)));
      if (!script && !fs.existsSync(evaluation.targetPath)) throw new Error(l10n.t('Build output not found: {0}', evaluation.targetPath));
      const profile = profileFor(project, settings);
      const name = path.basename(project, path.extname(project));
      let withDebugger = debug && entry.action === 'start';
      if (withDebugger) {
        const extension = debuggerExtension(evaluation.language, project);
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
      const execution = plan.shell ? new vscode.ShellExecution(plan.command, { cwd: plan.cwd, env: plan.env })
        : new vscode.ProcessExecution(plan.command, plan.args, { cwd: plan.cwd, env: plan.env });
      const task = new vscode.Task({ type: 'ms', project }, vscode.TaskScope.Workspace, name, 'MS', execution, []);
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true };
      await vscode.tasks.executeTask(task);
      if (plan.url) setTimeout(() => void vscode.env.openExternal(vscode.Uri.parse(plan.url!)), 2500);
    }
  };

  const startup = async (node: SolutionNode | undefined, debug: boolean) => {
    if (explorer.busy) throw new Error(l10n.t('MS Solution Manager is already running an operation.'));
    const solution = await currentSolution(explorer, node);
    const entries = explorer.settings(solution).startup ?? [];
    if (!entries.length) return askForStartup(node);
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
      await vscode.commands.executeCommand('ms.projectProperties', target);
      return;
    }
    const profiles = readProfiles(project);
    const current = profileFor(project, settings)?.name;
    const picked = await vscode.window.showQuickPick([
      ...profiles.map(p => ({ label: p.name, description: p.name === current ? l10n.t('{0} · current', p.commandName) : p.commandName,
        detail: supportedProfile(p) ? p.applicationUrl ?? p.commandLineArgs ?? '' : l10n.t('Not supported by MS Solution Manager (IIS, Docker...)'), profile: p })),
      { label: `$(go-to-file) ${l10n.t('Open {0}', 'launchSettings.json')}`, profile: undefined },
      { label: `$(settings) ${l10n.t('Launch Profiles...')}`, profile: undefined, window: true }
    ], { title: l10n.t('Launch Profile — {0}', target.name) });
    if (!picked) return;
    if (!picked.profile) {
      await vscode.commands.executeCommand('window' in picked ? 'ms.launchProfiles' : 'ms.openLaunchSettings', target);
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
