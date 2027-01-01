// Fast up-to-date check, like Visual Studio's "Don't call MSBuild if a project appears to be up to date" for SDK-style .NET
// projects: before a build, the projects it would build (with the projects they reference) are compared with their
// outputs; MSBuild then only builds the projects that are not up to date and those depending on them, or nothing.
// A project is up to date when:
// - its outputs (TargetPath, the intermediate assembly, UpToDateCheckBuilt items) exist and are newer than its inputs:
//   the project file and its own imports, project.assets.json, compiled items, resources, additional files, analyzers,
//   file references, UpToDateCheckInput items and the .editorconfig/.globalconfig files of its folders;
// - its files copied to the output folder (CopyToOutputDirectory) are there and current;
// - the reference assemblies of the projects it references are older than its outputs, and their outputs older than its
//   last copy of them (the CopyComplete marker) when they are copied to its output folder (Copy Local);
// - no input changed after the start of its last successful build in this session, and its last build did not fail
//   (the extension passes both: builtSince, failed).
// C++ and non-SDK projects, and projects setting DisableFastUpToDateCheck, are left to MSBuild.
static class UpToDate
{
    public sealed record State(string Path, string Name, string Status, string? Reason);

    static readonly string[] InputTypes = [
        "Compile", "EmbeddedResource", "AdditionalFiles", "Page", "ApplicationDefinition", "Resource", "SplashScreen",
        "DesignData", "DesignDataWithDesignTimeCreatableTypes", "Analyzer", "UpToDateCheckInput", "Reference"
    ];
    static readonly string[] Items = [
        .. InputTypes, "None", "Content", "UpToDateCheckBuilt", "IntermediateAssembly", "CopyUpToDateMarker", "ProjectReference"
    ];
    static readonly string[] Properties = [
        "TargetFramework", "TargetFrameworks", "TargetPath", "TargetRefPath", "OutDir", "ProjectAssetsFile", "DisableFastUpToDateCheck",
        "MSBuildProjectExtensionsPath"
    ];
    static readonly string[] Metadata = ["CopyToOutputDirectory", "Link", "TargetPath", "ReferenceOutputAssembly", "Private", "HintPath"];

    sealed class Node
    {
        public required string Path;
        public string Name => System.IO.Path.GetFileNameWithoutExtension(Path);
        // Why the project is not up to date (null: up to date so far).
        public string? Reason;
        // Checked without MSBuild (SDK-style .NET project).
        public bool Checked;
        // Times (UTC ticks) over its target frameworks: earliest output, newest copy marker, newest reference assembly
        // (TargetRefPath, or TargetPath without one) and newest TargetPath.
        public long Earliest = long.MaxValue;
        public string EarliestOutput = "";
        public long Marker;
        public long ReferenceAssembly;
        public long Output;
        public List<(string Path, bool Assembly, bool Copy)> References = [];
    }

    static bool Under(string path, string folder) =>
        path.StartsWith(Path.TrimEndingDirectorySeparator(folder) + Path.DirectorySeparatorChar,
            OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);

