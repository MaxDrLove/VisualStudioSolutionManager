using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;

// An analyzer assembly passed to the compiler, with where it comes from (SDK, framework targeting pack, NuGet package,
// explicit Analyzer item of the project).
record AnalyzerItem(string Path, string Origin, string? Package, string? Version, bool Explicit);

// Compiler command line of a project (C# or Visual Basic) as MSBuild computes it for the active configuration and target
// framework, like Visual Studio's design-time builds: CoreCompile runs with SkipCompilerExecution and returns
// CscCommandLineArgs/VbcCommandLineArgs without compiling.
sealed class CompileInfo
{
    public required string Project { get; init; }
    public required string Directory { get; init; }
    public required string Language { get; init; }
    public required string Configuration { get; init; }
    public required string Platform { get; init; }
    public required string TargetFramework { get; init; }
    public required string[] Arguments { get; init; }
    public required List<AnalyzerItem> Analyzers { get; init; }
    public required Dictionary<string, string> Properties { get; init; }
}

static class DesignTime
{
    static readonly string[] PropertyNames = ["NuGetPackageRoot", "NetCoreTargetingPackRoot", "NetCoreRoot", "MSBuildExtensionsPath",
        "CodeAnalysisRuleSet", "ResolvedCodeAnalysisRuleSet", "EmitCompilerGeneratedFiles", "CompilerGeneratedFilesOutputPath",
        "AssemblyName", "IntermediateOutputPath"];
    static readonly ConcurrentDictionary<string, (string Stamp, CompileInfo Info)> cache = new(StringComparer.OrdinalIgnoreCase);

    // Everything that can change the command line without changing the project file: imports next to the project and
    // above, .editorconfig/.globalconfig files (discovered by the SDK) and the restore output.
    static string Stamp(string project, string assets)
    {
        var files = new List<string> { project, assets };
        for (var directory = Path.GetDirectoryName(project); directory != null; directory = Path.GetDirectoryName(directory))
            foreach (var name in new[] { ".editorconfig", ".globalconfig", "Directory.Build.props", "Directory.Build.targets",
                "Directory.Packages.props", "global.json" })
                files.Add(Path.Combine(directory, name));
        return string.Join("|", files.Select(file => AnalyzerLoader.Stamp(file).ToString()));
    }

    public static void Forget(string project)
    {
        foreach (var key in cache.Keys.Where(k => k.StartsWith(project + "|", StringComparison.OrdinalIgnoreCase)).ToList())
            cache.TryRemove(key, out _);
    }

