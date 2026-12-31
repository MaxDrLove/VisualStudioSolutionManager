// Test Explorer: the .NET test projects of the open solutions (MSTest, xUnit, NUnit... any VSTest adapter) and the
// CTest tests of the CMake folder projects in the Testing view. .NET tests are grouped like Visual Studio's Test
// Explorer (project, namespace, class, test; data rows under their method) and discovered in the build output with the
// .NET SDK's test platform (src/core/VsTest.ts), again after each build; CTest tests are listed by ctest once the
// project is configured (src/core/CTest.ts), at their add_test line. Run and Debug build first, like Visual Studio,
// then report outcomes, durations, failure messages with their location (and stack for .NET) and the test output.
// Debug attaches the C# extension's debugger to the .NET test host, or starts the CTest program under the C/C++
// debugger. drlove.testExplorer "auto" leaves the .NET tests to the C# Dev Kit and the CTest tests to CMake Tools when
// they are installed (each has its own Test Explorer).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BuildServices } from './builds';
import {
  cmakeBuildDirectory, cmakeConfiguration, commandLine, ctestStep, FolderProject, missingToolMessage, nativeDebugConfiguration, readCMakeCache, runSteps,
  stepEnvironment
} from './core/BuildSystems';
import { check } from './core/Cli';
import {
  cmakeEnablesTesting, CTestCase, CTestLines, ctestListArguments, CTestOutcome, CTestProgress, CTestReport, ctestRunArguments, exitOutcome, nameGroups,
  parseCTestJUnit, parseCTestLine, parseCTestList, supportsJUnit, testEnvironment
} from './core/CTest';
import { debuggerExtension } from './core/Launch';
import { detectProjectFile } from './core/ProjectTypes';
import { evaluateProperties } from './core/SolutionParser';
import { runSettings, sdkTestPlatform, stackFrames, TestCase, testLabel, TestNode, TestResult, testTree, VsTestSession } from './core/VsTest';
import { l10n } from './core/l10n';
import { FolderProjects } from './views/FolderProjects';
import { isUnloaded, same, SolutionExplorer } from './views/SolutionExplorer';

const devKit = 'ms-dotnettools.csdevkit';
const cmakeTools = 'ms-vscode.cmake-tools';
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const key = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;

export interface TestExplorer {
  /** The test controller, while the Test Explorer is enabled (drlove.testExplorer). */
  readonly controller: vscode.TestController | undefined;
  /** Lists the test projects again and rediscovers the tests of the expanded ones. */
  refresh(): Promise<void>;
}

/**
 * Tests that Dr.Love shows (drlove.testExplorer): all ("on"), none ("off"), or ("auto") the .NET tests unless the
 * C# Dev Kit is installed and the CTest tests unless CMake Tools is installed.
 */
export function testKinds(): { dotnet: boolean; ctest: boolean } {
  const mode = vscode.workspace.getConfiguration('drlove').get<string>('testExplorer', 'auto');
  if (mode !== 'auto') return { dotnet: mode === 'on', ctest: mode === 'on' };
  return { dotnet: !vscode.extensions.getExtension(devKit), ctest: !vscode.extensions.getExtension(cmakeTools) };
}

/** Whether Dr.Love shows tests of any kind (testKinds). */
export function testExplorerEnabled(): boolean {
  const kinds = testKinds();
  return kinds.dotnet || kinds.ctest;
}

export function registerTesting(context: vscode.ExtensionContext, explorer: SolutionExplorer, builds: BuildServices, folders: FolderProjects): TestExplorer {
  let tests: Tests | undefined;
  const update = () => {
    if (!testExplorerEnabled()) {
      tests?.dispose();
      tests = undefined;
    } else if (tests) tests.kindsChanged();
    else tests = new Tests(explorer, builds, folders);
  };
  update();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('drlove.testExplorer')) update();
    }),
    vscode.extensions.onDidChange(update),
    { dispose: () => tests?.dispose() }
  );
  return {
    get controller() { return tests?.controller; },
    refresh: () => tests?.refresh() ?? Promise.resolve()
  };
}

interface TestProject {
  solution: string;
  /** Project file (.NET) or top-level CMakeLists.txt (CMake). */
  project: string;
  name: string;
  item: vscode.TestItem;
  /** Test item of each .NET test case id. */
  items: Map<string, vscode.TestItem>;
  /** .NET test case and ancestor item ids (project, namespace, class, method) of each test item id. */
  tests: Map<string, { test: TestCase; ancestors: string[] }>;
  /** CMake project whose CTest tests are shown (a .NET test project otherwise). */
  folder?: FolderProject;
  /** CTest test of each test item id. */
  ctests: Map<string, { test: CTestCase; item: vscode.TestItem }>;
  /** Tests discovered at least once (expanded in the Testing view or run). */
  resolved: boolean;
  /** Solution file name, shown when several solutions have test projects. */
  solutionLabel?: string;
  /** Target framework tested (the active one of a multi-targeted project, as in the Solution Explorer). */
  framework?: string;
  /** Configuration or preset of a CMake project, as in Folder Projects. */
  configuration?: string;
}

