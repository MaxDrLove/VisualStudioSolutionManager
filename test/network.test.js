const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns/promises');
const fs = require('node:fs');
const path = require('node:path');
const { searchPackages, packageVersions, addPackage, listPackages, removePackage, compareVersions } = require('../out/core/Packages');
const { listTemplates, createFromTemplate, installedTemplatePackages, installTemplatePackage, uninstallTemplatePackage } = require('../out/core/Templates');
const { check } = require('../out/core/Cli');
const { temporaryFolder } = require('./fixture');

// Tests that need the network or external tools: NuGet (nuget.org), dotnet new templates, vcpkg and the .NET diagnostic
// tools (dotnet-counters, dotnet-trace and dotnet-gcdump from nuget.org).
// Network-dependent tests are skipped when offline.
let online = true;
let directory;
test.before(async () => {
  online = await dns.lookup('api.nuget.org').then(() => true, () => false);
  // ASCII root: Node 25's fs.rmSync silently keeps non-ASCII directories on Windows (the projects inside keep accented names).
  directory = temporaryFolder('MS.Solution & network-');
});
test.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));

// Search ranking and download counts, versions sorted newest first, then add, list (plain, outdated, vulnerable
// including transitive) and remove a package with an old, vulnerable version.
test('NuGet: search, versions, add, lists and remove', { timeout: 600000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const results = await searchPackages('Newtonsoft.Json', directory);
  const json = results.find(r => r.id === 'Newtonsoft.Json');
  assert.ok(json, 'Newtonsoft.Json missing from the results');
  assert.match(json.version, /^\d+\.\d+/);
  assert.ok(json.downloads > 1e9);
  const versions = await packageVersions('newtonsoft.json', directory);
  assert.ok(versions.includes('12.0.1') && versions.includes('13.0.1'));
  assert.ok(compareVersions(versions[0], versions.at(-1)) > 0, 'versions not sorted in descending order');

  await check('dotnet', ['new', 'classlib', '-n', 'Lib', '-o', path.join(directory, 'Lib')], directory);
  const project = path.join(directory, 'Lib', 'Lib.csproj');
  await addPackage(project, 'Newtonsoft.Json', '12.0.1');
  assert.match(fs.readFileSync(project, 'utf8'), /Include="Newtonsoft.Json" Version="12.0.1"/);
  const plain = await listPackages(project);
  assert.deepEqual(plain.map(p => [p.id, p.requested, p.resolved, p.transitive]), [['Newtonsoft.Json', '12.0.1', '12.0.1', false]]);
  assert.equal(path.normalize(plain[0].project).toLowerCase(), project.toLowerCase());
  const outdated = await listPackages(project, { outdated: true });
  assert.ok(compareVersions(outdated[0].latest, '12.0.1') > 0, 'newer version not reported');
  const vulnerable = await listPackages(project, { vulnerable: true, transitive: true });
  assert.ok(vulnerable.some(p => p.id === 'Newtonsoft.Json' && p.vulnerable), 'Newtonsoft.Json 12.0.1 should be reported as vulnerable');
  await removePackage(project, 'Newtonsoft.Json');
  assert.doesNotMatch(fs.readFileSync(project, 'utf8'), /Newtonsoft/);
});

// Project templates with their languages, project creation in C# and VB, then item templates.
// "Été App" is deliberately non-ASCII: the project name, folder and derived namespace (Été_App) must survive.
test('dotnet new: lists, project and item creation', { timeout: 600000 }, async () => {
  const projects = await listTemplates('project', directory);
  const console = projects.find(t => t.shortName === 'console');
  assert.ok(console, 'console template missing');
  assert.deepEqual([...console.languages].sort(), ['C#', 'F#', 'VB']);
  assert.equal(console.defaultLanguage, 'C#');
  assert.ok(projects.some(t => t.shortName === 'classlib'));

  const app = path.join(directory, 'Été App');
  await createFromTemplate('console', 'Été App', app, { language: 'cs' });
  assert.ok(fs.existsSync(path.join(app, 'Été App.csproj')));
  await createFromTemplate('classlib', 'VbLib', path.join(directory, 'VbLib'), { language: 'vb' });
  assert.ok(fs.existsSync(path.join(directory, 'VbLib', 'VbLib.vbproj')));

  // Item templates such as "class" are constrained to project directories.
  const items = await listTemplates('item', app);
  for (const name of ['class', 'interface', 'enum']) assert.ok(items.some(t => t.shortName === name), `item template ${name} missing`);
  await createFromTemplate('interface', 'IThing', app, { project: path.join(app, 'Été App.csproj') });
  assert.match(fs.readFileSync(path.join(app, 'IThing.cs'), 'utf8'), /namespace Été_App;[\s\S]*interface IThing/);
});

