// Regenerates the README / walkthrough screenshots (media/screenshots/*.png) from a real VS Code window (Windows only).
// It builds a demo "Aurora" solution (C#, F#, VB, C++ and xUnit projects), then starts VS Code with the extension and
// scripts/screenshots.host.js, which drives the UI and captures the window with scripts/capture-window.ps1.
// Usage: npm run compile; $env:VSCODE_EXECUTABLE_PATH = '<Code.exe>'; node scripts/screenshots.js
// Optional: DRLOVE_SCENES=explorer,properties (subset of scenes), DRLOVE_SCREENSHOTS=<folder> (default media/screenshots).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { downloadAndUnzipVSCode } = require('@vscode/test-electron');
const { createSolution, createCppProject, editSolution, shutdown } = require('../out/core/SolutionParser');

const repository = path.resolve(__dirname, '..');
const dotnet = (...args) => execFileSync('dotnet', args, { encoding: 'utf8' });

async function createDemo(root) {
  const framework = `net${dotnet('--version').split('.')[0]}.0`;
  const write = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content.replace(/^\n/, ''));
    return file;
  };
  write('README.md', '# Aurora\n\nDemo solution for MS Solution Manager.\n');
  write('Directory.Build.props', `
<Project>
  <PropertyGroup Condition="'$(MSBuildProjectExtension)' == '.csproj'">
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>
`);
  const core = write('src/Aurora.Core/Aurora.Core.csproj', `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
    <RootNamespace>Aurora.Core</RootNamespace>
  </PropertyGroup>
</Project>
`);
  write('src/Aurora.Core/Models/Customer.cs', 'namespace Aurora.Core.Models;\n\npublic record Customer(int Id, string Name, string Email);\n');
  write('src/Aurora.Core/Models/Order.cs', `
namespace Aurora.Core.Models;

public record OrderLine(string Product, int Quantity, decimal UnitPrice)
{
    public decimal Total => Quantity * UnitPrice;
}

public record Order(int Id, Customer Customer, IReadOnlyList<OrderLine> Lines)
{
    public decimal Total => Lines.Sum(line => line.Total);
}
`);
  write('src/Aurora.Core/Services/IOrderRepository.cs', `
using Aurora.Core.Models;

namespace Aurora.Core.Services;

public interface IOrderRepository
{
    IEnumerable<Order> GetOrders(int customerId);
}
`);
  write('src/Aurora.Core/Services/OrderService.cs', `
using Aurora.Core.Models;

namespace Aurora.Core.Services;

/// <summary>Computes order statistics for a customer.</summary>
public sealed class OrderService(IOrderRepository repository)
{
    public decimal TotalSpent(int customerId)
    {
        var orders = repository.GetOrders(customerId).ToList();
        var total = orders.Sum(order => order.Total);
        return Math.Round(total, 2);
    }

    public Order? LargestOrder(int customerId) =>
        repository.GetOrders(customerId).MaxBy(order => order.Total);
}
`);
  const app = write('src/Aurora.App/Aurora.App.csproj', `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>${framework}</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="..\\Aurora.Core\\Aurora.Core.csproj" />
  </ItemGroup>
  <ItemGroup>
    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
  </ItemGroup>
  <ItemGroup>
    <None Update="appsettings*.json" CopyToOutputDirectory="PreserveNewest" />
  </ItemGroup>
</Project>
`);
  write('src/Aurora.App/Program.cs', `
using Aurora.Core.Models;
using Aurora.Core.Services;
using Newtonsoft.Json;

var customer = new Customer(1, "Ada", "ada@example.com");
var repository = new MemoryRepository(customer);
var service = new OrderService(repository);
var retries = 3;

Console.WriteLine($"{customer.Name} spent {service.TotalSpent(customer.Id):C}");
Console.WriteLine(JsonConvert.SerializeObject(service.LargestOrder(customer.Id), Formatting.Indented));

sealed class MemoryRepository(Customer customer) : IOrderRepository
{
    public IEnumerable<Order> GetOrders(int customerId) =>
    [
        new(1, customer, [new("Keyboard", 1, 89.90m), new("Mouse", 2, 24.50m)]),
        new(2, customer, [new("Monitor", 1, 279.00m)])
    ];
}
`);
  write('src/Aurora.App/appsettings.json', '{\n  "Logging": { "LogLevel": { "Default": "Information" } }\n}\n');
  write('src/Aurora.App/appsettings.Development.json', '{\n  "Logging": { "LogLevel": { "Default": "Debug" } }\n}\n');
  write('src/Aurora.App/Properties/launchSettings.json', `
{
  "profiles": {
    "Aurora.App": { "commandName": "Project", "environmentVariables": { "DOTNET_ENVIRONMENT": "Development" } },
    "Production": { "commandName": "Project", "commandLineArgs": "--quiet", "environmentVariables": { "DOTNET_ENVIRONMENT": "Production" } }
  }
}
`);
  const analytics = write('src/Aurora.Analytics/Aurora.Analytics.fsproj', `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <Compile Include="Statistics.fs" />
  </ItemGroup>
</Project>
`);
  write('src/Aurora.Analytics/Statistics.fs', 'module Aurora.Analytics.Statistics\n\nlet average (values: decimal list) =\n    if values.IsEmpty then 0m else List.average values\n');
  const legacy = write('src/Aurora.Legacy/Aurora.Legacy.vbproj', `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
    <RootNamespace>Aurora.Legacy</RootNamespace>
  </PropertyGroup>
</Project>
`);
  write('src/Aurora.Legacy/InvoicePrinter.vb', 'Public Class InvoicePrinter\n    Public Function Header(number As Integer) As String\n        Return $"Invoice #{number}"\n    End Function\nEnd Class\n');
  const tests = write('tests/Aurora.Tests/Aurora.Tests.csproj', `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
    <IsTestProject>true</IsTestProject>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.14.1" />
    <PackageReference Include="xunit" Version="2.9.3" />
    <PackageReference Include="xunit.runner.visualstudio" Version="3.1.4" />
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="..\\..\\src\\Aurora.Core\\Aurora.Core.csproj" />
  </ItemGroup>
</Project>
`);
  write('tests/Aurora.Tests/OrderServiceTests.cs', `
using Aurora.Core.Models;
using Aurora.Core.Services;
using Xunit;

namespace Aurora.Tests;

public class OrderServiceTests
{
    [Fact]
    public void TotalSpent_IsRounded() => Assert.Equal(0m, new OrderService(new Empty()).TotalSpent(1));

    private sealed class Empty : IOrderRepository
    {
        public IEnumerable<Order> GetOrders(int customerId) => [];
    }
}
`);

  const solution = path.join(root, 'Aurora.slnx');
  await createSolution(solution);
  for (const name of ['src', 'tests', 'native', 'Solution Items']) await editSolution(solution, { action: 'addFolder', name });
  await editSolution(solution, { action: 'addProjects', files: [app, core, analytics, legacy], folder: '/src/' });
  await editSolution(solution, { action: 'addProjects', files: [tests], folder: '/tests/' });
  await editSolution(solution, { action: 'addSolutionItems', files: [path.join(root, 'README.md'), path.join(root, 'Directory.Build.props')], folder: '/Solution Items/' });
  if (process.platform === 'win32') {
    const engine = path.join(root, 'native', 'Aurora.Engine', 'Aurora.Engine.vcxproj');
    await createCppProject(solution, engine, 'static', ['x64']);
    await editSolution(solution, { action: 'addProjects', files: [engine], folder: '/native/' });
  }
  for (const project of [app, core, analytics, legacy, tests]) dotnet('restore', project, '--nologo', '-v', 'q');
  return solution;
}

