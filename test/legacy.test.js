const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { legacyFixture } = require('./fixture');

// Packages restored by these tests go to a temporary global packages folder, never to the user's NuGet cache.
const globalPackages = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-nuget-'));
process.env.NUGET_PACKAGES = globalPackages;

const { build, evaluateProject, evaluateProperties, shutdown } = require('../out/core/SolutionParser');
const { parseBuildLine } = require('../out/core/BuildOutput');
const { analyzePackagesConfig, migratePackagesConfig } = require('../out/core/PackagesConfig');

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
  const warning = lines.map(line => parseBuildLine(line, project)).find(problem => problem?.code === 'DRLOVE2');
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