// Parsing of "vcpkg search" output, a manifest created without vcpkg (offline), then, when vcpkg is found
// and online, a manifest with a registry baseline, a port search with untruncated descriptions and features.
// On a new machine (CI runners), the first search downloads the vcpkg registry: about 5 minutes.
test('vcpkg: detection, manifest and port search', { timeout: 2400000 }, async t => {
  const { findVcpkg, searchPorts, parsePortSearch, createManifest, addPort, readManifest } = require('../out/core/Packages');
  assert.deepEqual(parsePortSearch([
    'Fetching registry information from https://github.com/microsoft/vcpkg (HEAD)...',
    'fmt                  12.2.1#1         {fmt} is an open-source formatting library.',
    'log4cxx[fmt]                          Include the log4cxx::FMTLayout class',
    'The result may be outdated. Run `git pull` to get the latest results.'
  ].join('\r\n')), [
    { name: 'fmt', version: '12.2.1#1', description: '{fmt} is an open-source formatting library.' },
    { name: 'log4cxx[fmt]', version: '', description: 'Include the log4cxx::FMTLayout class' }
  ]);
  assert.equal(findVcpkg({ PATH: '' }, 'linux'), undefined);
  const offline = path.join(directory, 'no-vcpkg');
  fs.mkdirSync(offline);
  addPort(await createManifest(undefined, offline, 'My Project'), 'fmt', 'My Project');
  assert.deepEqual(readManifest(path.join(offline, 'vcpkg.json')), { name: 'my-project', 'version-string': '0.1.0', dependencies: ['fmt'] });
  const tool = findVcpkg();
  if (!tool || !online) return t.skip('vcpkg not found (VCPKG_ROOT, PATH, Visual Studio) or offline');
  // The copy bundled with Visual Studio only works inside a manifest with a registry baseline.
  const project = path.join(directory, 'vcpkg-project');
  fs.mkdirSync(project);
  const manifest = await createManifest(tool, project, 'Project');
  assert.match(fs.readFileSync(path.join(project, 'vcpkg-configuration.json'), 'utf8'), /"baseline"/);
  const ports = await searchPorts(tool, 'fmt', project);
  const fmt = ports.find(p => p.name === 'fmt');
  assert.ok(fmt, JSON.stringify(ports));
  assert.match(fmt.version, /^\d+\.\d+/);
  assert.ok(!fmt.description.endsWith('...'), 'truncated description');
  assert.ok(ports.some(p => /\[fmt\]$/.test(p.name) && p.version === ''));
  addPort(manifest, 'fmt', 'Project');
  assert.deepEqual(readManifest(manifest).dependencies, ['fmt']);
});

// Installs then uninstalls a template package; skipped when the user already has it installed.
test('dotnet new: install and uninstall a template package', { timeout: 600000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const id = 'NUnit3.DotNetNew.Template';
  const before = await installedTemplatePackages(directory);
  if (before.includes(id)) return t.skip(`${id} already installed by the user`);
  await installTemplatePackage(id, directory);
  try {
    assert.ok((await installedTemplatePackages(directory)).includes(id));
  } finally {
    await uninstallTemplatePackage(id, directory);
  }
  assert.deepEqual(await installedTemplatePackages(directory), before);
});