// A short neutral root (C:\SolutionManagerDemo) keeps the user profile path out of the captured build output.
// An existing non-empty folder is never reused: fall back to a unique temp folder instead.
function demoWorkspace() {
  const neutral = path.join(path.parse(os.tmpdir()).root, 'SolutionManagerDemo');
  try {
    if (fs.existsSync(neutral) && fs.readdirSync(neutral).length) throw new Error('in use');
    fs.mkdirSync(neutral, { recursive: true });
    return neutral;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'SolutionManager-Demo-'));
  }
}

async function main() {
  const workspace = demoWorkspace();
  const root = path.join(workspace, 'Aurora');
  try {
    await createDemo(root);
    shutdown();
    const executable = process.env.VSCODE_EXECUTABLE_PATH || await downloadAndUnzipVSCode();
    const profile = path.join(repository, '.vscode-test', 'user-screenshots');
    const settings = path.join(profile, 'User', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    // Clean, reproducible look: default dark theme, no AI features, no minimap, no startup editor.
    fs.writeFileSync(settings, JSON.stringify({
      'workbench.colorTheme': 'Default Dark Modern', 'workbench.startupEditor': 'none', 'chat.disableAIFeatures': true,
      'workbench.welcomePage.walkthroughs.openOnInstall': false, 'git.enabled': false, 'editor.minimap.enabled': false,
      'workbench.tips.enabled': false, 'window.zoomLevel': 0, 'window.restoreWindows': 'none',
      'extensions.autoCheckUpdates': false, 'extensions.autoUpdate': false, 'telemetry.telemetryLevel': 'off'
    }, null, 2));
    // --disable-gpu: software rendering keeps PrintWindow captures reliable.
    execFileSync(executable, [
      root, '--disable-workspace-trust', '--disable-extensions', '--disable-gpu', '--skip-welcome', '--skip-release-notes',
      '--disable-updates', '--disable-telemetry',
      `--user-data-dir=${profile}`, `--extensions-dir=${path.join(repository, '.vscode-test', 'extensions-screenshots')}`,
      `--extensionDevelopmentPath=${repository}`, `--extensionTestsPath=${path.join(__dirname, 'screenshots.host.js')}`
    ], { stdio: 'inherit', timeout: 900000, env: { ...process.env, DRLOVE_DEMO_ROOT: root, DRLOVE_SCREENSHOTS: process.env.DRLOVE_SCREENSHOTS || path.join(repository, 'media', 'screenshots') } });
  } finally {
    shutdown();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
