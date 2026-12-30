const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Creates a temporary "Demo" solution (.sln or .slnx) with a dotnet new class library (Lib) and a hand-written
// App project in the "Sources/Applications" solution folder. App covers the tricky cases: UTF-8 BOM, CRLF line
// endings, an XML comment to preserve, a removed Compile item, an unrestorable package, and a linked file
// imported from a .targets file. The root folder name contains spaces and '&' on purpose.
function fixture(format) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Dr.Love & tests-'));
  const cleanup = () => fs.rmSync(root, { recursive: true });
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

module.exports = { fixture, buildFixture, writeBuildProject };
