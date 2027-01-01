const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// New temporary folder, by its real path: .NET, MSBuild, git and the compilers report real paths, while os.tmpdir() can
// go through an alias (8.3 short names such as C:\Users\RUNNER~1 on Windows runners, /var -> /private/var on macOS).
function temporaryFolder(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

// Creates a temporary "Demo" solution (.sln or .slnx) with a dotnet new class library (Lib) and a hand-written
// App project in the "Sources/Applications" solution folder. App covers the tricky cases: UTF-8 BOM, CRLF line
// endings, an XML comment to preserve, a removed Compile item, an unrestorable package, and a linked file
// imported from a .targets file. The root folder name contains spaces and '&' on purpose.
function fixture(format) {
  const root = temporaryFolder('MS.Solution & tests-');
  // Retries: after the debug suite, the debuggee and its PDB can stay locked for a moment while Windows releases them.
  const cleanup = () => fs.rmSync(root, { recursive: true, maxRetries: 20, retryDelay: 500 });
  const dotnet = (...args) => execFileSync('dotnet', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  const file = (...parts) => path.join(root, ...parts);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  const solution = file(`Demo.${format}`);
  const app = file('App', 'App.csproj');
  const lib = file('Lib', 'Lib.csproj');
  try {
    dotnet('new', 'sln', '--name', 'Demo', '--format', format, '--no-update-check');
    dotnet('new', 'classlib', '--name', 'Lib', '--no-restore', '--no-update-check');
    write('App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
    dotnet('sln', solution, 'add', lib, app, '--solution-folder', 'Sources/Applications');
    write('App/App.csproj', `\uFEFF<Project Sdk="Microsoft.NET.Sdk">
  <!-- Keep this comment -->
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="../Lib/Lib.csproj" />
    <Compile Remove="Ignored.cs" />
    <PackageReference Include="Example" Version="2.0.0" />
  </ItemGroup>
  <Import Project="../Shared.targets" />
</Project>`.replaceAll('\n', '\r\n'));
    write('Directory.Build.props', `<Project><PropertyGroup><ShowShared>true</ShowShared></PropertyGroup></Project>`);
    // "Partagé" and "modèle" are deliberately non-ASCII to cover Unicode link and folder names.
    write('Shared.targets', `<Project><ItemGroup Condition="'$(ShowShared)' == 'true' And '$(Configuration)' == 'Debug'">
      <Compile Include="../Shared.cs" Link="Partagé/Code.cs" />
    </ItemGroup></Project>`);
    write('Shared.cs', '');
    write('App/Ignored.cs', '');
    write('App/src/modèle/A.cs', 'class A {}');
    return { root, solution, app, lib, write, file, dotnet, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

// Replaces Lib with a buildable console project targeting the installed SDK: three configurations
// (Debug, Release, Staging), two platforms, a file compiled only in Release|x64, and a target that writes the
// configuration actually built to result.txt.
function writeBuildProject({ dotnet, write }) {
  const framework = `net${dotnet('--version').split('.')[0]}.0`;
  write('Lib/Lib.csproj', `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup>
      <Configurations>Debug;Release;Staging</Configurations>
      <Platforms>AnyCPU;x64</Platforms>
      <TargetFramework>${framework}</TargetFramework>
      <OutputType>Exe</OutputType>
      <NuGetAudit>false</NuGetAudit>
    </PropertyGroup>
    <ItemGroup>
      <Compile Remove="Special.cs" />
      <Compile Include="Special.cs" Condition="'$(Configuration)|$(Platform)' == 'Release|x64'" />
    </ItemGroup>
    <Target Name="CheckSelection" AfterTargets="Build">
      <WriteLinesToFile File="$(ProjectDir)result.txt" Lines="$(Configuration)|$(Platform)|$(TargetFramework)" Overwrite="true" />
    </Target>
  </Project>`);
  write('Lib/Class1.cs', 'System.Console.WriteLine("OK");');
  write('Lib/Special.cs', 'class Special {}');
  return framework;
}

// Build fixture: only the buildable Lib project, with the Staging configuration declared in the .slnx
// (the .sln variant just drops App).
function buildFixture(format) {
  const data = fixture(format);
  const { write, lib, dotnet, solution } = data;
  try {
    const framework = writeBuildProject(data);
    if (format === 'slnx') {
      write('Demo.slnx', `<Solution>
        <Configurations>
          <BuildType Name="Debug" /><BuildType Name="Release" /><BuildType Name="Staging" />
          <Platform Name="Any CPU" /><Platform Name="x64" />
        </Configurations>
        <Project Path="Lib/Lib.csproj" />
      </Solution>`);
    } else {
      dotnet('sln', solution, 'remove', data.app);
    }
    return { ...data, project: lib, framework };
  } catch (error) {
    data.cleanup();
    throw error;
  }
}

// MSTest project Tests/Tests.csproj (packages of the local NuGet cache: Microsoft.NET.Test.Sdk 17.11.1, MSTest 3.6.2):
// Probe.Tests.MathTests has a passing test, a failing one writing to the console, an ignored one, two data rows of the
// same method and a test that sleeps for a minute when MS_SLOW=1 (cancellation). Returns the project and source paths.
function writeTestProject({ write, file }, framework = 'net8.0') {
  write('Tests/Tests.csproj', `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
    <IsPackable>false</IsPackable>
    <NuGetAudit>false</NuGetAudit>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.11.1" />
    <PackageReference Include="MSTest.TestAdapter" Version="3.6.2" />
    <PackageReference Include="MSTest.TestFramework" Version="3.6.2" />
  </ItemGroup>
</Project>
`);
  write('Tests/MathTests.cs', `using System;
using System.Threading;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace Probe.Tests;

[TestClass]
public class MathTests
{
    [TestMethod]
    public void Adds() => Assert.AreEqual(4, 2 + 2);

    [TestMethod]
    public void Fails()
    {
        Console.WriteLine("output line");
        Assert.AreEqual(5, 2 + 2);
    }

    [TestMethod, Ignore("not now")]
    public void Skipped() { }

    [DataTestMethod]
    [DataRow(1)]
    [DataRow(2)]
    public void Data(int value) => Assert.IsTrue(value > 0);

    [TestMethod]
    public void Slow()
    {
        if (Environment.GetEnvironmentVariable("MS_SLOW") == "1") Thread.Sleep(60000);
    }
}
`);
  return { project: file('Tests', 'Tests.csproj'), source: file('Tests', 'MathTests.cs') };
}

// Minimal ZIP archive with stored entries, enough for the NuGet packages (.nupkg) of the legacy fixture.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data) {
  let crc = 0xFFFFFFFF;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content);
    const fileName = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0x21, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(fileName.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, fileName, data);
    central.push(header, fileName);
    offset += local.length + fileName.length + data.length;
  }
  const size = central.reduce((total, part) => total + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

// Packages of the legacy fixture, chosen to cover Visual Studio's migrator rules:
// - Contoso.Core is top-level; its .NETFramework4.5 group (the nearest to net472) depends on Contoso.Base and
//   Contoso.Build, its .NETStandard2.0 group on a package that is not installed;
// - Contoso.Base is a plain dependency (transitive) with an assembly directly under lib (NU5101);
// - Contoso.Build is a dependency with build assets: still installed as top-level;
// - Contoso.Analyzers is a development dependency with analyzers;
// - Contoso.Web has content files, an XDT transform and install.ps1 (NU5121, NU5122, NU5120).
const legacyPackages = [
  { id: 'Contoso.Analyzers', version: '3.0.0', development: true, files: { 'analyzers/dotnet/cs/Contoso.Analyzers.dll': 'analyzer' } },
  { id: 'Contoso.Base', version: '1.0.0', files: { 'lib/Contoso.Base.dll': 'base' } },
  {
    id: 'Contoso.Build', version: '2.1.0', files: {
      'build/Contoso.Build.props': '<Project><PropertyGroup><ContosoBuild>imported</ContosoBuild></PropertyGroup></Project>',
      'build/Contoso.Build.targets': '<Project />'
    }
  },
  {
    id: 'Contoso.Core', version: '1.0.0', files: { 'lib/net45/Contoso.Core.dll': 'core' },
    dependencies: { '.NETFramework4.5': [['Contoso.Base', '1.0.0'], ['Contoso.Build', '2.1.0']], '.NETStandard2.0': [['Contoso.Unused', '1.0.0']] }
  },
  {
    id: 'Contoso.Web', version: '1.2.0',
    files: { 'content/Scripts/contoso.js': '// contoso', 'content/web.config.install.xdt': '<configuration />', 'tools/install.ps1': 'param()' }
  }
];

function nupkg({ id, version, development, files, dependencies = {} }) {
  const groups = Object.entries(dependencies).map(([framework, list]) => `      <group targetFramework="${framework}">\n` +
    list.map(([name, range]) => `        <dependency id="${name}" version="${range}" />\n`).join('') + '      </group>\n').join('');
  const nuspec = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2013/05/nuspec.xsd">
  <metadata>
    <id>${id}</id>
    <version>${version}</version>
    <authors>MS Solution Manager tests</authors>
    <description>${id} test package</description>${development ? '\n    <developmentDependency>true</developmentDependency>' : ''}
    <dependencies>
${groups}    </dependencies>
  </metadata>
</package>
`;
  return zip({ [`${id}.nuspec`]: nuspec, ...files });
}

// Legacy .NET Framework solution, as Visual Studio writes it (UTF-8 BOM, CRLF): Legacy.sln with LegacyApp, a net472
// console project using packages.config (hint paths, an analyzer, build imports and their EnsureNuGetPackageBuildImports
// checks, a content file copied by a package). Options:
// - restored: the packages folder holds the packages (.nupkg and extracted files), as after a packages.config restore;
// - missing: packages.config also lists a package that is not in the packages folder;
// - feed: a local package source with the packages and a NuGet.config that uses only it;
// - native: the solution also has a C++ project with a packages.config;
// - root: folder to write to (a VS Code test workspace) instead of a new temporary folder.
function legacyFixture({ restored = true, missing = false, feed = false, native = false, root = temporaryFolder('MS.Solution legacy-') } = {}) {
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  const file = (...parts) => path.join(root, ...parts);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  const crlf = text => text.replace(/\r?\n/g, '\r\n');
  const app = '{6D1C4E39-5A3B-4F7D-9B2E-1F0C7A6E8B21}';
  const cpp = '{2B7D1C55-8E3A-4C1F-A6D2-9F4E8B0C3D17}';
  const configurations = (id, platform) => ['Debug', 'Release'].flatMap(c => [
    `\t\t${id}.${c}|Any CPU.ActiveCfg = ${c}|${platform}`, `\t\t${id}.${c}|Any CPU.Build.0 = ${c}|${platform}`]).join('\n');
  write('Legacy.sln', '\uFEFF' + crlf(`
Microsoft Visual Studio Solution File, Format Version 12.00
# Visual Studio Version 17
VisualStudioVersion = 17.0.31903.59
MinimumVisualStudioVersion = 10.0.40219.1
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "LegacyApp", "LegacyApp\\LegacyApp.csproj", "${app}"
EndProject
${native ? `Project("{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}") = "Native", "Native\\Native.vcxproj", "${cpp}"\nEndProject\n` : ''}Global
\tGlobalSection(SolutionConfigurationPlatforms) = preSolution
\t\tDebug|Any CPU = Debug|Any CPU
\t\tRelease|Any CPU = Release|Any CPU
\tEndGlobalSection
\tGlobalSection(ProjectConfigurationPlatforms) = postSolution
${configurations(app, 'Any CPU')}${native ? `\n${configurations(cpp, 'x64')}` : ''}
\tEndGlobalSection
\tGlobalSection(SolutionProperties) = preSolution
\t\tHideSolutionNode = FALSE
\tEndGlobalSection
EndGlobal
`));
  const build = '..\\packages\\Contoso.Build.2.1.0\\build\\Contoso.Build';
  write('LegacyApp/LegacyApp.csproj', '\uFEFF' + crlf(`<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <Import Project="${build}.props" Condition="Exists('${build}.props')" />
  <Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" Condition="Exists('$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props')" />
  <PropertyGroup>
    <Configuration Condition=" '$(Configuration)' == '' ">Debug</Configuration>
    <Platform Condition=" '$(Platform)' == '' ">AnyCPU</Platform>
    <ProjectGuid>${app}</ProjectGuid>
    <OutputType>Exe</OutputType>
    <RootNamespace>LegacyApp</RootNamespace>
    <AssemblyName>LegacyApp</AssemblyName>
    <TargetFrameworkVersion>v4.7.2</TargetFrameworkVersion>
    <FileAlignment>512</FileAlignment>
    <Deterministic>true</Deterministic>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Debug|AnyCPU' ">
    <DebugSymbols>true</DebugSymbols>
    <DebugType>full</DebugType>
    <Optimize>false</Optimize>
    <OutputPath>bin\\Debug\\</OutputPath>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Release|AnyCPU' ">
    <DebugType>pdbonly</DebugType>
    <Optimize>true</Optimize>
    <OutputPath>bin\\Release\\</OutputPath>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="Contoso.Base">
      <HintPath>..\\packages\\Contoso.Base.1.0.0\\lib\\Contoso.Base.dll</HintPath>
    </Reference>
    <Reference Include="Contoso.Core, Version=1.0.0.0, Culture=neutral, processorArchitecture=MSIL">
      <HintPath>..\\packages\\Contoso.Core.1.0.0\\lib\\net45\\Contoso.Core.dll</HintPath>
    </Reference>
    <Reference Include="System" />
    <Reference Include="System.Core" />
  </ItemGroup>
  <ItemGroup>
    <Compile Include="Program.cs" />
  </ItemGroup>
  <ItemGroup>
    <None Include="App.config" />
    <None Include="packages.config" />
  </ItemGroup>
  <ItemGroup>
    <Content Include="Scripts\\contoso.js" />
  </ItemGroup>
  <ItemGroup>
    <Analyzer Include="..\\packages\\Contoso.Analyzers.3.0.0\\analyzers\\dotnet\\cs\\Contoso.Analyzers.dll" />
  </ItemGroup>
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
  <Target Name="EnsureNuGetPackageBuildImports" BeforeTargets="PrepareForBuild">
    <PropertyGroup>
      <ErrorText>This project references NuGet package(s) that are missing on this computer. Use NuGet Package Restore to download them.  For more information, see http://go.microsoft.com/fwlink/?LinkID=322105. The missing file is {0}.</ErrorText>
    </PropertyGroup>
    <Error Condition="!Exists('${build}.props')" Text="$([System.String]::Format('$(ErrorText)', '${build}.props'))" />
    <Error Condition="!Exists('${build}.targets')" Text="$([System.String]::Format('$(ErrorText)', '${build}.targets'))" />
  </Target>
  <Import Project="${build}.targets" Condition="Exists('${build}.targets')" />
</Project>`));
  write('LegacyApp/Program.cs', 'class Program { static void Main() { } }\r\n');
  write('LegacyApp/App.config', '<?xml version="1.0" encoding="utf-8" ?>\r\n<configuration />\r\n');
  write('LegacyApp/Scripts/contoso.js', '// contoso');
  const entries = legacyPackages.map(p => `  <package id="${p.id}" version="${p.version}" targetFramework="net472"` +
    `${p.development ? ' developmentDependency="true"' : ''}${p.id === 'Contoso.Core' ? ' allowedVersions="[1.0,2.0)"' : ''} />`);
  if (missing) entries.push('  <package id="Missing.Package" version="4.0.0" targetFramework="net472" />');
  write('LegacyApp/packages.config', crlf(`<?xml version="1.0" encoding="utf-8"?>\n<packages>\n${entries.join('\n')}\n</packages>\n`));
  for (const p of legacyPackages) {
    if (restored) {
      write(`packages/${p.id}.${p.version}/${p.id}.${p.version}.nupkg`, nupkg(p));
      for (const [name, content] of Object.entries(p.files)) write(`packages/${p.id}.${p.version}/${name}`, content);
    }
    if (feed) write(`feed/${p.id}.${p.version}.nupkg`, nupkg(p));
  }
  if (feed) write('NuGet.config', `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="local" value="feed" />
  </packageSources>
</configuration>
`);
  if (native) {
    write('Native/Native.vcxproj', '<?xml version="1.0" encoding="utf-8"?>\r\n<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\r\n</Project>\r\n');
    write('Native/packages.config', '<?xml version="1.0" encoding="utf-8"?>\r\n<packages>\r\n  <package id="Contoso.Native" version="1.0.0" targetFramework="native" />\r\n</packages>\r\n');
  }
  return { root, file, write, cleanup, solution: file('Legacy.sln'), project: file('LegacyApp', 'LegacyApp.csproj'), packages: legacyPackages };
}

// Creates a temporary solution with legacy (non-SDK) C# projects written like Visual Studio 2019 templates, for the
// conversion to SDK-style projects. Lib is the class library template; App (Exe) covers files the project does not
// list (the SDK wildcards would add them), a linked file, generated code, a wildcard assembly version, HintPath, GAC
// and project references, Service and Folder items, an x64 configuration, and a post-build event and an AfterBuild
// target after the C# targets.
function sdkConversionFixture({ root = temporaryFolder('MS.Solution sdk-') } = {}) {
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  const file = (...parts) => path.join(root, ...parts);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  const crlf = text => text.replace(/\r?\n/g, '\r\n');
  const app = '{4F2A9C1E-7B3D-4E8A-9C61-2D5B8E0F1A37}';
  const lib = '{9E3B7D21-5C4A-4B6F-8E12-7A0D3C9B5F64}';
  const common = `<Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" Condition="Exists('$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props')" />`;
  write('Classic.sln', '\uFEFF' + crlf(`
Microsoft Visual Studio Solution File, Format Version 12.00
# Visual Studio Version 16
VisualStudioVersion = 16.0.31613.86
MinimumVisualStudioVersion = 10.0.40219.1
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "App", "App\\App.csproj", "${app}"
EndProject
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Lib", "Lib\\Lib.csproj", "${lib}"
EndProject
Global
\tGlobalSection(SolutionConfigurationPlatforms) = preSolution
\t\tDebug|Any CPU = Debug|Any CPU
\t\tDebug|x64 = Debug|x64
\t\tRelease|Any CPU = Release|Any CPU
\tEndGlobalSection
\tGlobalSection(ProjectConfigurationPlatforms) = postSolution
\t\t${app}.Debug|Any CPU.ActiveCfg = Debug|Any CPU
\t\t${app}.Debug|Any CPU.Build.0 = Debug|Any CPU
\t\t${app}.Debug|x64.ActiveCfg = Debug|x64
\t\t${app}.Debug|x64.Build.0 = Debug|x64
\t\t${app}.Release|Any CPU.ActiveCfg = Release|Any CPU
\t\t${app}.Release|Any CPU.Build.0 = Release|Any CPU
\t\t${lib}.Debug|Any CPU.ActiveCfg = Debug|Any CPU
\t\t${lib}.Debug|Any CPU.Build.0 = Debug|Any CPU
\t\t${lib}.Debug|x64.ActiveCfg = Debug|Any CPU
\t\t${lib}.Debug|x64.Build.0 = Debug|Any CPU
\t\t${lib}.Release|Any CPU.ActiveCfg = Release|Any CPU
\t\t${lib}.Release|Any CPU.Build.0 = Release|Any CPU
\tEndGlobalSection
EndGlobal
`));
  write('Lib/Lib.csproj', '\uFEFF' + crlf(`<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  ${common}
  <PropertyGroup>
    <Configuration Condition=" '$(Configuration)' == '' ">Debug</Configuration>
    <Platform Condition=" '$(Platform)' == '' ">AnyCPU</Platform>
    <ProjectGuid>${lib}</ProjectGuid>
    <OutputType>Library</OutputType>
    <AppDesignerFolder>Properties</AppDesignerFolder>
    <RootNamespace>Lib</RootNamespace>
    <AssemblyName>Lib</AssemblyName>
    <TargetFrameworkVersion>v4.8</TargetFrameworkVersion>
    <FileAlignment>512</FileAlignment>
    <Deterministic>true</Deterministic>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Debug|AnyCPU' ">
    <DebugSymbols>true</DebugSymbols>
    <DebugType>full</DebugType>
    <Optimize>false</Optimize>
    <OutputPath>bin\\Debug\\</OutputPath>
    <DefineConstants>DEBUG;TRACE</DefineConstants>
    <ErrorReport>prompt</ErrorReport>
    <WarningLevel>4</WarningLevel>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Release|AnyCPU' ">
    <DebugType>pdbonly</DebugType>
    <Optimize>true</Optimize>
    <OutputPath>bin\\Release\\</OutputPath>
    <DefineConstants>TRACE</DefineConstants>
    <ErrorReport>prompt</ErrorReport>
    <WarningLevel>4</WarningLevel>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="System" />
    <Reference Include="System.Core" />
    <Reference Include="System.Xml.Linq" />
    <Reference Include="System.Data.DataSetExtensions" />
    <Reference Include="Microsoft.CSharp" />
    <Reference Include="System.Data" />
    <Reference Include="System.Net.Http" />
    <Reference Include="System.Xml" />
  </ItemGroup>
  <ItemGroup>
    <Compile Include="Class1.cs" />
    <Compile Include="Properties\\AssemblyInfo.cs" />
  </ItemGroup>
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
</Project>`));
  write('Lib/Class1.cs', 'namespace Lib\r\n{\r\n    public class Class1\r\n    {\r\n    }\r\n}\r\n');
  write('Lib/Properties/AssemblyInfo.cs', 'using System.Reflection;\r\n\r\n[assembly: AssemblyTitle("Lib")]\r\n[assembly: AssemblyVersion("1.0.0.0")]\r\n');
  write('App/App.csproj', '\uFEFF' + crlf(`<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  ${common}
  <PropertyGroup>
    <Configuration Condition=" '$(Configuration)' == '' ">Debug</Configuration>
    <Platform Condition=" '$(Platform)' == '' ">AnyCPU</Platform>
    <ProjectGuid>${app}</ProjectGuid>
    <OutputType>Exe</OutputType>
    <RootNamespace>Contoso.App</RootNamespace>
    <AssemblyName>ContosoApp</AssemblyName>
    <TargetFrameworkVersion>v4.8</TargetFrameworkVersion>
    <FileAlignment>512</FileAlignment>
    <AutoGenerateBindingRedirects>true</AutoGenerateBindingRedirects>
    <!-- The icon of the application. -->
    <ApplicationIcon>App.ico</ApplicationIcon>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Debug|AnyCPU' ">
    <PlatformTarget>AnyCPU</PlatformTarget>
    <DebugSymbols>true</DebugSymbols>
    <DebugType>full</DebugType>
    <Optimize>false</Optimize>
    <OutputPath>bin\\Debug\\</OutputPath>
    <DefineConstants>DEBUG;TRACE;CLASSIC</DefineConstants>
    <ErrorReport>prompt</ErrorReport>
    <WarningLevel>4</WarningLevel>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Release|AnyCPU' ">
    <PlatformTarget>AnyCPU</PlatformTarget>
    <DebugType>pdbonly</DebugType>
    <Optimize>true</Optimize>
    <OutputPath>bin\\Release\\</OutputPath>
    <DefineConstants>TRACE;CLASSIC</DefineConstants>
    <ErrorReport>prompt</ErrorReport>
    <WarningLevel>4</WarningLevel>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
  </PropertyGroup>
  <PropertyGroup Condition="'$(Configuration)|$(Platform)' == 'Debug|x64'">
    <DebugSymbols>true</DebugSymbols>
    <OutputPath>bin\\x64\\Debug\\</OutputPath>
    <DefineConstants>DEBUG;TRACE;CLASSIC</DefineConstants>
    <DebugType>full</DebugType>
    <PlatformTarget>x64</PlatformTarget>
    <ErrorReport>prompt</ErrorReport>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="Contoso.Util">
      <HintPath>..\\ThirdParty\\Contoso.Util.dll</HintPath>
    </Reference>
    <Reference Include="Contoso.Gac" />
    <Reference Include="System" />
    <Reference Include="System.Configuration" />
    <Reference Include="System.Core" />
    <Reference Include="System.Xml.Linq" />
    <Reference Include="System.Data" />
    <Reference Include="System.Xml" />
  </ItemGroup>
  <ItemGroup>
    <Compile Include="..\\Shared\\SharedInfo.cs">
      <Link>Properties\\SharedInfo.cs</Link>
    </Compile>
    <Compile Include="Helpers\\Util.cs" />
    <Compile Include="Program.cs" />
    <Compile Include="Properties\\AssemblyInfo.cs" />
    <Compile Include="Strings.Designer.cs">
      <AutoGen>True</AutoGen>
      <DesignTime>True</DesignTime>
      <DependentUpon>Strings.resx</DependentUpon>
    </Compile>
  </ItemGroup>
  <ItemGroup>
    <EmbeddedResource Include="Strings.resx">
      <Generator>ResXFileCodeGenerator</Generator>
      <LastGenOutput>Strings.Designer.cs</LastGenOutput>
    </EmbeddedResource>
  </ItemGroup>
  <ItemGroup>
    <None Include="App.config" />
    <None Include="appsettings.json">
      <CopyToOutputDirectory>PreserveNewest</CopyToOutputDirectory>
    </None>
    <Content Include="App.ico" />
    <Content Include="readme.txt" />
  </ItemGroup>
  <ItemGroup>
    <Folder Include="Empty\\" />
    <Folder Include="Helpers\\" />
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="..\\Lib\\Lib.csproj">
      <Project>${lib}</Project>
      <Name>Lib</Name>
    </ProjectReference>
  </ItemGroup>
  <ItemGroup>
    <Service Include="{508349B6-6B84-4DF5-91F0-309BEEBAD82D}" />
  </ItemGroup>
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
  <PropertyGroup>
    <PostBuildEvent>echo built</PostBuildEvent>
  </PropertyGroup>
  <!-- To modify your build process, add your task inside one of the targets below and uncomment it. 
       Other similar extension points exist, see Microsoft.Common.targets.
  <Target Name="BeforeBuild">
  </Target>
  -->
  <Target Name="AfterBuild">
    <Message Text="Contoso built" Importance="high" />
  </Target>
</Project>`));
  write('App/Program.cs', 'namespace Contoso.App\r\n{\r\n    class Program\r\n    {\r\n        static void Main() { }\r\n    }\r\n}\r\n');
  write('App/Helpers/Util.cs', 'namespace Contoso.App.Helpers\r\n{\r\n    static class Util\r\n    {\r\n#if RELEASE\r\n        public const bool Release = true;\r\n#endif\r\n    }\r\n}\r\n');
  write('App/Properties/AssemblyInfo.cs', 'using System.Reflection;\r\n\r\n[assembly: AssemblyTitle("ContosoApp")]\r\n[assembly: AssemblyVersion("1.0.*")]\r\n');
  write('App/Strings.resx', '<?xml version="1.0" encoding="utf-8"?>\r\n<root>\r\n  <data name="Hello" xml:space="preserve">\r\n    <value>Hello</value>\r\n  </data>\r\n</root>\r\n');
  write('App/Strings.Designer.cs', 'namespace Contoso.App\r\n{\r\n    internal class Strings { }\r\n}\r\n');
  write('App/App.config', '<?xml version="1.0" encoding="utf-8" ?>\r\n<configuration />\r\n');
  write('App/appsettings.json', '{}\r\n');
  write('App/App.ico', Buffer.from([0, 0, 1, 0]));
  write('App/readme.txt', 'Contoso\r\n');
  // Files the project does not list.
  write('App/Old/Legacy.cs', 'class Legacy { }\r\n');
  write('App/Scratch.cs', 'class Scratch { }\r\n');
  write('App/docs/guide.md', '# Guide\r\n');
  fs.mkdirSync(file('App', 'Empty'), { recursive: true });
  write('Shared/SharedInfo.cs', '// Shared\r\n');
  write('ThirdParty/Contoso.Util.dll', Buffer.alloc(0));
  return { root, file, write, cleanup, solution: file('Classic.sln'), app: file('App', 'App.csproj'), lib: file('Lib', 'Lib.csproj') };
}

module.exports = { temporaryFolder, fixture, buildFixture, writeBuildProject, writeTestProject, legacyFixture, sdkConversionFixture, nupkg };
