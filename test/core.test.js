const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { fixture, buildFixture, temporaryFolder } = require('./fixture');
const {
  parseSolution, evaluateProject, evaluateProperties, editSolution, build, configurationTable, buildOrder, createCppProject, invoke, shutdown
} = require('../out/core/SolutionParser');

test.after(shutdown);

// Core tests: they drive the .NET helper (solution parsing, MSBuild evaluation, edits and builds) on temporary
// fixtures, without VS Code.

for (const format of ['sln', 'slnx']) {
  // Nested solution folders; renaming a project keeps its .sln GUID and configuration entries, and updates
  // references in other projects without losing the BOM, CRLF line endings or comments; then move, remove and add.
  test(`${format}: nested folders, rename, move, remove and add`, async t => {
    const { solution, app, lib, file, cleanup, dotnet } = fixture(format);
    t.after(cleanup);
    const info = await parseSolution(solution);
    const parent = info.folders.find(f => f.name === 'Sources');
    const child = info.folders.find(f => f.name === 'Applications');
    assert.equal(child.parent, parent.path);
    assert.equal(info.projects.find(p => p.path === app).folder, child.path);
    assert.ok(info.buildTypes.includes('Debug'));
    const id = format === 'sln' && fs.readFileSync(solution, 'utf8').match(/"Lib\\Lib\.csproj", "([^"]+)"/)[1];
    const renamed = file('Lib', 'Other.csproj');
    await editSolution(solution, { action: 'renameProject', project: lib, name: 'Other.csproj' });
    assert.ok(fs.existsSync(renamed));
    assert.equal((await parseSolution(solution)).projects.find(p => p.path === renamed).name, 'Other');
    assert.match(dotnet('sln', solution, 'list'), /Other\.csproj/);
    if (id) {
      const updated = fs.readFileSync(solution, 'utf8');
      assert.ok(updated.includes(`"Lib\\Other.csproj", "${id}"`));
      assert.ok(updated.includes(`${id}.Debug|Any CPU.ActiveCfg`));
    }
    const xml = fs.readFileSync(app, 'utf8');
    assert.ok(xml.startsWith('\uFEFF'));
    assert.match(xml, /\r\n  <!-- Keep this comment -->/);
    assert.match(xml, /\.\.\/Lib\/Other\.csproj/);
    await editSolution(solution, { action: 'moveProject', project: renamed, folder: parent.path });
    assert.equal((await parseSolution(solution)).projects.find(p => p.path === renamed).folder, parent.path);
    await editSolution(solution, { action: 'removeProject', project: renamed });
    assert.equal((await parseSolution(solution)).projects.length, 1);
    assert.ok(fs.existsSync(renamed));
    await editSolution(solution, { action: 'addProject', project: renamed, folder: child.path });
    assert.equal((await parseSolution(solution)).projects.find(p => p.path === renamed).folder, child.path);
  });
}

// Evaluation sees imported links ("Partagé" and "modèle" are deliberately non-ASCII), glob-included files,
// Compile Remove and package references; a reference cycle is rejected; rename, exclude, re-add files and
// references without duplicating items or touching file contents.
test('MSBuild: imports, globs, links, references and lossless edits', async t => {
  const { solution, app, lib, file, cleanup } = fixture('slnx');
  t.after(cleanup);
  const evaluate = () => evaluateProject(solution, app);
  const edit = change => editSolution(solution, { project: app, ...change });
  const before = await evaluate();
  assert.ok(before.files.some(f => f.logicalPath === 'Partagé/Code.cs' && f.path === file('Shared.cs')));
  assert.ok(before.files.some(f => f.logicalPath === 'src/modèle/A.cs'));
  assert.ok(!before.files.some(f => f.logicalPath === 'Ignored.cs'));
  assert.ok(before.references.some(r => r.path === lib));
  assert.ok(before.references.some(r => r.kind === 'PackageReference' && r.name === 'Example' && r.version === '2.0.0'));
  await assert.rejects(editSolution(solution, { action: 'addReference', project: lib, file: app }), /dependency cycle/);
  const old = file('App', 'src', 'modèle', 'A.cs');
  const renamed = path.join(path.dirname(old), 'B.cs');
  await edit({ action: 'renameFile', file: old, name: 'B.cs' });
  assert.equal(fs.readFileSync(renamed, 'utf8'), 'class A {}');
  await edit({ action: 'removeFile', file: renamed });
  assert.ok(!((await evaluate()).files.some(f => f.path === renamed)));
  assert.equal(fs.readFileSync(renamed, 'utf8'), 'class A {}');
  await edit({ action: 'addFile', file: renamed });
  assert.equal((await evaluate()).files.filter(f => f.path === renamed).length, 1);
  await edit({ action: 'removeReference', file: lib });
  assert.ok(!(await evaluate()).references.some(r => r.path === lib));
  await edit({ action: 'addReference', file: lib });
  assert.equal((await evaluate()).references.filter(r => r.path === lib).length, 1);
});

