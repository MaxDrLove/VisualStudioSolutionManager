// Build Events window. Lib (.NET SDK-style): pre-build and post-build commands are written as Visual Studio does
// (PreBuild/PostBuild targets with Exec) with RunPostBuildEvent, the Macros panel shows evaluated values, a real
// "dotnet build" runs both events, and clearing them restores the project byte for byte. A minimal C++ project (skipped
// when C++ projects cannot be evaluated here) gets PreBuildEvent Command/Message metadata for one configuration.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { applyEdit } = require('../../out/ui');

const vcxproj = `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemGroup Label="ProjectConfigurations">
    <ProjectConfiguration Include="Debug|x64">
      <Configuration>Debug</Configuration>
      <Platform>x64</Platform>
    </ProjectConfiguration>
    <ProjectConfiguration Include="Release|x64">
      <Configuration>Release</Configuration>
      <Platform>x64</Platform>
    </ProjectConfiguration>
  </ItemGroup>
  <PropertyGroup Label="Globals">
    <VCProjectVersion>17.0</VCProjectVersion>
    <ProjectGuid>{8C2E4D6F-1A3B-4C5D-9E7F-2B4D6F8A0C13}</ProjectGuid>
    <RootNamespace>Events</RootNamespace>
  </PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
  <PropertyGroup Label="Configuration">
    <ConfigurationType>StaticLibrary</ConfigurationType>
  </PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />
  <ItemGroup>
    <ClCompile Include="events.cpp" />
  </ItemGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
</Project>
`;

const run = (command, args, cwd) => new Promise((resolve, reject) =>
  execFile(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 300000 }, (error, stdout, stderr) =>
    error ? reject(new Error(`${error.message}\n${stdout}\n${stderr}`)) : resolve(stdout)));

