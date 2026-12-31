using System.Runtime.CompilerServices;

// .NET helper actions of the "analysis" feature area (src/features/analysis.ts). See core/Features.cs.
// Roslyn is loaded from the installed SDK (Features/Analysis/Roslyn.cs): Handle must not use Roslyn types itself.
class AnalysisFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>
    {
        "analyzerCatalog", "sourceGenerators", "ruleSetUsage", "ruleSetGlobalConfig", "migrateRuleSet", "addAnalyzerFile"
    };

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string>
    {
        "analyzerCatalog", "sourceGenerators", "ruleSetUsage", "ruleSetGlobalConfig"
    };

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        ArgumentNullException.ThrowIfNull(solution);
        if (request.Action is not ("ruleSetUsage" or "addAnalyzerFile")) await RoslynHost.Ensure(solution.Directory);
        var refresh = request.Data?["refresh"]?.GetValue<bool>() == true;
        switch (request.Action)
        {
            case "analyzerCatalog":
                return Catalog(await DesignTime.Read(solution, Project(request), refresh));
            case "sourceGenerators":
                return Generate(await DesignTime.Read(solution, Project(request), refresh));
            case "ruleSetUsage":
                return await RuleSets.Usage(solution, request.Text("ruleSet"));
            case "ruleSetGlobalConfig":
                return new { text = GlobalConfig(request.Text("ruleSet")) };
            case "migrateRuleSet":
                return await RuleSets.Migrate(solution, request.Text("ruleSet"), request.Text("target"),
                    request.Data?["overwrite"]?.GetValue<bool>() == true);
            case "addAnalyzerFile":
                return await RuleSets.AddAnalyzer(solution, Project(request), request.File ?? request.Text("file"));
            default:
                throw new NotSupportedException(request.Action);
        }
    }

    static string Project(Request request) => request.Project ?? request.Text("project");

    [MethodImpl(MethodImplOptions.NoInlining)]
    static object Catalog(CompileInfo info) => global::Catalog.Read(info);

    [MethodImpl(MethodImplOptions.NoInlining)]
    static object Generate(CompileInfo info) => Generators.Run(info);

    [MethodImpl(MethodImplOptions.NoInlining)]
    static string GlobalConfig(string ruleSet) => RuleSets.GlobalConfig(ruleSet, "\n");
}
