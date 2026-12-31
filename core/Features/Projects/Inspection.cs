using Microsoft.VisualStudio.SolutionPersistence.Model;

// Full evaluation of one project for the windows of the "projects" feature area: the requested properties, and the
// items of the requested types with all their metadata (custom, item definitions and well-known). Unlike
// Evaluation.Read, which only keeps the metadata shown in Solution Explorer, every value MSBuild knows is returned.
sealed class Inspection
{
    public Dictionary<string, string> Properties { get; } = new(StringComparer.OrdinalIgnoreCase);
    public List<RawItem> Items { get; } = [];
    // SDKs resolved by MSBuild for the project (name, version, folder); only known with in-process evaluation.
    public List<ResolvedSdk> Sdks { get; } = [];
    public string Engine { get; private set; } = "msbuild";
    public string File { get; private set; } = "";

    public sealed record ResolvedSdk(string Name, string? Version, string Path);

    // Item metadata MSBuild computes for every item; they cannot be set in a project file.
    public static readonly string[] WellKnown = [
        "FullPath", "RootDir", "Filename", "Extension", "RelativeDir", "Directory", "RecursiveDir", "Identity",
        "ModifiedTime", "CreatedTime", "AccessedTime", "DefiningProjectFullPath", "DefiningProjectDirectory",
        "DefiningProjectName", "DefiningProjectExtension"
    ];
    static readonly string[] Minimal = ["FullPath", "DefiningProjectFullPath", "Identity"];
    const string Probe = "__drlove_definition__";

    public IEnumerable<RawItem> Of(string type) => Items.Where(item => item.Type.Equals(type, StringComparison.OrdinalIgnoreCase));

    public string Property(string name) => Properties.GetValueOrDefault(name) ?? "";

    // Evaluates the project for the active configuration (or `configuration`) and the displayed target framework
    // (or `framework`); a multi-targeting project is evaluated for one of its frameworks, like Visual Studio does.
    // `available` also returns the items of every type listed by AvailableItemName (the Build Actions).
    public static async Task<Inspection> Run(Solution solution, SolutionProjectModel project, IEnumerable<string> properties,
        IEnumerable<string> items, bool wellKnown = true, bool available = false, string? framework = null,
        ConfigurationPair? configuration = null)
    {
        var file = solution.FullPath(project);
        if (!System.IO.File.Exists(file) || !Solution.Supported(file))
            throw new InvalidDataException(L.T("The project \"{0}\" is not supported or cannot be found.", file));
        var target = Evaluation.EditTarget(file);
        var globals = Evaluation.Globals(solution, project, framework, configuration);
        string[] names = [.. properties, "TargetFramework", "TargetFrameworks"];
        names = names.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        string[] types = [.. items, .. available ? ["AvailableItemName"] : Array.Empty<string>()];
        types = types.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var result = await Evaluate(target, globals, names, types, wellKnown, available);
        if (framework == null && Values(result.Property("TargetFrameworks")) is { Length: > 0 } frameworks)
        {
            var displayed = solution.Framework(file);
            var chosen = displayed != null && frameworks.Contains(displayed, StringComparer.OrdinalIgnoreCase) ? displayed : frameworks[0];
            if (!chosen.Equals(result.Property("TargetFramework"), StringComparison.OrdinalIgnoreCase))
            {
                globals["TargetFramework"] = chosen;
                var outer = result.Property("TargetFrameworks");
                result = await Evaluate(target, globals, names, types, wellKnown, available);
                result.Properties["TargetFrameworks"] = outer;
            }
        }
        result.File = target;
        return result;
    }

    public static string[] Values(string? list) =>
        (list ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    static async Task<Inspection> Evaluate(string file, Dictionary<string, string> globals, string[] properties, string[] items,
        bool wellKnown, bool available)
    {
        var native = Evaluation.LanguageOf(file) == "cpp";
        if (!native && Locator.Ready())
        {
            var fallback = !Evaluation.IsSdkStyle(file) && await Evaluation.FindNativeMsBuild() != null;
            try { return InProcess(file, globals, properties, items, wellKnown, available); }
            catch (Exception) when (fallback) { native = true; }
        }
        var result = await CommandLine(file, globals, native, properties, items);
        if (available)
        {
            // The command line cannot enumerate the Build Actions before knowing them: a second pass reads the missing types.
            var missing = result.Of("AvailableItemName").Select(item => item.Identity)
                .Where(type => Evaluation.IsItemTypeName(type) && !items.Contains(type, StringComparer.OrdinalIgnoreCase))
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (missing.Length > 0)
                result.Items.AddRange((await CommandLine(file, globals, native, properties, missing)).Items);
        }
        if (!wellKnown)
            foreach (var item in result.Items)
            foreach (var name in WellKnown.Except(Minimal))
                item.Metadata.Remove(name);
        return result;
    }

    static async Task<Inspection> CommandLine(string file, Dictionary<string, string> globals, bool native, string[] properties, string[] items)
    {
        var raw = await Evaluation.Cli(file, globals, native, properties, items);
        var result = new Inspection { Engine = native ? "native" : "msbuild" };
        foreach (var (name, value) in raw.Properties) result.Properties[name] = value;
        // C++ evaluations expose the item definitions through probe items; they are not project items.
        result.Items.AddRange(raw.Items.Where(item => !item.Identity.Contains(Probe)));
        return result;
    }

    // Microsoft.Build types are only touched here, after Locator.Ready(). A private ProjectCollection keeps these
    // occasional full evaluations independent from the shared in-process cache of Solution Explorer.
    static Inspection InProcess(string file, Dictionary<string, string> globals, string[] properties, string[] items,
        bool wellKnown, bool available)
    {
        using var collection = new Microsoft.Build.Evaluation.ProjectCollection();
        var project = new Microsoft.Build.Evaluation.Project(file, globals, null, collection);
        var result = new Inspection();
        foreach (var name in properties) result.Properties[name] = project.GetPropertyValue(name);
        var types = items.ToList();
        if (available)
            foreach (var type in project.GetItems("AvailableItemName").Select(i => i.EvaluatedInclude))
                if (Evaluation.IsItemTypeName(type) && !types.Contains(type, StringComparer.OrdinalIgnoreCase)) types.Add(type);
        foreach (var type in types)
        foreach (var item in project.GetItems(type))
        {
            var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var metadata in item.Metadata)
                if (metadata.EvaluatedValue.Length > 0) values[metadata.Name] = metadata.EvaluatedValue;
            foreach (var name in wellKnown ? WellKnown : Minimal)
            {
                // Time metadata reads the file system and may fail for items that are not files (e.g. KnownFrameworkReference).
                try { if (item.GetMetadataValue(name) is { Length: > 0 } value) values[name] = value; }
                catch (Exception) { }
            }
            result.Items.Add(new(type, item.EvaluatedInclude, values));
        }
        foreach (var import in project.Imports)
        {
            if (import.SdkResult is not { } sdk || sdk.Path is not { Length: > 0 } path) continue;
            var name = sdk.SdkReference?.Name ?? import.ImportingElement?.Sdk ?? "";
            if (!result.Sdks.Any(s => s.Name.Equals(name, StringComparison.OrdinalIgnoreCase) && Solution.Paths.Equals(s.Path, path)))
                result.Sdks.Add(new(name, sdk.Version, path));
        }
        collection.UnloadAllProjects();
        return result;
    }
}
