const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
  const extension = vscode.extensions.getExtension('drlove.ms-solution-manager');
  const explorer = await extension.activate();
  // Every command contributed in package.json must be registered at activation, and under its former drlove.* id
  // (Dr.Love Solution Manager 0.10.0 and earlier) for existing keybindings.
  const commands = await vscode.commands.getCommands(true);
  for (const { command } of extension.packageJSON.contributes.commands) {
    assert.ok(commands.includes(command), `Command not registered: ${command}`);
    assert.ok(commands.includes(command.replace(/^ms\./, 'drlove.')), `Former command id not registered: ${command}`);
  }
  // Settings still set under their former drlove.* names apply until renamed; the current name wins in the same file.
  {
    const { renamed } = explorer;
    const workspace = vscode.ConfigurationTarget.Workspace;
    const value = (prefix, name) => vscode.workspace.getConfiguration(prefix).inspect(name).workspaceValue;
    await vscode.workspace.getConfiguration('drlove').update('prefetch', false, workspace);
    await vscode.workspace.getConfiguration('drlove').update('statusBar', false, workspace);
    await vscode.workspace.getConfiguration('ms').update('prefetch', true, workspace);
    assert.equal(renamed.setting('statusBar', true), false, 'former name applies');
    assert.equal(renamed.setting('prefetch', false), true, 'current name wins');
    assert.deepEqual(renamed.formerSettings().sort(), ['drlove.prefetch', 'drlove.statusBar']);
    assert.equal(await renamed.renameSettings(), 2);
    assert.deepEqual([value('ms', 'prefetch'), value('ms', 'statusBar'), value('drlove', 'prefetch'), value('drlove', 'statusBar')],
      [true, false, undefined, undefined]);
    assert.deepEqual(renamed.formerSettings(), []);
    await vscode.workspace.getConfiguration('ms').update('prefetch', undefined, workspace);
    await vscode.workspace.getConfiguration('ms').update('statusBar', undefined, workspace);
    // Workspace state saved under drlove.* keys moves to ms.* keys (a value already saved under the new key is kept).
    const saved = new Map([['drlove.hideUnloaded', true], ['drlove.views', ['old']], ['ms.views', ['new']], ['solution:x', 1]]);
    renamed.moveFormerState({ keys: () => [...saved.keys()], get: key => saved.get(key), update: async (key, v) => void (v === undefined ? saved.delete(key) : saved.set(key, v)) });
    assert.deepEqual(Object.fromEntries(saved), { 'ms.hideUnloaded': true, 'ms.views': ['new'], 'solution:x': 1 });
    await vscode.commands.executeCommand('drlove.refresh');
  }
  const root = vscode.workspace.workspaceFolders[0].uri;
  const child = async (parent, name) => {
    const children = await explorer.getChildren(parent);
    const match = children.find(n => n.label === name);
    assert.ok(match, `${name} not found in: ${children.map(n => n.tooltip || n.label).join(', ')}`);
    return match;
  };

  // ===== Tree, references, navigation and automatic refresh =====
  // Several solutions in one workspace: a project missing on disk is shown as unloaded, an unparsable
  // solution shows an error node; solution folders, project references, physical folders and linked files
  // are browsable; creating a file on disk refreshes the tree through the file watcher.
  const buildRoot = await child(undefined, 'Build.slnx');
  const project = await child(buildRoot, 'Lib');
  const active = { configurationName: 'Release', platform: 'x64' };
  const missing = await child(await child(undefined, 'Second.slnx'), 'Missing');
  const kind = node => node.contextValue.split(' ')[0];
  assert.equal(kind(missing), 'unloaded');
  // Project tooltips name the detected technology, like the project type Visual Studio shows.
  assert.equal(project.tooltip, `${path.join(root.fsPath, 'Lib', 'Lib.csproj')}\nC# (.NET SDK) · Microsoft.NET.Sdk`);
  assert.match(missing.tooltip, /Missing\.csproj/);
  const invalid = await explorer.getChildren(await child(undefined, 'Invalid.slnx'));
  assert.equal(kind(invalid[0]), 'error');
  const solution = await child(undefined, 'Demo.slnx');
  const sources = await child(solution, 'Sources');
  const group = await child(sources, 'Applications');
  const app = await child(group, 'App');
  await vscode.commands.executeCommand('ms.openDefinition', app);
  assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, path.join(root.fsPath, 'App', 'App.csproj'));
  const references = await child(await child(app, 'Dependencies'), 'Projects');
  const reference = (await explorer.getChildren(references))[0];
  assert.equal(kind(reference), 'reference');
  assert.match(reference.contextValue, /\bProjectReference\b/);
  assert.equal(reference.reference.path, path.join(root.fsPath, 'Lib', 'Lib.csproj'));
  // "modèle" and "Partagé" are deliberately non-ASCII to cover Unicode folder names.
  const file = await child(await child(await child(app, 'src'), 'modèle'), 'A.cs');
  await vscode.commands.executeCommand(file.command.command, ...file.command.arguments);
  assert.equal(vscode.window.activeTextEditor.document.getText(), 'class A {}');
  const linked = await child(await child(app, 'Partagé'), 'Code.cs');
  assert.equal(linked.resourceUri.fsPath, path.join(root.fsPath, 'Shared.cs'));
  const added = vscode.Uri.joinPath(root, 'App', 'src', 'New.cs');
  // VS Code's disk watcher starts asynchronously (slower with a fresh profile): recreate the file until an event arrives.
  const refreshed = () => new Promise(resolve => {
    const timer = setTimeout(() => {
      subscription.dispose();
      resolve(false);
    }, 5000);
    const subscription = explorer.onDidChangeTreeData(() => {
      clearTimeout(timer);
      subscription.dispose();
      resolve(true);
    });
  });
  let seen = false;
  for (let attempt = 0; attempt < 4 && !seen; attempt++) {
    const waiting = refreshed();
    if (attempt) await vscode.workspace.fs.delete(added);
    await vscode.workspace.fs.writeFile(added, Buffer.from(''));
    seen = await waiting;
  }
  assert.ok(seen, 'No refresh after creating a file.');
  await child(await child(app, 'src'), 'New.cs');
  await vscode.commands.executeCommand('ms.refresh');
  await child(undefined, 'Second.slnx');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('MS: activation, multiple solutions, errors, tree, references, navigation and automatic refresh verified.');

  // ===== File nesting, Show All Files, locate, unload/reload, copy/paste, analysis, tools report =====
  // appsettings.Development.json is nested under appsettings.json; files outside the project only appear with
  // Show All Files; a path on disk is located in the tree; a project can be unloaded and reloaded; pasting a
  // copied file next to itself creates "A - Copy.cs"; Analyze reports the missing project in the Problems panel;
  // the tools report lists the detected SDKs.
  const appNode = async () => child(await child(await child(await child(undefined, 'Demo.slnx'), 'Sources'), 'Applications'), 'App');
  await child(await child(await appNode(), 'appsettings.json'), 'appsettings.Development.json');
  assert.ok(!(await explorer.getChildren(await appNode())).some(n => n.label === 'Ignored.cs'));
  await vscode.commands.executeCommand('ms.showAllFiles');
  assert.equal(kind(await child(await appNode(), 'Ignored.cs')), 'extraFile');
  await vscode.commands.executeCommand('ms.hideAllFiles');
  const located = await explorer.locate(path.join(root.fsPath, 'App', 'src', 'modèle', 'A.cs'));
  assert.equal(located?.label, 'A.cs');
  await vscode.commands.executeCommand('ms.unloadProject', await appNode());
  const unloaded = await child(await child(await child(undefined, 'Demo.slnx'), 'Sources'), 'Applications');
  assert.equal(kind(await child(unloaded, 'App')), 'unloaded');
  await vscode.commands.executeCommand('ms.reloadProject', await child(unloaded, 'App'));
  assert.equal(kind(await appNode()), 'project');
  const model = await child(await child(await appNode(), 'src'), 'modèle');
  await vscode.commands.executeCommand('ms.copy', await child(model, 'A.cs'));
  await vscode.commands.executeCommand('ms.paste', model);
  await child(await child(await child(await appNode(), 'src'), 'modèle'), 'A - Copy.cs');
  await vscode.commands.executeCommand('ms.analyze', await child(undefined, 'Second.slnx'));
  const second = vscode.Uri.joinPath(root, 'Second.slnx');
  assert.ok(vscode.languages.getDiagnostics(second).some(d => d.source === 'MS' && /Missing\.csproj/.test(d.message)));
  await vscode.commands.executeCommand('ms.showTools', solution);
  assert.match(vscode.window.activeTextEditor.document.getText(), /^# Detected SDKs and Compilers\r?\n[\s\S]*dotnet/i);
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  console.log('MS: nesting, all files, locate, unload, copy and paste, analysis and tools report verified.');

  // ===== Per-solution settings =====
  // The active configuration (Release | x64 includes a conditional file) and the startup project survive a
  // refresh and only apply to the solution they were set on.
  assert.ok(!(await explorer.getChildren(project)).some(n => n.label === 'Special.cs'));
  await explorer.configure(buildRoot.solution, { active });
  await child(project, 'Special.cs');
  await vscode.commands.executeCommand('ms.setStartup', project);
  assert.deepEqual(explorer.settings(buildRoot.solution).startup, [{ project: project.file, action: 'start' }]);
  await vscode.commands.executeCommand('ms.refresh');
  const refreshedRoot = await child(undefined, 'Build.slnx');
  assert.equal(refreshedRoot.description, 'Release | x64');
  assert.match((await child(refreshedRoot, 'Lib')).description, /^Startup · /);
  assert.ok(!explorer.settings(solution.solution).active);
  assert.equal(explorer.settings(solution.solution).startup.length, 0);
  console.log('MS: configuration and startup kept after refresh, isolated per solution.');

  // ===== Build diagnostics and launch =====
  // A compile error is reported in the Problems panel on the right line, then the fixed project is built and
  // started (Ctrl+F5) as a task that must exit with code 0 and clear the diagnostics. The build runs in the build
  // terminal (ms.buildOutput): MSBuild prints its colors there, which the Problems panel ignores.
  const source = vscode.Uri.joinPath(root, 'Lib', 'Special.cs');
  await vscode.workspace.fs.writeFile(source, Buffer.from('\n#error intentional\n'));
  const msSettings = vscode.workspace.getConfiguration('ms');
  await msSettings.update('buildOutput', 'terminal', vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand('ms.build', project);
  await msSettings.update('buildOutput', undefined, vscode.ConfigurationTarget.Global);
  assert.ok(vscode.window.terminals.some(terminal => terminal.name === 'MS — Build'), vscode.window.terminals.map(t => t.name).join(', '));
  const errors = () => vscode.languages.getDiagnostics(source).filter(d => d.source === 'MS');
  assert.ok(errors().some(d => d.code === 'CS1029' && d.range.start.line === 1), JSON.stringify(errors()));
  await vscode.workspace.fs.writeFile(source, Buffer.from('class Special {}'));
  const launched = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      subscription.dispose();
      reject(new Error('The startup project did not exit.'));
    }, 30000);
    const subscription = vscode.tasks.onDidEndTaskProcess(event => {
      if (event.execution.task.source !== 'MS') return;
      clearTimeout(timer);
      subscription.dispose();
      resolve(event.exitCode);
    });
  });
  await vscode.commands.executeCommand('ms.runStartup', buildRoot);
  assert.equal(await launched, 0);
  assert.equal(errors().length, 0);
  console.log('MS: Release x64, CS1029 diagnostic, fix and executable launch verified.');

  // ===== Fast up-to-date check and evaluation cache (large solutions) =====
  // Like Visual Studio's fast up-to-date check, building a project whose outputs are newer than its inputs does not start
  // MSBuild (no build output at all), and a changed source file builds it again. The helper keeps the MSBuild evaluations
  // (ms.evaluationCache): a refresh reuses them once their files are two seconds old; Reload Solution evaluates again.
  {
    const { buildRunner } = require('../out/builds');
    const buildLib = async () => {
      const lines = [];
      assert.equal(await buildRunner(buildRoot.solution, project.file, 'Build', { onOutput: line => lines.push(line) }), true);
      return lines;
    };
    await buildLib();
    assert.deepEqual(await buildLib(), [], 'MSBuild ran for an up-to-date project');
    await vscode.workspace.fs.writeFile(source, Buffer.from('class Special { }'));
    const rebuilt = await buildLib();
    assert.ok(rebuilt.some(line => /\bLib -> /.test(line)), rebuilt.join('\n'));
    assert.deepEqual(await buildLib(), []);
    const cached = async () => {
      await vscode.commands.executeCommand('ms.refresh');
      return (await explorer.evaluation(buildRoot.solution, project.file)).cached;
    };
    const reused = async () => {
      for (let attempt = 0; attempt < 10; attempt++) {
        if (await cached()) return true;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      return false;
    };
    assert.ok(await reused(), 'The evaluation was not reused after a refresh.');
    await vscode.commands.executeCommand('ms.reloadSolution', await child(undefined, 'Build.slnx'));
    assert.equal((await explorer.evaluation(buildRoot.solution, project.file)).cached, false);
    assert.ok(await reused(), 'The evaluation was not kept after Reload Solution.');
  }
  console.log('MS: fast up-to-date check and evaluation cache verified.');

  // ===== Endpoints Explorer and .http files =====
  // A project referencing ASP.NET Core lists its minimal API endpoints in Endpoints Explorer; Generate Request creates
  // <Project>.http with the host address of its launch profile and appends the next requests, like Visual Studio; the
  // Send Request CodeLens sends a request to a local server and shows the response beside the file; saving a C# file of
  // the project lists its endpoints again. The files of Lib are restored afterwards.
  {
    const http = require('node:http');
    const { endpointsState: { provider } } = require('../out/features/services/endpoints');
    const server = http.createServer((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ method: request.method, url: request.url, accept: request.headers.accept }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${server.address().port}`;
    const lib = (...parts) => path.join(root.fsPath, 'Lib', ...parts);
    const hadProperties = fs.existsSync(lib('Properties'));
    const touched = [lib('Lib.csproj'), lib('Api.cs'), lib('Lib.http'), lib('Properties', 'launchSettings.json')];
    const saved = touched.map(file => fs.existsSync(file) ? fs.readFileSync(file) : undefined);
    const poll = async (check, timeout = 30000) => {
      for (const started = Date.now(); Date.now() - started < timeout; await new Promise(resolve => setTimeout(resolve, 200))) if (await check()) return true;
      return false;
    };
    try {
      fs.writeFileSync(lib('Lib.csproj'), saved[0].toString().replace('</Project>', '  <ItemGroup>\n    <FrameworkReference Include="Microsoft.AspNetCore.App" />\n  </ItemGroup>\n</Project>'));
      fs.writeFileSync(lib('Api.cs'), ['static class Api', '{', '    public static void Map(WebApplication app)', '    {', '        var items = app.MapGroup("/api/items");',
        '        items.MapGet("/", () => "all");', '        items.MapPost("/{id:int}", (int id) => id);', '    }', '}', ''].join('\n'));
      fs.mkdirSync(lib('Properties'), { recursive: true });
      fs.writeFileSync(lib('Properties', 'launchSettings.json'), JSON.stringify({ profiles: { http: { commandName: 'Project', applicationUrl: `${address}/` } } }));
      explorer.current = buildRoot.solution;
      await vscode.commands.executeCommand('ms.refresh');
      await vscode.commands.executeCommand('ms.endpointsExplorer');
      const [web, ...others] = await provider.getChildren();
      assert.deepEqual([web.label, others.length], ['Lib', 0]);
      const endpoints = await provider.getChildren(web);
      assert.deepEqual(endpoints.map(e => [e.label, path.basename(e.endpoint.file), e.endpoint.line]),
        [['GET /api/items', 'Api.cs', 5], ['POST /api/items/{id:int}', 'Api.cs', 6]]);

      await vscode.commands.executeCommand('ms.generateRequest', endpoints[0]);
      const created = `@Lib_HostAddress = ${address}\n\nGET {{Lib_HostAddress}}/api/items/\nAccept: application/json\n\n###\n`;
      const httpText = () => fs.readFileSync(lib('Lib.http'), 'utf8').replace(/\r\n/g, '\n');
      assert.equal(httpText(), created);
      assert.equal(vscode.window.activeTextEditor.document.uri.fsPath, lib('Lib.http'));
      assert.equal(vscode.window.activeTextEditor.selection.active.line, 2);
      await vscode.commands.executeCommand('ms.generateRequest', endpoints[1]);
      assert.equal(httpText(), `${created}\n@id=0\nPOST {{Lib_HostAddress}}/api/items/{{id}}\nAccept: application/json\nContent-Type: application/json\n\n{\n}\n\n###\n`);
      assert.equal(vscode.window.activeTextEditor.selection.active.line, 8);
      assert.ok(!vscode.window.activeTextEditor.document.isDirty);

      const uri = vscode.Uri.file(lib('Lib.http'));
      const lenses = (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri)).filter(l => l.command?.command === 'ms.sendHttpRequest');
      assert.deepEqual(lenses.map(l => [l.command.title, l.range.start.line]), [['Send Request', 2], ['Send Request', 8]]);
      const response = await vscode.commands.executeCommand('ms.sendHttpRequest', ...lenses[0].command.arguments);
      assert.match(response, new RegExp(`^GET ${address}/api/items/\\nResponse time: \\d+ ms\\n\\nHTTP/1\\.1 200 OK\\n`));
      assert.match(response, /\n\n\{\n {2}"method": "GET",\n {2}"url": "\/api\/items\/",\n {2}"accept": "application\/json"\n\}$/);
      assert.ok(vscode.window.visibleTextEditors.some(e => e.document.uri.scheme === 'ms-http-response' && e.document.getText() === response),
        'the response is not shown');

      const api = await vscode.window.showTextDocument(vscode.Uri.file(lib('Api.cs')));
      await api.edit(edit => edit.insert(new vscode.Position(7, 0), '        items.MapDelete("/{id:int}", (int id) => id);\n'));
      await api.document.save();
      assert.ok(await poll(async () => (await provider.getChildren(web)).length === 3), 'the endpoints were not listed again');
      assert.deepEqual((await provider.getChildren(web)).map(e => e.label), ['GET /api/items', 'POST /api/items/{id:int}', 'DELETE /api/items/{id:int}']);
    } finally {
      server.closeAllConnections();
      server.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      touched.forEach((file, index) => saved[index] === undefined ? fs.rmSync(file, { force: true }) : fs.writeFileSync(file, saved[index]));
      if (!hadProperties) fs.rmSync(lib('Properties'), { recursive: true, force: true });
      await vscode.commands.executeCommand('ms.refresh');
    }
    console.log('MS: Endpoints Explorer, Generate Request and Send Request verified.');
  }

  // ===== .NET Aspire Orchestrator Support =====
  // Add > .NET Aspire Orchestrator Support... on Lib, with an app host and service defaults already in the solution (no
  // templates): after confirmation, Lib references the service defaults and is registered in the app host code (with
  // its path: the current app host builds it without a reference), which is shown; the app host becomes the startup
  // project; Lib creates no host builder, which a warning explains. The solution, Lib and the startup are restored.
  {
    const solutionFile = buildRoot.solution;
    const folders = ['Build.AppHost', 'Build.ServiceDefaults'].map(name => path.join(root.fsPath, name));
    const appHost = path.join(folders[0], 'Build.AppHost.csproj');
    const hostCode = path.join(folders[0], 'AppHost.cs');
    const defaults = path.join(folders[1], 'Build.ServiceDefaults.csproj');
    const libProject = path.join(root.fsPath, 'Lib', 'Lib.csproj');
    const saved = [solutionFile, libProject].map(file => fs.readFileSync(file));
    const settings = JSON.parse(JSON.stringify(explorer.settings(solutionFile)));
    const { showInformationMessage, showWarningMessage, showErrorMessage } = vscode.window;
    const confirmations = [];
    const warnings = [];
    const failures = [];
    try {
      folders.forEach(folder => fs.mkdirSync(folder, { recursive: true }));
      fs.writeFileSync(appHost, ['<Project Sdk="Microsoft.NET.Sdk">', '  <PropertyGroup>', '    <OutputType>Exe</OutputType>', '    <TargetFramework>net10.0</TargetFramework>',
        '  </PropertyGroup>', '  <ItemGroup>', '    <PackageReference Include="Aspire.Hosting.AppHost" Version="17.0.2" />',
        '    <PackageReference Include="Aspire.Hosting.Dotnet" Version="17.0.2" />', '  </ItemGroup>', '</Project>', ''].join('\n'));
      fs.writeFileSync(hostCode, 'var builder = DistributedApplication.CreateBuilder(args);\n\nbuilder.Build().Run();\n');
      fs.writeFileSync(defaults, ['<Project Sdk="Microsoft.NET.Sdk">', '  <PropertyGroup>', '    <TargetFramework>net8.0</TargetFramework>',
        '    <IsAspireSharedProject>true</IsAspireSharedProject>', '  </PropertyGroup>', '</Project>', ''].join('\n'));
      fs.writeFileSync(solutionFile, saved[0].toString().replace('</Solution>',
        '<Project Path="Build.AppHost/Build.AppHost.csproj" /><Project Path="Build.ServiceDefaults/Build.ServiceDefaults.csproj" /></Solution>'));
      await vscode.commands.executeCommand('ms.refresh');
      const libNode = await child(await child(undefined, 'Build.slnx'), 'Lib');
      vscode.window.showInformationMessage = async (message, ...rest) => {
        if (!rest[0]?.modal) return showInformationMessage(message, ...rest);
        confirmations.push(message);
        return rest[1];
      };
      vscode.window.showWarningMessage = async message => void warnings.push(message);
      vscode.window.showErrorMessage = async message => void failures.push(message);
      await vscode.commands.executeCommand('ms.addAspireOrchestration', libNode);
      assert.deepEqual(failures, []);
      assert.deepEqual(confirmations, ['Add .NET Aspire orchestration to Lib?']);
      assert.match(fs.readFileSync(hostCode, 'utf8'), /^builder\.AddDotnetProject\("lib", "\.\.\/Lib\/Lib\.csproj"\);$/m);
      assert.doesNotMatch(fs.readFileSync(appHost, 'utf8'), /ProjectReference/);
      assert.match(fs.readFileSync(libProject, 'utf8'), /<ProjectReference Include="[^"]*Build\.ServiceDefaults\.csproj" \/>/);
      assert.deepEqual(explorer.settings(solutionFile).startup.map(s => [s.project.toLowerCase(), s.action]), [[appHost.toLowerCase(), 'start']]);
      assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase(), hostCode.toLowerCase());
      assert.deepEqual(warnings, ['The startup code of Lib was not found: call builder.AddServiceDefaults() and app.MapDefaultEndpoints() in it.']);
    } finally {
      vscode.window.showInformationMessage = showInformationMessage;
      vscode.window.showWarningMessage = showWarningMessage;
      vscode.window.showErrorMessage = showErrorMessage;
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      [solutionFile, libProject].forEach((file, index) => fs.writeFileSync(file, saved[index]));
      folders.forEach(folder => fs.rmSync(folder, { recursive: true, force: true }));
      await explorer.configure(solutionFile, settings);
      await vscode.commands.executeCommand('ms.refresh');
    }
    console.log('MS: .NET Aspire Orchestrator Support verified.');
  }

  // ===== Hot Reload =====
  // Start with Hot Reload runs the startup project (Debug | x64) with dotnet watch in its terminal; while the app does
  // not build, its errors are listed in the Problems panel, and it starts once fixed; Apply Code Changes saves the edited
  // file and the change reaches the running process; a change that does not compile is listed in the Problems panel
  // until it is fixed; Restart Application starts a new process in the same session; Stop Application ends it and
  // closes its terminal.
  const { hotReloadSessions } = require('../out/features/integration/hotReload');
  const until = async (check, timeout) => {
    for (const started = Date.now(); Date.now() - started < timeout; await new Promise(resolve => setTimeout(resolve, 200))) if (check()) return true;
    return !!check();
  };
  await explorer.configure(buildRoot.solution, { ...explorer.settings(buildRoot.solution), active: { configurationName: 'Debug', platform: 'x64' } });
  const pidFile = path.join(root.fsPath, 'pid.txt');
  const processId = () => {
    try {
      return fs.readFileSync(pidFile, 'utf8');
    } catch {
      return '';
    }
  };
  const program = value => `System.IO.File.WriteAllText(@"${pidFile}", System.Environment.ProcessId.ToString());
while (true) { System.Console.WriteLine(Probe.Value()); System.Threading.Thread.Sleep(200); }
static class Probe { public static string Value() => ${value}; }
`;
  const code = vscode.Uri.joinPath(root, 'Lib', 'Class1.cs');
  const problems = () => vscode.languages.getDiagnostics(code).filter(d => d.source === 'MS Hot Reload');
  await vscode.workspace.fs.writeFile(code, Buffer.from(program('"value 0" +')));
  await vscode.commands.executeCommand('ms.hotReloadStartup', buildRoot);
  assert.equal(hotReloadSessions.length, 1);
  const session = hotReloadSessions[0];
  assert.deepEqual([session.terminal.name, session.options.configuration, session.options.platform], ['Hot Reload: Lib', 'Debug', 'x64']);
  assert.ok(vscode.window.terminals.includes(session.terminal));
  const shown = () => session.output.join('\n');
  assert.ok(await until(() => session.state === 'errors' && problems().some(d => d.code === 'CS1525' && d.range.start.line === 2), 300000),
    `the build errors are not in the Problems panel:\n${shown()}`);
  await vscode.workspace.fs.writeFile(code, Buffer.from(program('"value 0"')));
  assert.ok(await until(() => session.state === 'running' && session.output.includes('value 0') && !problems().length, 300000),
    `Hot Reload did not start:\n${shown()}`);
  const pid = processId();
  const editor = await vscode.window.showTextDocument(code);
  const change = async value => {
    await editor.edit(edit => edit.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), program(value)));
    await vscode.commands.executeCommand('ms.hotReloadApply');
    assert.ok(!editor.document.isDirty);
  };
  // dotnet watch ignores the changes saved while it reads the code of the app it started: the change is made again
  // with a new value until it is applied.
  let applied = false;
  for (let attempt = 1; attempt <= 5 && !applied; attempt++) {
    await change(`"value ${attempt}"`);
    applied = await until(() => session.output.includes(`value ${attempt}`), 20000);
  }
  assert.ok(applied, `no change was applied:\n${shown()}`);
  assert.equal(processId(), pid, 'the app restarted');
  await change('"value broken" +');
  assert.ok(await until(() => session.state === 'errors' && problems().some(d => d.code === 'CS1525' && d.range.start.line === 2), 60000),
    `no compilation error in the Problems panel:\n${shown()}`);
  await change('"value fixed"');
  assert.ok(await until(() => session.output.includes('value fixed') && !problems().length, 60000), `the fix was not applied:\n${shown()}`);
  await vscode.commands.executeCommand('ms.hotReloadRestart');
  assert.ok(await until(() => processId() !== pid && session.state === 'running', 300000), `the app did not restart:\n${shown()}`);
  assert.deepEqual(hotReloadSessions, [session]);
  await vscode.commands.executeCommand('ms.hotReloadStop');
  assert.ok(await until(() => !hotReloadSessions.length && !vscode.window.terminals.includes(session.terminal), 30000), 'the session did not stop');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('MS: Hot Reload build errors, start, Apply Code Changes, compilation error and fix, restart and stop verified.');
};