class Tests {
  readonly controller = vscode.tests.createTestController('drlove.tests', 'Dr.Love');
  private readonly output = vscode.window.createOutputChannel('Dr.Love — Tests');
  private readonly projects = new Map<string, TestProject>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Debug sessions started for tests, by marker: debugger configured (breakpoints sent), program output and exit code. */
  private readonly sessions = new Map<string, { configured?: () => void; output?: (text: string) => void; exited?: (code: number) => void }>();
  private loaded = false;
  private kinds = testKinds();
  private running = 0;
  private reload: NodeJS.Timeout | undefined;

  constructor(private readonly explorer: SolutionExplorer, private readonly builds: BuildServices, private readonly folders: FolderProjects) {
    this.controller.resolveHandler = async item => {
      if (!item) await this.load();
      else {
        const entry = this.projectOf(item);
        if (entry && entry.item === item) await this.discover(entry);
      }
    };
    this.controller.refreshHandler = () => this.refresh();
    this.controller.createRunProfile(l10n.t('Run'), vscode.TestRunProfileKind.Run, (request, token) => this.run(request, token, false), true);
    this.controller.createRunProfile(l10n.t('Debug'), vscode.TestRunProfileKind.Debug, (request, token) => this.run(request, token, true), true);
    // Solutions, projects or folder projects changed (refresh, configure, build): the test projects follow; after a
    // change of folder project, the CTest tests are listed again.
    let folderChanged = false;
    const later = (folder: boolean) => () => {
      if (!this.loaded) return;
      folderChanged ||= folder;
      clearTimeout(this.reload);
      this.reload = setTimeout(() => {
        const again = folderChanged;
        folderChanged = false;
        void this.load().then(async () => {
          if (!again || this.running) return;
          for (const entry of this.projects.values()) if (entry.folder && entry.resolved) await this.discover(entry);
        }).catch(() => undefined);
      }, 1000);
    };
    type Message = { type?: string; command?: string; event?: string; body?: { exitCode?: number; category?: string; output?: string } };
    this.disposables.push(this.controller, this.output, explorer.onDidChangeTreeData(later(false)), folders.onDidChangeTreeData(later(true)),
      // Like Visual Studio, a build updates the tests of the projects it built.
      builds.onDidBuild(event => {
        if (!this.running) void this.rediscover(event);
      }),
      // VS Code sends the breakpoints after the launch or attach request, then configurationDone. Test programs started
      // under the debugger report their output and exit code.
      vscode.debug.registerDebugAdapterTrackerFactory('*', {
        createDebugAdapterTracker: session => {
          const marker = session.configuration.drloveTestHost;
          return typeof marker === 'string' ? {
            onDidSendMessage: (message: Message) => {
              const handlers = this.sessions.get(marker);
              if (message.type === 'response' && message.command === 'configurationDone') handlers?.configured?.();
              if (message.type !== 'event') return;
              if (message.event === 'exited' && typeof message.body?.exitCode === 'number') handlers?.exited?.(message.body.exitCode);
              if (message.event === 'output' && /^std(out|err)$/.test(message.body?.category ?? '') && message.body?.output) handlers?.output?.(message.body.output);
            }
          } : undefined;
        }
      }));
  }

  dispose(): void {
    clearTimeout(this.reload);
    for (const disposable of this.disposables) disposable.dispose();
  }

  async refresh(): Promise<void> {
    await this.load();
    for (const entry of this.projects.values()) if (entry.resolved) await this.discover(entry);
  }

  /** drlove.testExplorer or the installed extensions changed: the test projects of the kinds now shown are listed. */
  kindsChanged(): void {
    const kinds = testKinds();
    if (kinds.dotnet === this.kinds.dotnet && kinds.ctest === this.kinds.ctest) return;
    this.kinds = kinds;
    if (this.loaded) void this.load().catch(() => undefined);
  }

  private projectOf(item: vscode.TestItem): TestProject | undefined {
    let root = item;
    while (root.parent) root = root.parent;
    return this.projects.get(root.id);
  }