    public static async Task<CompileInfo> Read(Solution solution, string projectFile, bool refresh = false)
    {
        var entry = solution.Project(projectFile);
        var file = solution.FullPath(entry);
        var language = Evaluation.LanguageOf(file);
        if (language is not ("cs" or "vb"))
            throw new NotSupportedException(L.T("Analyzers and source generators are available for C# and Visual Basic projects."));
        var evaluation = await Evaluation.Read(solution, entry);
        var framework = evaluation.TargetFramework.Length > 0 ? evaluation.TargetFramework : null;
        var globals = Evaluation.Globals(solution, entry, framework);
        var assets = evaluation.Properties.GetValueOrDefault("ProjectAssetsFile") ?? "";
        var key = file + "|" + string.Join(";", globals.OrderBy(g => g.Key).Select(g => g.Key + "=" + g.Value));
        var stamp = Stamp(file, assets);
        if (!refresh && cache.TryGetValue(key, out var cached) && cached.Stamp == stamp) return cached.Info;
        if (assets.Length > 0 && !File.Exists(assets)) await Restore(solution, entry, file);
        var directory = Path.GetDirectoryName(file)!;
        var start = new ProcessStartInfo(Environment.ProcessPath!) { WorkingDirectory = directory };
        var args = start.ArgumentList;
        args.Add("msbuild");
        args.Add(file);
        args.Add("-nologo");
        args.Add("-noAutoResponse");
        args.Add("-target:Compile");
        foreach (var (name, value) in globals) start.Property(name, value);
        start.Property("DesignTimeBuild", "true");
        start.Property("SkipCompilerExecution", "true");
        start.Property("ProvideCommandLineArgs", "true");
        start.Property("BuildProjectReferences", "false");
        // Forces CoreCompile to run (and report its command line) even when the build output is up to date.
        start.Property("NonExistentFile", @"__NonExistentSubDir__\__NonExistentFile__");
        var commandLine = language == "cs" ? "CscCommandLineArgs" : "VbcCommandLineArgs";
        args.Add($"-getItem:{commandLine},Analyzer");
        args.Add("-getProperty:" + string.Join(",", PropertyNames));
        var output = Path.GetTempFileName();
        try
        {
            args.Add("-getResultOutputFile:" + output);
            await Evaluation.Run(start, 300);
            using var document = JsonDocument.Parse(await File.ReadAllBytesAsync(output));
            var root = document.RootElement;
            var properties = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (root.TryGetProperty("Properties", out var values))
                foreach (var property in values.EnumerateObject()) properties[property.Name] = property.Value.GetString() ?? "";
            var arguments = new List<string>();
            var analyzers = new List<AnalyzerItem>();
            var explicitItems = evaluation.References.Where(r => r.Kind == "Analyzer" && !r.Implicit && r.Path != null)
                .Select(r => r.Path!).ToHashSet(Solution.Paths);
            if (root.TryGetProperty("Items", out var groups))
            {
                if (groups.TryGetProperty(commandLine, out var items))
                    foreach (var item in items.EnumerateArray())
                        if (item.TryGetProperty("Identity", out var identity) && identity.GetString() is { Length: > 0 } text)
                            arguments.Add(text);
                if (groups.TryGetProperty("Analyzer", out var references))
                    foreach (var item in references.EnumerateArray())
                    {
                        string? Meta(string name) => item.TryGetProperty(name, out var v) && v.GetString() is { Length: > 0 } s ? s : null;
                        var path = Meta("FullPath") ?? Solution.Resolve(directory, Meta("Identity") ?? "");
                        analyzers.Add(Classify(path, Meta("NuGetPackageId"), Meta("NuGetPackageVersion"), Meta("FrameworkReferenceName"),
                            explicitItems.Contains(path), properties));
                    }
            }
            if (arguments.Count == 0)
                throw new InvalidOperationException(L.T("MSBuild did not return the compiler command line of \"{0}\".", file));
            var info = new CompileInfo
            {
                Project = file, Directory = directory, Language = language, Configuration = evaluation.Configuration,
                Platform = evaluation.Platform, TargetFramework = evaluation.TargetFramework, Arguments = [.. arguments],
                Analyzers = analyzers, Properties = properties
            };
            cache[key] = (stamp, info);
            return info;
        }
        finally { File.Delete(output); }
    }

    static async Task Restore(Solution solution, Microsoft.VisualStudio.SolutionPersistence.Model.SolutionProjectModel entry, string file)
    {
        var start = await Evaluation.ProjectCommand(solution, entry, "restore");
        if (Path.GetFileName(start.FileName).StartsWith("dotnet", StringComparison.OrdinalIgnoreCase))
            await Evaluation.Run(start, 300);
    }

    static AnalyzerItem Classify(string path, string? package, string? version, string? framework, bool explicitItem,
        Dictionary<string, string> properties)
    {
        bool Under(string? root) => !string.IsNullOrEmpty(root) &&
            path.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        if (explicitItem) return new(path, "Project", null, null, true);
        if (framework != null) return new(path, "Framework", framework, version, false);
        if (package != null) return new(path, "NuGet", package, version, false);
        if (Under(properties.GetValueOrDefault("MSBuildExtensionsPath")) || Under(properties.GetValueOrDefault("NetCoreRoot")) ||
            Under(properties.GetValueOrDefault("NetCoreTargetingPackRoot")))
            return new(path, "SDK", null, null, false);
        if (Under(properties.GetValueOrDefault("NuGetPackageRoot")))
        {
            var relative = Path.GetRelativePath(properties["NuGetPackageRoot"], path).Split(Path.DirectorySeparatorChar);
            return new(path, "NuGet", relative.ElementAtOrDefault(0), relative.ElementAtOrDefault(1), false);
        }
        return new(path, "File", null, null, false);
    }
}