module.exports = async ({ assert, explorer, file, read, project, open, click, change, check, until, evaluate, solution }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const outputs = ['prebuild.txt', 'postbuild.txt'].map(name => file('Lib', name));
  const existed = ['bin', 'obj', 'result.txt'].filter(name => fs.existsSync(file('Lib', name)));
  const lib = await project('Lib');
  try {
    const window = await open('buildEvents', `buildEvents:${lib.project.path.toLowerCase()}`, lib);
    for (const text of ['Build Events', 'Pre-build event command line:', 'Post-build event command line:', 'Run the post-build event:', 'Macros >>', 'No changes.'])
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    assert.equal(window.state.kind, 'dotnet');
    assert.equal(window.state.pre.form, 'none');
    assert.equal(window.state.runPostBuildEvent, 'OnBuildSuccess');
    const macro = name => window.state.macros.find(m => m.name === name)?.value;
    assert.equal(macro('ProjectDir'), file('Lib') + path.sep, 'ProjectDir evaluated');
    assert.equal(macro('Configuration'), 'Debug');
    assert.ok(macro('TargetPath').endsWith('Lib.dll'), 'TargetPath evaluated');

    // Macros >> panel: evaluated values, insertion at the caret and the evaluated command preview.
    await click(window, 'macros');
    assert.ok(window.text.includes('$(ProjectDir)') && window.text.includes(file('Lib')), 'macros listed with their values');
    await change(window, 'macro-filter', 'TargetFileName');
    assert.ok(!window.text.includes('$(SolutionDir)'), 'macros filtered');
    await change(window, 'pre-command', 'echo ');
    await click(window, 'insert-TargetFileName');
    assert.ok(window.text.includes('echo Lib.dll'), 'macro inserted and the command previewed');
    await click(window, 'reset');
    assert.ok(window.text.includes('No changes.'), 'reset');
    await change(window, 'macro-filter', '');
    await click(window, 'macros');

    // Pre-build and post-build commands, "Run the post-build event: Always".
    await change(window, 'pre-command', 'echo pre $(Configuration)> "$(ProjectDir)prebuild.txt"');
    await change(window, 'post-command', 'echo post $(TargetFileName)> "$(ProjectDir)postbuild.txt"');
    await change(window, 'run-post', 'Always');
    assert.equal(read('Lib', 'Lib.csproj'), original, 'nothing written before Apply');
    await click(window, 'apply');
    const written = read('Lib', 'Lib.csproj');
    const pre = written.indexOf('<Target Name="PreBuild" BeforeTargets="PreBuildEvent">');
    const post = written.indexOf('<Target Name="PostBuild" AfterTargets="PostBuildEvent">');
    assert.ok(pre > 0 && post > pre, `Visual Studio build event targets written:\n${written}`);
    assert.ok(written.includes('<Exec Command="echo pre $(Configuration)&gt; &quot;$(ProjectDir)prebuild.txt&quot;" />'), written);
    assert.ok(written.includes('<Exec Command="echo post $(TargetFileName)&gt; &quot;$(ProjectDir)postbuild.txt&quot;" />'), written);
    assert.ok(written.includes('<RunPostBuildEvent>Always</RunPostBuildEvent>'), written);
    await until(() => window.state.pre.form === 'target' && window.state.runPostBuildEvent === 'Always', 'events reloaded');
    await window.idle();
    check('apply build events');
    assert.ok(window.state.pre.editable && window.state.post.editable, 'targets editable by the window');

    // A real build runs both events.
    for (const output of outputs) if (fs.existsSync(output)) fs.rmSync(output);
    await run('dotnet', ['build', libFile, '-nologo', '-v', 'q'], file('Lib'));
    assert.equal(fs.readFileSync(outputs[0], 'utf8').trim(), 'pre Debug', 'pre-build event ran');
    assert.equal(fs.readFileSync(outputs[1], 'utf8').trim(), 'post Lib.dll', 'post-build event ran');

    // A customized target is shown read-only and not overwritten.
    fs.writeFileSync(libFile, written.replace('<Target Name="PostBuild" AfterTargets="PostBuildEvent">', '<Target Name="PostBuild" AfterTargets="PostBuildEvent" Condition="true">'));
    await window.reload();
    await window.idle();
    assert.equal(window.state.post.editable, false);
    assert.ok(window.text.includes('The PostBuild target was customized in the project file'), 'customized target explained');
    await assert.rejects(window.invoke('apply', { post: 'echo other' }), /customized/);
    window.errors.splice(0);
    fs.writeFileSync(libFile, written);
    await window.reload();
    await window.idle();
    check('customized target');

    // Clearing both events and the policy restores the project.
    await change(window, 'pre-command', '');
    await change(window, 'post-command', '');
    await change(window, 'run-post', 'OnBuildSuccess');
    await click(window, 'apply');
    assert.equal(read('Lib', 'Lib.csproj'), original, 'Lib.csproj restored byte for byte');
    await until(() => window.state.pre.form === 'none' && window.state.post.form === 'none', 'events cleared');
    await window.idle();
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    if (read('Lib', 'Lib.csproj') !== original) fs.writeFileSync(libFile, original);
    for (const output of outputs) fs.rmSync(output, { force: true });
    for (const name of ['bin', 'obj', 'result.txt'])
      if (!existed.includes(name)) fs.rmSync(file('Lib', name), { recursive: true, force: true });
  }

  // C++: PreBuildEvent Command and Message for Debug|x64 (ItemDefinitionGroup conditioned on the configuration).
  const native = file('Events', 'Events.vcxproj');
  fs.mkdirSync(path.dirname(native), { recursive: true });
  fs.writeFileSync(native, vcxproj);
  fs.writeFileSync(file('Events', 'events.cpp'), 'int events() { return 1; }\n');
  let added = false;
  try {
    await applyEdit(explorer, solution, { action: 'addProjects', files: [native] }, [native]);
    added = true;
    try {
      assert.equal((await evaluate(solution, native)).language, 'cpp');
    } catch (error) {
      console.log(`windows: C++ build events skipped (C++ projects cannot be evaluated here: ${error.message})`);
      return;
    }
    const window = await open('buildEvents', `buildEvents:${native.toLowerCase()}`, await project('Events'));
    for (const text of ['Pre-build event command line:', 'Pre-link event command line:', 'Post-build event command line:', 'Configuration:'])
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    assert.equal(window.state.kind, 'cpp');
    assert.deepEqual(window.state.scope, { configurationName: 'Debug', platform: 'x64' }, 'active configuration selected');
    assert.ok(window.state.macros.some(m => m.name === 'IntDir'), 'C++ macros listed');
    await change(window, 'PreBuildEvent-command', 'echo native $(Configuration)');
    await change(window, 'PreBuildEvent-message', 'Preparing native');
    await click(window, 'apply');
    const written = read('Events', 'Events.vcxproj');
    assert.match(written, /<ItemDefinitionGroup Condition="'\$\(Configuration\)\|\$\(Platform\)'\s*==\s*'Debug\|x64'">\s*<PreBuildEvent>\s*<Command>echo native \$\(Configuration\)<\/Command>\s*<Message>Preparing native<\/Message>\s*<\/PreBuildEvent>\s*<\/ItemDefinitionGroup>/, written);
    await until(() => window.state.events.find(e => e.kind === 'PreBuildEvent')?.command === 'echo native $(Configuration)', 'event reloaded');
    await window.idle();
    // Another configuration has its own (empty) events.
    await change(window, 'scope', 'Release|x64');
    await until(() => window.state.scope?.configurationName === 'Release', 'Release|x64 selected');
    await window.idle();
    assert.equal(window.state.events.find(e => e.kind === 'PreBuildEvent').command, '');
    await change(window, 'scope', 'Debug|x64');
    await until(() => window.state.scope?.configurationName === 'Debug', 'Debug|x64 selected');
    await window.idle();
    await change(window, 'PreBuildEvent-command', '');
    await change(window, 'PreBuildEvent-message', '');
    await click(window, 'apply');
    assert.equal(read('Events', 'Events.vcxproj'), vcxproj, 'Events.vcxproj restored');
    await window.idle();
    check('C++ build events');
    window.close();
    console.log('windows: C++ build events (PreBuildEvent Command/Message per configuration) verified');
  } finally {
    if (added) await applyEdit(explorer, solution, { action: 'removeProject', project: native });
    // A background evaluation of the project may still be running in its folder for a moment.
    fs.rmSync(path.dirname(native), { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    explorer.refresh();
  }
};
