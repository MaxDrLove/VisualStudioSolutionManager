// Manifest contributions for legacy .NET projects and NuGet migrations (src/legacy.ts): Visual Studio's "Migrate
// packages.config to PackageReference...", on the References/Dependencies node and on the packages.config file of C#, VB
// and F# projects (tree nodes flagged "packagesConfig"), "Migrate to Central Package Management..." on the solution, and
// "Convert to SDK-Style Project..." on legacy C# projects (project nodes flagged "classic").
// See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, dotnet, editable } = api;

  api.command('migratePackagesConfig', 'Migrate packages.config to PackageReference...', '$(package)');
  api.context('migratePackagesConfig', `${kind('dependencies|file')} && ${flag('packagesConfig')} && ${dotnet}`, '4_manage@3');
  api.command('migrateToCentralPackages', 'Migrate to Central Package Management...', '$(package)', 'ms.solutionLoaded');
  api.context('migrateToCentralPackages', kind('solution'), '4_manage@2');
  api.command('convertToSdkStyle', 'Convert to SDK-Style Project...', '$(arrow-up)');
  api.context('convertToSdkStyle', `${kind('project')} && ${flag('classic')} && ${editable}`, '4_manage@3.7');
};