  // ===== Test projects =====
  private async load(): Promise<void> {
    this.loaded = true;
    const kinds = this.kinds = testKinds();
    const found = new Map<string, { solution: string; project: string; name: string; folder?: FolderProject }>();
    for (const solution of kinds.dotnet ? await this.explorer.solutions() : []) {
      let info;
      try { info = await this.explorer.info(solution); } catch { continue; }
      const settings = this.explorer.settings(solution);
      for (const project of info.projects) {
        if (!project.exists || isUnloaded(settings, project) || !/\.(cs|vb|fs)proj$/i.test(project.path)) continue;
        const id = `project:${key(project.path)}`;
        if (!found.has(id) && await this.isTestProject(solution, project.path)) found.set(id, { solution, project: project.path, name: project.name });
      }
    }
    for (const folder of kinds.ctest ? await this.folders.all() : [])
      if (folder.buildSystem === 'cmake' && cmakeEnablesTesting(folder.file))
        found.set(`cmake:${key(folder.directory)}`, { solution: '', project: folder.file, name: this.folders.label(folder), folder });
    for (const id of [...this.projects.keys()]) if (!found.has(id)) this.projects.delete(id);
    const solutions = new Set([...found.values()].filter(entry => entry.solution).map(entry => key(entry.solution)));
    const items: vscode.TestItem[] = [];
    for (const [id, { solution, project, name, folder }] of found) {
      let entry = this.projects.get(id);
      if (!entry) {
        const item = this.controller.createTestItem(id, name, vscode.Uri.file(project));
        item.canResolveChildren = true;
        entry = { solution, project, name, item, items: new Map(), tests: new Map(), ctests: new Map(), resolved: false };
        this.projects.set(id, entry);
      }
      entry.solution = solution;
      entry.folder = folder;
      entry.solutionLabel = solution && solutions.size > 1 ? path.basename(solution) : undefined;
      entry.configuration = folder && this.folders.configurationLabel(folder);
      describe(entry);
      items.push(entry.item);
    }
    this.controller.items.replace(items);
  }