    public static async Task<object> Run(Solution solution, Request request)
    {
        var builtSince = new Dictionary<string, long>(Solution.Paths);
        foreach (var (project, time) in request.Field<Dictionary<string, long>>("builtSince") ?? [])
            builtSince[Path.GetFullPath(project)] = DateTimeOffset.FromUnixTimeMilliseconds(time).UtcTicks;
        var failed = (request.Field<string[]>("failed") ?? []).Select(Path.GetFullPath).ToHashSet(Solution.Paths);
        List<string> roots;
        var references = true;
        if (request.Project != null)
        {
            roots = [solution.FullPath(solution.Project(request.Project))];
            // Build Project Only: the referenced projects are not built.
            references = request.Flag != true;
        }
        else
        {
            var active = solution.Active;
            var built = solution.Model.SolutionProjects.Where(p => p.GetProjectConfiguration(active.ConfigurationName, active.Platform).Build)
                .Select(solution.FullPath).ToHashSet(Solution.Paths);
            roots = Build.Loaded(solution).Where(built.Contains).ToList();
            if (request.Field<string[]>("projects") is { } selection)
            {
                var wanted = selection.Select(Path.GetFullPath).ToHashSet(Solution.Paths);
                roots = roots.Where(wanted.Contains).ToList();
            }
        }
        var nodes = new Dictionary<string, Node>(Solution.Paths);
        var pending = new Queue<string>(roots);
        using (InProc.Batch())
        {
            while (pending.TryDequeue(out var file))
            {
                if (nodes.ContainsKey(file)) continue;
                var node = new Node { Path = file };
                nodes[file] = node;
                await Inspect(solution, node, builtSince.GetValueOrDefault(file), failed.Contains(file));
                if (references)
                    foreach (var reference in node.References)
                        if (!nodes.ContainsKey(reference.Path)) pending.Enqueue(reference.Path);
            }
        }
        // Outputs of the referenced projects (projects not up to date themselves make their dependents build below).
        if (references)
        foreach (var node in nodes.Values.Where(n => n.Checked && n.Reason == null))
        foreach (var (path, assembly, copy) in node.References)
        {
            if (!assembly || !nodes.TryGetValue(path, out var dependency) || !dependency.Checked || dependency.Reason != null) continue;
            if (dependency.ReferenceAssembly > node.Earliest)
                node.Reason = L.T("The reference assembly of {0} is newer than the output {1}.", dependency.Name, node.EarliestOutput);
            else if (copy && dependency.Output > Math.Max(node.Marker, node.Earliest))
                node.Reason = L.T("The output of {0} is newer than its copy in the output folder.", dependency.Name);
            if (node.Reason != null) break;
        }
        // A project builds when it is not up to date or one of the projects it references builds.
        var needed = new Dictionary<string, string?>(Solution.Paths);
        string? Need(Node node, HashSet<string> visiting)
        {
            if (needed.TryGetValue(node.Path, out var known)) return known;
            if (!visiting.Add(node.Path)) return null;
            var reason = node.Reason;
            if (reason == null && references)
                foreach (var reference in node.References)
                    if (nodes.TryGetValue(reference.Path, out var dependency) && Need(dependency, visiting) != null)
                    {
                        reason = L.T("{0} is not up to date.", dependency.Name);
                        break;
                    }
            visiting.Remove(node.Path);
            return needed[node.Path] = reason;
        }
        var states = nodes.Values.Select(node =>
        {
            var reason = Need(node, []);
            var status = reason == null ? "upToDate" : !node.Checked ? "notChecked" : node.Reason == null ? "dependency" : "outOfDate";
            return new State(node.Path, node.Name, status, reason);
        }).ToArray();
        return new { projects = states, roots, build = roots.Where(root => needed.GetValueOrDefault(root) != null).ToArray() };
    }

