// .NET helper actions for legacy project technologies (src/legacy.ts). See core/Features.cs.
// - packagesConfig: packages of packages.config with their dependencies, the top-level/transitive split and NuGet's
//   compatibility issues (read-only);
// - migratePackagesConfig: migrates the project from packages.config to PackageReference, installing the packages of
//   data.topLevel as PackageReference items (backup and report in MigrationBackup, undone if MSBuild rejects the result).
class LegacyFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string> { "packagesConfig", "migratePackagesConfig" };
    public override IReadOnlySet<string> Reads { get; } = new HashSet<string> { "packagesConfig" };

    public override async Task<object> Handle(Solution? solution, Request request) => request.Action switch
    {
        "packagesConfig" => PackagesConfig.Analyze(solution!, solution!.FullPath(solution.Project(request.Project))),
        "migratePackagesConfig" => await PackagesConfig.Migrate(solution!, solution!.Project(request.Project),
            request.Field<string[]>("topLevel") ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", "topLevel"))),
        _ => throw new NotSupportedException(request.Action)
    };
}