  // Test projects declare it (Microsoft.NET.Test.Sdk, MSTest.Sdk, IsTestProject, test project type GUID); IsTestProject
  // may also come from Directory.Build.props or a package, which only the evaluation sees (workspace projects only).
  private async isTestProject(solution: string, project: string): Promise<boolean> {
    if (detectProjectFile(project).traits.includes('test')) return true;
    if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project))) return false;
    try { return (await this.explorer.evaluation(solution, project)).properties.IsTestProject?.toLowerCase() === 'true'; }
    catch { return false; }
  }

  private async rediscover(event: { solution: string; project?: string }): Promise<void> {
    for (const entry of this.projects.values())
      if (entry.resolved && same(entry.solution, event.solution) && (!event.project || same(event.project, entry.project))) await this.discover(entry);
  }

  // ===== Discovery =====
  private async session(entry: TestProject, log: (message: string) => void): Promise<VsTestSession> {
    const cwd = path.dirname(entry.project);
    return VsTestSession.start({ console: await sdkTestPlatform(cwd), cwd, log: (message, level) => log(`[${level}] ${message}`) });
  }

  // Run settings of the project (RunSettingsFilePath, like Visual Studio) or the default ones; results in the
  // solution's TestResults folder, like Visual Studio.
  private async settingsOf(entry: TestProject): Promise<string> {
    const evaluation = await evaluateProperties(entry.solution, entry.project, this.explorer.settings(entry.solution), ['RunSettingsFilePath']);
    const file = evaluation.properties.RunSettingsFilePath;
    return runSettings({ file: file ? path.resolve(path.dirname(entry.project), file) : undefined, resultsDirectory: path.join(path.dirname(entry.solution), 'TestResults') });
  }

  /** Lists the tests of the project's build output; false when there is nothing to discover (not built, error). */
  private async discover(entry: TestProject, signal?: AbortSignal, log?: (message: string) => void): Promise<boolean> {
    const item = entry.item;
    entry.resolved = true;
    item.busy = true;
    const messages: string[] = [];
    const write = (message: string) => {
      messages.push(message);
      this.output.appendLine(message);
      log?.(message);
    };
    try {
      if (entry.folder) return await this.discoverCTest(entry, entry.folder);
      const evaluation = await this.explorer.evaluation(entry.solution, entry.project);
      entry.framework = evaluation.targetFrameworks.length > 1 ? evaluation.targetFramework : undefined;
      describe(entry);
      const target = evaluation.targetPath;
      if (!target || !fs.existsSync(target)) {
        item.error = l10n.t('Build the project to discover its tests.');
        this.apply(entry, []);
        return false;
      }
      const found: TestCase[] = [];
      const session = await this.session(entry, write);
      try {
        await session.discover([target], await this.settingsOf(entry), tests => found.push(...tests), signal);
      } finally {
        session.dispose();
      }
      const problem = messages.filter(m => /^\[(warning|error)\]/.test(m)).pop();
      item.error = !found.length && problem ? problem.replace(/^\[\w+\] /, '') : undefined;
      this.apply(entry, found);
      return true;
    } catch (error) {
      item.error = errorText(error);
      return false;
    } finally {
      item.busy = false;
    }
  }

  // Replaces the project's test items with the discovered tests.
  private apply(entry: TestProject, tests: TestCase[]): void {
    entry.items.clear();
    entry.tests.clear();
    const make = (nodes: TestNode[], ancestors: string[]): vscode.TestItem[] => nodes.map(node => {
      const id = `${entry.item.id}/${node.id}`;
      const first = node.test ?? firstTest(node);
      const child = this.controller.createTestItem(id, node.label, first?.codeFilePath ? vscode.Uri.file(first.codeFilePath) : undefined);
      if (first?.lineNumber && node.kind !== 'namespace' && node.kind !== 'class')
        child.range = new vscode.Range(first.lineNumber - 1, 0, first.lineNumber - 1, 0);
      if (node.test) {
        entry.items.set(node.test.id, child);
        entry.tests.set(id, { test: node.test, ancestors });
        child.tags = node.test.traits.map(trait => new vscode.TestTag(trait.value ? `${trait.name}:${trait.value}` : trait.name));
      }
      child.children.replace(make(node.children, [...ancestors, id]));
      return child;
    });
    entry.item.children.replace(make(testTree(tests), [entry.item.id]));
  }

  // ===== CTest =====
  /** Build folder, configuration and ctest of a CMake project, as its Folder Projects build and test commands use them. */
  private async ctestSetup(folder: FolderProject): Promise<{ build: string; configuration: string; ctest: string; version?: string }> {
    const settings = this.folders.settings(folder);
    const preset = this.folders.preset(folder);
    const ctest = (await this.folders.tools()).ctest;
    if (!ctest) throw new Error(missingToolMessage('ctest'));
    return { build: cmakeBuildDirectory(folder, settings, preset), configuration: cmakeConfiguration(settings, preset), ctest: ctest.path, version: ctest.version };
  }

  // Tests of the configured build folder (no build needed); nothing before the first configure.
  private async discoverCTest(entry: TestProject, folder: FolderProject): Promise<boolean> {
    entry.configuration = this.folders.configurationLabel(folder);
    describe(entry);
    const { build, configuration, ctest } = await this.ctestSetup(folder);
    if (!readCMakeCache(build)) {
      entry.item.error = l10n.t('Configure the project to discover its tests.');
      this.applyCTest(entry, []);
      return false;
    }
    const tests = parseCTestList(await check(ctest, ctestListArguments(configuration), build, 120000));
    entry.item.error = undefined;
    this.applyCTest(entry, tests);
    return true;
  }

  // One item per test, at its add_test call; names repeated in several folders get their number.
  private applyCTest(entry: TestProject, tests: CTestCase[]): void {
    entry.ctests.clear();
    const used = new Set<string>();
    entry.item.children.replace(tests.map(test => {
      const local = used.has(test.name) ? `${test.name}#${test.number}` : test.name;
      used.add(local);
      const item = this.controller.createTestItem(`${entry.item.id}/ctest:${local}`, test.name, test.file ? vscode.Uri.file(test.file) : entry.item.uri);
      if (test.line) item.range = new vscode.Range(test.line - 1, 0, test.line - 1, 0);
      item.tags = test.labels.map(label => new vscode.TestTag(label));
      item.description = test.disabled ? l10n.t('Disabled') : undefined;
      entry.ctests.set(item.id, { test, item });
      return item;
    }));
  }

  // ===== Run and Debug =====
  private async run(request: vscode.TestRunRequest, token: vscode.CancellationToken, debug: boolean): Promise<void> {
    if (!this.loaded) await this.load();
    const selected = new Map<TestProject, Set<string>>();
    for (const item of request.include ?? [...this.projects.values()].map(entry => entry.item)) {
      const entry = this.projectOf(item);
      if (entry) selected.set(entry, (selected.get(entry) ?? new Set()).add(item.id));
    }
    const excluded = new Set((request.exclude ?? []).map(item => item.id));
    if (!selected.size) return;
    // .NET test hosts are debugged with the C# extension, CTest programs with the C/C++ extension.
    if (debug) for (const language of new Set([...selected.keys()].map(entry => entry.folder ? 'cpp' as const : 'cs' as const)))
      if (!await this.debuggerReady(language)) return;
    const run = this.controller.createTestRun(request);
    const log = (message: string) => run.appendOutput(`${message.replace(/\r?\n/g, '\r\n')}\r\n`);
    this.running++;
    try {
      if (this.explorer.busy || this.explorer.building) throw new Error(l10n.t('A Dr.Love operation is already running.'));
      // Like Visual Studio, the tests run on a fresh build: the solution once, or only the project when it is the only
      // one; CMake projects with their Build command (configured first when needed).
      const bySolution = new Map<string, TestProject[]>();
      for (const entry of selected.keys()) if (!entry.folder) bySolution.set(entry.solution, [...bySolution.get(entry.solution) ?? [], entry]);
      const builds: { entries: TestProject[]; build: () => Promise<boolean> }[] = [
        ...[...bySolution].map(([solution, entries]) => ({ entries, build: () => this.builds.build(solution, entries.length === 1 ? entries[0].project : undefined) })),
        ...[...selected.keys()].flatMap(entry => entry.folder ? [{ entries: [entry], build: () => this.folders.execute(entry.folder!, 'build') }] : [])
      ];
      for (const { entries, build } of builds) {
        if (token.isCancellationRequested) return;
        try {
          if (!await build()) return;
        } catch (error) {
          for (const entry of entries) {
            run.errored(entry.item, new vscode.TestMessage(errorText(error)));
            selected.delete(entry);
          }
        }
      }
      for (const [entry, ids] of selected) {
        if (token.isCancellationRequested) break;
        const abort = new AbortController();
        const subscription = token.onCancellationRequested(() => abort.abort());
        try {
          // The build changed the tests: discover again, then run what the request selects.
          if (!await this.discover(entry, abort.signal, log)) {
            if (entry.item.error) run.errored(entry.item, new vscode.TestMessage(typeof entry.item.error === 'string' ? entry.item.error : entry.item.error.value));
            continue;
          }
          const whole = ids.has(entry.item.id) && !excluded.size;
          if (entry.folder) {
            const chosen = [...entry.ctests].filter(([id]) => [id, entry.item.id].some(a => ids.has(a)) && ![id, entry.item.id].some(a => excluded.has(a)))
              .map(([, value]) => value);
            if (!chosen.length) continue;
            for (const { item } of chosen) run.enqueued(item);
            if (debug) await this.debugCTest(entry.folder, chosen, run, abort.signal);
            else await this.runCTest(entry.folder, chosen, whole, run, abort.signal, log);
            continue;
          }
          const chosen = [...entry.tests].filter(([id, { ancestors }]) => [id, ...ancestors].some(a => ids.has(a)) && ![id, ...ancestors].some(a => excluded.has(a)));
          if (!chosen.length) continue;
          for (const [id] of chosen) run.enqueued(entry.items.get(entry.tests.get(id)!.test.id)!);
          await this.execute(entry, chosen.map(([, value]) => value.test), whole, run, debug, abort.signal, log);
        } catch (error) {
          run.errored(entry.item, new vscode.TestMessage(errorText(error)));
        } finally {
          subscription.dispose();
        }
      }
    } catch (error) {
      log(errorText(error));
      void vscode.window.showErrorMessage(errorText(error));
    } finally {
      this.running--;
      run.end();
    }
  }

  private async execute(entry: TestProject, tests: TestCase[], whole: boolean, run: vscode.TestRun, debug: boolean, signal: AbortSignal,
    log: (message: string) => void): Promise<void> {
    const evaluation = await this.explorer.evaluation(entry.solution, entry.project);
    const reported = new Set<string>();
    const session = await this.session(entry, log);
    try {
      const summary = await session.run({
        sources: whole ? [evaluation.targetPath] : undefined, tests: whole ? undefined : tests, runSettings: await this.settingsOf(entry), signal,
        attach: debug ? (processId, framework) => this.attach(entry, processId, framework, run) : undefined,
        onStarted: started => started.forEach(test => {
          const item = entry.items.get(test.id);
          if (item) run.started(item);
        }),
        onResults: results => results.forEach(result => this.report(entry, result, run, reported))
      });
      if (summary.error) log(summary.error);
      if (summary.canceled) return;
      // A crash or an abort leaves tests without result.
      const reason = summary.error ?? (summary.aborted ? l10n.t('The test run was aborted.') : l10n.t('The test did not run.'));
      for (const test of tests) {
        const item = entry.items.get(test.id);
        if (item && !reported.has(test.id)) run.errored(item, new vscode.TestMessage(reason));
      }
    } finally {
      session.dispose();
    }
  }

  // Item of a result; test cases created at run time (xUnit theory data that is not serializable) are added under their method or class.
  private itemOf(entry: TestProject, test: TestCase): vscode.TestItem | undefined {
    const known = entry.items.get(test.id);
    if (known) return known;
    const sibling = [...entry.tests.values()].find(value => value.test.fullyQualifiedName === test.fullyQualifiedName);
    if (!sibling) return undefined;
    const parent = entry.items.get(sibling.test.id)?.parent ?? entry.item;
    const id = `${entry.item.id}/test:${test.id}`;
    const item = this.controller.createTestItem(id, testLabel(test), test.codeFilePath ? vscode.Uri.file(test.codeFilePath) : parent.uri);
    if (test.lineNumber) item.range = new vscode.Range(test.lineNumber - 1, 0, test.lineNumber - 1, 0);
    parent.children.add(item);
    entry.items.set(test.id, item);
    entry.tests.set(id, { test, ancestors: [...sibling.ancestors] });
    return item;
  }

  private report(entry: TestProject, result: TestResult, run: vscode.TestRun, reported: Set<string>): void {
    const item = this.itemOf(entry, result.test);
    if (!item) return;
    reported.add(result.test.id);
    for (const message of result.messages) run.appendOutput(message.text.replace(/\r?\n/g, '\r\n'), undefined, item);
    switch (result.outcome) {
      case 'passed':
        run.passed(item, result.duration);
        break;
      case 'failed':
        run.failed(item, this.failure(result), result.duration);
        break;
      case 'skipped':
        if (result.errorMessage) run.appendOutput(`${l10n.t('Skipped: {0}', result.errorMessage)}\r\n`, undefined, item);
        run.skipped(item);
        break;
      default:
        run.errored(item, new vscode.TestMessage(result.errorMessage ?? (result.outcome === 'notFound' ? l10n.t('Test not found.') : l10n.t('The test did not run.'))));
    }
  }

  // Failure message at the deepest frame of the test's own source file (or the first frame with an existing file).
  private failure(result: TestResult): vscode.TestMessage {
    const frames = stackFrames(result.errorStackTrace);
    const own = result.test.codeFilePath;
    const stackFrame = (vscode as unknown as { TestMessageStackFrame?: new (label: string, uri?: vscode.Uri, position?: vscode.Position) => unknown }).TestMessageStackFrame;
    const text = result.errorMessage ?? l10n.t('Failed');
    const message = new vscode.TestMessage(stackFrame || !result.errorStackTrace ? text : `${text}\n\n${result.errorStackTrace.trimEnd()}`);
    const frame = frames.find(f => f.file && own && same(f.file, own) && f.line) ?? frames.find(f => f.file && f.line && fs.existsSync(f.file));
    if (frame) message.location = new vscode.Location(vscode.Uri.file(frame.file!), new vscode.Position(frame.line! - 1, 0));
    else if (own && result.test.lineNumber) message.location = new vscode.Location(vscode.Uri.file(own), new vscode.Position(result.test.lineNumber - 1, 0));
    if (stackFrame && frames.length)
      (message as { stackTrace?: unknown[] }).stackTrace = frames.map(f => new stackFrame(f.label, f.file ? vscode.Uri.file(f.file) : undefined,
        f.line ? new vscode.Position(f.line - 1, 0) : undefined));
    return message;
  }

  // ctest runs the tests (-R with their names unless the whole project runs); they are reported as its progress lines
  // arrive, failures with the output that --output-on-failure prints after them. The JUnit report (CMake 3.21+) gives
  // the output of the other tests and why tests were skipped.
  private async runCTest(folder: FolderProject, tests: { test: CTestCase; item: vscode.TestItem }[], whole: boolean, run: vscode.TestRun,
    signal: AbortSignal, log: (message: string) => void): Promise<void> {
    const { build, configuration, version } = await this.ctestSetup(folder);
    const options = { tools: await this.folders.tools(), settings: this.folders.settings(folder), presets: this.folders.presets(folder) };
    const byNumber = new Map(tests.map(value => [value.test.number, value]));
    const outcomes = new Map<number, CTestOutcome>();
    const skipped = new Map<number, string>();
    const reports: CTestReport[] = [];
    const junit = supportsJUnit(version) ? path.join(build, 'Testing', 'Temporary', 'DrLove.junit.xml') : undefined;
    for (const names of whole ? [undefined] : nameGroups(tests.map(value => value.test.name))) {
      if (signal.aborted) return;
      if (junit) {
        fs.mkdirSync(path.dirname(junit), { recursive: true });
        fs.rmSync(junit, { force: true });
      }
      const step = ctestStep(folder, ctestRunArguments(configuration, { names, junit }), options);
      log(`> ${commandLine(step)}`);
      // Lines that are not progress lines belong to the test started or failed last, until ctest's summary.
      let current: { value: { test: CTestCase; item: vscode.TestItem }; lines: string[]; result?: CTestProgress & { kind: 'result' } } | undefined;
      let summary = false;
      const report = () => {
        const pending = current;
        current = undefined;
        if (!pending?.result) return;
        const output = pending.lines.join('\n').trim();
        const message = located(new vscode.TestMessage(output ? `${pending.result.status}\n\n${output}` : pending.result.status), pending.value.test);
        if (pending.result.outcome === 'failed') run.failed(pending.value.item, message, pending.result.duration);
        else run.errored(pending.value.item, message, pending.result.duration);
      };
      const handle = (line: string) => {
        if (summary) return log(line);
        const progress = parseCTestLine(line);
        if (!progress) {
          if (/^\d+% tests passed|^No tests were found|^Total Test time/.test(line)) {
            report();
            summary = true;
            log(line);
          } else if (current) {
            current.lines.push(line);
            run.appendOutput(`${line}\r\n`, undefined, current.value.item);
          } else log(line);
          return;
        }
        log(line);
        const value = byNumber.get(progress.number);
        // Lines between the start and the result of a test (a missing program) go with its failure.
        const before = current && current.value === value && !current.result ? current.lines : [];
        report();
        if (!value) return;
        if (progress.kind === 'start') {
          run.started(value.item);
          current = { value, lines: before };
          return;
        }
        outcomes.set(progress.number, progress.outcome);
        if (progress.outcome === 'passed') run.passed(value.item, progress.duration);
        else if (progress.outcome === 'skipped') {
          skipped.set(progress.number, progress.status);
          run.skipped(value.item);
        } else current = { value, lines: before, result: progress };
      };
      const lines = new CTestLines();
      await runSteps([step], { signal, onLine: line => lines.push(line).forEach(handle) });
      lines.flush().forEach(handle);
      report();
      if (junit) try { reports.push(...parseCTestJUnit(fs.readFileSync(junit, 'utf8'))); } catch { /* ctest stopped before writing it */ }
    }
    // Output of the tests that passed or were skipped (failures already have theirs), matched by name in run order.
    const byName = new Map<string, { test: CTestCase; item: vscode.TestItem }[]>();
    for (const value of tests) byName.set(value.test.name, [...byName.get(value.test.name) ?? [], value]);
    const reasons = new Map<number, string>();
    for (const report of reports) {
      const value = byName.get(report.name)?.shift();
      const outcome = value && outcomes.get(value.test.number);
      if (!value || outcome !== 'passed' && outcome !== 'skipped') continue;
      if (outcome === 'skipped' && report.message) reasons.set(value.test.number, report.message);
      if (report.output?.trim() && report.status !== 'disabled') run.appendOutput(report.output.replace(/\r?\n/g, '\r\n'), undefined, value.item);
    }
    for (const [number, status] of skipped) run.appendOutput(`${l10n.t('Skipped: {0}', reasons.get(number) ?? status)}\r\n`, undefined, byNumber.get(number)!.item);
    if (signal.aborted) return;
    for (const { test, item } of tests) if (!outcomes.has(test.number)) run.errored(item, new vscode.TestMessage(l10n.t('The test did not run.')));
  }

  // Each test program runs under the C/C++ debugger, one after the other, with the arguments, working folder and
  // environment that ctest gives it; its exit code gives the outcome (SKIP_RETURN_CODE, WILL_FAIL), and its output
  // goes to the Debug Console and the test's output.
  private async debugCTest(folder: FolderProject, tests: { test: CTestCase; item: vscode.TestItem }[], run: vscode.TestRun, signal: AbortSignal): Promise<void> {
    const options = { tools: await this.folders.tools(), settings: this.folders.settings(folder), presets: this.folders.presets(folder) };
    const base = await stepEnvironment(ctestStep(folder, [], options));
    const list = await this.folders.targets(folder).catch(() => undefined);
    const compiler = list?.compilers?.CXX ?? list?.compilers?.C;
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folder.file)) ?? vscode.workspace.workspaceFolders?.[0];
    for (const { test, item } of tests) {
      if (signal.aborted) return;
      if (test.disabled) {
        run.appendOutput(`${l10n.t('Skipped: {0}', l10n.t('Disabled'))}\r\n`, undefined, item);
        run.skipped(item);
        continue;
      }
      const [program, ...args] = test.command;
      if (!program || !path.isAbsolute(program) || !fs.existsSync(program)) {
        run.errored(item, located(new vscode.TestMessage(l10n.t('The program of the test was not found: {0}', program || test.name)), test));
        continue;
      }
      const configuration: vscode.DebugConfiguration = {
        ...nativeDebugConfiguration(path.normalize(program), { name: test.name, cwd: test.workingDirectory, args, compiler: compiler?.id, compilerPath: compiler?.path }),
        name: l10n.t('Debug Tests — {0}', test.name), environment: testEnvironment(test, base)
      };
      if (configuration.type === 'cppvsdbg') configuration.console = 'internalConsole';
      run.started(item);
      const started = Date.now();
      const exitCode = await this.debugProgram(workspaceFolder, configuration, run, item, signal);
      const duration = Date.now() - started;
      if (exitCode === undefined) {
        if (!signal.aborted) run.errored(item, new vscode.TestMessage(l10n.t('Debugging stopped before the test program exited.')), duration);
        continue;
      }
      if (test.checksOutput)
        run.appendOutput(`${l10n.t('Under the debugger, the outcome comes from the exit code only: run the test to also check its output.')}\r\n`, undefined, item);
      const outcome = exitOutcome(test, exitCode);
      if (outcome === 'passed') run.passed(item, duration);
      else if (outcome === 'skipped') {
        run.appendOutput(`${l10n.t('Skipped: {0}', `SKIP_RETURN_CODE=${exitCode}`)}\r\n`, undefined, item);
        run.skipped(item);
      } else run.failed(item, located(new vscode.TestMessage(test.willFail && exitCode === 0
        ? l10n.t('The test program exited with code 0, but the test expects it to fail (WILL_FAIL).')
        : l10n.t('The test program exited with code {0}.', exitCode)), test), duration);
    }
  }

  // Starts a program under the debugger for a test run and waits until the session ends: the program's exit code, or
  // undefined when the debugging stopped first. Cancelling the run stops the session.
  private async debugProgram(folder: vscode.WorkspaceFolder | undefined, configuration: vscode.DebugConfiguration, run: vscode.TestRun, item: vscode.TestItem,
    signal: AbortSignal): Promise<number | undefined> {
    const marker = `program:${Date.now()}:${this.sessions.size}`;
    let exitCode: number | undefined;
    let session: vscode.DebugSession | undefined;
    let ended!: () => void;
    const terminated = new Promise<void>(resolve => ended = resolve);
    this.sessions.set(marker, { exited: code => exitCode = code, output: text => run.appendOutput(text.replace(/\r?\n/g, '\r\n'), undefined, item) });
    const subscriptions = [
      vscode.debug.onDidStartDebugSession(started => {
        if (started.configuration.drloveTestHost === marker) session = started;
      }),
      vscode.debug.onDidTerminateDebugSession(stopped => {
        if (stopped.configuration.drloveTestHost === marker) ended();
      })
    ];
    const stop = () => void (session && vscode.debug.stopDebugging(session));
    signal.addEventListener('abort', stop);
    try {
      if (!await vscode.debug.startDebugging(folder, { ...configuration, drloveTestHost: marker }, { testRun: run } as vscode.DebugSessionOptions))
        throw new Error(l10n.t('Unable to start the debugger for {0}.', item.label));
      if (signal.aborted) stop();
      await terminated;
      return exitCode;
    } finally {
      signal.removeEventListener('abort', stop);
      for (const subscription of subscriptions) subscription.dispose();
      this.sessions.delete(marker);
    }
  }

  // The test host waits until the debugger is attached and has its breakpoints (configurationDone answered, at most
  // 10 s): clr for .NET Framework hosts (".NET Framework 4.8.x", or ".NETFramework,Version=v4.x" from older hosts),
  // coreclr otherwise. The session belongs to the test run (testRun, VS Code 1.88+): stopping one stops the other.
  private async attach(entry: TestProject, processId: number, framework: string, run: vscode.TestRun): Promise<boolean> {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry.project)) ?? vscode.workspace.workspaceFolders?.[0];
    const marker = `${processId}:${Date.now()}`;
    const configured = new Promise<void>(resolve => this.sessions.set(marker, { configured: resolve }));
    let timer: NodeJS.Timeout | undefined;
    try {
      const started = await vscode.debug.startDebugging(folder, {
        type: /^\.NET ?Framework/i.test(framework) ? 'clr' : 'coreclr', request: 'attach', name: l10n.t('Debug Tests — {0}', entry.name),
        processId, drloveTestHost: marker
      }, { testRun: run } as vscode.DebugSessionOptions);
      if (started) await Promise.race([configured, new Promise(resolve => timer = setTimeout(resolve, 10000))]);
      return started;
    } finally {
      clearTimeout(timer);
      this.sessions.delete(marker);
    }
  }

  private async debuggerReady(language: 'cs' | 'cpp'): Promise<boolean> {
    const extension = debuggerExtension(language);
    if (vscode.extensions.getExtension(extension.id)) return true;
    const install = l10n.t('Install Extension');
    const choice = await vscode.window.showWarningMessage(l10n.t('Debugging tests requires the {0} extension.', extension.label), { modal: true }, install);
    if (choice === install) {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', extension.id);
      void vscode.window.showInformationMessage(l10n.t('Extension installed. Debug the tests again.'));
    }
    return false;
  }
}

function describe(entry: TestProject): void {
  entry.item.description = [entry.framework, entry.configuration, entry.solutionLabel].filter(Boolean).join(' · ') || undefined;
}

// Failures of CTest tests point at their add_test call.
function located(message: vscode.TestMessage, test: CTestCase): vscode.TestMessage {
  if (test.file && test.line) message.location = new vscode.Location(vscode.Uri.file(test.file), new vscode.Position(test.line - 1, 0));
  return message;
}

function firstTest(node: TestNode): TestCase | undefined {
  for (const child of node.children) {
    const test = child.test ?? firstTest(child);
    if (test) return test;
  }
  return undefined;
}
