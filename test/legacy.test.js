const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { legacyFixture, sdkConversionFixture, nupkg, temporaryFolder } = require('./fixture');

// Packages restored by these tests go to a temporary global packages folder, never to the user's NuGet cache.
const globalPackages = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-nuget-'));
process.env.NUGET_PACKAGES = globalPackages;

const { build, evaluateProject, evaluateProperties, shutdown } = require('../out/core/SolutionParser');
const { parseBuildLine } = require('../out/core/BuildOutput');
const { analyzePackagesConfig, migratePackagesConfig } = require('../out/core/PackagesConfig');
const { analyzeCentralPackages, migrateCentralPackages } = require('../out/core/CentralPackages');
const { analyzeSdkConversion, convertToSdk } = require('../out/core/SdkConversion');

test.after(() => {
  shutdown();
  fs.rmSync(globalPackages, { recursive: true, force: true });
});

// Legacy .NET Framework projects using packages.config, on temporary copies (see legacyFixture): Visual Studio's
// "Migrate packages.config to PackageReference..." rules, the project file edits and their rollback, and real restores.

test('packages.config analysis: top-level and transitive packages, promotions and compatibility issues', async t => {
  const { solution, project, file, cleanup } = legacyFixture({ missing: true });
  t.after(cleanup);
  const analysis = await analyzePackagesConfig(solution, project);
  assert.equal(analysis.supported, true);
  assert.equal(analysis.file, file('LegacyApp', 'packages.config'));
  assert.equal(analysis.packagesFolder, file('packages'));
  assert.equal(analysis.framework, 'net472');
  const byId = Object.fromEntries(analysis.packages.map(p => [p.id, p]));
  // Contoso.Core uses its .NETFramework4.5 group, the nearest to net472, rather than its .NETStandard2.0 group.
  assert.deepEqual(byId['Contoso.Core'].dependencies, ['Contoso.Base', 'Contoso.Build']);
  assert.equal(byId['Contoso.Core'].topLevel, true);
  assert.equal(byId['Contoso.Core'].allowedVersions, '[1.0,2.0)');
  assert.deepEqual(byId['Contoso.Base'].dependants, ['Contoso.Core']);
  assert.deepEqual([byId['Contoso.Base'].topLevel, byId['Contoso.Base'].installAsTopLevel], [false, false]);
  assert.deepEqual(byId['Contoso.Base'].issues.map(i => i.code), ['NU5101']);
  assert.match(byId['Contoso.Base'].issues[0].message, /'lib\\Contoso\.Base\.dll'/);
  // A dependency with build assets is still installed as a top-level package.
  assert.deepEqual([byId['Contoso.Build'].topLevel, byId['Contoso.Build'].installAsTopLevel], [false, true]);
  assert.deepEqual([byId['Contoso.Analyzers'].developmentDependency, byId['Contoso.Analyzers'].installAsTopLevel], [true, true]);
  assert.deepEqual(byId['Contoso.Web'].issues.map(i => i.code).sort(), ['NU5120', 'NU5121', 'NU5122']);
  assert.ok(byId['Contoso.Web'].issues.some(i => i.message.includes("'content\\web.config.install.xdt'")));
  // A package missing from the packages folder is reported and kept as a top-level package.
  assert.deepEqual([byId['Missing.Package'].found, byId['Missing.Package'].installAsTopLevel], [false, true]);
  assert.deepEqual(byId['Missing.Package'].issues.map(i => i.code), ['NU5500']);
});

