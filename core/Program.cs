using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.VisualStudio.SolutionPersistence.Model;
using Microsoft.VisualStudio.SolutionPersistence.Serializer;

Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
// "--server [root]" keeps the process alive for many requests; otherwise a single JSON request is read from stdin
// (builds use this mode so their output can be streamed and cancelled).
if (args is ["--server", ..])
{
    Locator.Root = args.ElementAtOrDefault(1);
    return await Host.Serve();
}
try
{
    var request = JsonSerializer.Deserialize<Request>(Console.ReadLine() ?? "", Host.Options)
        ?? throw new InvalidDataException(L.T("The request is missing."));
    Locator.Root = Path.GetDirectoryName(Path.GetFullPath(request.Solution));
    if (request.Action == "build")
        return await Build.Execute(await Solution.Open(request.Solution, request.Settings), request);
    Console.Write(JsonSerializer.Serialize(await Host.Handle(request), Host.Options));
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine(Host.Message(error));
    return 1;
}

record ConfigurationPair(string ConfigurationName, string Platform)
{
    public static string DisplayPlatform(string value) => value == "AnyCPU" ? "Any CPU" : value;
    public string Condition(bool msbuildPlatform = true) =>
        $"'$(Configuration)|$(Platform)'=='{ConfigurationName}|{(msbuildPlatform && Platform == "Any CPU" ? "AnyCPU" : Platform)}'";
}
record Settings(ConfigurationPair? Active, Dictionary<string, string>? Frameworks, string[]? Unloaded, string[]? Loaded);
record Request(string Action, string Solution, string? Project, string? Folder, string? File, string? Name,
    Settings? Settings, ConfigurationPair? Mapping, string? Target, long? Id = null, string[]? Files = null,
    string[]? Projects = null, string? Link = null, string? Value = null, string? Property = null,
    ConfigurationPair? Scope = null, string? Source = null, bool? Flag = null, bool? Deploy = null,
    string? Destination = null, string? Item = null, string? Metadata = null, string? Kind = null,
    // Free-form payload of feature actions (core/Features): each feature reads its own fields.
    JsonNode? Data = null);

static class Host
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web);
    static readonly SemaphoreSlim writes = new(1, 1);
    // Read-only actions run concurrently; every other action is serialized so edits never interleave.
    static readonly HashSet<string> Reads = ["read", "evaluate", "choices", "configurations", "buildOrder", "dependencyGraph", "tools", "comLibraries", "toolsets", "upToDate"];

    // User-facing text of an exception, flattening aggregate exceptions.
    public static string Message(Exception error) => error switch
    {
        AggregateException { InnerExceptions.Count: 1 } single => Message(single.InnerExceptions[0]),
        AggregateException many => string.Join(" ", many.InnerExceptions.Select(Message)),
        _ => error.Message
    };

    public static async Task<object> Handle(Request request)
    {
        // Feature areas (core/Features) declare their own read-only and solution-less actions.
        var feature = Features.For(request.Action);
        var write = feature is null ? !Reads.Contains(request.Action) : !feature.Reads.Contains(request.Action);
        if (write) await writes.WaitAsync();
        try
        {
            if (feature is not null)
                return await feature.Handle(feature.Global.Contains(request.Action) ? null : await Solution.Open(request.Solution, request.Settings), request);
            switch (request.Action)
            {
                case "createSolution": return await Editor.CreateSolution(request);
                case "tools": return await Tools.Describe(request.Solution);
                case "comLibraries": return Tools.ComLibraries();
                case "toolsets": return await Tools.CppToolsets();
                case "createCppProject": return await Templates.CreateCppProject(request);
                // Reload Solution: the next evaluations of these projects run MSBuild again (EvaluationCache).
                case "forgetEvaluations": return new { count = EvaluationCache.Forget(request.Projects ?? []) };
            }
            var solution = await Solution.Open(request.Solution, request.Settings);
            return request.Action switch
            {
                "read" => solution.Describe(),
                "evaluate" => await Evaluation.Read(solution, solution.Project(request.Project), showAll: request.Flag == true,
                    extra: request.Property, configuration: request.Scope),
                "choices" => request.Projects is { } many ? await Evaluation.ReadLight(solution, many)
                    : await Evaluation.Read(solution, solution.Project(request.Project), ignoreFramework: true, light: true),
                "configurations" => solution.Table(),
                "buildOrder" => await Editor.BuildOrder(solution),
                "dependencyGraph" => await Editor.DependencyGraph(solution),
                "upToDate" => await UpToDate.Run(solution, request),
                _ => await Editor.Apply(solution, request)
            };
        }
        finally
        {
            if (write) writes.Release();
        }
    }

    // One JSON request per line, answered by id. Builds keep their own process for streaming and cancellation.
    public static async Task<int> Serve()
    {
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        Console.SetOut(Console.Error);
        var gate = new SemaphoreSlim(1, 1);
        var pending = new List<Task>();
        while (await Console.In.ReadLineAsync() is { } line)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            pending.Add(Task.Run(async () =>
            {
                long id = 0;
                string reply;
                try
                {
                    using (var document = JsonDocument.Parse(line))
                        if (document.RootElement.TryGetProperty("id", out var value)) id = value.GetInt64();
                    var request = JsonSerializer.Deserialize<Request>(line, Options) ?? throw new InvalidDataException(L.T("The request is empty."));
                    reply = JsonSerializer.Serialize(new { id, result = await Handle(request) }, Options);
                }
                catch (Exception error)
                {
                    reply = JsonSerializer.Serialize(new { id, error = Message(error) }, Options);
                }
                await gate.WaitAsync();
                try { await output.WriteLineAsync(reply); }
                finally { gate.Release(); }
            }));
            pending.RemoveAll(task => task.IsCompleted);
        }
        await Task.WhenAll(pending);
        return 0;
    }
}

