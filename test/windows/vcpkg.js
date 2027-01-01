// vcpkg window: a minimal C++ project is added to the solution, then the fmt port is added and removed through the
// page (manifest edits only) and "Use vcpkg manifest" is toggled in the .vcxproj. Skipped when C++ projects cannot be
// evaluated on this machine. The project is removed from the solution at the end.
const fs = require('node:fs');
const path = require('node:path');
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
    <ProjectGuid>{6A1F3C1E-2B9D-4C7A-9E51-3D8E0F4B7A21}</ProjectGuid>
    <RootNamespace>Native</RootNamespace>
  </PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
  <PropertyGroup Label="Configuration">
    <ConfigurationType>StaticLibrary</ConfigurationType>
  </PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />
  <ItemGroup>
    <ClCompile Include="native.cpp" />
  </ItemGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
</Project>
`;

module.exports = async ({ assert, explorer, file, read, project, open, click, change, check, until, evaluate, solution }) => {
  const native = file('Native', 'Native.vcxproj');
  const manifest = file('Native', 'vcpkg.json');
  fs.mkdirSync(path.dirname(native), { recursive: true });
  fs.writeFileSync(native, vcxproj);
  fs.writeFileSync(file('Native', 'native.cpp'), 'int native() { return 42; }\n');
  let added = false;
  try {
    await applyEdit(explorer, solution, { action: 'addProjects', files: [native] }, [native]);
    added = true;
    try {
      const evaluation = await evaluate(solution, native);
      assert.equal(evaluation.language, 'cpp');
    } catch (error) {
      console.log(`windows: vcpkg skipped (C++ projects cannot be evaluated here: ${error.message})`);
      return;
    }
    const vcpkg = await open('manageVcpkg', `vcpkg:${native.toLowerCase()}`, await project('Native'));
    for (const text of ['Installed', 'Browse', 'Use vcpkg manifest', 'Add port...', 'vcpkg: Native'])
      assert.ok(vcpkg.text.includes(text), `"${text}" rendered`);
    assert.equal(vcpkg.state.exists, false);
    assert.equal(vcpkg.state.enabled, false);
    if (!vcpkg.state.tool) {
      await click(vcpkg, 'tab-browse');
      assert.ok(vcpkg.text.includes('vcpkg was not found'), 'explains that vcpkg was not found');
      await click(vcpkg, 'tab-installed');
    }

    // Add port: the manifest is created, then fmt is added (validated like the quick pick).
    await click(vcpkg, 'add');
    await change(vcpkg, 'add-port-name', 'Bad Name');
    await click(vcpkg, 'add-port-ok');
    assert.ok(!fs.existsSync(manifest), 'invalid port name rejected by the page');
    await change(vcpkg, 'add-port-name', 'fmt');
    await click(vcpkg, 'add-port-ok');
    await until(() => fs.existsSync(manifest) && JSON.parse(read('Native', 'vcpkg.json')).dependencies?.includes('fmt'), 'fmt not added to vcpkg.json', 300000);
    await until(() => vcpkg.state.ports.some(p => p.name === 'fmt'), 'Installed tab not refreshed');
    await vcpkg.idle();
    check('add fmt');
    assert.ok(vcpkg.text.includes('fmt'), 'fmt listed');
    // Adding it again is refused by addPort.
    await assert.rejects(vcpkg.invoke('add', { port: 'fmt' }), /already in the manifest/);

    // Remove (with confirmation).
    await click(vcpkg, 'port-fmt');
    await click(vcpkg, 'remove');
    await click(vcpkg, 'confirm-ok');
    await until(() => JSON.parse(read('Native', 'vcpkg.json')).dependencies.length === 0, 'fmt not removed from vcpkg.json');
    await until(() => !vcpkg.state.ports.length, 'port list not refreshed');
    await vcpkg.idle();
    check('remove fmt');

    // "Use vcpkg manifest" writes VcpkgEnableManifest in the project, unchecking removes it.
    await change(vcpkg, 'use-manifest', true);
    await until(() => /<VcpkgEnableManifest>true<\/VcpkgEnableManifest>/.test(read('Native', 'Native.vcxproj')), 'VcpkgEnableManifest not written');
    await until(() => vcpkg.state.enabled, 'toggle not reflected');
    await change(vcpkg, 'use-manifest', false);
    await until(() => !/VcpkgEnableManifest/.test(read('Native', 'Native.vcxproj')), 'VcpkgEnableManifest not removed');
    vcpkg.close();
    console.log('windows: vcpkg (add fmt, remove, Use vcpkg manifest) verified');
  } finally {
    if (added) await applyEdit(explorer, solution, { action: 'removeProject', project: native });
    // A C++ evaluation started in the background (in the project folder) may still be running.
    fs.rmSync(path.dirname(native), { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    explorer.refresh();
  }
};