    static async Task Inspect(Solution solution, Node node, long since, bool failed)
    {
        var file = node.Path;
        var language = Evaluation.LanguageOf(file);
        if (!File.Exists(file) || !Solution.Supported(file))
        {
            node.Reason = L.T("The project cannot be found.");
            return;
        }
        if (language is not ("cs" or "vb" or "fs") || !Evaluation.IsSdkStyle(file) || await Evaluation.UsesNativeMsBuild(file))
        {
            node.Reason = language == "cpp" ? L.T("C++ projects are checked by MSBuild.") : L.T("Only SDK-style .NET projects are checked without MSBuild.");
            return;
        }
        var project = solution.Model.SolutionProjects.FirstOrDefault(p => Solution.Paths.Equals(solution.FullPath(p), file));
        var globals = project != null ? Evaluation.Globals(solution, project)
            : new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["Configuration"] = solution.Active.ConfigurationName,
                ["Platform"] = solution.Active.Platform == "Any CPU" ? "AnyCPU" : solution.Active.Platform
            };
        var (outer, _) = await Evaluation.Raw(file, globals, Properties, Items, Metadata);
        if (outer.Properties.GetValueOrDefault("DisableFastUpToDateCheck")?.Equals("true", StringComparison.OrdinalIgnoreCase) == true)
        {
            node.Reason = L.T("The fast up-to-date check is disabled for this project (DisableFastUpToDateCheck).");
            return;
        }
        node.Checked = true;
        var directory = Path.GetDirectoryName(file)!;
        foreach (var item in outer.Items.Where(i => i.Type == "ProjectReference"))
        {
            var reference = item.Metadata.GetValueOrDefault("FullPath") is { Length: > 0 } full ? full : Solution.Resolve(directory, item.Identity);
            bool False(string name) => string.Equals(item.Metadata.GetValueOrDefault(name), "false", StringComparison.OrdinalIgnoreCase);
            node.References.Add((Path.GetFullPath(reference), !False("ReferenceOutputAssembly"), !False("Private")));
        }
        if (failed)
        {
            node.Reason = L.T("The last build of this project failed.");
            return;
        }
        var frameworks = (outer.Properties.GetValueOrDefault("TargetFrameworks") ?? "")
            .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        // Multi-targeted projects: every target framework is checked (inner evaluations).
        var evaluations = new List<(RawEvaluation Raw, string? Framework)>();
        if (frameworks.Length > 1 && string.IsNullOrEmpty(outer.Properties.GetValueOrDefault("TargetFramework")))
            foreach (var framework in frameworks)
                evaluations.Add(((await Evaluation.Raw(file, new(globals, StringComparer.OrdinalIgnoreCase) { ["TargetFramework"] = framework },
                    Properties, Items, Metadata)).Item1, framework));
        else evaluations.Add((outer, null));
        foreach (var (raw, framework) in evaluations)
        {
            var reason = Compare(node, file, raw, since);
            if (reason != null)
            {
                node.Reason = framework == null ? reason : $"{framework}: {reason}";
                return;
            }
        }
    }

    // Compares the outputs of one target framework with its inputs and copied files; updates the times of the node.
    static string? Compare(Node node, string file, RawEvaluation raw, long since)
    {
        var directory = Path.GetDirectoryName(file)!;
        string Value(string name) => raw.Properties.GetValueOrDefault(name) ?? "";
        string Full(RawItem item) => item.Metadata.GetValueOrDefault("FullPath") is { Length: > 0 } full ? full : Solution.Resolve(directory, item.Identity);
        // Outputs: all must exist; the earliest one is compared with the inputs.
        var target = Value("TargetPath") is { Length: > 0 } path ? Solution.Resolve(directory, path) : null;
        if (target == null) return L.T("The project has no output to compare.");
        var outputs = new List<string> { target };
        outputs.AddRange(raw.Items.Where(i => i.Type is "IntermediateAssembly" or "UpToDateCheckBuilt").Select(Full));
        long earliest = long.MaxValue;
        var earliestOutput = "";
        foreach (var output in outputs.Distinct(Solution.Paths))
        {
            var info = new FileInfo(output);
            if (!info.Exists) return L.T("The output {0} does not exist.", output);
            if (info.LastWriteTimeUtc.Ticks < earliest) (earliest, earliestOutput) = (info.LastWriteTimeUtc.Ticks, output);
        }
        var targetTime = File.GetLastWriteTimeUtc(target).Ticks;
        var referenceAssembly = Value("TargetRefPath") is { Length: > 0 } refPath && new FileInfo(Solution.Resolve(directory, refPath)) is { Exists: true } refInfo
            ? refInfo.LastWriteTimeUtc.Ticks : targetTime;
        node.Output = Math.Max(node.Output, targetTime);
        node.ReferenceAssembly = Math.Max(node.ReferenceAssembly, referenceAssembly);
        if (earliest < node.Earliest) (node.Earliest, node.EarliestOutput) = (earliest, earliestOutput);
        foreach (var marker in raw.Items.Where(i => i.Type == "CopyUpToDateMarker").Select(Full))
        {
            var info = new FileInfo(marker);
            if (info.Exists) node.Marker = Math.Max(node.Marker, info.LastWriteTimeUtc.Ticks);
        }
        // Inputs.
        var inputs = new List<string> { file };
        inputs.AddRange(EvaluationCache.UserImports(raw));
        if (Value("ProjectAssetsFile") is { Length: > 0 } assets) inputs.Add(Solution.Resolve(directory, assets));
        foreach (var item in raw.Items.Where(i => InputTypes.Contains(i.Type)))
            inputs.Add(item.Type != "Reference" ? Full(item)
                : item.Metadata.GetValueOrDefault("HintPath") is { Length: > 0 } hint ? Solution.Resolve(directory, hint) : "");
        for (var current = directory; current != null; current = Path.GetDirectoryName(current))
        {
            inputs.Add(Path.Combine(current, ".editorconfig"));
            inputs.Add(Path.Combine(current, ".globalconfig"));
        }
        // Restore writes project.assets.json and the nuget.g.props/targets imports (MSBuildProjectExtensionsPath) at the
        // start of the build, before compiling: they are compared with the outputs, not with the start of the last build.
        var restored = Value("MSBuildProjectExtensionsPath") is { Length: > 0 } extensions ? Solution.Resolve(directory, extensions) : null;
        long latest = 0, edited = 0;
        string latestInput = "", editedInput = "";
        foreach (var input in inputs.Where(i => i.Length > 0).Distinct(Solution.Paths))
        {
            var info = new FileInfo(input);
            if (!info.Exists) continue;
            var time = info.LastWriteTimeUtc.Ticks;
            if (time > latest) (latest, latestInput) = (time, input);
            if (time > edited && (restored == null || !Under(info.FullName, restored))) (edited, editedInput) = (time, input);
        }
        if (latest > earliest) return L.T("{0} is newer than the output {1}.", latestInput, earliestOutput);
        if (since > 0 && edited > since) return L.T("{0} was modified after the last build started.", editedInput);
        // Files copied to the output folder, at their TargetPath (Link, or their path in the project folder): the item types
        // whose CopyToOutputDirectory MSBuild applies (GetCopyToOutputDirectoryItems). References are copied as Copy Local
        // files whatever their metadata (MSTest.TestFramework sets it on a Reference).
        var outDir = Solution.Resolve(directory, Value("OutDir") is { Length: > 0 } outFolder ? outFolder : Path.GetDirectoryName(target)!);
        foreach (var item in raw.Items)
        {
            if (item.Type is not ("None" or "Content" or "Compile" or "EmbeddedResource")) continue;
            var mode = item.Metadata.GetValueOrDefault("CopyToOutputDirectory") ?? "";
            if (mode is not ("PreserveNewest" or "Always" or "IfDifferent")) continue;
            var source = new FileInfo(Full(item));
            if (!source.Exists) return L.T("The file {0} to copy to the output folder does not exist.", source.FullName);
            var relative = item.Metadata.GetValueOrDefault("TargetPath") is { Length: > 0 } itemTarget ? itemTarget
                : item.Metadata.GetValueOrDefault("Link") is { Length: > 0 } link ? link
                : Under(source.FullName, directory) ? Path.GetRelativePath(directory, source.FullName) : source.Name;
            var copy = new FileInfo(Path.Combine(outDir, relative));
            if (!copy.Exists) return L.T("{0} is not copied to the output folder yet.", source.FullName);
            if (mode == "PreserveNewest" ? source.LastWriteTimeUtc > copy.LastWriteTimeUtc
                : source.LastWriteTimeUtc != copy.LastWriteTimeUtc || source.Length != copy.Length)
                return L.T("{0} differs from its copy in the output folder.", source.FullName);
        }
        return null;
    }
}