// Diagnostic Tools on a running .NET program: the tools installed into a private folder from nuget.org, the process
// description, live counters, a CPU trace (and a cancelled one), two heap snapshots, then the errors once the program
// has exited.
test('Diagnostic Tools: install, counters, CPU usage and heap snapshots of a running program', { timeout: 900000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const diagnostics = require('../out/core/DiagnosticTools');
  const { spawn } = require('node:child_process');
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tools = path.join(directory, 'diagnostic tools');
  const installed = [];
  await diagnostics.installTools(diagnostics.diagnosticTools, tools, tool => installed.push(tool));
  await diagnostics.installTools(['dotnet-trace'], tools);
  assert.deepEqual(installed, ['dotnet-counters', 'dotnet-trace', 'dotnet-gcdump']);
  const [counters, trace, gcdump] = diagnostics.diagnosticTools.map(tool => diagnostics.findTool(tool, tools));
  assert.deepEqual([counters, trace, gcdump], diagnostics.diagnosticTools.map(tool => diagnostics.toolExecutable(tools, tool)));
  const env = diagnostics.toolEnvironment();

  // CPU time in BurnCpu, and Widgets kept in a list that grows.
  const app = path.join(directory, 'DiagApp');
  fs.mkdirSync(app);
  const framework = `net${(await check('dotnet', ['--version'], directory)).split('.')[0]}.0`;
  fs.writeFileSync(path.join(app, 'DiagApp.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>${framework}</TargetFramework><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`);
  fs.writeFileSync(path.join(app, 'Program.cs'), `using System;
using System.Collections.Generic;
using System.Threading;

static class Program
{
    static readonly List<Widget> Kept = new();

    static long BurnCpu(int n)
    {
        long sum = 0;
        for (int i = 2; i < n; i++)
        {
            bool prime = true;
            for (int j = 2; j * j <= i; j++) if (i % j == 0) { prime = false; break; }
            if (prime) sum += i;
        }
        return sum;
    }

    static void Main()
    {
        Console.WriteLine("READY");
        while (true)
        {
            BurnCpu(20000);
            for (int i = 0; i < 1000; i++)
            {
                var widget = new Widget { Data = new byte[64] };
                if (i % 100 == 0 && Kept.Count < 1000000) Kept.Add(widget);
            }
            Thread.Sleep(5);
        }
    }
}

sealed class Widget { public byte[] Data = Array.Empty<byte>(); }
`);
  await check('dotnet', ['build', app, '-c', 'Debug', '-o', path.join(app, 'out'), '-nologo'], directory);
  const program = spawn('dotnet', [path.join(app, 'out', 'DiagApp.dll')], { stdio: ['ignore', 'pipe', 'ignore'] });
  const stop = () => program.exitCode === null && program.signalCode === null ? new Promise(resolve => { program.once('exit', resolve); program.kill(); }) : undefined;
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      program.stdout.on('data', data => { output += data; if (output.includes('READY')) resolve(); });
      program.once('exit', code => reject(new Error(`DiagApp exited (${code})`)));
    });
    const port = diagnostics.diagnosticPorts().find(p => p.pid === program.pid);
    assert.ok(port, `no diagnostic port for ${program.pid}`);
    const info = await diagnostics.processInfo(port.port);
    assert.deepEqual([info.pid, info.entryAssembly, diagnostics.processName(info)], [program.pid, 'DiagApp', 'DiagApp']);
    assert.match(info.runtimeVersion, /^\d+\.\d+\.\d+/);

    // Live counters: one sample per session of three seconds, each with the rates of the runtime (CPU, allocations).
    const counterFolder = path.join(directory, 'counters');
    fs.mkdirSync(counterFolder);
    const samples = [];
    const collector = new diagnostics.CountersCollector(counters, program.pid, '', counterFolder, env, sample => samples.push(sample));
    let failure;
    collector.done.catch(error => { failure = error; });
    for (const deadline = Date.now() + 120000; samples.length < 2 && !failure && Date.now() < deadline;) await sleep(200);
    collector.stop();
    await collector.done;
    assert.ok(samples.length >= 2, `${samples.length} counter samples`);
    assert.ok(samples.some(s => s.summary.cpu > 0), JSON.stringify(samples.map(s => s.summary)));
    assert.ok(samples.every(s => s.summary.cpu !== undefined && s.summary.allocationRate !== undefined), JSON.stringify(samples.map(s => s.summary)));
    assert.ok(samples.every(s => s.summary.workingSet > 0 && s.summary.threadPoolThreads !== undefined), JSON.stringify(samples.map(s => s.summary)));

    const cpu = await diagnostics.collectCpuTrace(trace, program.pid, path.join(directory, 'cpu.nettrace'), 3, env);
    assert.ok(fs.existsSync(cpu.trace) && fs.existsSync(cpu.speedscope));
    const mine = cpu.report.functions.filter(f => !diagnostics.externalModule(f.module)).sort((a, b) => b.self - a.self);
    assert.deepEqual([mine[0]?.module, mine[0]?.name], ['DiagApp', 'Program.BurnCpu(int32)'], JSON.stringify(mine.slice(0, 5)));
    assert.ok(cpu.report.cpuTime > 0 && cpu.report.threads >= 1 && cpu.report.duration > 0);
    const controller = new AbortController();
    const cancelled = diagnostics.collectCpuTrace(trace, program.pid, path.join(directory, 'cancelled.nettrace'), 60, env, controller.signal);
    setTimeout(() => controller.abort(), 2000);
    await assert.rejects(cancelled, /cancelled/);

    // Snapshots: exact sizes from the .gcdump files (a Widget is 24 bytes in a 64-bit process), and more Widgets kept.
    const first = await diagnostics.takeHeapSnapshot(gcdump, program.pid, path.join(directory, 'first.gcdump'), env);
    await sleep(1500);
    const second = await diagnostics.takeHeapSnapshot(gcdump, program.pid, path.join(directory, 'second.gcdump'), env);
    assert.ok(first.sizes && second.sizes && second.objects > 0 && second.size > 0);
    const widgets = diagnostics.heapDiff(second, first).find(row => row.type === 'Widget');
    assert.ok(widgets && widgets.module === 'DiagApp.dll' && widgets.countDiff > 0 && widgets.sizeDiff > 0, JSON.stringify(widgets));
    if (info.arch === 'x64' || info.arch === 'arm64') assert.equal(widgets.size, widgets.count * 24);

    await stop();
    await assert.rejects(diagnostics.collectCpuTrace(trace, program.pid, path.join(directory, 'exited.nettrace'), 1, env), /has exited/);
    await assert.rejects(diagnostics.takeHeapSnapshot(gcdump, program.pid, path.join(directory, 'exited.gcdump'), env), /has exited/);
    await assert.rejects(new diagnostics.CountersCollector(counters, program.pid, '', counterFolder, env, () => {}).done, /has exited/);
  } finally {
    await stop();
  }
});

