// Project technology detection (src/core/ProjectTypes.ts) on representative project formats: SDK-style and legacy
// .NET (C#, VB, F#, flavors, packages.config), Visual C++ (MFC, ATL, C++/CLI, NMake, Linux), shared projects, web
// sites, other MSBuild project systems, non-MSBuild formats and CMake / Meson / Ninja / Make folders.
// Only temporary folders are written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { detectProjectFile, detectFolder, scanFolderProjects, projectSdk, isMsBuildProject, propertyValues, projectTypeGuids, includesCppTestFramework } = require('../../out/core/ProjectTypes');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ms-types-'));
const detect = (name, content, options = {}) => detectProjectFile(path.join(os.tmpdir(), 'none', name), { content, ...options });
const vcxproj = body => `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup Label="Globals"><ProjectGuid>{11111111-2222-3333-4444-555555555555}</ProjectGuid>${body.globals ?? ''}</PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
  ${body.configurations ?? ''}
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
</Project>`;
const configuration = (condition, inner) => `<PropertyGroup Condition="'$(Configuration)|$(Platform)'=='${condition}'" Label="Configuration">${inner}</PropertyGroup>`;

test('SDK-style .NET projects: language, SDK, traits and build system', () => {
  const app = detect('App.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  assert.equal(app.id, 'dotnet-sdk');
  assert.equal(app.name, 'C# (.NET SDK)');
  assert.equal(app.language, 'cs');
  assert.equal(app.buildSystem, 'dotnet');
  assert.equal(app.support, 'full');
  assert.equal(app.sdk, 'Microsoft.NET.Sdk');
  assert.deepEqual(app.traits, ['sdk', 'exe']);

  const web = detect('Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  assert.ok(web.traits.includes('web'));
  const multi = detect('Lib.vbproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net48;net8.0</TargetFrameworks></PropertyGroup></Project>');
  assert.equal(multi.name, 'Visual Basic (.NET SDK)');
  assert.ok(multi.traits.includes('multi-targeting') && multi.traits.includes('netframework'));
  const fsharp = detect('Lib.fsproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><Compile Include="Library.fs" /></ItemGroup></Project>');
  assert.equal(fsharp.language, 'fs');
  // <Sdk> element and <Import Sdk> forms.
  assert.equal(projectSdk('<Project><Sdk Name="Microsoft.NET.Sdk.Worker" /><PropertyGroup /></Project>'), 'Microsoft.NET.Sdk.Worker');
  assert.equal(projectSdk('<Project><Import Project="Sdk.props" Sdk="Microsoft.NET.Sdk" /></Project>'), 'Microsoft.NET.Sdk');
  assert.equal(projectSdk('<Project Sdk="Aspire.AppHost.Sdk/9.0.0"></Project>'), 'Aspire.AppHost.Sdk');
  // Aspire app hosts: the Aspire.AppHost.Sdk of Aspire 9 to 12, the Aspire.Hosting.AppHost package of the current template.
  assert.ok(detect('Shop.AppHost.csproj', '<Project Sdk="Microsoft.NET.Sdk"><Sdk Name="Aspire.AppHost.Sdk" Version="9.5.0" /></Project>').traits.includes('aspire'));
  assert.ok(detect('Shop.AppHost.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Aspire.Hosting.AppHost" Version="17.0.2" /></ItemGroup></Project>').traits.includes('aspire'));
  assert.ok(!detect('Shop.Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Aspire.Hosting.Testing" Version="17.0.2" /></ItemGroup></Project>').traits.includes('aspire'));
  // COM references are resolved by Visual Studio MSBuild only (MSB4803 under dotnet build).
  const com = detect('Com.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><COMReference Include="Scripting" /></ItemGroup></Project>');
  assert.equal(com.buildSystem, 'msbuild');
  assert.ok(com.traits.includes('com'));
  const tests = detect('Tests.csproj', '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.0.0" /></ItemGroup></Project>');
  assert.ok(tests.traits.includes('test'));
  assert.ok(detect('MSTests.csproj', '<Project Sdk="MSTest.Sdk/3.6.0"><PropertyGroup /></Project>').traits.includes('test'));
  const desktop = detect('Desk.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><UseWPF>true</UseWPF><UseWindowsForms>true</UseWindowsForms></PropertyGroup></Project>');
  assert.ok(desktop.traits.includes('wpf') && desktop.traits.includes('winforms'));
});

test('Legacy .NET Framework projects: flavors, packages.config and unsupported flavors', t => {
  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'Legacy.csproj');
  fs.writeFileSync(project, `<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <ProjectTypeGuids>{60dc8134-eba5-43b8-bcc9-bb4bc16c2548};{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}</ProjectTypeGuids>
    <TargetFrameworkVersion>v4.8</TargetFrameworkVersion>
  </PropertyGroup>
  <ItemGroup><Reference Include="Newtonsoft.Json"><HintPath>..\\packages\\Newtonsoft.Json.13.0.3\\lib\\net45\\Newtonsoft.Json.dll</HintPath></Reference></ItemGroup>
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
</Project>`);
  fs.writeFileSync(path.join(root, 'packages.config'), '<packages><package id="Newtonsoft.Json" version="13.0.3" targetFramework="net48" /></packages>');
  const wpf = detectProjectFile(project);
  assert.equal(wpf.id, 'dotnet-legacy');
  assert.equal(wpf.name, 'C# (.NET Framework)');
  assert.equal(wpf.buildSystem, 'msbuild');
  assert.equal(wpf.support, 'full');
  for (const trait of ['legacy', 'netframework', 'exe', 'wpf', 'packages.config']) assert.ok(wpf.traits.includes(trait), trait);

  const winforms = detect('Old.vbproj', '<Project ToolsVersion="4.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup><TargetFrameworkVersion>v4.0</TargetFrameworkVersion></PropertyGroup><ItemGroup><Reference Include="System.Windows.Forms" /></ItemGroup></Project>');
  assert.equal(winforms.name, 'Visual Basic (.NET Framework)');
  assert.ok(winforms.traits.includes('winforms') && !winforms.traits.includes('packages.config'));
  const xamarin = detect('Droid.csproj', '<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup><ProjectTypeGuids>{EFBA0AD7-5A72-4C68-AF49-83D382785DCF};{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}</ProjectTypeGuids></PropertyGroup></Project>');
  assert.equal(xamarin.support, 'partial');
  assert.match(xamarin.reason, /MAUI/);
  assert.ok(xamarin.traits.includes('android'));
});

test('Visual C++ projects: configuration types, MFC, ATL, C++/CLI, NMake and Linux', () => {
  const mfc = detect('Mfc.vcxproj', vcxproj({ globals: '<Keyword>MFCProj</Keyword>', configurations:
    configuration('Debug|x64', '<ConfigurationType>Application</ConfigurationType><UseOfMfc>Dynamic</UseOfMfc>') +
    configuration('Release|x64', '<ConfigurationType>Application</ConfigurationType><UseOfMfc>Dynamic</UseOfMfc>') }));
  assert.equal(mfc.id, 'cpp');
  assert.equal(mfc.name, 'C++ (MFC)');
  assert.equal(mfc.buildSystem, 'msbuild');
  assert.deepEqual(mfc.traits, ['application', 'mfc']);

  const atl = detect('Atl.vcxproj', vcxproj({ globals: '<Keyword>AtlProj</Keyword>', configurations:
    configuration('Debug|Win32', '<ConfigurationType>DynamicLibrary</ConfigurationType><UseOfAtl>Static</UseOfAtl>') +
    configuration('Lib|Win32', '<ConfigurationType>StaticLibrary</ConfigurationType><UseOfMfc>false</UseOfMfc>') }));
  assert.equal(atl.name, 'C++ (ATL)');
  for (const trait of ['dll', 'static-library', 'atl']) assert.ok(atl.traits.includes(trait), trait);
  assert.ok(!atl.traits.includes('mfc'), 'UseOfMfc=false is not MFC');

  const cli = detect('Bridge.vcxproj', vcxproj({ configurations: configuration('Debug|x64', '<ConfigurationType>DynamicLibrary</ConfigurationType><CLRSupport>NetCore</CLRSupport>') }));
  assert.equal(cli.name, 'C++/CLI');
  assert.ok(cli.traits.includes('clr') && cli.traits.includes('netcore'));

  const nmake = detect('Native.vcxproj', vcxproj({ globals: '<Keyword>MakeFileProj</Keyword>', configurations: configuration('Debug|Win32', '<ConfigurationType>Makefile</ConfigurationType>') }));
  assert.equal(nmake.name, 'C++ (Makefile)');
  assert.deepEqual(nmake.traits, ['makefile']);

  const linux = detect('Linux.vcxproj', vcxproj({ globals: '<ApplicationType>Linux</ApplicationType><Keyword>Linux</Keyword>', configurations: configuration('Debug|x64', '<ConfigurationType>Application</ConfigurationType>') }));
  assert.equal(linux.support, 'partial');
  assert.match(linux.reason, /Linux/);
});

test('C++ test projects: Native Unit Test, Google Test and Boost.Test from the project, its vcpkg manifest or its sources', async t => {
  const dll = configuration('Debug|x64', '<ConfigurationType>DynamicLibrary</ConfigurationType>');
  const exe = configuration('Debug|x64', '<ConfigurationType>Application</ConfigurationType>');
  assert.deepEqual(detect('NativeTests.vcxproj', vcxproj({ globals: '<ProjectSubType>NativeUnitTestProject</ProjectSubType>', configurations: dll })).traits, ['dll', 'test']);
  // Older Native Unit Test projects only have the include and library folders of the framework.
  assert.ok(detect('Old.vcxproj', vcxproj({ configurations: dll + '<ItemDefinitionGroup><ClCompile><AdditionalIncludeDirectories>' +
    '$(VCInstallDir)UnitTest\\include;%(AdditionalIncludeDirectories)</AdditionalIncludeDirectories></ClCompile></ItemDefinitionGroup>' })).traits.includes('test'));
  // Google Test template of Visual Studio: its NuGet package.
  assert.deepEqual(detect('GTests.vcxproj', vcxproj({ configurations: exe + '<ImportGroup Label="ExtensionTargets"><Import Project="..\\packages\\' +
    'Microsoft.googletest.v140.windesktop.msvcstl.static.rt-dyn.1.8.1.7\\build\\native\\Microsoft.googletest.v140.windesktop.msvcstl.static.rt-dyn.targets" /></ImportGroup>' })).traits,
  ['application', 'test']);
  assert.ok(detect('Gtest.vcxproj', vcxproj({ configurations: exe + '<ItemDefinitionGroup><Link><AdditionalDependencies>gtest_maind.lib;gtestd.lib</AdditionalDependencies></Link></ItemDefinitionGroup>' })).traits.includes('test'));
  assert.ok(detect('BTests.vcxproj', vcxproj({ configurations: exe + '<ItemDefinitionGroup><Link><AdditionalDependencies>boost_unit_test_framework-vc143-mt-gd-x64-1_87.lib' +
    '</AdditionalDependencies></Link></ItemDefinitionGroup>' })).traits.includes('test'));
  assert.ok(detect('Marked.vcxproj', vcxproj({ globals: '<IsTestProject>true</IsTestProject>', configurations: exe })).traits.includes('test'));
  assert.ok(!detect('App.vcxproj', vcxproj({ configurations: exe })).traits.includes('test'));

  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  // gtest or boost-test in the vcpkg manifest next to the project.
  const manifest = write('Manifest/Manifest.vcxproj', vcxproj({ configurations: exe }));
  write('Manifest/vcpkg.json', JSON.stringify({ name: 'math-tests', dependencies: ['fmt', { name: 'boost-test', features: [] }] }));
  assert.ok(detectProjectFile(manifest).traits.includes('test'));
  write('Manifest/vcpkg.json', JSON.stringify({ name: 'math', dependencies: ['fmt'] }));
  assert.ok(!detectProjectFile(manifest).traits.includes('test'));

  // Test framework headers included by the sources (classic vcpkg integration, include folders), pch.h included.
  const sources = write('Sources/Sources.vcxproj', vcxproj({ configurations: exe +
    '<ItemGroup><ClCompile Include="main.cpp" /><ClCompile Include="suite\\math.cpp" /><ClCompile Include="$(Generated)\\gen.cpp" /><ClInclude Include="pch.h" /></ItemGroup>' }));
  write('Sources/main.cpp', '#include "pch.h"\nint helper() { return 0; }\n');
  write('Sources/suite/math.cpp', '#include "pch.h"\n');
  write('Sources/pch.h', '#pragma once\n#define BOOST_TEST_MODULE Math\n#include <boost/test/included/unit_test.hpp>\n');
  assert.ok(!detectProjectFile(sources).traits.includes('test'));
  assert.equal(await includesCppTestFramework(sources), true);
  write('Sources/pch.h', '#pragma once\n#include <vector>\n');
  assert.equal(await includesCppTestFramework(sources), false);
  write('Sources/suite/math.cpp', '#include <gtest/gtest.h>\nTEST(Math, Adds) {}\n');
  assert.equal(await includesCppTestFramework(sources), true);
  write('Sources/suite/math.cpp', '#include "CppUnitTest.h"\n');
  assert.equal(await includesCppTestFramework(sources), true);
  // Static libraries cannot be test containers; missing projects are not test projects.
  const library = write('Library/Library.vcxproj', vcxproj({ configurations: configuration('Debug|x64', '<ConfigurationType>StaticLibrary</ConfigurationType>') +
    '<ItemGroup><ClCompile Include="lib.cpp" /></ItemGroup>' }));
  write('Library/lib.cpp', '#include <gtest/gtest.h>\n');
  assert.equal(await includesCppTestFramework(library), false);
  assert.equal(await includesCppTestFramework(path.join(root, 'Missing', 'Missing.vcxproj')), false);
});

test('Shared projects, web sites and other MSBuild project systems', () => {
  const shared = detect('Common.shproj', '<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><Import Project="$(MSBuildExtensionsPath32)\\Microsoft\\VisualStudio\\v$(VisualStudioVersion)\\CodeSharing\\Microsoft.CodeSharing.VisualBasic.targets" /></Project>');
  assert.deepEqual([shared.id, shared.language, shared.name], ['shared', 'vb', 'Shared Project (Visual Basic)']);
  assert.equal(detect('Items.vcxitems', '<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup /></Project>').language, 'cpp');
  const site = detectProjectFile('http://localhost:8080/', { typeGuid: '{E24C65DC-7377-472B-9ABA-BC803B73C61A}' });
  assert.deepEqual([site.id, site.support, site.buildSystem], ['website', 'partial', 'none']);
  assert.equal(detectProjectFile(os.tmpdir()).id, 'website', 'a folder project is a web site');

  const sql = detect('Db.sqlproj', '<Project Sdk="Microsoft.Build.Sql/0.2.0"><PropertyGroup /></Project>');
  assert.deepEqual([sql.id, sql.buildSystem, sql.support], ['sql', 'dotnet', 'full']);
  const ssdt = detect('Old.sqlproj', '<Project ToolsVersion="4.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup /></Project>');
  assert.deepEqual([ssdt.buildSystem, ssdt.support], ['msbuild', 'partial']);
  assert.equal(detect('Setup.wixproj', '<Project Sdk="WixToolset.Sdk/5.0.0"></Project>').buildSystem, 'dotnet');
  assert.equal(detect('Setup3.wixproj', '<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup /></Project>').support, 'partial');
  assert.equal(detect('Client.esproj', '<Project Sdk="Microsoft.VisualStudio.JavaScript.Sdk/1.0.0"></Project>').id, 'javascript');
  for (const [name, id] of [['Pkg.wapproj', 'packaging'], ['Compose.dcproj', 'docker-compose'], ['App.sfproj', 'service-fabric'],
    ['Svc.ccproj', 'cloud-service'], ['Tool.pyproj', 'python'], ['Server.njsproj', 'node']]) {
    const type = detect(name, '<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup /></Project>');
    assert.equal(type.id, id, name);
    assert.equal(type.support, 'partial', name);
    assert.ok(type.reason, `${name} explains its partial support`);
  }
  const traversal = detect('dirs.proj', '<Project Sdk="Microsoft.Build.Traversal/4.1.0"><ItemGroup><ProjectReference Include="src/**/*.csproj" /></ItemGroup></Project>');
  assert.deepEqual([traversal.id, traversal.name, traversal.buildSystem], ['msbuild', 'Traversal Project', 'dotnet']);
});

test('Unsupported and unreadable project files are explained, never thrown', () => {
  for (const [name, id] of [['Setup.vdproj', 'setup'], ['Old.vcproj', 'cpp-legacy'], ['Etl.dtproj', 'ssis'], ['Cube.dwproj', 'ssas']]) {
    const type = detect(name, '"DeployProject"\r\n{\r\n}');
    assert.deepEqual([type.id, type.support, type.buildSystem], [id, 'none', 'none'], name);
    assert.ok(type.reason, name);
  }
  // A *proj file that is not an MSBuild project (e.g. an extension's own XML format).
  const foreign = detect('Report.rptproj', '<?xml version="1.0"?><Project xmlns:xsd="http://www.w3.org/2001/XMLSchema"><State>x</State></Project>');
  assert.deepEqual([foreign.id, foreign.support], ['unknown', 'none']);
  assert.match(foreign.reason, /Report\.rptproj/);
  assert.ok(!isMsBuildProject('<VisualStudioProject ProjectType="Visual C++" />'));
  assert.ok(isMsBuildProject('\uFEFF<?xml version="1.0"?>\r\n<!-- comment -->\r\n<Project><PropertyGroup /></Project>'));
  const missing = detectProjectFile(path.join(os.tmpdir(), 'ms-missing', 'Gone.csproj'));
  assert.deepEqual([missing.id, missing.support], ['unknown', 'none']);
  assert.match(missing.reason, /cannot be read/);
  // Property helpers ignore duplicates (case-insensitive) and empty values.
  assert.deepEqual(propertyValues('<A>x</A><A>X</A><A> </A><A Condition="c">y</A>', 'A'), ['x', 'y']);
  assert.equal(projectTypeGuids['8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942'], 'cpp');
});

test('Folder projects: CMake, Meson, Ninja and Make detection and workspace scan', async t => {
  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, content = '') => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), content);
  };
  write('engine/CMakeLists.txt', 'project(Engine)');
  write('engine/CMakePresets.json', '{}');
  write('engine/sub/CMakeLists.txt', 'add_library(sub a.c)');    // part of engine: not reported separately
  write('engine/build/CMakeCache.txt');                           // CMake build tree
  write('engine/build/build.ninja');
  write('tools/gen/build.ninja', 'rule cp\n');
  write('legacy/Makefile', 'all:\n');
  write('legacy/GNUmakefile', 'all:\n');
  write('meson/meson.build', "project('m', 'c')");
  write('node_modules/pkg/Makefile', 'all:\n');                    // dependencies are skipped
  write('docs/readme.txt', 'no project');

  const cmake = detectFolder(path.join(root, 'engine'));
  assert.deepEqual([cmake.id, cmake.buildSystem, cmake.traits], ['cmake', 'cmake', ['presets']]);
  assert.equal(cmake.file, path.join(root, 'engine', 'CMakeLists.txt'));
  assert.equal(detectFolder(path.join(root, 'engine', 'build')), undefined, 'a CMake build tree is not a project');
  const make = detectFolder(path.join(root, 'legacy'));
  assert.equal(make.file, path.join(root, 'legacy', 'GNUmakefile'), 'GNU make reads GNUmakefile first');
  assert.equal(detectFolder(path.join(root, 'docs')), undefined);

  const found = (await scanFolderProjects(root)).map(p => [path.relative(root, path.dirname(p.file)).replace(/\\/g, '/'), p.id]).sort();
  assert.deepEqual(found, [['engine', 'cmake'], ['legacy', 'make'], ['meson', 'meson'], ['tools/gen', 'ninja']]);
  assert.deepEqual((await scanFolderProjects(root, { depth: 1 })).map(p => p.id).sort(), ['cmake', 'make', 'meson'], 'depth limit');
  assert.deepEqual(await scanFolderProjects(path.join(root, 'missing')), []);
});

