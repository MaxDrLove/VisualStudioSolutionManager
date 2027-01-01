// .NET helper actions for legacy project technologies and NuGet migrations (src/legacy.ts). See core/Features.cs.
// - packagesConfig: packages of packages.config with their dependencies, the top-level/transitive split and NuGet's
//   compatibility issues (read-only);
// - migratePackagesConfig: migrates the project from packages.config to PackageReference, installing the packages of
//   data.topLevel as PackageReference items (backup and report in MigrationBackup, undone if MSBuild rejects the result);
// - centralPackages: the Central Package Management plan of the solution (read-only);
// - migrateCentralPackages: moves the package versions of the solution to Directory.Packages.props, data.mode "highest"
//   or "override" (backup and report in MigrationBackup, undone if MSBuild does not see the planned versions);
// - sdkConversion: the SDK-style version of a legacy C# project, validated by MSBuild in every configuration (read-only);
// - convertToSdk: replaces the project file with it when it still gives data.text (backup and report in MigrationBackup,
//   undone if MSBuild evaluates the written project differently).
class LegacyFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>
        { "packagesConfig", "migratePackagesConfig", "centralPackages", "migrateCentralPackages", "sdkConversion", "convertToSdk" };
    public override IReadOnlySet<string> Reads { get; } = new HashSet<string> { "packagesConfig", "centralPackages", "sdkConversion" };

    public override async Task<object> Handle(Solution? solution, Request request) => request.Action switch
    {
        "packagesConfig" => PackagesConfig.Analyze(solution!, solution!.FullPath(solution.Project(request.Project))),
        "migratePackagesConfig" => await PackagesConfig.Migrate(solution!, solution!.Project(request.Project),
            request.Field<string[]>("topLevel") ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", "topLevel"))),
        "centralPackages" => await CentralPackages.Analyze(solution!),
        "migrateCentralPackages" => await CentralPackages.Migrate(solution!, request.Text("mode")),
        "sdkConversion" => await SdkConversion.Analyze(solution!, solution!.Project(request.Project)),
        "convertToSdk" => await SdkConversion.Convert(solution!, solution!.Project(request.Project), request.Text("text")),
        _ => throw new NotSupportedException(request.Action)
    };
}