// .NET Aspire Orchestrator Support end to end: the Aspire templates are installed into a private DOTNET_CLI_HOME (the
// user's templates are not changed). A net8.0 web project of a new solution gets the app host and service defaults
// projects (the templates only offer newer frameworks: the service defaults are lowered to net8.0), the reference to
// the service defaults and the code; the current app host (Aspire.Hosting.Dotnet) registers the project with
// AddDotnetProject and its path, without a reference. A second run changes nothing; a project of a newer framework
// reuses both projects; the solution builds.
test('.NET Aspire Orchestrator Support: projects from the templates, references, code, build', { timeout: 1200000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const aspire = require('../out/core/Aspire');
  const { createSolution, editSolution, parseSolution, shutdown } = require('../out/core/SolutionParser');
  const saved = process.env.DOTNET_CLI_HOME;
  const root = path.join(directory, 'aspire');
  fs.mkdirSync(root, { recursive: true });
  process.env.DOTNET_CLI_HOME = path.join(root, 'cli home');
  t.after(() => {
    if (saved === undefined) delete process.env.DOTNET_CLI_HOME;
    else process.env.DOTNET_CLI_HOME = saved;
    shutdown();
  });
  const solution = path.join(root, 'Shop.slnx');
  await createSolution(solution);
  const webProject = async name => {
    await createFromTemplate('web', name, path.join(root, name));
    const file = path.join(root, name, `${name}.csproj`);
    await editSolution(solution, { action: 'addProjects', files: [file] });
    return file;
  };
  const project = await webProject('Shop.Api');
  const api = path.dirname(project);
  fs.writeFileSync(project, fs.readFileSync(project, 'utf8').replace(/<TargetFramework>[^<]+</, '<TargetFramework>net8.0<'));
  let offered = 0;
  const run = () => aspire.addOrchestration(solution, project, { sources: [path.join(api, 'Program.cs')], framework: 'net8.0', install: async () => ++offered > 0 });

  const result = await run();
  const appHost = path.join(root, 'Shop.AppHost', 'Shop.AppHost.csproj');
  const defaults = path.join(root, 'Shop.ServiceDefaults', 'Shop.ServiceDefaults.csproj');
  assert.equal(offered, 1, 'the templates were not offered');
  assert.deepEqual([result.appHost, result.serviceDefaults, result.created, result.startup], [appHost, defaults, [appHost, defaults], path.join(api, 'Program.cs')]);
  assert.deepEqual((await parseSolution(solution)).projects.map(p => path.basename(p.path)).sort(), ['Shop.Api.csproj', 'Shop.AppHost.csproj', 'Shop.ServiceDefaults.csproj']);
  assert.doesNotMatch(fs.readFileSync(appHost, 'utf8'), /<ProjectReference|net8\.0/);
  assert.match(fs.readFileSync(defaults, 'utf8'), /<TargetFramework>net8\.0<\/TargetFramework>/);
  assert.match(fs.readFileSync(project, 'utf8'), /<ProjectReference Include="[^"]*Shop\.ServiceDefaults\.csproj"/);
  const hostCode = result.edited.find(f => path.dirname(f) === path.dirname(appHost));
  assert.match(fs.readFileSync(hostCode, 'utf8'), /builder\.AddDotnetProject\("shop-api", "\.\.\/Shop\.Api\/Shop\.Api\.csproj"\);\r?\n\r?\nbuilder\.Build\(\)\.Run\(\);/);
  const program = fs.readFileSync(path.join(api, 'Program.cs'), 'utf8');
  assert.match(program, /builder\.AddServiceDefaults\(\);/);
  assert.match(program, /app\.MapDefaultEndpoints\(\);/);

  const again = await run();
  assert.deepEqual([again.created, again.edited, offered], [[], [], 1]);
  const newer = await webProject('Shop.Web');
  const framework = aspire.orchestrationFramework([/<TargetFramework>([^<]+)</.exec(fs.readFileSync(newer, 'utf8'))[1]]);
  const reused = await aspire.addOrchestration(solution, newer, { sources: [path.join(root, 'Shop.Web', 'Program.cs')], framework, install: async () => ++offered > 0 });
  assert.deepEqual([reused.created, offered], [[], 1]);
  assert.match(fs.readFileSync(hostCode, 'utf8'), /builder\.AddDotnetProject\("shop-web", "\.\.\/Shop\.Web\/Shop\.Web\.csproj"\);/);
  // Without node reuse: MSBuild worker nodes would keep the Aspire build tasks of the test folder loaded.
  await check('dotnet', ['build', solution, '-nologo', '-nodeReuse:false'], root, 900000);
  for (const name of ['Shop.AppHost', 'Shop.Api', 'Shop.Web'])
    assert.ok(fs.readdirSync(path.join(root, name, 'bin', 'Debug')).length, `${name} was not built`);
});