// A project written by another tool while it is being evaluated is read again by the next evaluation: the
// in-process MSBuild cache must not keep the XML read before the write. Many files make each evaluation of Lib
// last long enough for the write to land during it.
test('MSBuild: a project written during its evaluation is evaluated again', async t => {
  const { solution, lib, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Tool/Tool.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  for (let i = 0; i < 2000; i++) write(`Lib/many/f${i}.txt`, '');
  const original = fs.readFileSync(lib, 'utf8');
  const changed = original.replace(/<\/Project>\s*$/, '  <ItemGroup><ProjectReference Include="../Tool/Tool.csproj" /></ItemGroup>\n</Project>\n');
  const referencesTool = async () => (await evaluateProject(solution, lib)).references.some(r => r.path === file('Tool', 'Tool.csproj'));
  // A write that meets a read of the helper is refused for a moment on Windows (sharing violation): it is retried.
  const rewrite = async content => {
    for (let attempt = 0; ; attempt++) {
      try { return fs.writeFileSync(lib, content); } catch (error) { if (attempt === 20 || !['EBUSY', 'EPERM'].includes(error.code)) throw error; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  for (const delay of [0, 20, 50, 100, 150]) {
    await rewrite(original);
    assert.equal(await referencesTool(), false);
    const running = evaluateProject(solution, lib);
    await new Promise(resolve => setTimeout(resolve, delay));
    await rewrite(changed);
    // The running evaluation fails if it opened the file during the write; only the next one is checked.
    await running.catch(() => undefined);
    assert.equal(await referencesTool(), true, `written ${delay} ms after the evaluation was requested`);
  }
});

// A rename onto an existing file ("Occupé" is deliberately non-ASCII) or outside the project folder is rejected
// without changing anything; an exclusion that MSBuild re-evaluation does not confirm (the file is re-added by
// Directory.Build.targets) is rolled back.
test('Rejects collisions and paths outside the project, and rolls back after a failed MSBuild check', async t => {
  const { solution, app, lib, file, write, cleanup } = fixture('sln');
  t.after(cleanup);
  const original = fs.readFileSync(solution);
  const source = fs.readFileSync(app);
  write('Lib/Occupé.csproj', 'do not overwrite');
  for (const name of ['Occupé.csproj', '../Outside.csproj']) {
    await assert.rejects(editSolution(solution, { action: 'renameProject', project: lib, name }));
  }
  assert.deepEqual(fs.readFileSync(solution), original);
  assert.equal(fs.readFileSync(file('Lib', 'Occupé.csproj'), 'utf8'), 'do not overwrite');
  write('Late.cs', '');
  write('Directory.Build.targets', '<Project><ItemGroup><Compile Include="../Late.cs" /></ItemGroup></Project>');
  await assert.rejects(editSolution(solution, { action: 'removeFile', project: app, file: file('Late.cs') }),
    /Change rolled back: the MSBuild re-evaluation did not show the expected result\./);
  assert.deepEqual(fs.readFileSync(app), source);
});

// .slnx solution folder names are XML-decoded ('&amp;'), solution items and build dependencies are read; the
// VB project's target framework can be overridden (an unknown one is rejected); renaming files and projects
// ("Renommé" is deliberately non-ASCII) updates the solution items and build dependencies.
test('SLNX: solution items, dependencies, F# and Visual Basic', async t => {
  const { solution, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Demo.slnx', `<Solution>
    <Folder Name="/Tools &amp; tests/">
      <File Path="Guide.txt" />
      <File Path="F/Source.fs" />
      <Project Path="F/F.fsproj"><BuildDependency Project="V/V.vbproj" /></Project>
      <Project Path="V/V.vbproj" />
    </Folder>
  </Solution>`);
  write('Guide.txt', 'Guide');
  write('F/F.fsproj', `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
    <ItemGroup><Compile Include="Source.fs" /></ItemGroup></Project>`);
  write('F/Source.fs', 'module Source');
  write('V/V.vbproj', `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><TargetFrameworks>net8.0;net9.0</TargetFrameworks></PropertyGroup></Project>`);
  write('V/Class1.vb', '');
  const info = await parseSolution(solution);
  assert.equal(info.folders[0].name, 'Tools & tests');
  assert.ok(info.folders[0].files.includes(file('Guide.txt')));
  const project = file('F', 'F.fsproj');
  const dependency = file('V', 'V.vbproj');
  assert.deepEqual(info.projects.find(p => p.path === project).dependencies, [dependency]);
  const vb = await evaluateProject(solution, dependency);
  assert.equal(vb.targetFramework, 'net8.0');
  const selected = await evaluateProject(solution, dependency, { frameworks: { [dependency]: 'net9.0' } });
  assert.equal(selected.targetFramework, 'net9.0');
  await assert.rejects(evaluateProject(solution, dependency, { frameworks: { [dependency]: 'net5.0' } }), /Target framework net5\.0 is not available\./);
  assert.ok(vb.files.some(f => f.path === file('V', 'Class1.vb')));
  await editSolution(solution, { action: 'renameFile', project, file: file('F', 'Source.fs'), name: 'Renommé.fs' });
  assert.ok((await evaluateProject(solution, project)).files.some(f => f.path === file('F', 'Renommé.fs')));
  assert.ok((await parseSolution(solution)).folders[0].files.includes(file('F', 'Renommé.fs')));
  await editSolution(solution, { action: 'renameProject', project: dependency, name: 'Renommé.vbproj' });
  const renamed = await parseSolution(solution);
  assert.deepEqual(renamed.projects.find(p => p.path === project).dependencies, [file('V', 'Renommé.vbproj')]);
});

// A hand-written .vcxproj evaluated with its native configurations and filters ("Entrée" is deliberately
// non-ASCII); renaming a file keeps its filter; the project and the solution build with Visual Studio MSBuild.
test('Visual C++: native evaluation, filters and rename', { skip: process.platform !== 'win32' }, async t => {
  const { solution, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Demo.slnx', `<Solution><Configurations><Platform Name="x64" /></Configurations>
    <Project Path="Native/Native.vcxproj" /></Solution>`);
  write('Native/Native.vcxproj', `<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
    <ItemGroup Label="ProjectConfigurations">
      <ProjectConfiguration Include="Debug|x64"><Configuration>Debug</Configuration><Platform>x64</Platform></ProjectConfiguration>
    </ItemGroup>
    <PropertyGroup Label="Globals"><ProjectGuid>{D102A413-6DA9-41BD-A2E0-23E58D702487}</ProjectGuid><WindowsTargetPlatformVersion>10.0</WindowsTargetPlatformVersion></PropertyGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
    <PropertyGroup Label="Configuration"><ConfigurationType>Application</ConfigurationType><PlatformToolset>v143</PlatformToolset></PropertyGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />
    <ItemGroup Condition="'$(Platform)'=='x64'"><ClCompile Include="main.cpp" /></ItemGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
  </Project>`);
  write('Native/Native.vcxproj.filters', `<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
    <ItemGroup><ClCompile Include="main.cpp"><Filter>Sources\\Entrée</Filter></ClCompile></ItemGroup></Project>`);
  write('Native/main.cpp', 'int main() {}');
  const project = file('Native', 'Native.vcxproj');
  const before = await evaluateProject(solution, project);
  assert.deepEqual(before.choices, [{ configurationName: 'Debug', platform: 'x64' }]);
  assert.ok(before.files.some(f => f.logicalPath === 'Sources/Entrée/main.cpp'));
  await editSolution(solution, { action: 'renameFile', project, file: file('Native', 'main.cpp'), name: 'entry.cpp' });
  const after = await evaluateProject(solution, project);
  assert.ok(after.files.some(f => f.logicalPath === 'Sources/Entrée/entry.cpp'));
  // The helper replaces project files while it may evaluate them (edits and reads run concurrently): an evaluation that
  // finds the filters file locked waits for it instead of failing. Here it is locked exclusively for 2 seconds
  // (UV_FS_O_EXLOCK of libuv, sharing mode 0 on Windows, is not exported by fs.constants).
  const exclusive = 0x10000000;
  const lock = fs.openSync(file('Native', 'Native.vcxproj.filters'), fs.constants.O_RDONLY | exclusive);
  const released = new Promise(resolve => setTimeout(() => resolve(fs.closeSync(lock)), 2000));
  const waited = await evaluateProject(solution, project).finally(() => released);
  assert.ok(waited.files.some(f => f.logicalPath === 'Sources/Entrée/entry.cpp'));
  const lines = [];
  const code = await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal);
  assert.equal(code, 0, lines.join('\n'));
  assert.ok(fs.existsSync(after.targetPath));
  const solutionCode = await build(solution, undefined, 'Rebuild', {}, line => lines.push(line), new AbortController().signal);
  assert.equal(solutionCode, 0, lines.join('\n'));
  assert.ok(fs.existsSync(after.targetPath));
});

// Project Compatibility Checker facts: a C++ project using MFC and ATL (default toolset of Visual Studio MSBuild) lists
// the libraries whose key file is missing from the toolset (MSB8041); a project without them lists none.
test('Compatibility facts: MFC and ATL libraries of the C++ toolset', { skip: process.platform !== 'win32' }, async t => {
  const { solution, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Demo.slnx', `<Solution><Configurations><Platform Name="x64" /></Configurations>
    <Project Path="Mfc/Mfc.vcxproj" /><Project Path="Plain/Plain.vcxproj" /></Solution>`);
  const vcxproj = (guid, libraries) => `<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
    <ItemGroup Label="ProjectConfigurations">
      <ProjectConfiguration Include="Debug|x64"><Configuration>Debug</Configuration><Platform>x64</Platform></ProjectConfiguration>
    </ItemGroup>
    <PropertyGroup Label="Globals"><ProjectGuid>{${guid}}</ProjectGuid><WindowsTargetPlatformVersion>10.0</WindowsTargetPlatformVersion></PropertyGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
    <PropertyGroup Label="Configuration"><ConfigurationType>Application</ConfigurationType><PlatformToolset>$(DefaultPlatformToolset)</PlatformToolset>${libraries}</PropertyGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
  </Project>`;
  write('Mfc/Mfc.vcxproj', vcxproj('6C1B1D5E-0F4A-4E83-9E2B-1A7F0C9D3B21', '<UseOfMfc>Dynamic</UseOfMfc><UseOfAtl>Static</UseOfAtl>'));
  write('Plain/Plain.vcxproj', vcxproj('9A4E2C7B-5D3F-4B1A-8C6E-2F0D9B7A1E53', ''));
  const facts = await invoke(solution, { action: 'compatibilityFacts' });
  const mfc = facts.projects.find(p => p.path === file('Mfc', 'Mfc.vcxproj'));
  const plain = facts.projects.find(p => p.path === file('Plain', 'Plain.vcxproj'));
  assert.equal(mfc.error, null);
  const { VCToolsInstallDir: tools, MFC_KeyFile: mfcKey, ATL_KeyFile: atlKey } = mfc.properties;
  assert.ok(fs.existsSync(tools), `VCToolsInstallDir: ${tools}`);
  assert.equal(mfcKey.toLowerCase(), path.join(tools, 'atlmfc', 'lib', 'x64', 'mfcs140.lib').toLowerCase());
  assert.equal(atlKey.toLowerCase(), path.join(tools, 'atlmfc', 'lib', 'x64', 'atls.lib').toLowerCase());
  assert.deepEqual(mfc.missingLibraries, [...fs.existsSync(mfcKey) ? [] : ['MFC'], ...fs.existsSync(atlKey) ? [] : ['ATL']]);
  assert.deepEqual(plain.missingLibraries, []);
});

const release = { active: { configurationName: 'Release', platform: 'x64' } };

for (const format of ['sln', 'slnx']) {
  // The active configuration is applied without rewriting the solution (an unknown one is rejected), a
  // solution-defined configuration (Staging) is honored for .slnx, per-project mappings are saved, and Build,
  // Clean and Rebuild really compile Release|x64 (checked through result.txt and the target path).
  test(`${format}: active configuration, per-project mapping and real build`, async t => {
    const { solution, project, file, cleanup, framework } = buildFixture(format);
    t.after(cleanup);
    const initial = await evaluateProject(solution, project);
    assert.equal(initial.configuration, 'Debug');
    assert.ok(!initial.files.some(f => f.logicalPath === 'Special.cs'));
    const original = fs.readFileSync(solution);
    const info = await parseSolution(solution, release);
    assert.deepEqual(info.active, release.active);
    assert.deepEqual(fs.readFileSync(solution), original);
    if (format === 'slnx') {
      const custom = await evaluateProject(solution, project, { active: { configurationName: 'Staging', platform: 'x64' } });
      assert.equal(custom.configuration, 'Staging');
    }
    await assert.rejects(parseSolution(solution, { active: { configurationName: 'Unknown', platform: 'x64' } }),
      /The selected configuration is not available\. Choose another solution configuration\./);
    const opposite = { configurationName: 'Debug', platform: 'Any CPU' };
    await editSolution(solution, { action: 'mapProject', project, mapping: opposite }, release);
    assert.deepEqual((await parseSolution(solution, release)).projects[0].mapping, opposite);
    await editSolution(solution, { action: 'mapProject', project, mapping: release.active }, release);
    assert.deepEqual((await parseSolution(solution, release)).projects[0].mapping, release.active);
    assert.deepEqual((await parseSolution(solution)).active, { configurationName: 'Debug', platform: 'Any CPU' });
    const current = await evaluateProject(solution, project, release);
    assert.ok(current.files.some(f => f.logicalPath === 'Special.cs'));
    assert.ok(current.executable);
    const run = async (target, scope) => {
      const lines = [];
      const code = await build(solution, scope, target, release, line => lines.push(line), new AbortController().signal);
      assert.equal(code, 0, lines.join('\n'));
    };
    await run('Build', project);
    const result = () => fs.readFileSync(file('Lib', 'result.txt'), 'utf8').trim();
    assert.equal(result(), `Release|x64|${framework}`);
    assert.ok(fs.existsSync(current.targetPath));
    await run('Clean', project);
    assert.ok(!fs.existsSync(current.targetPath));
    await run('Rebuild', undefined);
    assert.ok(fs.existsSync(current.targetPath));
    assert.equal(result(), `Release|x64|${framework}`);
    await editSolution(solution, { action: 'removeFile', project, file: file('Lib', 'Special.cs') }, release);
    assert.ok(!(await evaluateProject(solution, project, release)).files.some(f => f.logicalPath === 'Special.cs'));
  });
}

// With a framework selected for a multi-targeted project, Build only compiles that framework.
test('Builds the selected second target framework directly', async t => {
  const { solution, project, framework, write, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  const windows = `${framework}-windows`;
  write('Lib/Lib.csproj', `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup>
      <TargetFrameworks>${framework};${windows}</TargetFrameworks>
      <OutputType>Exe</OutputType>
      <NuGetAudit>false</NuGetAudit>
    </PropertyGroup>
  </Project>`);
  const settings = { frameworks: { [project]: windows } };
  const first = await evaluateProject(solution, project);
  const second = await evaluateProject(solution, project, settings);
  const lines = [];
  const code = await build(solution, project, 'Build', settings, line => lines.push(line), new AbortController().signal);
  assert.equal(code, 0, lines.join('\n'));
  assert.equal(second.targetFramework, windows);
  assert.ok(!fs.existsSync(first.targetPath));
  assert.ok(fs.existsSync(second.targetPath));
});

// Build controls: Build Selection builds only the chosen projects (through a temporary solution filter), the verbosity and
// the parallel build count reach MSBuild (the defaults stay minimal and unset), Run MSBuild Target lists the project's
// targets and runs one with global properties (a value keeps its semicolon), and invalid names are rejected.
test('Build selection, verbosity, parallel builds and custom targets', async t => {
  const { solution, project, framework, file, write, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  write('Other/Other.csproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${framework}</TargetFramework>
    <NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`);
  write('Other/Other.cs', 'class Other {}');
  write('Demo.slnx', `<Solution><Project Path="Lib/Lib.csproj" /><Project Path="Other/Other.csproj" /></Solution>`);
  write('Directory.Build.targets', `<Project><Target Name="Greet">
    <WriteLinesToFile File="$(GreetFile)" Lines="$(Greeting)" Overwrite="true" /></Target></Project>`);
  const signal = new AbortController().signal;
  const run = async (project, target, data) => {
    const lines = [];
    const code = await build(solution, project, target, {}, line => lines.push(line), signal, false, data);
    return { code, lines, command: lines.find(line => line.includes('-verbosity:')) ?? '' };
  };
  const selection = await run(undefined, 'Build', { projects: [project], verbosity: 'normal', maxCpuCount: 2 });
  assert.equal(selection.code, 0, selection.lines.join('\n'));
  assert.match(selection.command, /ms-\w+\.slnf -nologo/);
  assert.match(selection.command, / -verbosity:normal -maxCpuCount:2 /);
  assert.ok(selection.lines.some(line => /Done Building Project/.test(line)), 'normal verbosity output');
  assert.ok(fs.existsSync(file('Lib', 'result.txt')));
  assert.ok(!fs.existsSync(file('Other', 'bin')));
  const clean = await run(undefined, 'Clean');
  assert.equal(clean.code, 0, clean.lines.join('\n'));
  assert.match(clean.command, /Demo\.slnx -nologo .* -verbosity:minimal /);
  assert.match(clean.command, / -consoleLoggerParameters:NoSummary;DisableConsoleColor /);
  assert.doesNotMatch(clean.command, /maxCpuCount/);
  // Build terminal: MSBuild prints its colors, and the problems are still read.
  write('Other/Broken.cs', 'class Broken { int Value => missing; }');
  const colored = await run(file('Other', 'Other.csproj'), 'Build', { colors: true });
  fs.rmSync(file('Other', 'Broken.cs'));
  assert.equal(colored.code, 1, colored.lines.join('\n'));
  assert.match(colored.command, / -consoleLoggerParameters:NoSummary;ForceConsoleColor /);
  const { parseBuildLine } = require('../out/core/BuildOutput');
  const error = colored.lines.find(line => line.includes('CS0103'));
  assert.ok(error?.includes('\x1b[31;1m'), colored.lines.join('\n'));
  const problem = parseBuildLine(error, file('Other', 'Other.csproj'));
  assert.deepEqual([problem.file, problem.line, problem.code, problem.severity], [file('Other', 'Broken.cs'), 0, 'CS0103', 'error']);

  const names = await invoke(solution, { action: 'projectTargets', project });
  assert.ok(['Build', 'Rebuild', 'Greet', 'CheckSelection'].every(name => names.includes(name)), names.join(', '));
  const greeting = file('greeting.txt');
  const custom = await run(project, 'Custom', { targets: ' Greet ', properties: { GreetFile: greeting, Greeting: 'Hello;World' } });
  assert.equal(custom.code, 0, custom.lines.join('\n'));
  assert.match(custom.command, / -target:Greet /);
  assert.equal(fs.readFileSync(greeting, 'utf8').trim(), 'Hello;World');
  const badTarget = await run(project, 'Custom', { targets: 'Greet;Not a target' });
  assert.equal(badTarget.code, 1);
  assert.ok(badTarget.lines.some(line => line.includes('Enter one or more MSBuild target names separated by semicolons.')), badTarget.lines.join('\n'));
  const badProperty = await run(project, 'Custom', { targets: 'Greet', properties: { 'Greet File': greeting } });
  assert.equal(badProperty.code, 1);
  assert.ok(badProperty.lines.some(line => line.includes('Invalid MSBuild property name: Greet File')), badProperty.lines.join('\n'));
  const outside = await run(undefined, 'Build', { projects: [file('Missing', 'Missing.csproj')] });
  assert.equal(outside.code, 1);
  assert.ok(outside.lines.some(line => line.includes('None of the selected projects is loaded.')), outside.lines.join('\n'));
});

// Compile (Ctrl+F7): only the selected C++ source file is compiled, without linking, whether its Include is relative with a
// forward slash or starts with a directory property; files of other projects are rejected.
test('Visual C++: Compile a single source file', { skip: process.platform !== 'win32' }, async t => {
  const { solution, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Demo.slnx', `<Solution><Configurations><Platform Name="x64" /></Configurations>
    <Project Path="Native/Native.vcxproj" /><Project Path="Lib/Lib.csproj" /></Solution>`);
  write('Native/Native.vcxproj', `<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
    <ItemGroup Label="ProjectConfigurations">
      <ProjectConfiguration Include="Debug|x64"><Configuration>Debug</Configuration><Platform>x64</Platform></ProjectConfiguration>
    </ItemGroup>
    <PropertyGroup Label="Globals"><ProjectGuid>{5B0C2F55-0E7B-4C7F-9C38-0A8E1C3B6A11}</ProjectGuid><WindowsTargetPlatformVersion>10.0</WindowsTargetPlatformVersion></PropertyGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
    <PropertyGroup Label="Configuration"><ConfigurationType>Application</ConfigurationType><PlatformToolset>$(DefaultPlatformToolset)</PlatformToolset></PropertyGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />
    <ItemGroup>
      <ClCompile Include="main.cpp" />
      <ClCompile Include="src/util.cpp" />
      <ClCompile Include="$(MSBuildThisFileDirectory)extra.cpp" />
    </ItemGroup>
    <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
  </Project>`);
  write('Native/main.cpp', 'int util(); int main() { return util(); }');
  write('Native/src/util.cpp', 'int util() { return 0; }');
  write('Native/extra.cpp', 'int extra() { return 1; }');
  const project = file('Native', 'Native.vcxproj');
  const objects = () => fs.readdirSync(file('Native'), { recursive: true }).filter(name => name.endsWith('.obj')).map(name => path.basename(name)).sort();
  const compile = async source => {
    const lines = [];
    const code = await build(solution, project, 'Compile', {}, line => lines.push(line), new AbortController().signal, false, { file: source });
    return { code, lines };
  };
  const util = await compile(file('Native', 'src', 'util.cpp'));
  assert.equal(util.code, 0, util.lines.join('\n'));
  assert.ok(util.lines.some(line => line.includes('-target:ClCompile') && line.includes('-property:SelectedFiles=src/util.cpp')), util.lines.join('\n'));
  assert.deepEqual(objects(), ['util.obj']);
  const extra = await compile(file('Native', 'extra.cpp'));
  assert.equal(extra.code, 0, extra.lines.join('\n'));
  assert.deepEqual(objects(), ['extra.obj', 'util.obj']);
  assert.ok(!fs.readdirSync(file('Native'), { recursive: true }).some(name => name.endsWith('.exe')), 'Compile does not link');
  const lines = [];
  const managed = await build(solution, file('Lib', 'Lib.csproj'), 'Compile', {}, line => lines.push(line), new AbortController().signal, false,
    { file: file('Lib', 'Class1.cs') });
  assert.equal(managed, 1);
  assert.ok(lines.some(line => line.includes('Compile applies to the source files of C++ projects.')), lines.join('\n'));
});

// Publish window: the helper lists the profiles (*.pubxml) with their unconditional properties, edits them in place (BOM,
// CRLF and comment kept, new properties appended) and publishes with one: its configuration and platform replace the
// solution's, its runtime, single-file setting and PublishDir apply, and a web Folder profile publishes to its PublishUrl
// (passed as PublishDir, which dotnet publish does not read from PublishUrl).
test('Publish profiles: list, in-place edits and publishing with Folder profiles', async t => {
  const { solution, project, framework, file, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  const { folderProfileText } = require('../out/core/Publish');
  const folder = file('Lib', 'Properties', 'PublishProfiles');
  fs.mkdirSync(folder, { recursive: true });
  const profile = path.join(folder, 'FolderProfile.pubxml');
  const vsText = folderProfileText({ web: false, configuration: 'Release', platform: 'AnyCPU', framework, location: `bin\\Release\\${framework}\\publish\\` });
  fs.writeFileSync(profile, vsText);
  const site = folderProfileText({ web: true, configuration: 'Release', platform: 'AnyCPU', framework, location: 'site\\' })
    .replace('</Project>', '  <PropertyGroup Condition="\'$(Never)\' == \'true\'">\r\n    <PublishUrl>never\\</PublishUrl>\r\n  </PropertyGroup>\r\n</Project>');
  fs.writeFileSync(path.join(folder, 'Site.pubxml'), site);
  fs.writeFileSync(path.join(folder, 'Site.pubxml.user'), '<Project />');
  fs.writeFileSync(path.join(folder, 'Broken.pubxml'), '<Project><PropertyGroup>');

  const list = await invoke(solution, { action: 'publishProfiles', data: { folder } });
  assert.deepEqual(list.map(p => [p.name, p.file, p.user, Boolean(p.error)]),
    [['Broken', path.join(folder, 'Broken.pubxml'), false, true], ['FolderProfile', profile, false, false], ['Site', path.join(folder, 'Site.pubxml'), true, false]]);
  assert.deepEqual(list[1].properties, {
    Configuration: 'Release', Platform: 'Any CPU', PublishDir: `bin\\Release\\${framework}\\publish\\`, PublishProtocol: 'FileSystem', _TargetId: 'Folder',
    TargetFramework: framework, SelfContained: 'false'
  });
  assert.equal(list[2].properties.PublishUrl, 'site\\');
  assert.deepEqual(await invoke(solution, { action: 'publishProfiles', data: { folder: file('Lib', 'Missing') } }), []);

  const edit = properties => invoke(solution, { action: 'serviceApply', project, data: { fileProperties: [{ path: profile, properties }] } });
  // The platform of the current runtime: a RuntimeIdentifier of another architecture fails (NETSDK1032).
  const platform = process.arch === 'arm64' ? 'ARM64' : 'x64';
  const rid = `${{ win32: 'win', darwin: 'osx' }[process.platform] ?? 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
  const location = ['out', 'folder', ''].join(path.sep);
  await edit({ Configuration: 'Staging', Platform: platform, PublishDir: location, RuntimeIdentifier: rid, PublishSingleFile: 'true' });
  assert.equal(fs.readFileSync(profile, 'utf8'), vsText
    .replace('<Configuration>Release<', '<Configuration>Staging<').replace('<Platform>Any CPU<', `<Platform>${platform}<`)
    .replace(`<PublishDir>bin\\Release\\${framework}\\publish\\<`, `<PublishDir>${location}<`)
    .replace('<SelfContained>false</SelfContained>\r\n', `<SelfContained>false</SelfContained>\r\n    <RuntimeIdentifier>${rid}</RuntimeIdentifier>\r\n` +
      '    <PublishSingleFile>true</PublishSingleFile>\r\n'));
  await assert.rejects(invoke(solution, { action: 'serviceApply', project, data: { fileProperties: [{ path: project, properties: { A: '1' } }] } }),
    /The project file cannot be replaced\./);
  await assert.rejects(edit({ 'Bad Name': '1' }), /Invalid property name/);

  const publish = async data => {
    const lines = [];
    const code = await build(solution, project, 'Publish', {}, line => lines.push(line), new AbortController().signal, false, data);
    assert.equal(code, 0, lines.join('\n'));
  };
  const result = () => fs.readFileSync(file('Lib', 'result.txt'), 'utf8').trim();
  // A single framework-dependent executable for the current runtime, built in the profile's Staging configuration.
  await publish({ publishProfile: 'FolderProfile', configuration: 'Staging', platform });
  assert.equal(result(), `Staging|${platform}|${framework}`);
  const output = file('Lib', 'out', 'folder');
  assert.ok(fs.existsSync(path.join(output, process.platform === 'win32' ? 'Lib.exe' : 'Lib')), fs.readdirSync(output).join(', '));
  assert.ok(!fs.existsSync(path.join(output, 'Lib.dll')), 'the assembly is bundled in the single file');
  // Back to a portable profile: RuntimeIdentifier and PublishSingleFile removed from the file.
  await edit({ RuntimeIdentifier: null, PublishSingleFile: null });
  assert.equal(fs.readFileSync(profile, 'utf8'), vsText
    .replace('<Configuration>Release<', '<Configuration>Staging<').replace('<Platform>Any CPU<', `<Platform>${platform}<`)
    .replace(`<PublishDir>bin\\Release\\${framework}\\publish\\<`, `<PublishDir>${location}<`));

  const siteFolder = file('Lib', 'site') + path.sep;
  await publish({ publishProfile: 'Site', configuration: 'Release', platform: 'AnyCPU', publishDir: siteFolder });
  assert.equal(result(), `Release|AnyCPU|${framework}`);
  assert.ok(fs.existsSync(path.join(siteFolder, 'Lib.dll')));
  assert.ok(!fs.existsSync(file('Lib', 'bin', 'Release', framework, 'publish')));
});

// Aborting while an MSBuild target runs returns exit code 2 and the build does not go on (no result.txt).
test('Cancellation during an MSBuild target stops the build', async t => {
  const { solution, project, file, cleanup, write } = buildFixture('slnx');
  t.after(cleanup);
  write('Directory.Build.targets', `<Project>
    <Target Name="WaitForCancel" BeforeTargets="CoreCompile">
      <Message Text="WAIT_FOR_CANCEL" Importance="high" />
      <Exec Command="&quot;${process.execPath}&quot; -e &quot;setTimeout(() =&gt; {}, 10000)&quot;" />
    </Target>
  </Project>`);
  const controller = new AbortController();
  const code = await build(solution, project, 'Build', {}, line => {
    if (line.includes('WAIT_FOR_CANCEL')) controller.abort();
  }, controller.signal);
  assert.ok(controller.signal.aborted);
  assert.equal(code, 2);
  assert.ok(!fs.existsSync(file('Lib', 'result.txt')));
});

// Adding a solution configuration also adds it to <Configurations> of SDK projects; the project context row
// can be excluded from the build; configurations are renamed and removed; a new platform maps projects to
// their closest configuration.
test('Configuration Manager: add, project context, rename and remove', async t => {
  const { solution, lib, cleanup } = fixture('slnx');
  t.after(cleanup);
  await editSolution(solution, { action: 'addConfiguration', name: 'Staging', source: 'Release', flag: true });
  assert.ok((await parseSolution(solution)).buildTypes.includes('Staging'));
  assert.match(fs.readFileSync(lib, 'utf8'), /<Configurations>Debug;Release;Staging<\/Configurations>/);
  const scope = { configurationName: 'Staging', platform: 'Any CPU' };
  const row = async () => (await configurationTable(solution)).projects.find(p => p.path === lib).rows
    .find(r => r.solution.configurationName === 'Staging' && r.solution.platform === 'Any CPU');
  assert.equal((await row()).project.configurationName, 'Staging');
  assert.equal((await row()).build, true);
  await editSolution(solution, { action: 'setProjectConfiguration', project: lib, scope, flag: false });
  assert.equal((await row()).build, false);
  await editSolution(solution, { action: 'renameConfiguration', source: 'Staging', name: 'QA' });
  let info = await parseSolution(solution);
  assert.ok(info.buildTypes.includes('QA') && !info.buildTypes.includes('Staging'));
  await editSolution(solution, { action: 'removeConfiguration', name: 'QA' });
  assert.deepEqual((await parseSolution(solution)).buildTypes, ['Debug', 'Release']);
  await editSolution(solution, { action: 'addPlatform', name: 'ARM64', source: 'Any CPU' });
  info = await parseSolution(solution, { active: { configurationName: 'Debug', platform: 'ARM64' } });
  assert.ok(info.platforms.includes('ARM64'));
  assert.equal(info.projects.find(p => p.path === lib).mapping.configurationName, 'Debug');
});

// Solution folders are created, renamed and nested; solution items are added and removed (kept on disk);
// the build order follows project references and a circular build dependency is rejected; removing a folder
// removes its projects from the solution only.
test('Solution folders and items, dependencies and build order', async t => {
  const { solution, app, lib, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Guide.md', '# Guide');
  await editSolution(solution, { action: 'addFolder', name: 'Docs' });
  await editSolution(solution, { action: 'addSolutionItems', folder: '/Docs/', files: [file('Guide.md')] });
  await editSolution(solution, { action: 'renameFolder', folder: '/Docs/', name: 'Documentation' });
  await editSolution(solution, { action: 'moveFolder', folder: '/Documentation/', destination: '/Sources/' });
  const docs = (await parseSolution(solution)).folders.find(f => f.name === 'Documentation');
  assert.equal(docs.path, '/Sources/Documentation/');
  assert.deepEqual(docs.files, [file('Guide.md')]);
  await editSolution(solution, { action: 'removeSolutionItem', folder: docs.path, files: [file('Guide.md')] });
  assert.equal((await parseSolution(solution)).folders.find(f => f.name === 'Documentation')?.files.length ?? 0, 0);
  assert.ok(fs.existsSync(file('Guide.md')));
  assert.deepEqual((await buildOrder(solution)).map(p => p.path), [lib, app]);
  await assert.rejects(editSolution(solution, { action: 'setDependencies', project: lib, projects: [app] }),
    /Circular dependency: App already depends on Lib\./);
  await editSolution(solution, { action: 'removeFolder', folder: '/Sources/' });
  const info = await parseSolution(solution);
  assert.equal(info.projects.length, 0);
  assert.equal(info.folders.length, 0);
  assert.ok(fs.existsSync(app) && fs.existsSync(lib));
});

// Solution-wide operations evaluate the projects together, without the default item globs: the configurations of
// several projects come from one request (null for a project outside the solution), and a ProjectReference added to
// an import after previous evaluations read it is seen by the next build order.
test('Batched light evaluations: configuration choices and imported references', async t => {
  const { solution, app, lib, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  // Older than the 2 seconds during which a fresh file is not kept in the MSBuild XML cache.
  const props = file('Directory.Build.props');
  const past = new Date(Date.now() - 3600000);
  fs.utimesSync(props, past, past);
  const [appChoices, libChoices, outside] = await invoke(solution, { action: 'choices', projects: [app, lib, file('Other', 'Other.csproj')] });
  const labels = evaluation => evaluation.choices.map(c => `${c.configurationName}|${c.platform}`).sort();
  assert.deepEqual(labels(appChoices), ['Debug|Any CPU', 'Release|Any CPU']);
  assert.deepEqual(appChoices.targetFrameworks, ['net8.0']);
  assert.ok(appChoices.references.some(r => r.kind === 'ProjectReference' && r.path === lib));
  assert.deepEqual(labels(libChoices), ['Debug|Any CPU', 'Release|Any CPU']);
  assert.equal(outside, null);
  assert.deepEqual((await buildOrder(solution)).map(p => p.path), [lib, app]);
  write('Directory.Build.props', `<Project><PropertyGroup><ShowShared>true</ShowShared></PropertyGroup>
    <ItemGroup Condition="'$(MSBuildProjectName)' == 'Lib'"><ProjectReference Include="../App/App.csproj" /></ItemGroup></Project>`);
  await assert.rejects(buildOrder(solution), /dependency cycle/);
});

// Migrating keeps the .sln and produces an equivalent .slnx (configurations, projects, folders); a .slnf
// filter marks filtered projects; building the filter or the solution with App unloaded skips the broken App.
test('Migration from .sln to .slnx, .slnf filter and building only loaded projects', async t => {
  const { solution, app, lib, file, write, cleanup } = fixture('sln');
  t.after(cleanup);
  write('App/Broken.cs', 'class {');
  await editSolution(solution, { action: 'addConfiguration', name: 'QA', source: 'Release', flag: false });
  const migrated = await editSolution(solution, { action: 'migrate' });
  assert.equal(migrated.path, file('Demo.slnx'));
  assert.ok(fs.existsSync(solution));
  const converted = await parseSolution(migrated.path);
  assert.deepEqual([...converted.buildTypes].sort(), ['Debug', 'QA', 'Release']);
  assert.deepEqual(converted.projects.map(p => p.path).sort(), [app, lib].sort());
  assert.equal(converted.projects.find(p => p.path === app).folder, '/Sources/Applications/');
  const filter = file('Demo.slnf');
  await editSolution(migrated.path, { action: 'saveFilter', destination: filter, projects: [lib] });
  const filtered = await parseSolution(filter);
  assert.equal(filtered.projects.find(p => p.path === lib).filtered, true);
  assert.equal(filtered.projects.find(p => p.path === app).filtered, false);
  const run = async (target, settings) => {
    const lines = [];
    const code = await build(target, undefined, 'Build', settings, line => lines.push(line), new AbortController().signal);
    assert.equal(code, 0, lines.join('\n'));
  };
  await run(filter, {});
  await run(migrated.path, { unloaded: [app] });
});

// Save Solution As: a .slnx saved as a .sln in a subfolder keeps its projects, folders, configurations and solution
// items, with paths rebased on the new folder (the dotnet CLI reads it); the original is untouched, and the copy can
// neither replace the original nor use another extension.
test('Save Solution As: .slnx to .sln in another folder', async t => {
  const { solution, app, lib, file, dotnet, cleanup } = fixture('slnx');
  t.after(cleanup);
  await editSolution(solution, { action: 'addSolutionItems', folder: '/Sources/', files: [file('Directory.Build.props')] });
  const original = fs.readFileSync(solution);
  fs.mkdirSync(file('Copies'));
  const saved = await editSolution(solution, { action: 'saveAs', destination: file('Copies', 'Demo Copy.sln') });
  assert.equal(saved.path, file('Copies', 'Demo Copy.sln'));
  assert.deepEqual(fs.readFileSync(solution), original);
  const copy = await parseSolution(saved.path);
  assert.deepEqual(copy.projects.map(p => p.path).sort(), [app, lib].sort());
  assert.equal(copy.projects.find(p => p.path === app).folder, '/Sources/Applications/');
  assert.deepEqual(copy.folders.find(f => f.path === '/Sources/').files, [file('Directory.Build.props')]);
  assert.deepEqual([...copy.buildTypes].sort(), ['Debug', 'Release']);
  assert.deepEqual(dotnet('sln', saved.path, 'list').split(/\r?\n/).filter(line => /proj$/.test(line)).sort(),
    [path.join('..', 'App', 'App.csproj'), path.join('..', 'Lib', 'Lib.csproj')]);
  await assert.rejects(editSolution(solution, { action: 'saveAs', destination: solution }), /cannot replace the solution itself/);
  await assert.rejects(editSolution(solution, { action: 'saveAs', destination: file('Demo.txt') }), /\.sln or \.slnx/);
});

// File operations through the core editor: create (an existing file is rejected), empty folder, move, copy
// next to the original ("Person - Copy.cs") and into another project, item type and metadata changes without
// leftover Remove/duplicate items, global and per-configuration properties, framework references, and
// forgetting a whole folder.
test('Files: create, folder, move, copy, item type, metadata, properties and framework references', async t => {
  const { solution, app, lib, file, cleanup } = fixture('slnx');
  t.after(cleanup);
  const evaluate = (project = app) => evaluateProject(solution, project);
  const edit = change => editSolution(solution, { project: app, ...change });
  const created = file('App', 'Models', 'Person.cs');
  await edit({ action: 'createFile', file: created, value: 'class Person {}' });
  assert.equal(fs.readFileSync(created, 'utf8'), 'class Person {}');
  assert.ok((await evaluate()).files.some(f => f.logicalPath === 'Models/Person.cs'));
  await assert.rejects(edit({ action: 'createFile', file: created, value: '' }));
  await edit({ action: 'createFolder', destination: file('App', 'Empty') });
  assert.ok((await evaluate()).files.some(f => f.kind === 'Folder' && /^Empty\/?$/.test(f.logicalPath)));
  await edit({ action: 'moveFiles', files: [created], destination: file('App', 'src') });
  const moved = file('App', 'src', 'Person.cs');
  assert.ok(fs.existsSync(moved) && !fs.existsSync(created));
  assert.ok((await evaluate()).files.some(f => f.logicalPath === 'src/Person.cs'));
  await edit({ action: 'copyFiles', files: [moved], destination: file('App', 'src') });
  assert.equal(fs.readFileSync(file('App', 'src', 'Person - Copy.cs'), 'utf8'), 'class Person {}');
  await edit({ action: 'copyFiles', files: [moved], destination: file('Lib'), target: lib });
  assert.ok((await evaluate(lib)).files.some(f => f.logicalPath === 'Person.cs'));
  await edit({ action: 'setItemType', files: [moved], item: 'None' });
  assert.deepEqual((await evaluate()).files.filter(f => f.path === moved).map(f => f.kind), ['None']);
  await edit({ action: 'setMetadata', files: [moved], metadata: 'CopyToOutputDirectory', value: 'PreserveNewest' });
  assert.equal((await evaluate()).files.find(f => f.path === moved).metadata.CopyToOutputDirectory, 'PreserveNewest');
  const json = file('App', 'data.json');
  fs.writeFileSync(json, '{}');
  await edit({ action: 'setMetadata', files: [json], metadata: 'CopyToOutputDirectory', value: 'Always' });
  await edit({ action: 'setItemType', files: [json], item: 'Content' });
  assert.deepEqual((await evaluate()).files.filter(f => f.path === json).map(f => [f.kind, f.metadata.CopyToOutputDirectory]), [['Content', 'Always']]);
  await edit({ action: 'setItemType', files: [json], item: 'None' });
  assert.deepEqual((await evaluate()).files.filter(f => f.path === json).map(f => [f.kind, f.metadata.CopyToOutputDirectory]), [['None', 'Always']]);
  assert.doesNotMatch(fs.readFileSync(app, 'utf8'), /Remove="data\.json"|<Content /);
  await edit({ action: 'setProperty', property: 'Nullable', value: 'enable' });
  assert.equal((await evaluate()).properties.Nullable, 'enable');
  const release = { configurationName: 'Release', platform: 'AnyCPU' };
  await edit({ action: 'setProperty', property: 'DefineConstants', value: 'STAGING', scope: release });
  assert.match(fs.readFileSync(app, 'utf8'), /Condition="'\$\(Configuration\)\|\$\(Platform\)'=='Release\|AnyCPU'"/);
  assert.match((await evaluateProperties(solution, app, {}, ['DefineConstants'], release)).properties.DefineConstants, /STAGING/);
  assert.doesNotMatch((await evaluateProperties(solution, app, {}, ['DefineConstants'])).properties.DefineConstants ?? '', /STAGING/);
  await edit({ action: 'addFrameworkReference', name: 'Microsoft.AspNetCore.App' });
  const framework = r => r.kind === 'FrameworkReference' && r.name === 'Microsoft.AspNetCore.App' && !r.implicit;
  assert.ok((await evaluate()).references.some(framework));
  await edit({ action: 'removeReference', kind: 'FrameworkReference', name: 'Microsoft.AspNetCore.App' });
  assert.ok(!(await evaluate()).references.some(framework));
  await edit({ action: 'forgetFiles', files: [file('App', 'src')] });
  assert.doesNotMatch(fs.readFileSync(app, 'utf8'), /Person\.cs/);
});

// A generated console .vcxproj: filters, a per-configuration ClCompile property, a file excluded from the
// Debug build (so its syntax error does not break the build), then the local debugger settings
// (arguments, working directory, environment) used by Ctrl+F5 and by the cppvsdbg configuration.
test('Visual C++: project generation, filters, per-configuration properties and exclusion', { skip: process.platform !== 'win32' }, async t => {
  const { solution, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Demo.slnx', '<Solution><Configurations><Platform Name="x64" /></Configurations></Solution>');
  const project = file('Native', 'Native.vcxproj');
  assert.equal((await createCppProject(solution, project, 'console', ['x64'])).path, project);
  await editSolution(solution, { action: 'addProjects', files: [project] });
  const edit = change => editSolution(solution, { project, ...change });
  let evaluation = await evaluateProject(solution, project);
  assert.ok(evaluation.files.some(f => f.logicalPath === 'Source Files/main.cpp'));
  await edit({ action: 'createFilter', name: 'Kernel', folder: 'Source Files' });
  await edit({ action: 'setFilter', files: [file('Native', 'main.cpp')], folder: 'Source Files/Kernel' });
  evaluation = await evaluateProject(solution, project);
  assert.ok(evaluation.files.some(f => f.logicalPath === 'Source Files/Kernel/main.cpp'));
  const debug = { configurationName: 'Debug', platform: 'x64' };
  await edit({ action: 'setProperty', kind: 'ClCompile', property: 'LanguageStandard', value: 'stdcpp17', scope: debug });
  const scoped = await evaluateProperties(solution, project, {}, ['IncludePath'], debug);
  assert.equal(scoped.definitions.ClCompile.LanguageStandard, 'stdcpp17');
  assert.ok(scoped.properties.IncludePath);
  const release = await evaluateProperties(solution, project, {}, [], { configurationName: 'Release', platform: 'x64' });
  assert.notEqual(release.definitions.ClCompile.LanguageStandard, 'stdcpp17');
  // C/C++ > Advanced settings read by the IntelliSense provider (Compile As, forced includes), on Release only.
  const releaseScope = { configurationName: 'Release', platform: 'x64' };
  await edit({ action: 'setProperty', kind: 'ClCompile', property: 'CompileAs', value: 'CompileAsCpp', scope: releaseScope });
  await edit({ action: 'setProperty', kind: 'ClCompile', property: 'ForcedIncludeFiles', value: 'forced.h', scope: releaseScope });
  const advanced = (await evaluateProperties(solution, project, {}, [], releaseScope)).definitions.ClCompile;
  assert.equal(advanced.CompileAs, 'CompileAsCpp');
  assert.equal(advanced.ForcedIncludeFiles, 'forced.h');
  const broken = file('Native', 'extra.cpp');
  await edit({ action: 'createFile', file: broken, value: 'int broken(', folder: 'Source Files' });
  await edit({ action: 'excludeFromConfiguration', files: [broken], scope: debug, flag: true });
  assert.equal((await evaluateProject(solution, project)).files.find(f => f.path === broken).metadata.ExcludedFromBuild, 'true');
  const lines = [];
  const code = await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal);
  assert.equal(code, 0, lines.join('\n'));
  assert.ok(fs.existsSync(evaluation.targetPath));

  // Local Windows debugger settings drive Ctrl+F5 and the cppvsdbg configuration.
  write('Native/main.cpp', `#define _CRT_SECURE_NO_WARNINGS
#include <cstdio>
#include <cstdlib>
#include <direct.h>
int main(int argc, char** argv)
{
    for (int i = 1; i < argc; i++) std::printf("%s|", argv[i]);
    const char* value = std::getenv("MS_VALUE");
    char directory[1024];
    std::printf("\\n%s\\n%s\\n", value ? value : "", _getcwd(directory, sizeof directory));
}
`);
  await edit({ action: 'setProperty', property: 'LocalDebuggerCommandArguments', value: 'alpha "beta gamma"', scope: debug });
  await edit({ action: 'setProperty', property: 'LocalDebuggerWorkingDirectory', value: '$(ProjectDir)..', scope: debug });
  await edit({ action: 'setProperty', property: 'LocalDebuggerEnvironment', value: 'MS_VALUE=native', scope: debug });
  assert.equal(await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal), 0, lines.join('\n'));
  const { launchPlan, debugConfiguration } = require('../out/core/Launch');
  const plan = launchPlan(project, await evaluateProject(solution, project));
  assert.equal(plan.command.toLowerCase(), evaluation.targetPath.toLowerCase());
  assert.deepEqual(plan.args, ['alpha', 'beta gamma']);
  const output = require('node:child_process').spawnSync(plan.command, plan.args, { cwd: plan.cwd, env: { ...process.env, ...plan.env }, encoding: 'utf8' });
  assert.equal(output.status, 0, output.stderr);
  assert.deepEqual(output.stdout.trim().split(/\r?\n/), ['alpha|beta gamma|', 'native', path.dirname(path.dirname(project))]);
  const debugging = debugConfiguration(project, await evaluateProject(solution, project), undefined, 'win32');
  assert.equal(debugging.type, 'cppvsdbg');
  assert.deepEqual(debugging.environment, [{ name: 'MS_VALUE', value: 'native' }]);
});

// The Windows Desktop Application and DLL templates build as generated: the resource script (menu, accelerators, About
// box, string table, icons) is compiled into the program, and the DLL creates its precompiled header and exports its
// function (import library, undecorated name). A project named like a file of its template is refused.
test('Visual C++ templates: Windows Desktop Application and DLL build as generated', { skip: process.platform !== 'win32' }, async t => {
  const { solution, file, write, cleanup } = fixture('slnx');
  t.after(cleanup);
  write('Demo.slnx', '<Solution><Configurations><Platform Name="x64" /></Configurations></Solution>');
  const desktop = file('Desktop', 'Desktop.vcxproj');
  const engine = file('Engine', 'Engine.vcxproj');
  await createCppProject(solution, desktop, 'windows', ['x64']);
  await createCppProject(solution, engine, 'dll', ['x64']);
  await assert.rejects(createCppProject(solution, file('Pch', 'pch.vcxproj'), 'dll', ['x64']), /"pch" is the name of a file of this template/);
  assert.ok(!fs.existsSync(file('Pch')));
  await editSolution(solution, { action: 'addProjects', files: [desktop, engine] });
  const items = async project => (await evaluateProject(solution, project)).files.filter(f => f.kind !== 'Folder').map(f => f.logicalPath).sort();
  assert.deepEqual(await items(desktop), ['Header Files/Desktop.h', 'Header Files/Resource.h', 'Header Files/framework.h', 'Header Files/targetver.h',
    'Resource Files/Desktop.ico', 'Resource Files/Desktop.rc', 'Resource Files/small.ico', 'Source Files/Desktop.cpp']);
  assert.deepEqual(await items(engine), ['Header Files/Engine.h', 'Header Files/framework.h', 'Header Files/pch.h',
    'Source Files/Engine.cpp', 'Source Files/dllmain.cpp', 'Source Files/pch.cpp']);
  const script = fs.readFileSync(file('Desktop', 'Desktop.rc'));
  assert.deepEqual([...script.subarray(0, 2)], [0xFF, 0xFE], 'the resource script is UTF-16 like Visual Studio writes it');
  assert.match(script.toString('utf16le'), /IDD_ABOUTBOX DIALOGEX[\s\S]*IDC_DESKTOP ACCELERATORS|IDC_DESKTOP ACCELERATORS[\s\S]*IDD_ABOUTBOX DIALOGEX/);
  const lines = [];
  const code = await build(solution, undefined, 'Build', { active: { configurationName: 'Debug', platform: 'x64' } },
    line => lines.push(line), new AbortController().signal);
  assert.equal(code, 0, lines.join('\n'));
  const program = fs.readFileSync(file('x64', 'Debug', 'Desktop.exe'));
  for (const text of ['E&xit', '&About ...', 'Desktop, Version 1.0'])
    assert.ok(program.includes(Buffer.from(text, 'utf16le')), `${text} is not a resource of the program`);
  assert.ok(fs.existsSync(file('Engine', 'x64', 'Debug', 'Engine.pch')), 'precompiled header not created');
  assert.ok(fs.existsSync(file('x64', 'Debug', 'Engine.lib')), 'no import library: nothing exported');
  assert.ok(fs.readFileSync(file('x64', 'Debug', 'Engine.dll')).includes(Buffer.from('\0Engine_Add\0')), 'Engine_Add not exported by name');
});

// launchSettings.json with comments and trailing commas: only "Project" profiles are supported; arguments,
// MSBuild properties and %ENV% variables are expanded for Ctrl+F5 and the coreclr configuration;
// RunWorkingDirectory is the default working directory.
test('.NET launch: launchSettings profile, arguments, environment variables and working directory', async t => {
  const { solution, project, root, framework, write, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  write('Lib/Class1.cs', `System.Console.WriteLine(string.Join("|", args));
System.Console.WriteLine(System.Environment.GetEnvironmentVariable("MS_VALUE"));
System.Console.WriteLine(System.IO.Directory.GetCurrentDirectory());`);
  write('Lib/Properties/launchSettings.json', `{
  // Comment accepted by Visual Studio
  "profiles": {
    "Lib": {
      "commandName": "Project",
      "commandLineArgs": "one \\"two three\\" $(Configuration)",
      "workingDirectory": "$(ProjectDir)..",
      "environmentVariables": { "MS_VALUE": "%COMPUTERNAME%-$(TargetFramework)" },
    },
    "IIS Express": { "commandName": "IISExpress" }
  }
}`);
  const { readProfiles, supportedProfile, launchPlan, debugConfiguration } = require('../out/core/Launch');
  const profiles = readProfiles(project);
  assert.deepEqual(profiles.map(p => p.name), ['Lib', 'IIS Express']);
  assert.deepEqual(profiles.filter(supportedProfile).map(p => p.name), ['Lib']);
  const lines = [];
  assert.equal(await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal), 0, lines.join('\n'));
  const evaluation = await evaluateProject(solution, project);
  const plan = launchPlan(project, evaluation, profiles[0]);
  assert.deepEqual(plan.extra, ['one', 'two three', 'Debug']);
  const output = require('node:child_process').spawnSync(plan.command, plan.args, { cwd: plan.cwd, env: { ...process.env, ...plan.env }, encoding: 'utf8' });
  assert.equal(output.status, 0, output.stderr);
  assert.deepEqual(output.stdout.trim().split(/\r?\n/), ['one|two three|Debug', `${process.env.COMPUTERNAME ?? '%COMPUTERNAME%'}-${framework}`, root],
    'like Windows, an undefined %VARIABLE% stays as written');
  const debugging = debugConfiguration(project, evaluation, profiles[0]);
  assert.equal(debugging.type, 'coreclr');
  assert.equal(debugging.program, evaluation.targetPath);
  assert.deepEqual(debugging.args, ['one', 'two three', 'Debug']);
  assert.equal(debugging.cwd, root);

  write('Lib/Lib.csproj', fs.readFileSync(project, 'utf8').replace('<OutputType>', '<RunWorkingDirectory>$(MSBuildProjectDirectory)\\bin</RunWorkingDirectory><OutputType>'));
  assert.equal(launchPlan(project, await evaluateProject(solution, project)).cwd, path.join(path.dirname(project), 'bin'));
});

// Hot Reload (src/core/HotReload.ts) with the dotnet watch of the installed SDK: a saved change is applied to the running
// app without restarting it (same process), a change that does not compile is reported with its location, its fix is
// applied, and stop() ends dotnet watch and the app.
test('Hot Reload: change applied, compilation error reported and fixed, session stopped', async t => {
  const { WatchSession } = require('../out/core/HotReload');
  const { parseBuildLine } = require('../out/core/BuildOutput');
  const { project, file, write, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  const pidFile = file('pid.txt');
  const program = value => `System.IO.File.WriteAllText(@"${pidFile}", System.Environment.ProcessId.ToString());
while (true) { System.Console.WriteLine(Probe.Value()); System.Threading.Thread.Sleep(200); }
static class Probe { public static string Value() => ${value}; }
`;
  write('Lib/Class1.cs', program('"value 0"'));
  const lines = [];
  const states = [];
  const problems = [];
  let exit;
  const session = new WatchSession({ project, configuration: 'Debug' }, {
    onLine: (line, message) => {
      lines.push(line);
      if (message?.diagnostic) problems.push(parseBuildLine(message.text, project));
    },
    onState: state => states.push(state),
    onExit: code => { exit = code; }
  });
  session.start();
  t.after(() => session.stop());
  const until = async (check, timeout) => {
    for (const started = Date.now(); Date.now() - started < timeout; await new Promise(resolve => setTimeout(resolve, 100))) if (check()) return true;
    return !!check();
  };
  const output = () => lines.join('\n');
  assert.ok(await until(() => session.state === 'running' && lines.includes('value 0'), 300000), `the app did not start:\n${output()}`);
  const pid = fs.readFileSync(pidFile, 'utf8');

  // dotnet watch ignores the changes saved while it reads the code of the app it started: the change is saved again
  // with a new value until it is applied.
  let applied = false;
  for (let attempt = 1; attempt <= 5 && !applied; attempt++) {
    states.length = 0;
    write('Lib/Class1.cs', program(`"value ${attempt}"`));
    applied = await until(() => lines.includes(`value ${attempt}`), 20000);
  }
  assert.ok(applied, `no change was applied:\n${output()}`);
  assert.ok(states.includes('applied') && !states.includes('restarting'), states.join(', '));
  assert.equal(fs.readFileSync(pidFile, 'utf8'), pid, 'the app restarted');

  write('Lib/Class1.cs', program('"value broken" +'));
  assert.ok(await until(() => session.state === 'errors' && problems.length > 0, 60000), `no compilation error:\n${output()}`);
  const problem = problems.find(p => p.severity === 'error');
  assert.deepEqual([problem.file, problem.line, problem.code], [file('Lib', 'Class1.cs'), 2, 'CS1525']);

  write('Lib/Class1.cs', program('"value fixed"'));
  assert.ok(await until(() => lines.includes('value fixed'), 60000), `the fix was not applied:\n${output()}`);
  assert.equal(fs.readFileSync(pidFile, 'utf8'), pid, 'the app restarted');

  session.stop();
  assert.ok(await until(() => exit !== undefined, 30000), 'dotnet watch did not stop');
  assert.equal(exit, null);
  const alive = () => {
    try {
      process.kill(Number(pid), 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.ok(await until(() => !alive(), 15000), 'the app is still running');
});

// The Microsoft Scripting Runtime type library is read from the registry, added once (a duplicate is
// rejected) with embedded interop types, built (or, when only dotnet build is available, the MSB4803 failure
// is replaced by an explicit MS0001 diagnostic) and removed.
test('COM references: registered libraries, add, build and remove', { skip: process.platform !== 'win32' }, async t => {
  const { comLibraries } = require('../out/core/SolutionParser');
  const { parseBuildLine } = require('../out/core/BuildOutput');
  const { solution, project, framework, write, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  const libraries = await comLibraries(solution);
  const scripting = libraries.find(l => l.guid.toLowerCase() === '{420b2830-e718-11cf-893d-00a0c9054228}');
  assert.ok(scripting, 'Microsoft Scripting Runtime not found in the registry');
  assert.deepEqual([scripting.version, scripting.lcid], ['1.0', '0']);
  write('Lib/Lib.csproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${framework}-windows</TargetFramework>
    <NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`);
  write('Lib/Class1.cs', 'public class Script { public object Create() => new Scripting.Dictionary(); }');
  const reference = { action: 'addComReference', project, name: 'Scripting', value: scripting.guid, metadata: scripting.version, kind: scripting.lcid };
  await editSolution(solution, reference);
  await assert.rejects(editSolution(solution, reference), /This reference already exists\./);
  const evaluation = await evaluateProject(solution, project);
  assert.deepEqual(evaluation.references.filter(r => r.kind === 'COMReference').map(r => [r.name, r.exists, r.implicit]), [['Scripting', true, false]]);
  assert.match(fs.readFileSync(project, 'utf8'), /<Guid>\{420b2830-e718-11cf-893d-00a0c9054228\}<\/Guid>[\s\S]*<EmbedInteropTypes>True<\/EmbedInteropTypes>/);

  // Like Visual Studio, COM references are built by Visual Studio MSBuild; otherwise the failure is explained up front.
  const lines = [];
  const code = await build(solution, project, 'Build', {}, line => lines.push(line), new AbortController().signal);
  const explained = lines.map(line => parseBuildLine(line, project)).find(m => m?.code === 'MS0001');
  if (code === 0) assert.ok(fs.existsSync(evaluation.targetPath));
  else {
    assert.ok(explained, lines.join('\n'));
    assert.match(explained.message, /COM references \(Lib\.csproj\)(: dotnet build does not support ResolveComReference \(MSB4803\)| are built with Visual Studio MSBuild: )/);
    assert.equal(explained.file.toLowerCase(), project.toLowerCase());
    assert.ok(!lines.some(line => /MSB4803/.test(line) && !/MS0001/.test(line)), 'raw MSB4803 instead of the explicit message');
  }
  await editSolution(solution, { action: 'removeReference', project, kind: 'COMReference', name: 'Scripting' });
  assert.doesNotMatch(fs.readFileSync(project, 'utf8'), /COMReference/);
});

// A solution mixing a C++ static library (default toolset, then v145) with an SDK project is built by a Visual
// Studio MSBuild that can load the .NET SDK and provides the toolset; otherwise the reason is explained up front.
test('Mixed C++/.NET solution: Visual Studio MSBuild compatible with the SDK and the platform toolset', { skip: process.platform !== 'win32' }, async t => {
  const { parseBuildLine } = require('../out/core/BuildOutput');
  for (const toolset of [undefined, 'v145']) {
    const { solution, file, cleanup } = buildFixture('slnx');
    t.after(cleanup);
    const native = file('Native', 'Native.vcxproj');
    const created = await createCppProject(solution, native, 'static', ['x64'], toolset);
    await editSolution(solution, { action: 'addProjects', files: [native] });
    const lines = [];
    const code = await build(solution, undefined, 'Build', { active: { configurationName: 'Debug', platform: 'x64' } },
      line => lines.push(line), new AbortController().signal);
    const explained = lines.map(line => parseBuildLine(line, solution)).find(m => m?.code === 'MS0001');
    if (code === 0) {
      assert.ok(fs.existsSync(file('x64', 'Debug', 'Native.lib')), lines.join('\n'));
      assert.ok(lines.some(line => /Lib -> .*Lib\.dll/.test(line)), lines.join('\n'));
    } else {
      assert.ok(explained, `${created.toolset}: ${lines.join('\n')}`);
      assert.match(explained.message,
        /alongside \.NET SDK projects: (Visual Studio MSBuild \S+ cannot load \.NET SDK|no Visual Studio instance provides the C\+\+ platform toolsets)/);
    }
  }
});

// The Showcase sample (samples/Showcase, New Sample Solution) read like Visual Studio: nested solution folders and solution
// items, a solution build dependency, configuration mappings (C++ projects in x64, Wpf not built in Release|x64), the .slnf
// filter, conditional items following the selected framework of a multi-targeted project, a link, an excluded folder, a
// dependent file, a shared project, the F# compile order, FSharp.Core versioned centrally by an SDK property, C++ filters,
// the property sheet and an item excluded from Release. The cross-platform projects build, run and pass their tests
// everywhere; on Windows the whole solution builds with Visual Studio MSBuild in Debug and Release.
test('Showcase sample: Visual Studio structure, evaluation and builds', async t => {
  const { execFileSync } = require('node:child_process');
  const { parseBuildLine } = require('../out/core/BuildOutput');
  const { createSample, sdkFramework } = require('../out/core/Samples');
  const root = temporaryFolder('ms-sample-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const framework = sdkFramework(execFileSync('dotnet', ['--version'], { cwd: root, encoding: 'utf8' }));
  const sln = createSample(path.join(__dirname, '..', 'samples', 'Showcase'), root, { framework, windows: true });
  const slnf = sln.replace(/\.sln$/, '.slnf');
  const file = (...parts) => path.join(root, ...parts);

  const info = await parseSolution(sln);
  const folder = name => info.folders.find(f => f.name === name);
  assert.equal(folder('Desktop').parent, folder('src').path);
  assert.deepEqual(folder('native').files, [file('native', 'Native.props')]);
  assert.deepEqual([...folder('Solution Items').files].sort(), [file('.editorconfig'), file('Directory.Build.props'), file('Directory.Packages.props')]);
  assert.equal(info.projects.length, 11);
  const core = file('src', 'Core', 'Core.csproj');
  const wpf = file('src', 'Desktop', 'Wpf', 'Wpf.csproj');
  const engine = file('native', 'Engine', 'Engine.vcxproj');
  assert.equal(info.projects.find(p => p.path === wpf).folder, folder('Desktop').path);
  assert.deepEqual(info.projects.find(p => p.path === file('src', 'Web', 'Web.csproj')).dependencies, [core]);
  assert.deepEqual([...info.buildTypes].sort(), ['Debug', 'Release']);
  const table = await configurationTable(sln);
  const row = (project, configurationName, platform) => table.projects.find(p => p.path === project).rows
    .find(r => r.solution.configurationName === configurationName && r.solution.platform === platform);
  assert.equal(row(wpf, 'Debug', 'x64').build, true);
  assert.equal(row(wpf, 'Release', 'x64').build, false);
  assert.deepEqual(row(engine, 'Release', 'Any CPU').project, { configurationName: 'Release', platform: 'x64' });
  const filtered = await parseSolution(slnf);
  assert.deepEqual(filtered.projects.filter(p => p.filtered).map(p => path.basename(p.path)).sort(),
    ['App.csproj', 'Common.shproj', 'Core.FSharp.fsproj', 'Core.Tests.csproj', 'Core.VisualBasic.vbproj', 'Core.csproj', 'Web.csproj']);

  const items = evaluation => evaluation.files.filter(f => f.kind !== 'Folder');
  const compiled = evaluation => items(evaluation).filter(f => f.kind === 'Compile').map(f => f.logicalPath).sort();
  const legacy = await evaluateProject(sln, core);
  assert.deepEqual(legacy.targetFrameworks, ['netstandard2.0', framework]);
  assert.deepEqual(compiled(legacy), ['Calculator.cs', 'Données/Modèle.cs', 'Legacy/IsExternalInit.cs', 'Legacy/Ranges.cs',
    'Properties/AssemblyVersion.cs', 'Strings.Designer.cs']);
  const modern = await evaluateProject(sln, core, { frameworks: { [core]: framework } });
  assert.deepEqual(compiled(modern), ['Calculator.cs', 'Données/Modèle.cs', 'Modern/Ranges.cs', 'Properties/AssemblyVersion.cs', 'Strings.Designer.cs']);
  const linked = items(legacy).find(f => f.logicalPath === 'Properties/AssemblyVersion.cs');
  assert.equal(linked.path, file('src', 'Shared', 'AssemblyVersion.cs'));
  assert.equal(linked.link, true);
  assert.equal(items(legacy).find(f => f.logicalPath === 'Generated/Ignored.cs').kind, 'None');
  assert.equal(items(legacy).find(f => f.logicalPath === 'Strings.Designer.cs').metadata.DependentUpon, 'Strings.resx');
  const app = await evaluateProject(sln, file('src', 'App', 'App.csproj'));
  assert.ok(app.references.some(r => r.kind === 'SharedProject' && r.path === file('src', 'Common', 'Common.projitems')));
  assert.ok(!app.files.some(f => f.path === file('src', 'Common', 'Guard.cs')), 'shared items belong to the shared project node');
  const common = await evaluateProject(sln, file('src', 'Common', 'Common.shproj'));
  assert.deepEqual(items(common).map(f => f.path), [file('src', 'Common', 'Guard.cs')]);
  const fsharp = await evaluateProject(sln, file('src', 'Core.FSharp', 'Core.FSharp.fsproj'));
  assert.deepEqual(items(fsharp).filter(f => f.kind === 'Compile').map(f => f.logicalPath), ['Types.fs', 'Statistics.fs']);
  assert.match(fsharp.references.find(r => r.kind === 'PackageReference' && r.name === 'FSharp.Core')?.version ?? '', /^\d+\.\d+\.\d+/);
  if (process.platform === 'win32') {
    const debug = await evaluateProject(sln, engine, { active: { configurationName: 'Debug', platform: 'x64' } });
    assert.deepEqual(debug.choices.map(c => `${c.configurationName}|${c.platform}`),
      ['Debug|Win32', 'Release|Win32', 'Debug|x64', 'Release|x64', 'Debug|ARM64', 'Release|ARM64']);
    assert.deepEqual(items(debug).map(f => f.logicalPath).sort(), ['Header Files/Public/engine.h', 'Source Files/SIMD/vector_math.cpp',
      'Source Files/SIMD/vector_math.h', 'Source Files/engine.cpp', 'Source Files/experimental.cpp']);
    assert.equal(debug.definitions.ClCompile.WarningLevel, 'Level4');
    assert.equal(debug.definitions.ClCompile.LanguageStandard, 'stdcpp20');
    assert.match(debug.definitions.ClCompile.PreprocessorDefinitions, /SHOWCASE_VERSION=3/);
    const release = await evaluateProject(sln, engine, { active: { configurationName: 'Release', platform: 'x64' } });
    const experimental = evaluation => items(evaluation).find(f => f.logicalPath === 'Source Files/experimental.cpp').metadata.ExcludedFromBuild;
    assert.equal(experimental(release), 'true');
    assert.notEqual(experimental(debug), 'true');
    const sheets = await invoke(sln, { action: 'cppPropertySheets', project: engine });
    assert.ok(sheets.configurations.every(c => c.sheets.some(s => s.path === file('native', 'Native.props') && s.exists)));
  }

  const runBuild = async (solution, settings) => {
    const lines = [];
    const code = await build(solution, undefined, 'Build', settings, line => lines.push(line), new AbortController().signal);
    return { code, lines };
  };
  const cross = await runBuild(slnf, {});
  assert.equal(cross.code, 0, cross.lines.join('\n'));
  const env = { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en', VSLANG: '1033' };
  const appFolder = file('src', 'App', 'bin', 'Debug', framework);
  let output;
  try {
    output = execFileSync('dotnet', [path.join(appFolder, 'App.dll'), 'World'], { encoding: 'utf8', env });
  } catch (error) {
    throw new Error(`${error.message}\nApp output folder: ${fs.readdirSync(appFolder).join(', ')}\nBuild output:\n${cross.lines.join('\n')}`, { cause: error });
  }
  for (const line of ['Hello, World!', 'Add: 5', 'Clamp: 10', 'Grade: A', 'Median: 2', 'Area: 6', 'Record: Seven = 7, equal: True', 'Settings: copied'])
    assert.ok(output.includes(line), `${line}\n${output}`);
  const tests = execFileSync('dotnet', ['test', file('tests', 'Core.Tests', 'Core.Tests.csproj'), '--no-build'], { encoding: 'utf8', env });
  assert.match(tests, /Passed:\s+7\b/, tests);
  if (process.platform !== 'win32') return;
  for (const [configurationName, experimental] of [['Debug', 'yes'], ['Release', 'no']]) {
    const { code, lines } = await runBuild(sln, { active: { configurationName, platform: 'x64' } });
    if (code !== 0) {
      // No Visual Studio MSBuild able to load this .NET SDK with the C++ tools: the build explains why up front.
      const explained = lines.map(line => parseBuildLine(line, sln)).find(m => m?.code === 'MS0001');
      assert.ok(explained, lines.join('\n'));
      t.diagnostic(explained.message);
      return;
    }
    const launcher = execFileSync(file('x64', configurationName, 'Launcher.exe'), { encoding: 'utf8' });
    assert.match(launcher, new RegExp(`^Showcase Engine 3\\r?\\ndot = 84\\r?\\nexperimental = ${experimental}\\r?\\n$`));
    assert.ok(fs.existsSync(file('src', 'Desktop', 'WinForms', 'bin', configurationName, `${framework}-windows`, 'WinForms.dll')));
    assert.equal(fs.existsSync(file('src', 'Desktop', 'Wpf', 'bin', configurationName)), configurationName === 'Debug', 'Wpf is built in Debug|x64 only');
  }
});

// Run Code Cleanup: dotnet format applies the .editorconfig to the C# files of the solution or of one project, keeping
// their BOM and line endings (CRLF, and LF, whatever the line ending of the system); a cancelled cleanup does not run.
test('Code Cleanup: dotnet format of a solution and a project with the .editorconfig preferences', async t => {
  const { codeCleanup } = require('../out/core/CodeStyle');
  const { solution, project, file, write, cleanup } = buildFixture('sln');
  t.after(cleanup);
  write('.editorconfig', 'root = true\r\n\r\n[*.cs]\r\nindent_style = space\r\nindent_size = 2\r\n');
  const messy = '\uFEFFnamespace Lib{\r\npublic class Messy{\r\n        public int  Add(int a,int b){return a+b;}\r\n}\r\n}\r\n';
  const clean = '\uFEFFnamespace Lib\r\n{\r\n  public class Messy\r\n  {\r\n    public int Add(int a, int b) { return a + b; }\r\n  }\r\n}\r\n';
  for (const target of [solution, project]) {
    write('Lib/Messy.cs', messy);
    const lines = [];
    assert.equal(await codeCleanup(target, line => lines.push(line)), 0, lines.join('\n'));
    assert.equal(fs.readFileSync(file('Lib', 'Messy.cs'), 'utf8'), clean, `${path.basename(target)}\n${lines.join('\n')}`);
  }
  write('Lib/Messy.cs', messy.replace(/\r\n/g, '\n'));
  assert.equal(await codeCleanup(project, () => {}), 0);
  assert.equal(fs.readFileSync(file('Lib', 'Messy.cs'), 'utf8'), clean.replace(/\r\n/g, '\n'));
  write('Lib/Messy.cs', messy);
  const controller = new AbortController();
  controller.abort();
  assert.equal(await codeCleanup(solution, () => {}, controller.signal), -1);
  assert.equal(fs.readFileSync(file('Lib', 'Messy.cs'), 'utf8'), messy);
});

// NuGet settings against NuGet itself: the configuration chain and effective sources computed by NuGetConfig.ts match
// `dotnet nuget list source`, credentials written from a temporary copy keep the file valid, and the disabled source
// and Package Source Mapping written by the edits are honored by restore (local feeds only, no network).
test('NuGet settings: effective sources match NuGet, Package Source Mapping is honored by restore', async t => {
  const n = require('../out/core/NuGetConfig');
  const { check, run } = require('../out/core/Cli');
  const { nupkg } = require('./fixture');
  const root = temporaryFolder('ms-nugetsettings-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const feed = path.join(root, 'feed');
  const empty = path.join(root, 'empty');
  const app = path.join(root, 'src', 'App');
  for (const folder of [feed, empty, app]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(feed, 'contoso.base.1.0.0.nupkg'), nupkg({ id: 'Contoso.Base', version: '1.0.0', files: { 'lib/netstandard2.0/Contoso.Base.dll': 'base' } }));
  const major = (await check('dotnet', ['--version'], root)).trim().split('.')[0];
  fs.writeFileSync(path.join(app, 'App.csproj'), `<Project Sdk="Microsoft.NET.Sdk">\r\n  <PropertyGroup><TargetFramework>net${major}.0</TargetFramework></PropertyGroup>\r\n` +
    '  <ItemGroup><PackageReference Include="Contoso.Base" Version="1.0.0" /></ItemGroup>\r\n</Project>\r\n');
  // Only the local feeds; "Off" points to a missing folder, so restore fails unless it is really disabled.
  const config = path.join(root, 'nuget.config');
  let text = n.setClear(n.newConfig(), 'packageSources', true);
  for (const [name, value] of [['Local Feed', feed], ['Empty', empty], ['Off', path.join(root, 'off')]]) text = n.addSource(text, { name, value });
  fs.writeFileSync(config, n.setSourceDisabled(text, 'Off', true));

  const files = await n.configFiles(app);
  assert.equal(files[0].path, config);
  assert.equal(files[0].level, 'folder');
  assert.ok(files.every(f => f.level !== 'machine' || f.readOnly));
  const effective = () => n.effectiveSources(files.map(f => ({ ...f, content: n.readConfig(fs.readFileSync(f.path, 'utf8')) }))).sources;
  const listed = async () => (await check('dotnet', ['nuget', 'list', 'source', '--format', 'short'], app)).split(/\r?\n/)
    .map(line => /^\s*([A-Z]+)\s+(.+?)\s*$/.exec(line)).filter(Boolean).map(m => [m[1].includes('E'), m[2]]);
  assert.deepEqual(effective().map(s => [s.enabled, s.value]), await listed());
  assert.deepEqual(effective().map(s => s.name), ['Local Feed', 'Empty', 'Off']);

  // Credentials as NuGet writes them (encrypted for the user on Windows), inserted without rewriting the file.
  const entries = await n.credentialEntries('Empty', empty, 'tester', 'p@ss word', process.platform !== 'win32');
  assert.deepEqual(entries.map(e => e.key), ['Username', process.platform === 'win32' ? 'Password' : 'ClearTextPassword']);
  assert.ok(process.platform !== 'win32' ? entries[1].value === 'p@ss word' : entries[1].value.length > 40 && !entries[1].value.includes('p@ss'));
  const before = fs.readFileSync(config, 'utf8');
  fs.writeFileSync(config, n.setCredentials(before, 'Empty', entries));
  assert.ok(fs.readFileSync(config, 'utf8').startsWith(before.slice(0, before.indexOf('</packageSources>'))));
  assert.equal(effective().find(s => s.name === 'Empty').credentials, true);
  assert.deepEqual(effective().map(s => [s.enabled, s.value]), await listed());

  // Package Source Mapping: Contoso.* from the local feed restores; mapped to the empty feed only, it is not found.
  const restore = () => run('dotnet', ['restore', path.join(app, 'App.csproj'), '--packages', path.join(root, 'packages'), '--force'], app, 300000);
  fs.writeFileSync(config, n.setPatternSources(n.setPatternSources(fs.readFileSync(config, 'utf8'), 'Contoso.*', ['Local Feed']), '*', ['Empty']));
  let result = await restore();
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.ok(fs.existsSync(path.join(root, 'packages', 'contoso.base', '1.0.0')));
  fs.rmSync(path.join(root, 'packages'), { recursive: true, force: true });
  fs.writeFileSync(config, n.setPatternSources(fs.readFileSync(config, 'utf8'), 'Contoso.*', ['Empty']));
  result = await restore();
  assert.notEqual(result.code, 0);
  // NU1101: not found in Empty; NuGet's message lists "Local Feed" among the sources left out by the mapping.
  assert.match(result.stdout + result.stderr, /NU1101.*Local Feed/);
});
// Pure helper modules (no core process): command-line splitting, the dotnet new template table and namespaces,
// file nesting rules, launch plans and debug configurations, build output parsing and vcpkg manifests.
test('Utility modules: arguments, templates, nesting, launch, diagnostics and vcpkg', () => {
  const { splitArguments } = require('../out/core/Cli');
  assert.deepEqual(splitArguments('a "b c" d\\"e "f\\\\" g'), ['a', 'b c', 'd"e', 'f\\', 'g']);

  const { parseTemplateTable, namespaceFor } = require('../out/core/Templates');
  const row = (...cells) => cells.map((c, i) => i < 3 ? c.padEnd([20, 10, 10][i] + 2) : c).join('');
  const table = [row('Template Name', 'Short Name', 'Language', 'Tags'), row('-'.repeat(20), '-'.repeat(10), '-'.repeat(10), '-'.repeat(14)),
    row('Console App', 'console', '[C#],F#,VB', 'Common/Console')].join('\n');
  assert.deepEqual(parseTemplateTable(table), [{ name: 'Console App', shortName: 'console', languages: ['C#', 'F#', 'VB'], defaultLanguage: 'C#', tags: 'Common/Console' }]);
  const root = path.resolve('/src/App');
  assert.equal(namespaceFor('My.App', root, path.join(root, 'Models', '2D')), 'My.App.Models._2D');

  const { nest } = require('../out/core/Nesting');
  const names = ['Form1.cs', 'Form1.Designer.cs', 'Form1.resx', 'appsettings.json', 'appsettings.Development.json', 'site.css', 'site.min.css', 'Page.xaml', 'Page.xaml.cs', 'Gen.cs'];
  const parents = nest(names, n => n, n => n === 'Gen.cs' ? 'Form1.resx' : undefined);
  assert.equal(parents.get('Form1.Designer.cs'), 'Form1.cs');
  assert.equal(parents.get('appsettings.Development.json'), 'appsettings.json');
  assert.equal(parents.get('site.min.css'), 'site.css');
  assert.equal(parents.get('Page.xaml.cs'), 'Page.xaml');
  assert.equal(parents.get('Gen.cs'), 'Form1.resx');
  assert.equal(parents.get('Form1.cs'), undefined);

  const { launchPlan, debugConfiguration } = require('../out/core/Launch');
  const project = path.join(root, 'App.csproj');
  const target = path.join(root, 'bin', 'App.dll');
  const evaluation = { language: 'cs', targetPath: target, properties: {} };
  const profile = { name: 'Web', commandName: 'Project', commandLineArgs: '--port 5 "a b"', environmentVariables: { MODE: '$(ProjectDir)x' },
    applicationUrl: 'http://localhost:5000;https://localhost:5001', launchBrowser: true, launchUrl: 'swagger' };
  const plan = launchPlan(project, evaluation, profile);
  assert.equal(plan.command, 'dotnet');
  assert.deepEqual(plan.args, [target, '--port', '5', 'a b']);
  assert.equal(plan.env.MODE, root + path.sep + 'x');
  assert.equal(plan.env.ASPNETCORE_URLS, 'http://localhost:5000;https://localhost:5001');
  assert.equal(plan.url, 'http://localhost:5000/swagger');
  const managed = debugConfiguration(project, evaluation, profile, 'win32');
  assert.equal(managed.type, 'coreclr');
  assert.equal(managed.program, target);
  assert.deepEqual(managed.args, ['--port', '5', 'a b']);
  const native = debugConfiguration(path.join(root, 'N.vcxproj'), { language: 'cpp', targetPath: path.join(root, 'N.exe'),
    properties: { LocalDebuggerCommandArguments: '-v "x y"', LocalDebuggerWorkingDirectory: 'data' } }, undefined, 'win32');
  assert.equal(native.type, 'cppvsdbg');
  assert.deepEqual(native.args, ['-v', 'x y']);
  assert.equal(native.cwd, path.join(root, 'data'));

  const { parseBuildLine } = require('../out/core/BuildOutput');
  const owner = path.join(root, 'App.csproj');
  assert.deepEqual(parseBuildLine(`  Program.cs(12,5): error CS1002: ; expected [${owner}]`, path.join(root, 'Demo.slnx')),
    { file: path.join(root, 'Program.cs'), line: 11, column: 4, severity: 'error', code: 'CS1002', message: '; expected' });
  // Deliberately French: MSBuild and the compilers print localized output on a French system.
  assert.equal(parseBuildLine('C:\\x\\a.cpp(3): avertissement C4100: paramètre inutilisé', owner).severity, 'warning');
  assert.equal(parseBuildLine('Génération réussie.', owner), undefined);

  const { addPort, removePort, readManifest, compareVersions } = require('../out/core/Packages');
  const directory = temporaryFolder('ms-vcpkg-');
  try {
    const manifest = path.join(directory, 'vcpkg.json');
    addPort(manifest, 'fmt', 'My Project');
    addPort(manifest, 'boost-asio[ssl]', 'My Project');
    assert.deepEqual(readManifest(manifest), { name: 'my-project', 'version-string': '0.1.0', dependencies: ['fmt', { name: 'boost-asio', features: ['ssl'] }] });
    assert.throws(() => addPort(manifest, 'fmt', 'x'), /^Error: Port fmt is already in the manifest\.$/);
    assert.throws(() => addPort(manifest, 'Bad Name', 'x'), /^Error: Invalid vcpkg port name: Bad Name$/);
    removePort(manifest, 'fmt');
    assert.deepEqual(readManifest(manifest).dependencies, [{ name: 'boost-asio', features: ['ssl'] }]);
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
  assert.deepEqual(['1.10.0', '1.2.0', '1.2.0-beta', '2.0.0'].sort(compareVersions), ['1.2.0-beta', '1.2.0', '1.10.0', '2.0.0']);
});
// Endpoints Explorer: minimal APIs (MapGroup prefixes through locals, fluent calls and extension methods, constants,
// interpolations, MapMethods) and attribute routed controllers ([controller], [action], [area] tokens, ActionName, Async
// suffix, absolute routes, inherited routes; [NonController], [NonAction] and conventional actions are not listed).
test('Endpoints: minimal APIs and attribute routed controllers', async t => {
  const { solution, file, cleanup } = fixture('slnx');
  t.after(cleanup);
  const write = (name, lines) => {
    const target = file('Web', name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, lines.join('\r\n'));
    return target;
  };
  const program = write('Program.cs', [
    'var builder = WebApplication.CreateBuilder(args);',
    'var app = builder.Build();',
    'const string Prefix = "/api";',
    'var todos = app.MapGroup(Prefix + "/todos");',
    'todos.MapGet("/", () => "all");',
    'todos.MapGet("/{id:int}", GetTodo);',
    'todos.MapPost("", (Todo todo) => todo).WithName("Create");',
    'app.MapGroup("/admin").MapDelete($"/cache", () => "cleared");',
    'app.MapMethods("/ping", new[] { "HEAD", "OPTIONS" }, () => "pong");',
    'app.MapGroup("/v1").MapUsers();',
    'app.Run();',
    'static string GetTodo(int id) => id.ToString();',
    'record Todo(int Id);']);
  const users = write('UserEndpoints.cs', [
    'static class UserEndpoints',
    '{',
    '    public static RouteGroupBuilder MapUsers(this IEndpointRouteBuilder routes)',
    '    {',
    '        var users = routes.MapGroup("/users");',
    '        users.MapPut("/{id}", (int id) => id);',
    '        return users;',
    '    }',
    '}']);
  const controllers = write('Controllers/Controllers.cs', [
    'using Microsoft.AspNetCore.Mvc;',
    '[ApiController]',
    '[Route("api/[controller]")]',
    'public class OrdersController : ControllerBase',
    '{',
    '    [HttpGet]',
    '    public string[] List() => [];',
    '    [HttpGet("{id:int}")]',
    '    public Task<string> GetAsync(int id) => Task.FromResult("");',
    '    [HttpPost, ActionName("Submit")]',
    '    [Route("[action]")]',
    '    public void Create() { }',
    '    [HttpDelete("/orders/{id}")]',
    '    public void Remove(int id) { }',
    '    public void Helper() { }',
    '    [NonAction]',
    '    [HttpGet("hidden")]',
    '    public void Hidden() { }',
    '}',
    '[NonController]',
    'public class LegacyController : ControllerBase',
    '{',
    '    [HttpGet("legacy")]',
    '    public void Get() { }',
    '}',
    '[Route("[area]/[controller]")]',
    '[Area("Shop")]',
    'public abstract class ShopControllerBase : ControllerBase { }',
    'public class CartController : ShopControllerBase',
    '{',
    '    [Route("items")]',
    '    public void Items() { }',
    '}']);

  const endpoints = await invoke(solution, { action: 'endpoints', data: { files: [program, users, controllers, file('Web', 'Missing.cs')] } });
  const name = { [program]: 'Program.cs', [users]: 'UserEndpoints.cs', [controllers]: 'Controllers.cs' };
  assert.deepEqual(endpoints.map(e => `${e.method} ${e.route} ${name[e.file]}:${e.line} ${e.kind} ${e.handler}`).sort(), [
    'ANY /Shop/Cart/items Controllers.cs:31 controller CartController.Items',
    'DELETE /admin/cache Program.cs:7 minimal ',
    'DELETE /orders/{id} Controllers.cs:13 controller OrdersController.Remove',
    'GET /api/Orders Controllers.cs:6 controller OrdersController.List',
    'GET /api/Orders/{id:int} Controllers.cs:8 controller OrdersController.GetAsync',
    'GET /api/todos Program.cs:4 minimal ',
    'GET /api/todos/{id:int} Program.cs:5 minimal GetTodo',
    'HEAD /ping Program.cs:8 minimal ',
    'OPTIONS /ping Program.cs:8 minimal ',
    'POST /api/Orders/Submit Controllers.cs:11 controller OrdersController.Create',
    'POST /api/todos Program.cs:6 minimal ',
    'PUT /v1/users/{id} UserEndpoints.cs:5 minimal '
  ]);
  assert.deepEqual(await invoke(solution, { action: 'endpoints', data: { files: [] } }), []);
});

// .NET Aspire Orchestrator Support with the app host and service defaults of the solution (no templates): a project
// cannot reference service defaults of a higher framework (nothing is changed); an app host of Aspire 9 to 13
// (Projects.<name> classes) references the project, a current one (Aspire.Hosting.Dotnet) only registers its path.
test('.NET Aspire orchestration: existing app host and service defaults', async t => {
  const aspire = require('../out/core/Aspire');
  const { createSolution } = require('../out/core/SolutionParser');
  const root = temporaryFolder('ms-aspire-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const write = (relative, lines) => {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, lines.join('\r\n'));
    return target;
  };
  const hostPackages = ['    <PackageReference Include="Aspire.Hosting.AppHost" Version="13.0.0" />'];
  const appHostLines = packages => ['<Project Sdk="Microsoft.NET.Sdk">', '  <PropertyGroup>', '    <OutputType>Exe</OutputType>',
    '    <TargetFramework>net10.0</TargetFramework>', '  </PropertyGroup>', '  <ItemGroup>', ...packages, '  </ItemGroup>', '</Project>', ''];
  const appHost = write('Shop.AppHost/Shop.AppHost.csproj', appHostLines(hostPackages));
  const hostCode = write('Shop.AppHost/AppHost.cs', ['var builder = DistributedApplication.CreateBuilder(args);', '', 'builder.Build().Run();', '']);
  const defaults = write('Shop.ServiceDefaults/Shop.ServiceDefaults.csproj', ['<Project Sdk="Microsoft.NET.Sdk">', '  <PropertyGroup>',
    '    <TargetFramework>net10.0</TargetFramework>', '    <IsAspireSharedProject>true</IsAspireSharedProject>', '  </PropertyGroup>', '</Project>', '']);
  const web = (name, framework) => [
    write(`${name}/${name}.csproj`, ['<Project Sdk="Microsoft.NET.Sdk.Web">', '  <PropertyGroup>', `    <TargetFramework>${framework}</TargetFramework>`, '  </PropertyGroup>', '</Project>', '']),
    write(`${name}/Program.cs`, ['var builder = WebApplication.CreateBuilder(args);', 'var app = builder.Build();', 'app.Run();', ''])];
  const [old, oldProgram] = web('Shop.Old', 'net8.0');
  const [api, apiProgram] = web('Shop.Api', 'net10.0');
  const [next, nextProgram] = web('Shop.Next', 'net11.0');
  const solution = path.join(root, 'Shop.slnx');
  await createSolution(solution);
  await editSolution(solution, { action: 'addProjects', files: [appHost, defaults, old, api, next] });
  const options = (program, framework) => ({ sources: [program], framework, install: async () => assert.fail('the templates were offered') });
  const read = file => fs.readFileSync(file, 'utf8');

  const files = [solution, appHost, hostCode, defaults, old, oldProgram];
  const before = files.map(read);
  await assert.rejects(aspire.addOrchestration(solution, old, options(oldProgram, 'net8.0')),
    /^Error: Shop\.ServiceDefaults\.csproj targets net10\.0, which Shop\.Old \(net8\.0\) cannot reference\.$/);
  assert.deepEqual(files.map(read), before);

  const result = await aspire.addOrchestration(solution, api, options(apiProgram, 'net10.0'));
  assert.deepEqual([result.appHost, result.serviceDefaults, result.created, result.edited, result.startup], [appHost, defaults, [], [hostCode, apiProgram], apiProgram]);
  assert.match(read(appHost), /<ProjectReference Include="[^"]*Shop\.Api\.csproj" \/>/);
  assert.match(read(api), /<ProjectReference Include="[^"]*Shop\.ServiceDefaults\.csproj" \/>/);
  assert.match(read(hostCode), /^builder\.AddProject<Projects\.Shop_Api>\("shop-api"\);\r$/m);
  assert.match(read(apiProgram), /builder\.AddServiceDefaults\(\);[\s\S]*app\.MapDefaultEndpoints\(\);/);
  assert.deepEqual((await aspire.addOrchestration(solution, api, options(apiProgram, 'net10.0'))).edited, []);

  fs.writeFileSync(appHost, appHostLines([...hostPackages, '    <PackageReference Include="Aspire.Hosting.Dotnet" Version="17.0.2" />']).join('\r\n'));
  const current = await aspire.addOrchestration(solution, next, options(nextProgram, 'net11.0'));
  assert.deepEqual(current.edited, [hostCode, nextProgram]);
  assert.doesNotMatch(read(appHost), /ProjectReference/);
  assert.match(read(hostCode), /^builder\.AddDotnetProject\("shop-next", "\.\.\/Shop\.Next\/Shop\.Next\.csproj"\);\r$/m);
  assert.match(read(next), /<ProjectReference Include="[^"]*Shop\.ServiceDefaults\.csproj" \/>/);
  assert.match(read(defaults), /<TargetFramework>net10\.0<\/TargetFramework>/);
});

// Large solutions: MSBuild evaluations are kept on disk (MS_CACHE) and reused by the next helper while the files and folders
// they depend on are unchanged: a file added to a project folder, a Directory.Build.props changed or created in a parent
// folder, and Reload Solution (forgetEvaluations) evaluate again only the projects concerned. Results changed less than
// two seconds before an evaluation are not kept.
test('Evaluation cache: 200 projects reused by the next helper, invalidated by their files and folders', async t => {
  const { setEvaluationCache, forgetEvaluations } = require('../out/core/SolutionParser');
  const root = temporaryFolder('ms-cache-');
  const cache = temporaryFolder('ms-cache-store-');
  t.after(() => {
    setEvaluationCache(undefined);
    shutdown();
    for (const folder of [root, cache]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  });
  const file = (...parts) => path.join(root, ...parts);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  // Everything an hour old, like files that were not just written.
  const age = (folder = root) => {
    const past = new Date(Date.now() - 3600000);
    for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true }))
      fs.utimesSync(path.join(entry.parentPath, entry.name), past, past);
    fs.utimesSync(folder, past, past);
  };
  const names = Array.from({ length: 200 }, (_, i) => `${i < 100 ? 'A' : 'B'}/P${String(i + 1).padStart(3, '0')}`);
  write('Directory.Build.props', '<Project><PropertyGroup><Company>Contoso</Company></PropertyGroup></Project>');
  for (const name of names) {
    write(`${name}/${path.basename(name)}.csproj`, '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
    write(`${name}/Class1.cs`, 'class Class1 {}');
  }
  const solution = file('Large.slnx');
  write('Large.slnx', `<Solution>\n${names.map(n => `  <Project Path="${n}/${path.basename(n)}.csproj" />`).join('\n')}\n</Solution>\n`);
  const projects = names.map(n => file(n, `${path.basename(n)}.csproj`));
  age();
  setEvaluationCache(cache);
  shutdown();
  const evaluateAll = async () => {
    const started = Date.now();
    const results = await Promise.all(projects.map(project => evaluateProject(solution, project)));
    return { results, time: Date.now() - started };
  };
  const first = await evaluateAll();
  assert.ok(first.results.every(e => !e.cached));
  shutdown();
  const second = await evaluateAll();
  t.diagnostic(`200 projects: ${first.time} ms evaluated, ${second.time} ms from the cache of a new helper`);
  assert.ok(second.results.every(e => e.cached), 'every evaluation comes from the cache');
  assert.deepEqual(second.results.map(e => ({ ...e, cached: false })), first.results);
  assert.ok(second.time < first.time / 2, `${second.time} ms from the cache, ${first.time} ms evaluated`);
  const p7 = projects[6], p8 = projects[7], p150 = projects[149];
  const sources = evaluation => evaluation.files.filter(f => f.kind === 'Compile').map(f => path.basename(f.path)).sort();

  // A file added to a project folder: that project only; just written, the new result is not kept.
  write('A/P007/Extra.cs', 'class Extra {}');
  let p7Evaluation = await evaluateProject(solution, p7);
  assert.deepEqual([p7Evaluation.cached, sources(p7Evaluation)], [false, ['Class1.cs', 'Extra.cs']]);
  assert.equal((await evaluateProject(solution, p8)).cached, true);
  assert.equal((await evaluateProject(solution, p7)).cached, false);
  age(file('A', 'P007'));
  assert.equal((await evaluateProject(solution, p7)).cached, false);
  p7Evaluation = await evaluateProject(solution, p7);
  assert.deepEqual([p7Evaluation.cached, sources(p7Evaluation)], [true, ['Class1.cs', 'Extra.cs']]);

  // Directory.Build.props created in the parent folder of the B projects: only those see it.
  write('B/Directory.Build.props', `<Project><Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />
    <PropertyGroup><Product>Group B</Product></PropertyGroup></Project>`);
  const b = await evaluateProject(solution, p150);
  assert.deepEqual([b.cached, b.properties.Product, b.properties.Company], [false, 'Group B', 'Contoso']);
  assert.equal((await evaluateProject(solution, p8)).cached, true);

  // The root Directory.Build.props changed: every project.
  write('Directory.Build.props', '<Project><PropertyGroup><Company>Fabrikam</Company></PropertyGroup></Project>');
  for (const project of [p8, p150]) {
    const evaluation = await evaluateProject(solution, project);
    assert.deepEqual([evaluation.cached, evaluation.properties.Company], [false, 'Fabrikam']);
  }

  // Reload Solution: evaluated again even though nothing changed.
  age();
  await evaluateProject(solution, p150);
  assert.equal((await evaluateProject(solution, p150)).cached, true);
  assert.ok((await forgetEvaluations(solution, [p150])).count >= 1);
  assert.equal((await evaluateProject(solution, p150)).cached, false);
  assert.equal((await evaluateProject(solution, p150)).cached, true);
});

// Fast up-to-date check: after a build, nothing needs MSBuild; a changed source builds its project and the projects that
// reference it; copied files, a missing output, an input changed during the last build, a failed build and
// DisableFastUpToDateCheck are detected; Build Project Only checks the project alone.
test('Fast up-to-date check: outputs, inputs, copied files, references and the last build', async t => {
  const { upToDateCheck } = require('../out/core/SolutionParser');
  const root = temporaryFolder('ms-uptodate-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }));
  const file = (...parts) => path.join(root, ...parts);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  const framework = `net${require('node:child_process').execFileSync('dotnet', ['--version'], { encoding: 'utf8' }).split('.')[0]}.0`;
  const project = (name, body = '') => write(`${name}/${name}.csproj`, `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>${framework}</TargetFramework><NuGetAudit>false</NuGetAudit></PropertyGroup>
  ${body}
</Project>`);
  project('Core');
  write('Core/Class1.cs', 'namespace Core; public class Class1 { public static string Text => "core"; }');
  project('Lib', '<ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup>');
  write('Lib/Class1.cs', 'namespace Lib; public class Class1 { public static string Text => Core.Class1.Text; }');
  // A Reference with CopyToOutputDirectory, like MSTest.TestFramework's: MSBuild ignores it (a missing file here).
  const appBody = `<PropertyGroup><OutputType>Exe</OutputType></PropertyGroup>
  <ItemGroup><ProjectReference Include="../Lib/Lib.csproj" /><None Update="data.json" CopyToOutputDirectory="PreserveNewest" /></ItemGroup>
  <ItemGroup><Reference Include="Probe.Extensions" HintPath="lib/Probe.Extensions.dll" CopyToOutputDirectory="PreserveNewest" /></ItemGroup>`;
  project('App', appBody);
  write('App/Program.cs', 'System.Console.WriteLine(Lib.Class1.Text);');
  write('App/data.json', '{}');
  const solution = file('Demo.slnx');
  write('Demo.slnx', '<Solution>\n  <Project Path="App/App.csproj" />\n  <Project Path="Lib/Lib.csproj" />\n  <Project Path="Core/Core.csproj" />\n</Solution>\n');
  const [app, lib, core] = ['App', 'Lib', 'Core'].map(name => file(name, `${name}.csproj`));
  const settings = {};
  const check = (data = {}, project, projectOnly) => upToDateCheck(solution, project, settings, data, projectOnly);
  const states = result => Object.fromEntries(result.projects.map(p => [p.name, p.status]));
  const reason = (result, name) => result.projects.find(p => p.name === name).reason;
  const run = async (selection) => {
    const lines = [];
    const code = await build(solution, undefined, 'Build', settings, line => lines.push(line), new AbortController().signal, false,
      selection ? { projects: selection } : undefined);
    assert.equal(code, 0, lines.join('\n'));
  };
  // A file changed after the last build.
  const touch = name => {
    const now = new Date();
    fs.utimesSync(file(name), now, now);
  };

  let result = await check();
  assert.deepEqual(states(result), { App: 'outOfDate', Lib: 'outOfDate', Core: 'outOfDate' });
  assert.match(reason(result, 'Core'), /^The output .*Core\.dll does not exist\.$/);
  await run();
  result = await check();
  assert.deepEqual([states(result), result.build], [{ App: 'upToDate', Lib: 'upToDate', Core: 'upToDate' }, []]);

  touch('Core/Class1.cs');
  result = await check();
  assert.deepEqual(states(result), { App: 'dependency', Lib: 'dependency', Core: 'outOfDate' });
  assert.match(reason(result, 'Core'), /Class1\.cs is newer than the output .*Core\.dll\.$/);
  assert.equal(reason(result, 'Lib'), 'Core is not up to date.');
  assert.deepEqual([...result.build].sort(), [app, core, lib]);
  // Only the projects of the build that are not up to date are given to MSBuild.
  await run(result.build);
  result = await check();
  assert.deepEqual([states(result), result.build], [{ App: 'upToDate', Lib: 'upToDate', Core: 'upToDate' }, []]);

  touch('App/data.json');
  result = await check();
  assert.deepEqual(states(result), { App: 'outOfDate', Lib: 'upToDate', Core: 'upToDate' });
  assert.match(reason(result, 'App'), /data\.json is newer than the output|data\.json differs from its copy/);
  await run([app]);
  assert.deepEqual((await check()).build, []);

  // Build Project Only: the project alone.
  result = await check({}, app, true);
  assert.deepEqual(result.projects.map(p => p.name), ['App']);

  // An input changed after the start of the last build (the output is newer): not up to date.
  const output = file('App', 'bin', 'Debug', framework, 'App.dll');
  const source = file('App', 'Program.cs');
  const during = new Date(fs.statSync(output).mtimeMs - 1);
  fs.utimesSync(source, during, during);
  assert.deepEqual((await check()).build, []);
  result = await check({ builtSince: { [app]: during.getTime() - 1000 } });
  assert.match(reason(result, 'App'), /Program\.cs was modified after the last build started\.$/);
  // Restore writes project.assets.json during the build, before compiling: it does not make the project out of date.
  const before = new Date(during.getTime() - 60000);
  fs.utimesSync(source, before, before);
  fs.utimesSync(file('App', 'obj', 'project.assets.json'), during, during);
  assert.deepEqual((await check({ builtSince: { [app]: during.getTime() - 1000 } })).build, []);

  // The last build failed; DisableFastUpToDateCheck; a missing output.
  result = await check({ failed: [lib] });
  assert.deepEqual(states(result), { App: 'dependency', Lib: 'outOfDate', Core: 'upToDate' });
  assert.equal(reason(result, 'Lib'), 'The last build of this project failed.');
  const libText = fs.readFileSync(lib, 'utf8');
  fs.writeFileSync(lib, libText.replace('<NuGetAudit>', '<DisableFastUpToDateCheck>true</DisableFastUpToDateCheck><NuGetAudit>'));
  result = await check();
  assert.deepEqual(states(result), { App: 'dependency', Lib: 'notChecked', Core: 'upToDate' });
  fs.writeFileSync(lib, libText);
  fs.rmSync(output);
  result = await check();
  assert.match(reason(result, 'App'), /^The output .*App\.dll does not exist\.$/);
});

// Class View and Object Browser (View > Class View, View > Object Browser): the namespaces, types and members of C# and
// Visual Basic projects (declarations, documentation comments, base and derived types, locations), then the assemblies
// they reference, browsed and searched by name with the documentation of the reference pack.
test('Class View and Object Browser: project symbols, referenced assemblies and search', async t => {
  const { solution, lib, write, file, cleanup } = fixture('slnx');
  t.after(cleanup);
  const shapes = [
    'namespace Lib.Shapes',
    '{',
    '    /// <summary>A shape with an <see cref="Area"/>.</summary>',
    '    public interface IShape',
    '    {',
    '        /// <summary>Surface of the shape.</summary>',
    '        /// <returns>The area in square units.</returns>',
    '        double Area();',
    '    }',
    '    public abstract class Shape : IShape',
    '    {',
    '        protected Shape() { }',
    '        public abstract double Area();',
    '        public string Name { get; protected set; } = "";',
    '        public const int Sides = 0;',
    '        public event System.EventHandler? Changed;',
    '        public class Nested { }',
    '    }',
    '    public sealed class Circle(double radius) : Shape',
    '    {',
    '        public override double Area() => System.Math.PI * radius * radius;',
    '        public static Circle operator +(Circle a, Circle b) => new(a.Radius + b.Radius);',
    '        public double Radius => radius;',
    '    }',
    '    public record Point(int X, int Y);',
    '    public enum Color { Red, Green = 5 }',
    '    internal struct Size { public int Width; }',
    '    public delegate void Handler(int value);',
    '}',
    'class Global : System.IEquatable<string> { public bool Equals(string? other) => false; }'];
  write('Lib/Shapes.cs', shapes.join('\r\n'));
  const classView = (project, refresh = false) => invoke(solution, { action: 'classView', project, data: { refresh } });
  const view = await classView(lib, true);
  assert.equal(view.language, 'cs');
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.namespaces.map(n => n.name), ['', 'Lib', 'Lib.Shapes']);
  assert.equal(view.namespaces[0].types[0].signature, 'internal class Global : IEquatable<string>');
  const types = view.namespaces[2].types;
  const type = name => types.find(entry => entry.name === name);
  assert.deepEqual(types.map(entry => `${entry.name} ${entry.kind} ${entry.access}`), ['Circle class public', 'Color enum public',
    'Handler delegate public', 'IShape interface public', 'Point record public', 'Shape class public', 'Shape.Nested class public',
    'Size struct internal']);
  assert.deepEqual(types.map(entry => entry.signature), ['public sealed class Circle : Shape', 'public enum Color',
    'public delegate void Handler(int value)', 'public interface IShape', 'public record Point : IEquatable<Point>',
    'public abstract class Shape : IShape', 'public class Nested', 'internal struct Size']);
  assert.deepEqual(type('Circle').baseTypes.map(link => [link.name, link.assembly, link.id]), [['Lib.Shapes.Shape', 'source', 'T:Lib.Shapes.Shape']]);
  assert.deepEqual(type('IShape').derived.map(link => link.name), ['Lib.Shapes.Shape']);
  assert.deepEqual(type('Shape').derived.map(link => link.name), ['Lib.Shapes.Circle']);
  assert.deepEqual([path.basename(type('Circle').location.file), type('Circle').location.line], ['Shapes.cs', 18]);
  assert.equal(type('IShape').summary, 'A shape with an Area.');
  assert.deepEqual(type('Shape').members.map(m => `${m.name} ${m.kind} ${m.access} ${m.type}`), ['Shape() constructor protected null',
    'Area() method public double', 'Name property public string', 'Sides constant public int', 'Changed event public EventHandler']);
  assert.equal(type('Shape').members[2].signature, 'public string Name { get; protected set; }');
  assert.deepEqual(type('Circle').members.map(m => m.name), ['Circle(double)', 'Area()', 'operator +(Circle, Circle)', 'Radius']);
  assert.deepEqual(type('Color').members.map(m => m.signature), ['Green = 5', 'Red = 0']);
  const area = type('IShape').members[0];
  assert.deepEqual([area.id, area.summary, area.returns, area.location.line], ['M:Lib.Shapes.IShape.Area', 'Surface of the shape.',
    'The area in square units.', 7]);

  // Edited and added source files are read again (no design-time refresh needed).
  write('Lib/Shapes.cs', shapes.join('\r\n').replace('public double Radius => radius;', 'public double Radius => radius;\r\n        public double Diameter => 2 * radius;'));
  assert.ok((await classView(lib)).namespaces[2].types.find(entry => entry.name === 'Circle').members.some(m => m.name === 'Diameter'));
  write('Lib/Square.cs', 'namespace Lib.Shapes { public class Square : Shape { public override double Area() => 1; } }');
  assert.deepEqual((await classView(lib)).namespaces[2].types.find(entry => entry.name === 'Shape').derived.map(link => link.name),
    ['Lib.Shapes.Circle', 'Lib.Shapes.Square']);

  // Visual Basic: root namespace, modules, MustInherit and NotInheritable classes, documentation comments.
  const framework = fs.readFileSync(lib, 'utf8').match(/<TargetFramework>([^<]+)</)[1];
  const vb = file('Vb', 'Vb.vbproj');
  write('Vb/Vb.vbproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${framework}</TargetFramework></PropertyGroup></Project>`);
  write('Vb/Greetings.vb', [
    'Namespace Greetings',
    "    ''' <summary>Says hello.</summary>",
    '    Public Module Greeter',
    "        ''' <summary>Greets <paramref name=\"name\"/>.</summary>",
    "        ''' <returns>The greeting.</returns>",
    '        Public Function Hello(name As String) As String',
    '            Return "Hello " & name',
    '        End Function',
    '    End Module',
    '    Public MustInherit Class Animal',
    '        Implements System.IComparable',
    '        Public MustOverride ReadOnly Property Sound As String',
    '        Public Function CompareTo(obj As Object) As Integer Implements System.IComparable.CompareTo',
    '            Return 0',
    '        End Function',
    '    End Class',
    '    Public NotInheritable Class Dog',
    '        Inherits Animal',
    '        Public Overrides ReadOnly Property Sound As String',
    '            Get',
    '                Return "Woof"',
    '            End Get',
    '        End Property',
    '    End Class',
    '    Public Delegate Sub Barked(times As Integer)',
    'End Namespace'].join('\r\n'));
  await editSolution(solution, { action: 'addProject', project: vb });
  const vbView = await classView(vb, true);
  assert.equal(vbView.language, 'vb');
  assert.deepEqual(vbView.namespaces.map(n => n.name), ['Vb.Greetings']);
  assert.deepEqual(vbView.namespaces[0].types.map(entry => `${entry.kind}: ${entry.signature}`), [
    'class: Public MustInherit Class Animal Implements IComparable', 'delegate: Public Delegate Sub Barked(times As Integer)',
    'class: Public NotInheritable Class Dog Inherits Animal', 'module: Public Module Greeter']);
  const greeter = vbView.namespaces[0].types[3];
  assert.deepEqual([greeter.summary, greeter.members[0].name, greeter.members[0].summary, greeter.members[0].returns],
    ['Says hello.', 'Hello(String)', 'Greets name.', 'The greeting.']);
  assert.deepEqual(vbView.namespaces[0].types[0].derived.map(link => link.name), ['Vb.Greetings.Dog']);

  // Object Browser: the project's assembly, then the referenced assemblies by name.
  const browse = data => invoke(solution, { action: 'objectBrowser', project: lib, data });
  const { assemblies, errors } = await browse({ mode: 'assemblies' });
  assert.deepEqual(errors, []);
  assert.deepEqual(assemblies[0], { id: 'source', name: 'Lib', version: null, path: lib, source: true });
  const runtime = assemblies.find(entry => entry.name === 'System.Runtime');
  assert.equal(runtime.id, runtime.path);
  assert.match(runtime.path, /Microsoft\.NETCore\.App\.Ref/i);
  const names = assemblies.slice(1).map(entry => entry.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
  const system = (await browse({ mode: 'types', assembly: runtime.id })).namespaces.find(n => n.name === 'System');
  const string = system.types.find(entry => entry.name === 'String');
  assert.equal(string.members, null);
  assert.match(string.signature, /^public sealed class String : IEnumerable<char>, .*IEquatable<string>/);
  assert.match(string.summary, /text as a sequence of UTF-16 code units/);
  assert.equal(system.types.find(entry => entry.name === 'Math').signature, 'public static class Math');
  assert.ok(!system.types.some(entry => entry.access === 'internal' || entry.access === 'private'));
  const members = (await browse({ mode: 'members', assembly: runtime.id, type: 'T:System.String' })).members;
  const empty = members.find(m => m.id === 'M:System.String.IsNullOrEmpty(System.String)');
  assert.deepEqual([empty.name, empty.kind, empty.static, empty.type], ['IsNullOrEmpty(string)', 'method', true, 'bool']);
  assert.match(empty.summary, /null or an empty string/);
  assert.match(empty.returns, /otherwise, false/);
  assert.ok(members.every(m => m.access === 'public' || m.access === 'protected' || m.access === 'protectedInternal'));
  await assert.rejects(browse({ mode: 'members', assembly: runtime.id, type: 'T:System.Missing' }), /System\.Missing/);

  // Search: exact names first, then names starting with the text, in every assembly.
  const builder = await browse({ mode: 'search', text: 'stringbuilder' });
  assert.deepEqual(builder.hits.slice(0, 2).map(hit => `${hit.kind} ${hit.container}.${hit.name} ${hit.assemblyName}`),
    ['type System.Text.StringBuilder System.Runtime', 'type System.Text.StringBuilderRuneEnumerator System.Runtime']);
  assert.equal(builder.hits[0].type, 'T:System.Text.StringBuilder');
  const areas = await browse({ mode: 'search', text: 'Area' });
  assert.deepEqual(areas.hits.slice(0, 4).map(hit => `${hit.container}.${hit.name} ${hit.assembly}`), ['Lib.Shapes.Circle.Area() source',
    'Lib.Shapes.IShape.Area() source', 'Lib.Shapes.Shape.Area() source', 'Lib.Shapes.Square.Area() source']);
  assert.equal(areas.hits[0].member, 'M:Lib.Shapes.Circle.Area');
  assert.deepEqual(await browse({ mode: 'search', text: ' ' }), { hits: [], more: false });
});
