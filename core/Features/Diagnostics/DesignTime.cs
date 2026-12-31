using System.Diagnostics;
using System.Security;
using System.Text;

namespace DrLoveDiagnostics;

// Design-Time Build Inspector: the evaluation of one project as the IDE's design-time builds see it (properties with their
// unevaluated value and definition, items, item definitions, imports and targets), and the design-time targets run the way
// Visual Studio runs them (DesignTimeBuild, no compiler execution, no project reference builds), recorded in a binary log.
static class DesignTime
{
    // Design-time targets of the .NET SDK, NuGet, the managed project system and the C++ project system.
    public static readonly string[] Known =
    [
        "ResolveAssemblyReferencesDesignTime", "ResolveProjectReferencesDesignTime", "ResolvePackageDependenciesDesignTime",
        "ResolveComReferencesDesignTime", "ResolveFrameworkReferencesDesignTime", "ResolveAnalyzerReferencesDesignTime",
        "CollectResolvedSDKReferencesDesignTime", "CollectPackageReferences", "CollectFrameworkReferences", "CollectPackageDownloads",
        "CollectCentralPackageVersions", "CollectAnalyzersDesignTime", "CollectUpToDateCheckInputDesignTime",
        "CollectUpToDateCheckOutputDesignTime", "CollectUpToDateCheckBuiltDesignTime", "CompileDesignTime",
        "GetClCommandLines", "GetProjectDirectories", "GetGeneratedFiles"
    ];

    // Global properties of a Visual Studio design-time build.
    static readonly (string Name, string Value)[] Properties =
    [
        ("DesignTimeBuild", "true"), ("BuildingProject", "false"), ("SkipCompilerExecution", "true"), ("ProvideCommandLineArgs", "true"),
        ("BuildProjectReferences", "false"), ("BuildingInsideVisualStudio", "true"), ("GenerateFullPaths", "true")
    ];

    static (string File, Dictionary<string, string> Globals, ConfigurationPair Configuration, string? Framework) Context(Solution solution, Request request)
    {
        var entry = solution.Project(request.Project);
        var file = solution.FullPath(entry);
        if (!File.Exists(file)) throw new FileNotFoundException(L.T("The project \"{0}\" cannot be found.", file));
        if (!Solution.Supported(file) || global::Evaluation.LanguageOf(file) == "shared")
            throw new InvalidDataException(L.T("The project \"{0}\" is not an MSBuild project.", file));
        var configuration = solution.ResolveConfiguration(entry, request.Scope);
        var framework = request.OptionalText("framework") is { Length: > 0 } selected ? selected : null;
        var globals = global::Evaluation.Globals(solution, entry, framework, configuration);
        foreach (var (name, value) in Properties) globals[name] = value;
        globals["CurrentSolutionConfigurationContents"] = SolutionConfiguration(solution, request.Scope);
        return (file, globals, configuration, framework);
    }

    // The project configurations of the solution configuration, as Visual Studio passes them to design-time builds.
    // Single-quoted attributes: MSBuild removes double quotes from command-line property values.
    static string SolutionConfiguration(Solution solution, ConfigurationPair? scope)
    {
        scope ??= solution.Active;
        var text = new StringBuilder("<SolutionConfiguration>");
        foreach (var project in solution.Model.SolutionProjects)
        {
            var file = solution.FullPath(project);
            if (!Solution.Supported(file)) continue;
            var (type, platform, build, _) = project.GetProjectConfiguration(scope.ConfigurationName, scope.Platform);
            var value = $"{type ?? scope.ConfigurationName}|{(platform ?? scope.Platform) switch { "Any CPU" => "AnyCPU", var other => other }}";
            text.Append($"<ProjectConfiguration Project='{project.Id:B}' AbsolutePath='{SecurityElement.Escape(file)}' BuildProjectInSolution='{(build ? "True" : "False")}'>")
                .Append(SecurityElement.Escape(value)).Append("</ProjectConfiguration>");
        }
        return text.Append("</SolutionConfiguration>").ToString();
    }