// SQL Server Database Projects (SDK-style, Microsoft.Build.Sql): the template package is installed into a private
// DOTNET_CLI_HOME; its dotnet new template (listed by New Project) creates the project, detected as SDK-style (built
// with dotnet), evaluated with its .sql scripts as Build items, and built into a .dacpac.
test('SQL Server Database Project: template, detection, evaluation and .dacpac build', { timeout: 900000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const { createSolution, editSolution, evaluateProject, build, shutdown } = require('../out/core/SolutionParser');
  const { detectProjectFile } = require('../out/core/ProjectTypes');
  const saved = process.env.DOTNET_CLI_HOME;
  const root = path.join(directory, 'sql');
  fs.mkdirSync(root, { recursive: true });
  process.env.DOTNET_CLI_HOME = path.join(root, 'cli home');
  t.after(() => {
    if (saved === undefined) delete process.env.DOTNET_CLI_HOME;
    else process.env.DOTNET_CLI_HOME = saved;
    shutdown();
  });
  await installTemplatePackage('Microsoft.Build.Sql.Templates', root);
  assert.ok((await listTemplates('project', root)).some(template => template.shortName === 'sqlproj' && template.languages.includes('SQL')), 'no sqlproj template');
  const solution = path.join(root, 'Data.slnx');
  await createSolution(solution);
  await createFromTemplate('sqlproj', 'Shop.Database', path.join(root, 'Shop.Database'));
  const project = path.join(root, 'Shop.Database', 'Shop.Database.sqlproj');
  const type = detectProjectFile(project);
  assert.deepEqual([type.id, type.buildSystem, type.support, type.sdk], ['sql', 'dotnet', 'full', 'Microsoft.Build.Sql']);
  fs.writeFileSync(path.join(root, 'Shop.Database', 'Products.sql'), 'CREATE TABLE [dbo].[Products]\r\n(\r\n    [Id] INT NOT NULL PRIMARY KEY,\r\n    [Name] NVARCHAR(100) NOT NULL\r\n);\r\n');
  await editSolution(solution, { action: 'addProjects', files: [project] });
  const evaluation = await evaluateProject(solution, project);
  assert.deepEqual(evaluation.files.filter(f => /\.sql$/i.test(f.path)).map(f => [f.kind, path.basename(f.path)]), [['Build', 'Products.sql']]);
  assert.equal(path.basename(evaluation.targetPath), 'Shop.Database.dacpac');
  const lines = [];
  assert.equal(await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal), 0, lines.join('\n'));
  assert.ok(fs.statSync(evaluation.targetPath).size > 0, 'the .dacpac was not built');
});

