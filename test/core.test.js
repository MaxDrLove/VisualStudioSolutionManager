const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fixture, buildFixture } = require('./fixture');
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
    const char* value = std::getenv("DRLOVE_VALUE");
    char directory[1024];
    std::printf("\\n%s\\n%s\\n", value ? value : "", _getcwd(directory, sizeof directory));
}
`);
  await edit({ action: 'setProperty', property: 'LocalDebuggerCommandArguments', value: 'alpha "beta gamma"', scope: debug });
  await edit({ action: 'setProperty', property: 'LocalDebuggerWorkingDirectory', value: '$(ProjectDir)..', scope: debug });
  await edit({ action: 'setProperty', property: 'LocalDebuggerEnvironment', value: 'DRLOVE_VALUE=native', scope: debug });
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
  assert.deepEqual(debugging.environment, [{ name: 'DRLOVE_VALUE', value: 'native' }]);
});

// launchSettings.json with comments and trailing commas: only "Project" profiles are supported; arguments,
// MSBuild properties and %ENV% variables are expanded for Ctrl+F5 and the coreclr configuration;
// RunWorkingDirectory is the default working directory.
test('.NET launch: launchSettings profile, arguments, environment variables and working directory', async t => {
  const { solution, project, root, framework, write, cleanup } = buildFixture('slnx');
  t.after(cleanup);
  write('Lib/Class1.cs', `System.Console.WriteLine(string.Join("|", args));
System.Console.WriteLine(System.Environment.GetEnvironmentVariable("DRLOVE_VALUE"));
System.Console.WriteLine(System.IO.Directory.GetCurrentDirectory());`);
  write('Lib/Properties/launchSettings.json', `{
  // Comment accepted by Visual Studio
  "profiles": {
    "Lib": {
      "commandName": "Project",
      "commandLineArgs": "one \\"two three\\" $(Configuration)",
      "workingDirectory": "$(ProjectDir)..",
      "environmentVariables": { "DRLOVE_VALUE": "%COMPUTERNAME%-$(TargetFramework)" },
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

// The Microsoft Scripting Runtime type library is read from the registry, added once (a duplicate is
// rejected) with embedded interop types, built (or, when only dotnet build is available, the MSB4803 failure
// is replaced by an explicit DRLOVE1 diagnostic) and removed.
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
  const explained = lines.map(line => parseBuildLine(line, project)).find(m => m?.code === 'DRLOVE1');
  if (code === 0) assert.ok(fs.existsSync(evaluation.targetPath));
  else {
    assert.ok(explained, lines.join('\n'));
    assert.match(explained.message, /COM references \(Lib\.csproj\)(: dotnet build does not support ResolveComReference \(MSB4803\)| are built with Visual Studio MSBuild: )/);
    assert.equal(explained.file.toLowerCase(), project.toLowerCase());
    assert.ok(!lines.some(line => /MSB4803/.test(line) && !/DRLOVE1/.test(line)), 'raw MSB4803 instead of the explicit message');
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
    const explained = lines.map(line => parseBuildLine(line, solution)).find(m => m?.code === 'DRLOVE1');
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
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-vcpkg-'));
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