    public static async Task<object> Evaluate(Solution solution, Request request)
    {
        var (file, globals, configuration, framework) = Context(solution, request);
        var inspection = await Inspector.Inspect(file, globals, true);
        var frameworks = (inspection.Values.GetValueOrDefault("TargetFrameworks") ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var names = (inspection.Targets ?? []).Select(t => t.Name).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return new
        {
            project = file,
            name = Path.GetFileNameWithoutExtension(file),
            configuration = new { configuration.ConfigurationName, configuration.Platform },
            framework,
            frameworks,
            candidates = Known.Where(names.Contains).ToList(),
            inspection
        };
    }

    // Keeps the latest logs of a project's design-time builds (they can be opened in the log viewer).
    static string LogFile(string file)
    {
        var folder = Path.Combine(Path.GetTempPath(), "drlove-diagnostics", Inspector.Hash(file), "designtime");
        Directory.CreateDirectory(folder);
        foreach (var old in new DirectoryInfo(folder).GetFiles("*.binlog").OrderByDescending(f => f.LastWriteTimeUtc).Skip(4))
            try { old.Delete(); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        return Path.Combine(folder, $"designtime-{DateTime.Now:yyyyMMdd-HHmmss-fff}.binlog");
    }

    public static async Task<object> Build(Solution solution, Request request)
    {
        var (file, globals, _, _) = Context(solution, request);
        var targets = (request.Field<string[]>("targets") ?? [])
            .Where(t => t.Length > 0 && t.All(c => char.IsLetterOrDigit(c) || c is '_' or '-' or '.'))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (targets.Length == 0) throw new InvalidDataException(L.T("Choose at least one design-time target."));
        var native = await global::Evaluation.UsesNativeMsBuild(file);
        var exe = native ? await global::Evaluation.NativeMsBuildFor(file) : Environment.ProcessPath!;
        var log = LogFile(file);
        var start = new ProcessStartInfo(exe) { WorkingDirectory = Path.GetDirectoryName(file)! };
        if (!native) start.ArgumentList.Add("msbuild");
        start.ArgumentList.Add(file);
        start.ArgumentList.Add("-nologo");
        start.ArgumentList.Add("-noAutoResponse");
        start.ArgumentList.Add("-nodeReuse:false");
        start.ArgumentList.Add("-verbosity:minimal");
        start.ArgumentList.Add("-consoleLoggerParameters:NoSummary;DisableConsoleColor");
        foreach (var (name, value) in globals) start.Property(name, value);
        start.ArgumentList.Add("-target:" + string.Join(";", targets));
        start.ArgumentList.Add("-bl:" + log);
        // Target outputs (the items design-time targets return) are recorded in the log.
        start.Environment["MSBUILDTARGETOUTPUTLOGGING"] = "1";
        var commandLine = $"{exe} {string.Join(" ", start.ArgumentList.Select(a => a.Contains(' ') ? $"\"{a}\"" : a))}";
        var run = await DiagnosticEnvironment.Capture(start, 600);
        LogModel? model = null;
        string? problem = null;
        if (File.Exists(log))
        {
            try { model = await BinaryLog.Open(log); }
            catch (Exception error) { problem = error.Message; }
        }
        var messages = new List<DiagnosticMessage>();
        var results = new List<object>();
        var executed = new List<object>();
        if (model != null)
        {
            foreach (var node in model.Nodes.Where(n => n.Kind is "error" or "warning" && n.Link < 0).Take(500))
                messages.Add(new(node.Kind, node.Code, node.Detail ?? node.Text, node.File, node.Line, node.Column));
            var project = model.Root.Children?.Select(id => model.Nodes[id]).FirstOrDefault(n => n.Kind == "project");
            var children = project?.Children?.Select(id => model.Nodes[id]).Where(n => n.Kind == "target").ToList() ?? [];
            static double? Duration(LogNode node) => node.End > node.Start ? (node.End - node.Start).TotalMilliseconds : null;
            foreach (var target in targets)
            {
                var node = children.FirstOrDefault(n => n.Text.Equals(target, StringComparison.OrdinalIgnoreCase));
                var outputs = node == null ? null : model.TargetOutputs.GetValueOrDefault(node.Id);
                results.Add(new
                {
                    name = target, id = node?.Id, ran = node != null, failed = node?.Failed ?? false, duration = node == null ? null : Duration(node),
                    errors = node?.Errors ?? 0, warnings = node?.Warnings ?? 0,
                    outputs = (outputs ?? []).Take(2000).Select(i => new { type = i.Type, include = i.Include, metadata = i.Metadata.Select(m => new[] { m.Key, m.Value }) }),
                    outputCount = outputs?.Count ?? 0
                });
            }
            foreach (var node in children)
                executed.Add(new { id = node.Id, name = node.Text, duration = Duration(node), failed = node.Failed, file = node.File });
        }
        else
        {
            messages.AddRange(DiagnosticEnvironment.ParseMessages(run.Output + "\n" + run.Errors));
            if (problem == null && run.ExitCode != 0 && messages.Count == 0)
                messages.Add(new("error", null, (run.Errors + "\n" + run.Output).Trim(), file, 0, 0));
        }
        return new
        {
            project = file,
            log = File.Exists(log) ? log : null,
            exitCode = run.ExitCode,
            succeeded = run.ExitCode == 0,
            duration = run.Milliseconds,
            engine = native ? "native" : "msbuild",
            commandLine,
            globals = globals.OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase).Select(g => new[] { g.Key, g.Value }),
            targets = results,
            executed,
            messages,
            problem
        };
    }
}