test('packages.config migration: project file, backup, report and MSBuild evaluation', async t => {
  const { solution, project, file, cleanup } = legacyFixture();
  t.after(cleanup);
  const original = fs.readFileSync(project);
  const config = fs.readFileSync(file('LegacyApp', 'packages.config'));
  const analysis = await analyzePackagesConfig(solution, project);
  const topLevel = analysis.packages.filter(p => p.installAsTopLevel).map(p => p.id);
  assert.deepEqual(topLevel, ['Contoso.Analyzers', 'Contoso.Build', 'Contoso.Core', 'Contoso.Web']);
  const result = await migratePackagesConfig(solution, project, topLevel);
  assert.deepEqual(result.transitive, ['Contoso.Base']);
  assert.deepEqual(result.removed, { references: 2, analyzers: 1, imports: 2, checks: 2, items: 1 });
  assert.equal(result.added, 4);

  assert.equal(path.dirname(path.dirname(result.backup)), file('MigrationBackup'));
  assert.equal(path.basename(result.backup), 'LegacyApp');
  assert.deepEqual(fs.readFileSync(path.join(result.backup, 'LegacyApp.csproj')), original);
  assert.deepEqual(fs.readFileSync(path.join(result.backup, 'packages.config')), config);
  assert.ok(!fs.existsSync(file('LegacyApp', 'packages.config')));

  const xml = fs.readFileSync(project, 'utf8');
  assert.ok(xml.startsWith('\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n'));
  assert.doesNotMatch(xml, /[^\r]\n/, 'CRLF line endings are kept');
  assert.doesNotMatch(xml, /packages\\|HintPath|<Analyzer|EnsureNuGetPackageBuildImports|packages\.config|Contoso\.Base/);
  assert.match(xml, /<Content Include="Scripts\\contoso\.js" \/>/);
  assert.match(xml, /<Reference Include="System" \/>/);
  assert.match(xml, /<None Include="App\.config" \/>/);
  assert.match(xml, /<Import Project="\$\(MSBuildToolsPath\)\\Microsoft\.CSharp\.targets" \/>\r\n<\/Project>$/);
  assert.match(xml, /<\/ItemGroup>\r\n  <ItemGroup>\r\n    <PackageReference Include="Contoso\.Analyzers">\r\n      <Version>3\.0\.0<\/Version>\r\n      <PrivateAssets>all<\/PrivateAssets>\r\n      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive<\/IncludeAssets>\r\n    <\/PackageReference>\r\n/);
  assert.match(xml, /<PackageReference Include="Contoso\.Core">\r\n      <Version>1\.0\.0<\/Version>\r\n    <\/PackageReference>/);

  const evaluation = await evaluateProject(solution, project);
  assert.deepEqual(evaluation.references.filter(r => r.kind === 'PackageReference').map(r => `${r.name} ${r.version}`).sort(),
    ['Contoso.Analyzers 3.0.0', 'Contoso.Build 2.1.0', 'Contoso.Core 1.0.0', 'Contoso.Web 1.2.0']);

  const report = fs.readFileSync(result.report, 'utf8');
  assert.equal(result.report, path.join(result.backup, 'NuGetUpgradeLog.md'));
  assert.match(report, /^# NuGet migration report: LegacyApp\n/);
  assert.match(report, /\| Contoso\.Build \| 2\.1\.0 \| dependency of Contoso\.Core \|/);
  assert.match(report, /\| Contoso\.Analyzers \| 3\.0\.0 \| development dependency \(PrivateAssets=all\) \|/);
  assert.match(report, /\| Contoso\.Base \| 1\.0\.0 \| Contoso\.Core \|/);
  assert.match(report, /\*\*Contoso\.Web 1\.2\.0\*\*: NU5120 install\.ps1 script will be ignored/);
  assert.match(report, /\*\*Contoso\.Core 1\.0\.0\*\*: allowedVersions "\[1\.0,2\.0\)" is not supported by PackageReference/);
  assert.match(report, /EnsureNuGetPackageBuildImports checks removed: 2\n/);
});

test('packages.config migration is undone when MSBuild rejects it, and refused for C++ projects', async t => {
  const { solution, project, file, write, cleanup } = legacyFixture({ native: true });
  t.after(cleanup);
  // Removing every PackageReference in Directory.Build.targets hides the result of the migration from MSBuild.
  write('LegacyApp/Directory.Build.targets', '<Project><ItemGroup><PackageReference Remove="@(PackageReference)" /></ItemGroup></Project>');
  const original = fs.readFileSync(project);
  await assert.rejects(migratePackagesConfig(solution, project, ['Contoso.Core']), /MSBuild does not see the new package references \(Contoso\.Core\)/);
  assert.deepEqual(fs.readFileSync(project), original);
  assert.ok(fs.existsSync(file('LegacyApp', 'packages.config')));
  assert.ok(!fs.existsSync(file('MigrationBackup')));
  await assert.rejects(migratePackagesConfig(solution, project, ['Unknown.Package']), /Unknown\.Package is not listed in packages\.config/);

  const native = file('Native', 'Native.vcxproj');
  const analysis = await analyzePackagesConfig(solution, native);
  assert.equal(analysis.supported, false);
  assert.match(analysis.reason, /C\+\+/);
  await assert.rejects(migratePackagesConfig(solution, native, ['Contoso.Native']), /C\+\+/);
  assert.ok(fs.existsSync(file('Native', 'packages.config')));
});

// Restore uses RestorePackagesConfig=true for packages.config projects, like Visual Studio's package restore. NuGet only
// supports it in Visual Studio MSBuild: when dotnet restores (no Visual Studio, Linux, macOS), a warning says why
// nothing is restored, and the packages folder is then laid out as Visual Studio would to go on with the migration.
test('packages.config restore, migration, then PackageReference restore from a local feed', async t => {
  const { root, solution, project, file, packages, cleanup } = legacyFixture({ restored: false, feed: true });
  t.after(cleanup);
  const lines = [];
  const restore = () => build(solution, project, 'Restore', {}, line => lines.push(line), new AbortController().signal);
  assert.equal(await restore(), 0, lines.join('\n'));
  const command = lines.find(line => line.includes('-property:RestorePackagesConfig=true'));
  assert.ok(command, lines.join('\n'));
  const warning = lines.map(line => parseBuildLine(line, project)).find(problem => problem?.code === 'MS0002');
  assert.equal(!!warning, /[\\/]dotnet(\.exe)?\s/i.test(command), lines.join('\n'));
  if (warning) {
    assert.deepEqual([warning.severity, path.normalize(warning.file)], ['warning', project]);
    assert.match(warning.message, /PackageReference/);
    assert.ok(!fs.existsSync(file('packages')), 'dotnet restored packages.config packages');
    legacyFixture({ restored: true, feed: true, root });
  }
  for (const p of packages)
    assert.ok(fs.existsSync(file('packages', `${p.id}.${p.version}`, `${p.id}.${p.version}.nupkg`)), `${p.id} restored\n${lines.join('\n')}`);

  const analysis = await analyzePackagesConfig(solution, project);
  assert.ok(analysis.packages.every(p => p.found));
  await migratePackagesConfig(solution, project, analysis.packages.filter(p => p.installAsTopLevel).map(p => p.id));
  lines.length = 0;
  assert.equal(await restore(), 0, lines.join('\n'));
  assert.ok(!lines.some(line => line.includes('RestorePackagesConfig')), lines.join('\n'));

  // project.assets.json resolves the top-level packages and the transitive Contoso.Base.
  const evaluation = await evaluateProject(solution, project);
  assert.deepEqual(evaluation.packages.map(p => `${p.name}/${p.version}`).sort(),
    ['Contoso.Analyzers/3.0.0', 'Contoso.Base/1.0.0', 'Contoso.Build/2.1.0', 'Contoso.Core/1.0.0', 'Contoso.Web/1.2.0']);
  assert.ok(!evaluation.issues.some(i => /not restored/.test(i.message)), JSON.stringify(evaluation.issues));
  // The build assets of Contoso.Build (installed as top-level) are imported through the props generated by restore.
  const properties = await evaluateProperties(solution, project, {}, ['ContosoBuild']);
  assert.equal(properties.properties.ContosoBuild, 'imported');
});

// ===== Central Package Management =====
// A temporary solution whose projects write their package versions in several ways: attribute and element forms, a
// package for another target framework, a version from a property, a pre-release, a version in Directory.Build.props,
// a floating version (refused by Central Package Management), a packages.config project and a project of the folder
// that is not part of the solution. The projects target the installed SDK's framework; their packages come from a local
// package source (NuGet.config).
const framework = `net${execFileSync('dotnet', ['--version'], { encoding: 'utf8' }).split('.')[0]}.0`;
function centralFixture() {
  const root = temporaryFolder('MS.Solution cpm-');
  const file = (...parts) => path.join(root, ...parts);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  const project = (items, properties = '') => `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>${properties}
  </PropertyGroup>
  <ItemGroup>
${items}
  </ItemGroup>
</Project>
`;
  write('Demo.slnx', ['<Solution>', ...['A', 'B', 'C', 'D', 'Old'].map(name => `  <Project Path="${name}/${name}.csproj" />`), '</Solution>', ''].join('\n'));
  write('Directory.Build.props', '<Project>\n  <ItemGroup>\n    <PackageReference Include="Contoso.Analyzers" Version="1.0.0" PrivateAssets="all" />\n  </ItemGroup>\n</Project>\n');
  write('A/A.csproj', '\uFEFF' + `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Contoso.Json" Version="12.0.1" />
    <PackageReference Include="Contoso.Http">
      <Version>2.0.0</Version>
    </PackageReference>
  </ItemGroup>
  <ItemGroup Condition="'$(TargetFramework)' == 'net48'">
    <PackageReference Include="Contoso.Legacy" Version="1.0.0" />
  </ItemGroup>
</Project>
`.replaceAll('\n', '\r\n'));
  write('B/B.csproj', project('    <PackageReference Include="Contoso.Json" Version="13.0.3" />\n    <PackageReference Include="Contoso.Http" Version="2.0.0-rc.1" />'));
  write('C/C.csproj', project('    <PackageReference Include="Contoso.Json" Version="$(JsonVersion)" />', '\n    <JsonVersion>11.0.0</JsonVersion>'));
  // D has its own Directory.Build.props, without the analyzers.
  write('D/Directory.Build.props', '<Project />\n');
  write('D/D.csproj', project('    <PackageReference Include="Contoso.Preview" Version="1.*" />'));
  write('Old/Old.csproj', project(''));
  write('Old/packages.config', '<?xml version="1.0" encoding="utf-8"?>\n<packages />\n');
  write('Tools/Tool.csproj', project(''));
  for (const [id, versions] of Object.entries({ 'Contoso.Analyzers': ['1.0.0'], 'Contoso.Http': ['2.0.0', '2.0.0-rc.1'],
    'Contoso.Json': ['11.0.0', '12.0.1', '13.0.3'], 'Contoso.Legacy': ['1.0.0'], 'Contoso.Preview': ['1.0.0'] }))
    for (const version of versions) write(`feed/${id}.${version}.nupkg`, nupkg({ id, version, files: {} }));
  write('NuGet.config', '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <clear />\n    <add key="local" value="feed" />\n  </packageSources>\n</configuration>\n');
  return { root, file, write, solution: file('Demo.slnx'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const packageVersions = async (solution, project) => (await evaluateProject(solution, project)).references
  .filter(r => r.kind === 'PackageReference').map(r => `${r.name} ${r.version}`).sort();

test('Central Package Management analysis: versions, statuses, opt-outs and projects outside the solution', async t => {
  const { solution, file, cleanup } = centralFixture();
  t.after(cleanup);
  const analysis = await analyzeCentralPackages(solution);
  assert.deepEqual(analysis.projects.map(p => `${p.name} ${p.status}`), ['A migrate', 'B migrate', 'C migrate', 'D skip', 'Old skip']);
  const byName = Object.fromEntries(analysis.projects.map(p => [p.name, p]));
  const props = file('Directory.Packages.props');
  assert.equal(byName.A.props, props);
  // Contoso.Legacy only applies to net48: its written version is used.
  assert.deepEqual(byName.A.packages.map(p => `${p.id} ${p.version} → ${p.highest}${p.upgraded ? ' upgraded' : ''}`).sort(), [
    'Contoso.Analyzers 1.0.0 → 1.0.0', 'Contoso.Http 2.0.0 → 2.0.0', 'Contoso.Json 12.0.1 → 13.0.3 upgraded', 'Contoso.Legacy 1.0.0 → 1.0.0']);
  assert.deepEqual(byName.C.packages.find(p => p.id === 'Contoso.Json'),
    { id: 'Contoso.Json', version: '11.0.0', highest: '13.0.3', central: '13.0.3', upgraded: true, overridden: true });
  // A release comes after its pre-releases.
  assert.deepEqual(byName.B.packages.find(p => p.id === 'Contoso.Http'),
    { id: 'Contoso.Http', version: '2.0.0-rc.1', highest: '2.0.0', central: '2.0.0', upgraded: true, overridden: true });
  assert.match(byName.D.reason, /floating version 1\.\*/);
  assert.equal(byName.D.optOut, true);
  assert.match(byName.Old.reason, /packages\.config/);
  assert.equal(byName.Old.optOut, false);
  const json = analysis.packages.find(p => p.id === 'Contoso.Json');
  assert.deepEqual([json.highest, json.central, json.existing, [...json.versions].sort(), json.raised],
    ['13.0.3', '13.0.3', null, ['11.0.0', '12.0.1', '13.0.3'], false]);
  assert.deepEqual(analysis.props, [{ path: props, exists: false, outside: [file('Tools', 'Tool.csproj')] }]);
  assert.deepEqual([...analysis.modified].sort(), [props, file('A', 'A.csproj'), file('B', 'B.csproj'), file('C', 'C.csproj'),
    file('D', 'D.csproj'), file('Directory.Build.props')].sort());
  assert.equal(analysis.canOverride, true);
});

test('Central Package Management migration with the highest versions: files, opt-out, backup, report and MSBuild', async t => {
  const { solution, file, cleanup } = centralFixture();
  t.after(cleanup);
  const names = ['A/A.csproj', 'B/B.csproj', 'C/C.csproj', 'D/D.csproj', 'Directory.Build.props'];
  const originals = names.map(name => fs.readFileSync(file(name)));
  const old = fs.readFileSync(file('Old', 'Old.csproj'));
  const result = await migrateCentralPackages(solution, 'highest');
  const props = file('Directory.Packages.props');
  assert.deepEqual(result.created, [props]);
  assert.deepEqual(result.migrated, [file('A', 'A.csproj'), file('B', 'B.csproj'), file('C', 'C.csproj')]);
  assert.deepEqual(result.optedOut, [file('D', 'D.csproj')]);
  assert.equal(fs.readFileSync(props, 'utf8'), ['<Project>', '  <PropertyGroup>',
    '    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>', '  </PropertyGroup>', '  <ItemGroup>',
    '    <PackageVersion Include="Contoso.Analyzers" Version="1.0.0" />', '    <PackageVersion Include="Contoso.Http" Version="2.0.0" />',
    '    <PackageVersion Include="Contoso.Json" Version="13.0.3" />', '    <PackageVersion Include="Contoso.Legacy" Version="1.0.0" />',
    '  </ItemGroup>', '</Project>', ''].join(os.EOL));
  const a = fs.readFileSync(file('A', 'A.csproj'), 'utf8');
  assert.ok(a.startsWith('\uFEFF<Project Sdk="Microsoft.NET.Sdk">\r\n'), 'the BOM is kept');
  assert.doesNotMatch(a, /[^\r]\n/, 'CRLF line endings are kept');
  assert.match(a, /\r\n    <PackageReference Include="Contoso\.Json" \/>\r\n    <PackageReference Include="Contoso\.Http" \/>\r\n  <\/ItemGroup>/);
  assert.match(a, /<PackageReference Include="Contoso\.Legacy" \/>/);
  assert.match(fs.readFileSync(file('B', 'B.csproj'), 'utf8'), /<PackageReference Include="Contoso\.Json" \/>\n    <PackageReference Include="Contoso\.Http" \/>\n/);
  assert.match(fs.readFileSync(file('C', 'C.csproj'), 'utf8'), /<PackageReference Include="Contoso\.Json" \/>/);
  assert.match(fs.readFileSync(file('Directory.Build.props'), 'utf8'), /<PackageReference Include="Contoso\.Analyzers" PrivateAssets="all" \/>/);
  // D cannot be migrated: it keeps its version and opts out.
  const d = fs.readFileSync(file('D', 'D.csproj'), 'utf8');
  assert.ok(d.includes(`<TargetFramework>${framework}</TargetFramework>\n    <ManagePackageVersionsCentrally>false</ManagePackageVersionsCentrally>\n`), d);
  assert.match(d, /<PackageReference Include="Contoso\.Preview" Version="1\.\*" \/>/);
  assert.deepEqual(fs.readFileSync(file('Old', 'Old.csproj')), old);

  assert.equal(path.dirname(result.backup), file('MigrationBackup'));
  names.forEach((name, index) => assert.deepEqual(fs.readFileSync(path.join(result.backup, name)), originals[index], name));
  // MSBuild sees the central versions, shown in Solution Explorer like Visual Studio does.
  assert.deepEqual(await packageVersions(solution, file('A', 'A.csproj')), ['Contoso.Analyzers 1.0.0', 'Contoso.Http 2.0.0', 'Contoso.Json 13.0.3']);
  assert.deepEqual(await packageVersions(solution, file('B', 'B.csproj')), ['Contoso.Analyzers 1.0.0', 'Contoso.Http 2.0.0', 'Contoso.Json 13.0.3']);
  assert.deepEqual(await packageVersions(solution, file('C', 'C.csproj')), ['Contoso.Analyzers 1.0.0', 'Contoso.Json 13.0.3']);
  assert.deepEqual(await packageVersions(solution, file('D', 'D.csproj')), ['Contoso.Preview 1.*']);
  // NuGet accepts the result (no NU1008, NU1010...): the solution restores the central versions from the local source.
  const lines = [];
  assert.equal(await build(solution, undefined, 'Restore', {}, line => lines.push(line), new AbortController().signal), 0, lines.join('\n'));
  assert.ok(!lines.some(line => /\bNU1\d{3}\b/.test(line)), lines.join('\n'));
  const assets = name => Object.keys(JSON.parse(fs.readFileSync(file(name, 'obj', 'project.assets.json'), 'utf8')).libraries).sort();
  assert.deepEqual(assets('A'), ['Contoso.Analyzers/1.0.0', 'Contoso.Http/2.0.0', 'Contoso.Json/13.0.3']);
  assert.deepEqual(assets('C'), ['Contoso.Analyzers/1.0.0', 'Contoso.Json/13.0.3']);
  assert.deepEqual(assets('D'), ['Contoso.Preview/1.0.0']);

  const report = fs.readFileSync(result.report, 'utf8');
  assert.equal(result.report, path.join(result.backup, 'CentralPackageManagement.md'));
  assert.match(report, /^# Central Package Management migration: Demo\.slnx\n/);
  assert.match(report, /\| Contoso\.Json \| 13\.0\.3 \| Directory\.Packages\.props \| 12\.0\.1, 13\.0\.3, 11\.0\.0 \|/);
  assert.match(report, /\| A \| Contoso\.Json \| 12\.0\.1 \| 13\.0\.3 \|/);
  assert.match(report, /- \*\*D\*\*: .*floating version 1\.\*.* ManagePackageVersionsCentrally=false was added to keep its package versions\./);
  assert.match(report, /- \*\*Old\*\*: The project uses packages\.config/);

  const again = await analyzeCentralPackages(solution);
  assert.deepEqual(again.projects.map(p => `${p.name} ${p.status}`), ['A current', 'B current', 'C current', 'D skip', 'Old skip']);
  assert.match(again.projects[3].reason, /disabled in the project/);
});

test('Central Package Management migration keeping the project versions in an existing Directory.Packages.props', async t => {
  const { solution, file, write, cleanup } = centralFixture();
  t.after(cleanup);
  write('Directory.Packages.props', ['\uFEFF<Project>', '  <PropertyGroup>', '    <ManagePackageVersionsCentrally>false</ManagePackageVersionsCentrally>',
    '  </PropertyGroup>', '  <ItemGroup>', '    <PackageVersion Include="Contoso.Json" Version="12.0.1" />', '  </ItemGroup>', '</Project>', ''].join('\r\n'));
  const analysis = await analyzeCentralPackages(solution);
  const json = analysis.packages.find(p => p.id === 'Contoso.Json');
  assert.deepEqual([json.existing, json.central, json.highest, json.raised], ['12.0.1', '12.0.1', '13.0.3', true]);
  assert.deepEqual(analysis.props.map(p => p.exists), [true]);

  const result = await migrateCentralPackages(solution, 'override');
  assert.deepEqual(result.created, []);
  // The central version of Contoso.Json is kept; the new packages are added in alphabetical order.
  assert.equal(fs.readFileSync(file('Directory.Packages.props'), 'utf8'), ['\uFEFF<Project>', '  <PropertyGroup>',
    '    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>', '  </PropertyGroup>', '  <ItemGroup>',
    '    <PackageVersion Include="Contoso.Analyzers" Version="1.0.0" />', '    <PackageVersion Include="Contoso.Http" Version="2.0.0" />',
    '    <PackageVersion Include="Contoso.Json" Version="12.0.1" />', '    <PackageVersion Include="Contoso.Legacy" Version="1.0.0" />',
    '  </ItemGroup>', '</Project>', ''].join('\r\n'));
  assert.match(fs.readFileSync(file('A', 'A.csproj'), 'utf8'), /<PackageReference Include="Contoso\.Json" \/>/);
  const b = fs.readFileSync(file('B', 'B.csproj'), 'utf8');
  assert.match(b, /<PackageReference Include="Contoso\.Json" VersionOverride="13\.0\.3" \/>/);
  assert.match(b, /<PackageReference Include="Contoso\.Http" VersionOverride="2\.0\.0-rc\.1" \/>/);
  // A computed version stays computed.
  assert.match(fs.readFileSync(file('C', 'C.csproj'), 'utf8'), /<PackageReference Include="Contoso\.Json" VersionOverride="\$\(JsonVersion\)" \/>/);
  assert.ok(fs.existsSync(path.join(result.backup, 'Directory.Packages.props')));
  assert.deepEqual(await packageVersions(solution, file('A', 'A.csproj')), ['Contoso.Analyzers 1.0.0', 'Contoso.Http 2.0.0', 'Contoso.Json 12.0.1']);
  assert.deepEqual(await packageVersions(solution, file('B', 'B.csproj')), ['Contoso.Analyzers 1.0.0', 'Contoso.Http 2.0.0-rc.1', 'Contoso.Json 13.0.3']);
  assert.deepEqual(await packageVersions(solution, file('C', 'C.csproj')), ['Contoso.Analyzers 1.0.0', 'Contoso.Json 11.0.0']);
});

test('Central Package Management migration is undone when MSBuild does not see the central versions', async t => {
  const { solution, file, write, cleanup } = centralFixture();
  t.after(cleanup);
  // Removing every PackageVersion item in Directory.Build.targets hides the central versions from MSBuild.
  write('Directory.Build.targets', '<Project>\n  <ItemGroup>\n    <PackageVersion Remove="@(PackageVersion)" />\n  </ItemGroup>\n</Project>\n');
  const names = ['A/A.csproj', 'B/B.csproj', 'C/C.csproj', 'D/D.csproj', 'Directory.Build.props'];
  const originals = names.map(name => fs.readFileSync(file(name)));
  await assert.rejects(migrateCentralPackages(solution, 'highest'), /no PackageVersion for Contoso\.\w+ \(NU1010\); the migration was undone/);
  assert.deepEqual(names.map(name => fs.readFileSync(file(name))), originals);
  assert.ok(!fs.existsSync(file('Directory.Packages.props')));
  assert.ok(!fs.existsSync(file('MigrationBackup')));
  await assert.rejects(migrateCentralPackages(solution, 'newest'), /Unknown migration mode "newest"/);
});

// Conversion of legacy C# projects to SDK-style projects, on temporary copies of Visual Studio 2019 templates (see
// sdkConversionFixture): the smallest project file that MSBuild evaluates like the legacy one, the backup, the report
// and the rollback.

const crlf = text => text.replace(/\n/g, '\r\n');

test('SDK-style conversion analysis: SDK defaults, wildcard items, implicit references and explicit SDK imports', async t => {
  const { solution, app, lib, cleanup } = sdkConversionFixture();
  t.after(cleanup);
  const library = await analyzeSdkConversion(solution, lib);
  assert.deepEqual([library.supported, library.framework, library.configurations], [true, 'net48', ['Debug|AnyCPU', 'Release|AnyCPU']]);
  assert.equal(library.text, crlf(`<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net48</TargetFramework>
    <AppendTargetFrameworkToOutputPath>false</AppendTargetFrameworkToOutputPath>
    <GenerateAssemblyInfo>false</GenerateAssemblyInfo>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Debug|AnyCPU' ">
    <DebugType>full</DebugType>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Release|AnyCPU' ">
    <DebugType>pdbonly</DebugType>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="System.Data.DataSetExtensions" />
    <Reference Include="Microsoft.CSharp" />
    <Reference Include="System.Net.Http" />
  </ItemGroup>
</Project>
`));
  assert.ok(library.changes.includes('Removed properties that the .NET SDK sets to the same values: OutputType, AppDesignerFolder, RootNamespace, AssemblyName, FileAlignment, Deterministic, DebugSymbols, Optimize, OutputPath, DefineConstants, ErrorReport, WarningLevel.'));
  assert.ok(library.changes.includes('Removed the references that the .NET SDK adds implicitly: System, System.Core, System.Xml.Linq, System.Data, System.Xml.'));
  assert.deepEqual(library.warnings, []);

  const application = await analyzeSdkConversion(solution, app);
  assert.deepEqual([application.supported, application.configurations], [true, ['Debug|AnyCPU', 'Release|AnyCPU', 'Debug|x64']]);
  // Files the project did not list are removed from the SDK wildcards, the linked file stays, generated code keeps its
  // metadata; the post-build event and the AfterBuild target stay after the SDK targets.
  assert.equal(application.text, crlf(`<Project>
  <Import Project="Sdk.props" Sdk="Microsoft.NET.Sdk" />
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <RootNamespace>Contoso.App</RootNamespace>
    <AssemblyName>ContosoApp</AssemblyName>
    <TargetFramework>net48</TargetFramework>
    <!-- The icon of the application. -->
    <ApplicationIcon>App.ico</ApplicationIcon>
    <AppendTargetFrameworkToOutputPath>false</AppendTargetFrameworkToOutputPath>
    <GenerateAssemblyInfo>false</GenerateAssemblyInfo>
    <Deterministic>false</Deterministic>
    <Platforms>AnyCPU;x64</Platforms>
    <DisableImplicitConfigurationDefines>true</DisableImplicitConfigurationDefines>
    <Prefer32Bit>true</Prefer32Bit>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Debug|AnyCPU' ">
    <PlatformTarget>AnyCPU</PlatformTarget>
    <DebugType>full</DebugType>
    <DefineConstants>DEBUG;TRACE;CLASSIC</DefineConstants>
  </PropertyGroup>
  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == 'Release|AnyCPU' ">
    <PlatformTarget>AnyCPU</PlatformTarget>
    <DebugType>pdbonly</DebugType>
    <DefineConstants>TRACE;CLASSIC</DefineConstants>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
  </PropertyGroup>
  <PropertyGroup Condition="'$(Configuration)|$(Platform)' == 'Debug|x64'">
    <DefineConstants>DEBUG;TRACE;CLASSIC</DefineConstants>
    <DebugType>full</DebugType>
    <PlatformTarget>x64</PlatformTarget>
  </PropertyGroup>
  <ItemGroup>
    <Compile Remove="Scratch.cs" />
    <Compile Remove="Old\\**" />
    <None Remove="App.ico" />
    <None Remove="readme.txt" />
    <None Remove="docs\\**" />
  </ItemGroup>
  <ItemGroup>
    <Compile Include="..\\Shared\\SharedInfo.cs">
      <Link>Properties\\SharedInfo.cs</Link>
    </Compile>
  </ItemGroup>
  <ItemGroup>
    <Compile Update="Strings.Designer.cs">
      <AutoGen>True</AutoGen>
      <DesignTime>True</DesignTime>
      <DependentUpon>Strings.resx</DependentUpon>
    </Compile>
    <EmbeddedResource Update="Strings.resx">
      <Generator>ResXFileCodeGenerator</Generator>
      <LastGenOutput>Strings.Designer.cs</LastGenOutput>
    </EmbeddedResource>
    <None Update="appsettings.json">
      <CopyToOutputDirectory>PreserveNewest</CopyToOutputDirectory>
    </None>
  </ItemGroup>
  <ItemGroup>
    <Reference Include="Contoso.Util">
      <HintPath>..\\ThirdParty\\Contoso.Util.dll</HintPath>
    </Reference>
    <Reference Include="Contoso.Gac" />
    <Reference Include="System.Configuration" />
  </ItemGroup>
  <ItemGroup>
    <Content Include="App.ico" />
    <Content Include="readme.txt" />
  </ItemGroup>
  <ItemGroup>
    <Folder Include="Empty\\" />
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="..\\Lib\\Lib.csproj" />
  </ItemGroup>
  <Import Project="Sdk.targets" Sdk="Microsoft.NET.Sdk" />
  <PropertyGroup>
    <PostBuildEvent>echo built</PostBuildEvent>
  </PropertyGroup>
  <Target Name="AfterBuild">
    <Message Text="Contoso built" Importance="high" />
  </Target>
</Project>
`));
  for (const change of [
    'Deterministic=false: the assembly version uses a wildcard.',
    'DisableImplicitConfigurationDefines=true: the .NET SDK would define RELEASE, which the legacy configurations do not define.',
    'Removed 1 Service items (Visual Studio registrations that SDK-style projects do not need).',
    'Wrote the legacy defaults that differ in SDK-style projects: Prefer32Bit=true.',
    'MSBuild evaluates the converted project like the legacy one in Debug|AnyCPU, Release|AnyCPU, Debug|x64.'
  ]) assert.ok(application.changes.includes(change), change);
  // Where the .NET Framework reference assemblies are installed, references found neither there nor by HintPath are
  // reported: SDK-style projects do not search the GAC.
  const referenceAssemblies = path.join(process.env['ProgramFiles(x86)'] ?? '', 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework', 'v4.8');
  assert.deepEqual(application.warnings.map(w => w.split(':')[0]),
    process.platform === 'win32' && fs.existsSync(referenceAssemblies) ? ['These references have no HintPath and are not .NET Framework assemblies'] : []);
});

test('SDK-style conversion: project file, backup, report and MSBuild evaluation', async t => {
  const { solution, app, file, cleanup } = sdkConversionFixture();
  t.after(cleanup);
  const original = fs.readFileSync(app);
  const before = await evaluateProject(solution, app);
  const analysis = await analyzeSdkConversion(solution, app);
  const result = await convertToSdk(solution, app, analysis.text);
  assert.equal(result.framework, 'net48');
  assert.equal(path.dirname(path.dirname(result.backup)), file('MigrationBackup'));
  assert.equal(path.basename(result.backup), 'App');
  assert.deepEqual(fs.readFileSync(path.join(result.backup, 'App.csproj')), original);
  // UTF-8 BOM and CRLF line endings, like the legacy file.
  assert.equal(fs.readFileSync(app, 'utf8'), '\uFEFF' + analysis.text);

  const after = await evaluateProject(solution, app);
  assert.deepEqual([after.sdkStyle, after.targetFramework, after.targetPath], [true, 'net48', before.targetPath]);
  const files = evaluation => evaluation.files.filter(f => f.kind !== 'Folder').map(f => `${f.kind} ${f.logicalPath}${f.link ? ' (link)' : ''}`).sort();
  assert.deepEqual(files(after), files(before));
  assert.deepEqual(files(after), ['Compile Helpers/Util.cs', 'Compile Program.cs', 'Compile Properties/AssemblyInfo.cs', 'Compile Properties/SharedInfo.cs (link)',
    'Compile Strings.Designer.cs', 'Content App.ico', 'Content readme.txt', 'EmbeddedResource Strings.resx', 'None App.config', 'None appsettings.json']);
  const references = evaluation => evaluation.references.filter(r => !r.implicit).map(r => `${r.kind} ${r.name}`).sort();
  assert.deepEqual(references(after), ['ProjectReference Lib.csproj', 'Reference Contoso.Gac', 'Reference Contoso.Util', 'Reference System.Configuration']);
  assert.deepEqual(after.references.filter(r => r.implicit).map(r => r.name).sort(), ['System', 'System.Core', 'System.Data', 'System.Drawing',
    'System.IO.Compression.FileSystem', 'System.Numerics', 'System.Runtime.Serialization', 'System.Xml', 'System.Xml.Linq']);

  const report = fs.readFileSync(result.report, 'utf8');
  assert.equal(result.report, path.join(result.backup, 'SdkConversionReport.md'));
  assert.match(report, /^# SDK-style conversion report: App\n/);
  assert.ok(report.includes(`- Target framework: net48\n- Backup of App.csproj: ${result.backup}\n`));
  assert.match(report, /\n- Removed the Project and Name metadata of 1 project references\.\n/);
  assert.match(report, /\n- To use the SDK output folders \(bin\\Debug\\net48\\\), remove AppendTargetFrameworkToOutputPath\.\n/);

  // An SDK-style project is not converted again.
  const again = await analyzeSdkConversion(solution, app);
  assert.deepEqual([again.supported, again.reason], [false, 'App.csproj is already an SDK-style project.']);
});

test('SDK-style conversion is undone when MSBuild disagrees, and refused for stale previews, web and packages.config projects', async t => {
  const { solution, app, lib, file, write, cleanup } = sdkConversionFixture();
  t.after(cleanup);
  // MSBuild loses Class1.cs once the project file on disk is SDK-style: the in-memory evaluations do not see it.
  write('Lib/Directory.Build.targets', `<Project>
  <ItemGroup Condition="$([System.IO.File]::ReadAllText('$(MSBuildProjectFullPath)').Contains('Sdk='))">
    <Compile Remove="Class1.cs" />
  </ItemGroup>
</Project>
`);
  const original = fs.readFileSync(lib);
  const analysis = await analyzeSdkConversion(solution, lib);
  assert.equal(analysis.supported, true);
  await assert.rejects(convertToSdk(solution, lib, analysis.text),
    /MSBuild evaluates the converted project differently \(Debug\|AnyCPU: Compile items missing: Class1\.cs; .*\); the conversion was undone\./);
  assert.deepEqual(fs.readFileSync(lib), original);
  assert.ok(!fs.existsSync(file('MigrationBackup')));

  await assert.rejects(convertToSdk(solution, app, '<Project Sdk="Microsoft.NET.Sdk" />'), /App\.csproj changed after the preview; convert it again\./);
  const legacy = fs.readFileSync(app, 'utf8');
  write('App/App.csproj', legacy.replace('<OutputType>', '<ProjectTypeGuids>{349c5851-65df-11da-9384-00065b846f21};{fae04ec0-301f-11d3-bf4b-00c04f79efbc}</ProjectTypeGuids>\r\n    <OutputType>'));
  const web = await analyzeSdkConversion(solution, app);
  assert.deepEqual([web.supported, web.reason], [false, 'ASP.NET Web Application projects are not converted: their project system needs the legacy project format.']);
  write('App/App.csproj', legacy);
  write('App/packages.config', '<?xml version="1.0" encoding="utf-8"?>\r\n<packages />\r\n');
  const packages = await analyzeSdkConversion(solution, app);
  assert.deepEqual([packages.supported, packages.reason],
    [false, 'App.csproj uses packages.config: migrate it to PackageReference first (Migrate packages.config to PackageReference...).']);
  await assert.rejects(convertToSdk(solution, app, ''), /App\.csproj uses packages\.config/);
  assert.equal(fs.readFileSync(app, 'utf8'), legacy);
});

test('SDK-style conversion of a project in the folder of its solution keeps the migration backups out of the SDK wildcards', async t => {
  const { solution, lib, file, write, cleanup } = sdkConversionFixture();
  t.after(cleanup);
  const single = file('Lib', 'Lib.sln');
  write('Lib/Lib.sln', fs.readFileSync(solution, 'utf8').replace('"Lib\\Lib.csproj"', '"Lib.csproj"').replace('"App\\App.csproj"', '"..\\App\\App.csproj"'));
  // Backup of an earlier packages.config migration.
  write('Lib/MigrationBackup/0badc0de/Lib/packages.config', '<?xml version="1.0" encoding="utf-8"?>\r\n<packages />\r\n');
  write('Lib/MigrationBackup/0badc0de/Lib/NuGetUpgradeLog.md', '# NuGet migration\r\n');
  const before = await evaluateProject(single, lib);
  const analysis = await analyzeSdkConversion(single, lib);
  assert.ok(analysis.changes.includes('DefaultItemExcludes: the SDK wildcards skip MigrationBackup\\, where the solution keeps its migration backups.'));
  assert.ok(analysis.text.includes('\r\n    <DefaultItemExcludes>$(DefaultItemExcludes);MigrationBackup\\**</DefaultItemExcludes>\r\n'));
  assert.doesNotMatch(analysis.text, /Remove="MigrationBackup/);
  const result = await convertToSdk(single, lib, analysis.text);
  assert.equal(path.dirname(path.dirname(result.backup)), file('Lib', 'MigrationBackup'));
  const files = evaluation => evaluation.files.filter(f => f.kind !== 'Folder').map(f => `${f.kind} ${f.logicalPath}`).sort();
  assert.deepEqual(files(await evaluateProject(single, lib)), files(before));
});