// .NET Aspire Orchestrator Support: the resource and generated class names of a project, its registration in the app
// host code and the service defaults added to its startup code (web apps and generic hosts), idempotent and keeping
// the line endings.
test('.NET Aspire orchestration: app host registration and service defaults code', t => {
  const aspire = require('../../out/core/Aspire');
  assert.deepEqual(['Shop.Api', 'My_Web App', '2Fast', '--'].map(aspire.resourceName), ['shop-api', 'my-web-app', 'project-2fast', 'project']);
  assert.deepEqual(['Shop.Api', 'My-Web App', '2Fast', 'Café'].map(aspire.projectClassName), ['Shop_Api', 'My_Web_App', '_2Fast', 'Café']);

  const host = 'var builder = DistributedApplication.CreateBuilder(args);\r\n\r\nbuilder.Build().Run();\r\n';
  const registered = aspire.addProjectToAppHost(host, 'Shop.Api');
  assert.equal(registered, 'var builder = DistributedApplication.CreateBuilder(args);\r\n\r\nbuilder.AddProject<Projects.Shop_Api>("shop-api");\r\n\r\nbuilder.Build().Run();\r\n');
  assert.equal(aspire.addProjectToAppHost(registered, 'Shop.Api'), registered);
  assert.equal(aspire.addProjectToAppHost('var b = DistributedApplication.CreateBuilder(args);\n    await b.Build().RunAsync();\n', 'Worker'),
    'var b = DistributedApplication.CreateBuilder(args);\n    b.AddProject<Projects.Worker>("worker");\n\n    await b.Build().RunAsync();\n');
  assert.throws(() => aspire.addProjectToAppHost('var app = Build();', 'Api'), /builder\.AddProject<Projects\.Api>\("api"\);/);
  // App hosts using Aspire.Hosting.Dotnet (current templates) register the project with its path.
  const byPath = aspire.addProjectToAppHost(host, 'Shop.Api', '../Shop.Api/Shop.Api.csproj');
  assert.equal(byPath, 'var builder = DistributedApplication.CreateBuilder(args);\r\n\r\nbuilder.AddDotnetProject("shop-api", "../Shop.Api/Shop.Api.csproj");\r\n\r\nbuilder.Build().Run();\r\n');
  assert.equal(aspire.addProjectToAppHost(byPath, 'Shop.Api', '../Shop.Api/Shop.Api.csproj'), byPath);

  const web = 'var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddOpenApi();\nvar app = builder.Build();\napp.MapGet("/", () => "hi");\napp.Run();\n';
  const withDefaults = aspire.addServiceDefaults(web);
  assert.deepEqual(withDefaults, { endpoints: true, text: 'var builder = WebApplication.CreateBuilder(args);\n\nbuilder.AddServiceDefaults();\nbuilder.Services.AddOpenApi();\n' +
    'var app = builder.Build();\n\napp.MapDefaultEndpoints();\napp.MapGet("/", () => "hi");\napp.Run();\n' });
  assert.deepEqual(aspire.addServiceDefaults(withDefaults.text), withDefaults);
  assert.deepEqual(aspire.addServiceDefaults('HostApplicationBuilder host = Host.CreateApplicationBuilder(args);\r\nhost.Build().Run();\r\n'),
    { endpoints: false, text: 'HostApplicationBuilder host = Host.CreateApplicationBuilder(args);\r\n\r\nhost.AddServiceDefaults();\r\nhost.Build().Run();\r\n' });
  assert.equal(aspire.addServiceDefaults('Console.WriteLine("no host");'), undefined);

  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ['Startup.cs', 'Program.cs', 'Other.cs'].map(name => path.join(dir, name));
  fs.writeFileSync(files[0], web);
  fs.writeFileSync(files[1], 'Console.WriteLine();');
  fs.writeFileSync(files[2], 'class Other { }');
  assert.equal(aspire.startupCode(files), files[0]);
  fs.writeFileSync(files[1], web);
  assert.equal(aspire.startupCode(files), files[1]);
  assert.equal(aspire.startupCode([files[2], path.join(dir, 'Missing.cs')]), undefined);

  // The created projects target the lowest .NET target of the project, without its platform; .NET 8 is required.
  assert.equal(aspire.orchestrationFramework(['net11.0']), 'net11.0');
  assert.equal(aspire.orchestrationFramework(['net10.0-windows10.0.19041.0', 'net9.0', 'net8.0-android']), 'net8.0');
  for (const frameworks of [['net7.0'], ['net48'], ['net8.0', 'net48'], ['netcoreapp3.1'], ['netstandard2.0'], []])
    assert.throws(() => aspire.orchestrationFramework(frameworks), /requires a project that targets \.NET 8 or later/, frameworks.join(';'));
});