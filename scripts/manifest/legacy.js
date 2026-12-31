// Manifest contributions for legacy .NET projects (src/legacy.ts): Visual Studio's "Migrate packages.config to
// PackageReference...", on the References/Dependencies node and on the packages.config file of C#, VB and F# projects
// (tree nodes flagged "packagesConfig"). See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, dotnet } = api;

  api.command('migratePackagesConfig', 'Migrate packages.config to PackageReference...', '$(package)');
  api.context('migratePackagesConfig', `${kind('dependencies|file')} && ${flag('packagesConfig')} && ${dotnet}`, '4_manage@3');
};