// A .sln/.slnx solution (optionally opened through a .slnf solution filter) with the extension's per-user settings:
// active solution configuration, selected target frameworks and project load state.
class Solution(string path, byte[] source, SolutionModel model, Settings? settings, string? filterPath, byte[]? filterSource, HashSet<string>? filter)
{
    public string FilePath => path;
    public string? FilterPath => filterPath;
    public HashSet<string>? Filter => filter;
    public string Directory => Path.GetDirectoryName(path)!;
    public SolutionModel Model => model;
    public Settings? Settings => settings;
    public ConfigurationPair Active { get; } = settings?.Active ?? new(
        model.BuildTypes.Contains("Debug") ? "Debug" : model.BuildTypes.FirstOrDefault() ?? "Debug",
        model.Platforms.FirstOrDefault() ?? "Any CPU");
    public string? Framework(string project) => settings?.Frameworks?.GetValueOrDefault(project);
    bool filterChanged;

    // Project configuration mapped to the active (or given) solution configuration, as in Configuration Manager.
    public ConfigurationPair ResolveConfiguration(SolutionProjectModel project, ConfigurationPair? scope = null)
    {
        scope ??= Active;
        var (name, platform, _, _) = project.GetProjectConfiguration(scope.ConfigurationName, scope.Platform);
        return new(name ?? scope.ConfigurationName, ConfigurationPair.DisplayPlatform(platform ?? scope.Platform));
    }

    public static readonly StringComparer Paths = OperatingSystem.IsWindows()
        ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    public static string Resolve(string directory, string relative) =>
        Path.GetFullPath(relative.Replace('\\', Path.DirectorySeparatorChar), directory);

    // Opens a file for reading without preventing other programs from writing it meanwhile (an editor saving the solution
    // or a project while the tree is evaluated): the file watcher reads it again after the write.
    public static FileStream OpenShared(string file) => new(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

    public static async Task<byte[]> ReadShared(string file)
    {
        await using var stream = OpenShared(file);
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer);
        return buffer.ToArray();
    }

    public static string ReadSharedText(string file)
    {
        using var reader = new StreamReader(OpenShared(file));
        return reader.ReadToEnd();
    }

    public string FullPath(SolutionProjectModel project) => Resolve(Directory, project.FilePath);

    // Updates the solution items located at, or under, a renamed file or folder.
    public bool RenameItem(string from, string to)
    {
        var changed = false;
        foreach (var folder in model.SolutionFolders)
        foreach (var file in (folder.Files ?? []).ToArray())
        {
            var full = Resolve(Directory, file);
            string? target = Paths.Equals(full, from) ? to
                : full.StartsWith(from + Path.DirectorySeparatorChar, Paths == StringComparer.Ordinal
                    ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase) ? to + full[from.Length..] : null;
            if (target == null) continue;
            folder.RemoveFile(file);
            folder.AddFile(Path.GetRelativePath(Directory, target));
            changed = true;
        }
        return changed;
    }

    // Keeps the solution filter in sync when a project is renamed (from, to), added (to) or removed (from).
    public void FilterProject(string? from, string? to)
    {
        if (filter == null || from != null && !filter.Remove(from)) return;
        if (to != null) filter.Add(to);
        filterChanged = true;
    }

    public SolutionProjectModel Project(string? file) =>
        model.SolutionProjects.SingleOrDefault(p => Paths.Equals(FullPath(p), file))
        ?? throw new InvalidOperationException(L.T("The project is no longer part of the solution."));