// TypeScript Project template (.esproj, Visual Studio JavaScript SDK): the project of the template is added to a solution,
// evaluated with its StartupCommand, built by dotnet (the SDK runs npm install and tsc, with a private npm cache), started
// like Ctrl+F5 (npm start through the shell) and tested with npm test. Its folder has no "&": npm's Windows command shims
// (node_modules\.bin\*.cmd) cannot run from such a path.
test('TypeScript Project: template, build through the JavaScript SDK, start and test', { timeout: 900000 }, async t => {
  if (!online) return t.skip('nuget.org unreachable');
  const { createSolution, editSolution, evaluateProperties, build, shutdown } = require('../out/core/SolutionParser');
  const { typescriptProject } = require('../out/core/Templates');
  const { launchPlan } = require('../out/core/Launch');
  const { spawnSync } = require('node:child_process');
  const saved = process.env.npm_config_cache;
  const root = temporaryFolder('ms-typescript-');
  process.env.npm_config_cache = path.join(root, 'npm cache');
  t.after(() => {
    if (saved === undefined) delete process.env.npm_config_cache;
    else process.env.npm_config_cache = saved;
    shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const folder = path.join(root, 'Web.Client');
  for (const [relative, content] of Object.entries(typescriptProject('Web.Client'))) {
    fs.mkdirSync(path.dirname(path.join(folder, relative)), { recursive: true });
    fs.writeFileSync(path.join(folder, relative), content);
  }
  const solution = path.join(root, 'Web.slnx');
  const project = path.join(folder, 'Web.Client.esproj');
  await createSolution(solution);
  await editSolution(solution, { action: 'addProjects', files: [project] });
  const lines = [];
  assert.equal(await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal), 0, lines.join('\n'));
  assert.ok(fs.existsSync(path.join(folder, 'dist', 'index.js')), lines.join('\n'));

  const evaluation = await evaluateProperties(solution, project, undefined, ['StartupCommand']);
  assert.equal(evaluation.properties.StartupCommand, 'npm start');
  assert.ok(evaluation.files.some(f => f.path === path.join(folder, 'src', 'index.ts')), 'src/index.ts is not an item of the project');
  const plan = launchPlan(project, evaluation);
  const started = spawnSync(plan.command, { cwd: plan.cwd, shell: true, encoding: 'utf8' });
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /^Hello, Web\.Client!$/m);
  // Without the variable of the running test runner, the test runner of the project prints its own report.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  void NODE_TEST_CONTEXT;
  const tested = spawnSync('npm test', { cwd: folder, shell: true, encoding: 'utf8', env });
  assert.equal(tested.status, 0, tested.stdout + tested.stderr);
  assert.match(tested.stdout, /\bpass 1\b/);
});