    // MSBuild project files (*proj), except setup (.vdproj) and pre-2010 C++ (.vcproj) projects, which MSBuild cannot load.
    public static bool Supported(string file)
    {
        var extension = Path.GetExtension(file).ToLowerInvariant();
        return extension.EndsWith("proj") && extension is not (".vdproj" or ".vcproj");
    }

    public static async Task<SolutionModel> Parse(string file, byte[] bytes)
    {
        using var input = new MemoryStream(bytes);
        return Path.GetExtension(file).ToLowerInvariant() switch
        {
            ".sln" => await SolutionSerializers.SlnFileV12.OpenAsync(input, default),
            ".slnx" => await SolutionSerializers.SlnXml.OpenAsync(input, default),
            _ => throw new InvalidDataException(L.T("This solution format is not supported."))
        };
    }

    public static async Task<byte[]> Serialize(string file, SolutionModel model)
    {
        using var output = new MemoryStream();
        if (file.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase))
            await SolutionSerializers.SlnXml.SaveAsync(output, model, default);
        else
            await SolutionSerializers.SlnFileV12.SaveAsync(output, model, default);
        return output.ToArray();
    }

    // Opens a solution, or the solution referenced by a .slnf filter (whose project list then restricts builds and views).
    public static async Task<Solution> Open(string file, Settings? settings)
    {
        string? filterPath = null;
        byte[]? filterBytes = null;
        HashSet<string>? filter = null;
        if (file.EndsWith(".slnf", StringComparison.OrdinalIgnoreCase))
        {
            filterPath = file;
            filterBytes = await ReadShared(file);
            var root = JsonNode.Parse(filterBytes, documentOptions: new() { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true })
                ?["solution"] ?? throw new InvalidDataException(L.T("Invalid solution filter: the \"{0}\" property is missing.", "solution"));
            file = Resolve(Path.GetDirectoryName(filterPath)!, root["path"]?.GetValue<string>()
                ?? throw new InvalidDataException(L.T("Invalid solution filter: the solution path is missing.")));
            filter = (root["projects"]?.AsArray() ?? []).Select(p => Resolve(Path.GetDirectoryName(file)!, p!.GetValue<string>()))
                .ToHashSet(Paths);
        }
        var bytes = await ReadShared(file);
        var solution = new Solution(file, bytes, await Parse(file, bytes), settings, filterPath, filterBytes, filter);
        if (settings?.Active is { } active && (!solution.Model.BuildTypes.Contains(active.ConfigurationName) ||
            !solution.Model.Platforms.Contains(active.Platform)))
            throw new InvalidDataException(L.T("The selected configuration is not available. Choose another solution configuration."));
        return solution;
    }

    // Content of a .slnf file listing `projects`, with paths relative to the solution as Visual Studio writes them.
    public static byte[] FilterBytes(string filterFile, string solutionFile, IEnumerable<string> projects)
    {
        var directory = Path.GetDirectoryName(solutionFile)!;
        var json = new JsonObject
        {
            ["solution"] = new JsonObject
            {
                ["path"] = Path.GetRelativePath(Path.GetDirectoryName(filterFile)!, solutionFile),
                ["projects"] = new JsonArray(projects.Select(p => (JsonNode)Path.GetRelativePath(directory, p))
                    .OrderBy(p => p.GetValue<string>(), StringComparer.OrdinalIgnoreCase).ToArray())
            }
        };
        return Encoding.UTF8.GetBytes(json.ToJsonString(new JsonSerializerOptions { WriteIndented = true }).ReplaceLineEndings("\r\n"));
    }

    // Stages the serialized solution (and filter) in `changes`. The output is parsed back and compared with the model
    // so that an edit the solution format cannot represent fails instead of silently losing data.
    public async Task Save(Changes changes, Request? request = null)
    {
        if (model.SerializerExtension?.Tarnished == true)
            throw new InvalidDataException(L.T("Repair the solution in Visual Studio before modifying it."));
        // .slnx files may omit the implicit Debug/Release and Any CPU dimensions; the serializer writes them back.
        if (model.BuildTypes.Count == 0)
        {
            model.AddBuildType("Debug");
            model.AddBuildType("Release");
        }
        if (model.Platforms.Count == 0) model.AddPlatform("Any CPU");
        var bytes = await Serialize(path, model);
        var check = await Parse(path, bytes);
        var projects = check.SolutionProjects.ToDictionary(FullPath, Paths);
        if (request?.Mapping is { } expected && request.Action == "mapProject" && ResolveConfiguration(projects[request.Project!]) != expected)
            throw new InvalidDataException(L.T("The solution format did not preserve the project configuration mapping."));
        // An empty list stands for the implicit Debug/Release and Any CPU dimensions.
        static HashSet<string> Dimension(IEnumerable<string> values, params string[] defaults)
        {
            var set = values.Select(ConfigurationPair.DisplayPlatform).ToHashSet();
            return set.Count == 0 ? [.. defaults] : set;
        }
        var reason = check.SerializerExtension?.Tarnished == true ? L.T("Unable to validate the modified solution: damaged format.")
            : projects.Count != model.SolutionProjects.Count
                ? L.T("Unable to validate the modified solution: projects ({0} → {1}).", model.SolutionProjects.Count, projects.Count)
            : !Dimension(check.BuildTypes, "Debug", "Release").SetEquals(Dimension(model.BuildTypes, "Debug", "Release"))
                ? L.T("Unable to validate the modified solution: configurations ({0} → {1}).",
                    string.Join(", ", model.BuildTypes), string.Join(", ", check.BuildTypes))
            : !Dimension(check.Platforms, "Any CPU").SetEquals(Dimension(model.Platforms, "Any CPU"))
                ? L.T("Unable to validate the modified solution: platforms ({0} → {1}).",
                    string.Join(", ", model.Platforms), string.Join(", ", check.Platforms))
            : !check.SolutionFolders.Select(f => f.Path).ToHashSet().SetEquals(model.SolutionFolders.Select(f => f.Path))
                ? L.T("Unable to validate the modified solution: folders ({0} → {1}).",
                    string.Join(", ", model.SolutionFolders.Select(f => f.Path)), string.Join(", ", check.SolutionFolders.Select(f => f.Path)))
            : model.SolutionProjects.FirstOrDefault(p => !projects.TryGetValue(FullPath(p), out var saved) ||
                p.Parent?.Path != saved.Parent?.Path ||
                !(p.Dependencies ?? []).Select(FullPath).ToHashSet(Paths).SetEquals((saved.Dependencies ?? []).Select(FullPath))) is { } changed
                ? L.T("Unable to validate the modified solution: project {0}.", changed.FilePath)
            : null;
        if (reason != null)
            throw new InvalidDataException(reason);
        foreach (var project in model.SolutionProjects)
        foreach (var type in model.BuildTypes)
        foreach (var platform in model.Platforms)
        {
            var before = project.GetProjectConfiguration(type, platform);
            var after = projects[FullPath(project)].GetProjectConfiguration(type, platform);
            if (before.Platform != null) before.Platform = ConfigurationPair.DisplayPlatform(before.Platform);
            if (after.Platform != null) after.Platform = ConfigurationPair.DisplayPlatform(after.Platform);
            if (before != after)
                throw new InvalidDataException(L.T("The project configuration mapping of {0} ({1}|{2}) was not preserved: {3} → {4}.",
                    project.FilePath, type, platform, before, after));
        }
        if (!bytes.SequenceEqual(source)) changes.Replace(path, source, bytes);
        if (filterChanged && filterPath != null && filter != null)
            changes.Replace(filterPath, filterSource!, FilterBytes(filterPath, path, filter));
    }

    public object Table() => new
    {
        model.BuildTypes,
        model.Platforms,
        projects = model.SolutionProjects.Select(p => new
        {
            name = p.ActualDisplayName, path = FullPath(p),
            rows = model.BuildTypes.SelectMany(type => model.Platforms.Select(platform =>
            {
                var (projectType, projectPlatform, build, deploy) = p.GetProjectConfiguration(type, platform);
                return new
                {
                    solution = new ConfigurationPair(type, platform),
                    project = new ConfigurationPair(projectType ?? type, ConfigurationPair.DisplayPlatform(projectPlatform ?? platform)),
                    build, deploy
                };
            }))
        })
    };

    public object Describe() => new
    {
        path,
        filter = filterPath,
        model.BuildTypes,
        model.Platforms,
        Active,
        folders = model.SolutionFolders.Select(f => new
        {
            f.Name, f.Path, parent = f.Parent?.Path,
            files = (f.Files ?? []).Select(file => Resolve(Directory, file))
        }),
        projects = model.SolutionProjects.Select(p =>
        {
            var (_, _, build, deploy) = p.GetProjectConfiguration(Active.ConfigurationName, Active.Platform);
            return new
            {
                name = p.ActualDisplayName, path = FullPath(p), folder = p.Parent?.Path,
                supported = Supported(p.FilePath), exists = Path.Exists(FullPath(p)),
                filtered = filter == null || filter.Contains(FullPath(p)),
                mapping = ResolveConfiguration(p), build, deploy,
                dependencies = (p.Dependencies ?? []).Select(FullPath),
                website = p.TypeId == SolutionFeatures.WebsiteType
            };
        })
    };
}
