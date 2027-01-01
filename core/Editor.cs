using System.Text;
using System.Text.RegularExpressions;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// Applies the edits requested by the extension to solutions (.sln, .slnx, .slnf) and MSBuild projects.
// Every edit is staged in a Changes transaction. Project edits are then validated by re-evaluating the project with
// MSBuild and rolled back when the evaluation does not show the expected result (e.g. a glob still includes a file).
static partial class Editor
{
    static string Rejected => L.T("Change rolled back: the MSBuild re-evaluation did not show the expected result.");
    // Where one solution configuration/platform maps in a project: project configuration, project platform, Build and Deploy.
    record struct Row(string Type, string Platform, bool Build, bool Deploy);

    // Actions that edit a project file (handled by Project) rather than the solution file.
    static readonly HashSet<string> ProjectActions = [
        "addFile", "includeFiles", "removeFile", "renameFile", "forgetFiles", "moveFiles", "copyFiles", "createFile",
        "createFolder", "renameDirectory", "createFilter", "renameFilter", "removeFilter", "setFilter", "setItemType",
        "setMetadata", "excludeFromConfiguration", "setProperty", "addReference", "removeReference",
        "addAssemblyReference", "addFrameworkReference", "addComReference"
    ];
    // Item metadata that the Properties window may edit.
    static readonly string[] EditableMetadata = [
        "CopyToOutputDirectory", "CopyToPublishDirectory", "Generator", "SubType", "DependentUpon", "Link", "Visible",
        "ExcludedFromBuild", "DeploymentContent", "FileType", "Private", "EmbedInteropTypes", "LastGenOutput"
    ];
    // Visual Studio writes these C++ properties in the "Configuration" and "Globals" property groups, respectively.
    static readonly HashSet<string> CppConfigurationProperties = [
        "ConfigurationType", "UseDebugLibraries", "PlatformToolset", "WholeProgramOptimization", "CharacterSet", "EnableASAN"
    ];
    static readonly HashSet<string> CppGlobals = ["WindowsTargetPlatformVersion", "RootNamespace", "Keyword", "VCProjectVersion"];

    [GeneratedRegex(@"^[A-Za-z_][A-Za-z0-9_.\-]*$")]
    private static partial Regex PropertyName();

    // Path of `from` renamed to `name` in the same folder; the extension must not change.
    static string Destination(string from, string? name)
    {
        CheckName(name);
        if (!Path.GetExtension(from).Equals(Path.GetExtension(name), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException(L.T("Enter a simple name that keeps the same extension."));
        return Path.Combine(Path.GetDirectoryName(from)!, name!);
    }

    // Accepts a single file name only, without characters that MSBuild or the solution formats interpret
    // (';', '%', '$', '@', wildcards...), and without leading/trailing spaces or a trailing dot.
    static void CheckName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            name.IndexOfAny(['/', '\\', ';', '%', '$', '@', '*', '?', '"', '|']) >= 0 || name != name.Trim() || name.EndsWith('.'))
            throw new ArgumentException(L.T("Enter a simple name without reserved characters."));
    }

    // Default item type (Build Action) of a file added to a project, as chosen by Visual Studio.
    public static string ItemType(string project, string file) =>
        (Path.GetExtension(project).ToLowerInvariant(), Path.GetExtension(file).ToLowerInvariant()) switch
        {
            (".csproj", ".cs") or (".fsproj", ".fs" or ".fsi") or (".vbproj", ".vb") or (".shproj", ".cs" or ".vb") => "Compile",
            (".vcxproj", ".c" or ".cc" or ".cpp" or ".cxx" or ".ixx" or ".cppm") => "ClCompile",
            (".vcxproj", ".h" or ".hh" or ".hpp" or ".hxx" or ".inl") => "ClInclude",
            (".vcxproj", ".rc") => "ResourceCompile",
            (".vcxproj", ".idl") => "Midl",
            (".vcxproj", ".asm") => "MASM",
            (".vcxproj", ".natvis") => "Natvis",
            (".vcxproj", ".ico" or ".bmp" or ".png" or ".cur") => "Image",
            (".vcxproj", ".txt") => "Text",
            (".csproj" or ".vbproj", ".xaml") => "Page",
            (_, ".resx") => "EmbeddedResource",
            _ => "None"
        };

    // True when the MSBuild evaluation includes `file` as an item (folders excluded).
    static bool Has(Evaluation evaluation, string file) =>
        evaluation.Files.Any(f => f.Kind != "Folder" && Solution.Paths.Equals(f.Path, file));

    // The files targeted by a request: `Files`, or the single `File`.
    static IEnumerable<string> Files(Request request) =>
        request.Files ?? (request.File != null ? [request.File] : throw new ArgumentException(L.T("No file was specified.")));

    // Path of `path` relative to `root`; rejects paths outside `root`.
    static string Under(string root, string path)
    {
        var relative = Path.GetRelativePath(root, path);
        if (Path.IsPathRooted(relative) || relative == ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar))
            throw new InvalidOperationException(L.T("This operation only applies to items in the project folder, but \"{0}\" is outside it.", path));
        return relative;
    }

    // ===== Solutions =====

    // Creates an empty solution with Debug/Release and Any CPU, like Visual Studio's Blank Solution.
    public static async Task<object> CreateSolution(Request request)
    {
        var path = Path.GetFullPath(request.Solution);
        if (Path.GetExtension(path).ToLowerInvariant() is not (".sln" or ".slnx"))
            throw new ArgumentException(L.T("Choose the .sln or .slnx extension."));
        CheckName(Path.GetFileName(path));
        var model = new SolutionModel();
        model.AddBuildType("Debug");
        model.AddBuildType("Release");
        model.AddPlatform("Any CPU");
        if (path.EndsWith(".sln", StringComparison.OrdinalIgnoreCase))
        {
            // Same header as a .sln created by Visual Studio 2022.
            model.VisualStudioProperties.Version = new Version(17, 0, 31903, 59);
            model.VisualStudioProperties.MinimumVersion = new Version(10, 0, 40219, 1);
        }
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var changes = new Changes();
        changes.Create(path, await Solution.Serialize(path, model));
        await changes.Commit();
        return new { path };
    }

    // Configuration table of a project: for each solution (configuration, platform), the project configuration it maps to.
    static Dictionary<(string Type, string Platform), Row> Table(SolutionModel model, SolutionProjectModel project) =>
        model.BuildTypes.SelectMany(type => model.Platforms.Select(platform => (type, platform))).ToDictionary(key => key, key =>
        {
            var (type, platform, build, deploy) = project.GetProjectConfiguration(key.type, key.platform);
            return new Row(type ?? key.type, ConfigurationPair.DisplayPlatform(platform ?? key.platform), build, deploy);
        });

    // Writes the tables back as explicit configuration rules and lets the model reduce them to the minimal set. The result
    // is then read back, and the edit is refused if any mapping did not survive.
    static void Apply(SolutionModel model, Dictionary<SolutionProjectModel, Dictionary<(string Type, string Platform), Row>> tables)
    {
        foreach (var (project, table) in tables)
        {
            var rules = new List<ConfigurationRule>();
            foreach (var ((type, platform), row) in table)
            {
                rules.Add(new(BuildDimension.BuildType, type, platform, row.Type));
                rules.Add(new(BuildDimension.Platform, type, platform, row.Platform));
                rules.Add(new(BuildDimension.Build, type, platform, row.Build ? "True" : "False"));
                rules.Add(new(BuildDimension.Deploy, type, platform, row.Deploy ? "True" : "False"));
            }
            project.ProjectConfigurationRules = rules;
        }
        model.DistillProjectConfigurations();
        foreach (var (project, table) in tables)
        {
            var actual = Table(model, project);
            foreach (var (key, row) in table)
                if (!actual.TryGetValue(key, out var value) || value != row)
                    throw new InvalidOperationException(L.T("The configuration mapping of \"{0}\" for {1}|{2} could not be applied.", project.FilePath, key.Type, key.Platform));
        }
    }

    // Configuration/platform pairs declared by the project, or null when unknown (read-only project type, evaluation failure).
    static async Task<ConfigurationPair[]?> Choices(Solution solution, SolutionProjectModel project)
    {
        try
        {
            var evaluation = await Evaluation.Read(solution, project, ignoreFramework: true, light: true);
            return evaluation.Engine == "folder" || evaluation.Choices.Length == 0 ? null : evaluation.Choices;
        }
        catch (Exception) { return null; }
    }

    // Project platform matching the solution platform `wanted`, treating x86/Win32 and Any CPU/AnyCPU as aliases.
    // With `fallback`, Any CPU may map to x64 (C++ projects have no Any CPU), then to x64 or the first platform.
    static string? MatchPlatform(IEnumerable<string> platforms, string wanted, bool fallback)
    {
        var list = platforms.ToList();
        string[] aliases = wanted switch
        {
            "x86" or "Win32" => ["x86", "Win32"],
            "Any CPU" or "AnyCPU" => ["Any CPU", "AnyCPU", .. fallback ? new[] { "x64" } : []],
            _ => [wanted]
        };
        foreach (var alias in aliases)
            if (list.FirstOrDefault(p => p.Equals(alias, StringComparison.OrdinalIgnoreCase)) is { } match) return match;
        return fallback ? list.FirstOrDefault(p => p == "x64") ?? list.FirstOrDefault() : null;
    }

    // Remaps the cells of a newly added project that point to configurations the project does not declare,
    // preferring the same configuration name and a matching platform, like Visual Studio.
    static async Task FitConfigurations(Solution solution, SolutionProjectModel entry)
    {
        if (await Choices(solution, entry) is not { } choices) return;
        var table = Table(solution.Model, entry);
        var changed = false;
        foreach (var key in table.Keys.ToList())
        {
            var row = table[key];
            if (choices.Contains(new ConfigurationPair(row.Type, row.Platform))) continue;
            var type = choices.Select(c => c.ConfigurationName).FirstOrDefault(t => t.Equals(key.Type, StringComparison.OrdinalIgnoreCase))
                ?? choices[0].ConfigurationName;
            var platform = MatchPlatform(choices.Where(c => c.ConfigurationName == type).Select(c => c.Platform), key.Platform, true)!;
            table[key] = row with { Type = type, Platform = platform };
            changed = true;
        }
        if (changed) Apply(solution.Model, new() { [entry] = table });
    }

    static string CheckConfigurationName(string? name)
    {
        CheckName(name);
        return name!;
    }

    // Adds a solution configuration (or platform), copying the mappings of `request.Source` ("Copy settings from") or the
    // defaults. Projects that declare a matching configuration/platform are mapped to it. With `request.Flag`
    // ("Create new project configurations/platforms"), SDK-style .NET projects also get the value added to their
    // Configurations/Platforms property.
    static async Task AddDimension(Solution solution, Request request, Changes changes, bool platform)
    {
        var model = solution.Model;
        var name = CheckConfigurationName(request.Name);
        var existing = platform ? model.Platforms : model.BuildTypes;
        if (existing.Any(v => ConfigurationPair.DisplayPlatform(v).Equals(ConfigurationPair.DisplayPlatform(name), StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException(L.T("\"{0}\" already exists.", name));
        if (request.Source != null && !existing.Contains(request.Source))
            throw new InvalidOperationException(L.T("The configuration or platform to copy settings from was not found."));
        var tables = model.SolutionProjects.ToDictionary(p => p, p => Table(model, p));
        if (platform) model.AddPlatform(name);
        else model.AddBuildType(name);
        using var batch = InProc.Batch();
        foreach (var (project, table) in tables)
        {
            var file = solution.FullPath(project);
            var choices = await Choices(solution, project);
            var createInProject = request.Flag == true && choices != null && Evaluation.LanguageOf(file) is "cs" or "vb" or "fs" &&
                Evaluation.IsSdkStyle(file);
            var defaults = Table(model, project);
            foreach (var other in platform ? model.BuildTypes : model.Platforms)
            {
                var key = platform ? (other, name) : (name, other);
                var source = request.Source == null ? defaults[key] : table[platform ? (other, request.Source) : (request.Source, other)];
                var row = source;
                if (platform)
                {
                    var projectPlatform = createInProject ? (name == "Any CPU" ? "AnyCPU" : name)
                        : choices == null ? null : MatchPlatform(choices.Where(c => c.ConfigurationName == source.Type).Select(c => c.Platform), name, false);
                    if (projectPlatform != null) row = row with { Platform = ConfigurationPair.DisplayPlatform(projectPlatform) };
                }
                else if (createInProject || choices?.Any(c => c.ConfigurationName == name) == true)
                    row = row with { Type = name };
                table[key] = row;
            }
            if (createInProject)
            {
                // Without an explicit property, the SDK defaults are Debug;Release and AnyCPU.
                var evaluation = await Evaluation.Read(solution, project, ignoreFramework: true, light: true);
                var property = platform ? "Platforms" : "Configurations";
                var values = (evaluation.Properties.GetValueOrDefault(property) is { Length: > 0 } current ? current
                    : platform ? "AnyCPU" : "Debug;Release").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
                var value = platform && name == "Any CPU" ? "AnyCPU" : name;
                if (!values.Contains(value, StringComparer.OrdinalIgnoreCase))
                {
                    values.Add(value);
                    var xml = new ProjectXml(file);
                    xml.SetProperty(property, string.Join(';', values), null);
                    xml.Save(changes);
                }
            }
        }
        Apply(model, tables);
    }

    // Renames a solution configuration or platform, keeping every project mapping.
    static void RenameDimension(Solution solution, Request request, bool platform)
    {
        var model = solution.Model;
        var from = request.Source ?? throw new ArgumentException(L.T("No current name was specified."));
        var to = CheckConfigurationName(request.Name);
        var existing = platform ? model.Platforms : model.BuildTypes;
        if (!existing.Contains(from)) throw new InvalidOperationException(L.T("The solution configuration or platform was not found."));
        if (existing.Contains(to)) throw new InvalidOperationException(L.T("\"{0}\" already exists.", to));
        var tables = model.SolutionProjects.ToDictionary(p => p, p => Table(model, p).ToDictionary(
            e => platform ? (e.Key.Type, e.Key.Platform == from ? to : e.Key.Platform) : (e.Key.Type == from ? to : e.Key.Type, e.Key.Platform),
            e => e.Value));
        if (platform)
        {
            model.AddPlatform(to);
            model.RemovePlatform(from);
        }
        else
        {
            model.AddBuildType(to);
            model.RemoveBuildType(from);
        }
        Apply(model, tables);
    }

    // Removes a solution configuration or platform and the project mappings that use it.
    static void RemoveDimension(Solution solution, string? name, bool platform)
    {
        var model = solution.Model;
        var existing = platform ? model.Platforms : model.BuildTypes;
        if (name == null || !existing.Contains(name)) throw new InvalidOperationException(L.T("The solution configuration or platform was not found."));
        if (existing.Count == 1) throw new InvalidOperationException(L.T("A solution must keep at least one configuration and one platform."));
        var tables = model.SolutionProjects.ToDictionary(p => p, p => Table(model, p)
            .Where(e => (platform ? e.Key.Platform : e.Key.Type) != name).ToDictionary(e => e.Key, e => e.Value));
        if (platform) model.RemovePlatform(name);
        else model.RemoveBuildType(name);
        Apply(model, tables);
    }

    // Project dependency graph: dependencies stored in the solution plus evaluated ProjectReferences.
    // A project that fails to evaluate only contributes its solution dependencies.
    static async Task<Dictionary<SolutionProjectModel, List<SolutionProjectModel>>> Graph(Solution solution)
    {
        var projects = solution.Model.SolutionProjects.ToDictionary(solution.FullPath, Solution.Paths);
        var graph = new Dictionary<SolutionProjectModel, List<SolutionProjectModel>>();
        using var batch = InProc.Batch();
        foreach (var project in solution.Model.SolutionProjects)
        {
            var edges = (project.Dependencies ?? []).ToList();
            if (Solution.Supported(project.FilePath) && File.Exists(solution.FullPath(project)))
            {
                try
                {
                    var evaluation = await Evaluation.Read(solution, project, ignoreFramework: true, light: true);
                    foreach (var reference in evaluation.References)
                        if (reference.Kind == "ProjectReference" && reference.Path != null && projects.TryGetValue(reference.Path, out var next))
                            edges.Add(next);
                }
                catch (Exception) { }
            }
            graph[project] = edges.Distinct().ToList();
        }
        return graph;
    }

    // True when `to` can be reached from `from` by following dependencies.
    static bool Reaches(Dictionary<SolutionProjectModel, List<SolutionProjectModel>> graph, SolutionProjectModel from, SolutionProjectModel to)
    {
        var seen = new HashSet<SolutionProjectModel>();
        var pending = new Stack<SolutionProjectModel>([from]);
        while (pending.TryPop(out var current))
        {
            if (current == to) return true;
            if (!seen.Add(current)) continue;
            foreach (var next in graph.GetValueOrDefault(current) ?? []) pending.Push(next);
        }
        return false;
    }

    // Project Build Order: projects sorted so that dependencies come first (depth-first topological sort).
    public static async Task<object> BuildOrder(Solution solution)
    {
        var graph = await Graph(solution);
        var order = new List<SolutionProjectModel>();
        // 1 = being visited (seeing it again means a cycle), 2 = done.
        var state = new Dictionary<SolutionProjectModel, int>();
        void Visit(SolutionProjectModel project)
        {
            if (state.GetValueOrDefault(project) == 2) return;
            if (state.GetValueOrDefault(project) == 1)
                throw new InvalidOperationException(L.T("A dependency cycle was detected involving {0}.", project.ActualDisplayName));
            state[project] = 1;
            foreach (var next in graph[project]) Visit(next);
            state[project] = 2;
            order.Add(project);
        }
        foreach (var project in solution.Model.SolutionProjects) Visit(project);
        return order.Select(p => new
        {
            name = p.ActualDisplayName, path = solution.FullPath(p),
            dependencies = graph[p].Select(solution.FullPath)
        });
    }

    // Dependency Graph window: every project with its build dependencies stored in the solution, its project references
    // (resolved paths, also outside the solution) and its explicit package references, from light evaluations. Unlike
    // Build Order, cycles are reported by the graph instead of failing.
    public static async Task<object> DependencyGraph(Solution solution)
    {
        var result = new List<object>();
        using var batch = InProc.Batch();
        foreach (var project in solution.Model.SolutionProjects)
        {
            var file = solution.FullPath(project);
            var references = new List<string>();
            var packages = new List<object>();
            string? error = null;
            if (Solution.Supported(project.FilePath) && File.Exists(file))
            {
                try
                {
                    var evaluation = await Evaluation.Read(solution, project, ignoreFramework: true, light: true);
                    foreach (var reference in evaluation.References)
                        if (reference is { Kind: "ProjectReference", Path: { } path }) references.Add(path);
                        else if (reference is { Kind: "PackageReference", Implicit: false }) packages.Add(new { name = reference.Name, version = reference.Version });
                }
                catch (Exception failure) { error = Host.Message(failure); }
            }
            result.Add(new
            {
                name = project.ActualDisplayName, path = file, type = Evaluation.LanguageOf(file), exists = File.Exists(file) || Directory.Exists(file),
                dependencies = (project.Dependencies ?? []).Select(solution.FullPath), references = references.Distinct(Solution.Paths), packages, error
            });
        }
        return result;
    }

    // Removes a project from the solution, from the dependencies of other projects and from the opened solution filter.
    static void RemoveProject(Solution solution, SolutionProjectModel entry)
    {
        foreach (var other in solution.Model.SolutionProjects)
            if (other.Dependencies?.Contains(entry) == true) other.RemoveDependency(entry);
        solution.FilterProject(solution.FullPath(entry), null);
        solution.Model.RemoveProject(entry);
    }

    // The folder itself and all of its nested solution folders.
    static IEnumerable<SolutionFolderModel> Descendants(SolutionModel model, SolutionFolderModel folder) =>
        model.SolutionFolders.Where(f => f.Path.StartsWith(folder.Path, StringComparison.Ordinal));

    // Adds existing projects to the solution (and to the opened solution filter), keeping the project GUID declared in
    // the project file, then maps their configurations.
    static async Task AddProjects(Solution solution, Request request, SolutionFolderModel? folder)
    {
        var model = solution.Model;
        foreach (var path in request.Files ?? [request.Project ?? throw new ArgumentException(L.T("No project was specified."))])
        {
            if (!Solution.Supported(path) || !File.Exists(path) ||
                model.SolutionProjects.Any(p => Solution.Paths.Equals(solution.FullPath(p), path)))
                throw new InvalidOperationException(L.T("The project \"{0}\" is not supported, was not found, or is already in the solution.", path));
            var added = model.AddProject(Path.GetRelativePath(solution.Directory, path), folder: folder);
            try
            {
                if (new ProjectXml(path).GuidValue is Guid id) added.Id = id;
            }
            catch (InvalidDataException) { }
            solution.FilterProject(null, path);
            await FitConfigurations(solution, added);
        }
    }

    // Entry point for edit requests. Solution-level actions are handled here and saved together; project actions go to
    // Project (which commits on its own), and actions on a project entry of the solution go to ProjectEntry.
    public static async Task<object> Apply(Solution solution, Request request)
    {
        var changes = new Changes();
        var model = solution.Model;
        var folder = request.Folder == null || ProjectActions.Contains(request.Action) ? null : model.FindFolder(request.Folder)
            ?? throw new InvalidOperationException(L.T("The solution folder was not found."));
        switch (request.Action)
        {
            case "addProject":
            case "addProjects":
                await AddProjects(solution, request, folder);
                break;
            case "addFolder":
            {
                CheckName(request.Name);
                var path = (folder?.Path ?? "/") + request.Name + "/";
                if (model.FindFolder(path) != null) throw new InvalidOperationException(L.T("A solution folder with this name already exists."));
                model.AddFolder(path);
                break;
            }
            case "renameFolder":
            {
                if (folder == null) throw new ArgumentException(L.T("No folder was specified."));
                CheckName(request.Name);
                var path = (folder.Parent?.Path ?? "/") + request.Name + "/";
                if (model.FindFolder(path) != null) throw new InvalidOperationException(L.T("A solution folder with this name already exists."));
                folder.Name = request.Name!;
                break;
            }
            case "removeFolder":
            {
                if (folder == null) throw new ArgumentException(L.T("No folder was specified."));
                // Like Visual Studio, removing a solution folder also removes the projects it contains from the solution.
                var folders = Descendants(model, folder).ToList();
                foreach (var project in model.SolutionProjects.Where(p => p.Parent != null && folders.Contains(p.Parent)).ToList())
                    RemoveProject(solution, project);
                foreach (var child in folders.OrderByDescending(f => f.Path.Length)) model.RemoveFolder(child);
                break;
            }
            case "moveFolder":
            {
                if (folder == null) throw new ArgumentException(L.T("No folder was specified."));
                var parent = request.Destination == null ? null : model.FindFolder(request.Destination)
                    ?? throw new InvalidOperationException(L.T("The destination folder was not found."));
                if (parent != null && parent.Path.StartsWith(folder.Path, StringComparison.Ordinal))
                    throw new InvalidOperationException(L.T("A folder cannot be moved into itself."));
                if (model.FindFolder((parent?.Path ?? "/") + folder.Name + "/") != null)
                    throw new InvalidOperationException(L.T("A folder with the same name already exists at this location."));
                folder.MoveToFolder(parent);
                break;
            }
            case "addSolutionItems":
            {
                var target = folder ?? model.FindFolder("/Solution Items/") ?? model.AddFolder("/Solution Items/");
                foreach (var file in Files(request))
                {
                    if (!File.Exists(file)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", file));
                    var relative = Path.GetRelativePath(solution.Directory, file);
                    if ((target.Files ?? []).Any(f => Solution.Paths.Equals(Solution.Resolve(solution.Directory, f), file)))
                        throw new InvalidOperationException(L.T("\"{0}\" is already a solution item of this folder.", file));
                    target.AddFile(relative);
                }
                break;
            }
            case "removeSolutionItem":
            {
                if (folder == null) throw new ArgumentException(L.T("No folder was specified."));
                var removed = false;
                foreach (var file in (folder.Files ?? []).ToArray())
                    if (Files(request).Any(f => Solution.Paths.Equals(Solution.Resolve(solution.Directory, file), f)))
                    {
                        folder.RemoveFile(file);
                        removed = true;
                    }
                if (!removed) throw new InvalidOperationException(L.T("The solution item was not found."));
                break;
            }
            case "addConfiguration": await AddDimension(solution, request, changes, false); break;
            case "addPlatform": await AddDimension(solution, request, changes, true); break;
            case "renameConfiguration": RenameDimension(solution, request, false); break;
            case "renamePlatform": RenameDimension(solution, request, true); break;
            case "removeConfiguration": RemoveDimension(solution, request.Name, false); break;
            case "removePlatform": RemoveDimension(solution, request.Name, true); break;
            case "migrate":
            case "saveAs":
            {
                // migrate: a .slnx copy next to the .sln (which is kept). saveAs (Save Solution As...): a .sln or .slnx copy in
                // any folder, with the project and solution item paths rebased on its folder. Either way the copy must read
                // back like the original.
                var destination = Path.GetFullPath(request.Destination ?? Path.ChangeExtension(solution.FilePath, ".slnx"));
                if (request.Action == "migrate" && (!solution.FilePath.EndsWith(".sln", StringComparison.OrdinalIgnoreCase) ||
                    !destination.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException(L.T("Migration converts a .sln solution to .slnx."));
                if (request.Action == "saveAs" && Path.GetExtension(destination).ToLowerInvariant() is not (".sln" or ".slnx"))
                    throw new ArgumentException(L.T("A solution is saved as a .sln or .slnx file."));
                if (Solution.Paths.Equals(destination, solution.FilePath))
                    throw new ArgumentException(L.T("Choose another file: the copy cannot replace the solution itself."));
                // The .sln was read with errors (damaged format), so the model may not reflect the file.
                if (model.SerializerExtension?.Tarnished == true)
                    throw new InvalidDataException(L.T("Repair the solution in Visual Studio before migrating it."));
                var originals = model.SolutionProjects.ToDictionary(p => p, solution.FullPath);
                var directory = Path.GetDirectoryName(destination)!;
                if (!Solution.Paths.Equals(Path.TrimEndingDirectorySeparator(directory), Path.TrimEndingDirectorySeparator(solution.Directory)))
                {
                    foreach (var p in model.SolutionProjects) p.FilePath = Path.GetRelativePath(directory, originals[p]);
                    foreach (var solutionFolder in model.SolutionFolders)
                    foreach (var item in (solutionFolder.Files ?? []).ToArray())
                    {
                        solutionFolder.RemoveFile(item);
                        solutionFolder.AddFile(Path.GetRelativePath(directory, Solution.Resolve(solution.Directory, item)));
                    }
                }
                var bytes = await Solution.Serialize(destination, model);
                var check = await Solution.Parse(destination, bytes);
                var copy = new Solution(destination, bytes, check, null, null, null, null);
                var projects = check.SolutionProjects.ToDictionary(copy.FullPath, Solution.Paths);
                // First difference between the original model and the re-parsed copy (projects, configurations,
                // platforms, folders, project mappings), or null when they match.
                string? Difference()
                {
                    static bool SameSet(IEnumerable<string> a, IEnumerable<string> b) =>
                        a.ToHashSet(StringComparer.OrdinalIgnoreCase).SetEquals(b);
                    if (projects.Count != model.SolutionProjects.Count) return L.T("{0} projects → {1}", model.SolutionProjects.Count, projects.Count);
                    if (!SameSet(model.BuildTypes, check.BuildTypes))
                        return L.T("configurations {0} → {1}", string.Join(", ", model.BuildTypes), string.Join(", ", check.BuildTypes));
                    if (!SameSet(model.Platforms.Select(ConfigurationPair.DisplayPlatform), check.Platforms.Select(ConfigurationPair.DisplayPlatform)))
                        return L.T("platforms {0} → {1}", string.Join(", ", model.Platforms), string.Join(", ", check.Platforms));
                    foreach (var p in model.SolutionProjects)
                    {
                        var name = Path.GetFileNameWithoutExtension(p.FilePath);
                        if (!projects.TryGetValue(originals[p], out var saved)) return L.T("project {0} is missing", name);
                        if (p.Parent?.Path != saved.Parent?.Path) return L.T("folder of {0}: {1} → {2}", name, p.Parent?.Path ?? "/", saved.Parent?.Path ?? "/");
                        foreach (var t in model.BuildTypes)
                        foreach (var pl in model.Platforms)
                            if (Normalize(p.GetProjectConfiguration(t, pl)) is var before && Normalize(saved.GetProjectConfiguration(t, pl)) is var after &&
                                before != after)
                                return L.T("{0} in {1}|{2}: {3} → {4}", name, t, pl, before, after);
                    }
                    return null;
                }
                if (Difference() is { } difference)
                    throw new InvalidDataException(L.T("Migration refused: the converted solution differs from the original one ({0}).", difference));
                if (File.Exists(destination)) changes.Replace(destination, await File.ReadAllBytesAsync(destination), bytes);
                else changes.Create(destination, bytes);
                await changes.Commit();
                return new { path = destination };
            }
            case "saveFilter":
            {
                var destination = request.Destination ?? throw new ArgumentException(L.T("No solution filter file was specified."));
                if (!destination.EndsWith(".slnf", StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException(L.T("A solution filter file must have the .slnf extension."));
                var projects = (request.Projects ?? []).ToList();
                // Throws if a project is not part of the solution.
                foreach (var project in projects) solution.Project(project);
                var bytes = Solution.FilterBytes(destination, solution.FilePath, projects);
                if (File.Exists(destination)) changes.Replace(destination, File.ReadAllBytes(destination), bytes);
                else changes.Create(destination, bytes);
                await changes.Commit();
                return new { path = destination };
            }
            default:
            {
                var entry = solution.Project(request.Project);
                if (ProjectActions.Contains(request.Action))
                {
                    await Project(solution, entry, request);
                    return new { success = true };
                }
                await ProjectEntry(solution, entry, request, changes, folder);
                break;
            }
        }
        await solution.Save(changes, request);
        await changes.Commit();
        return new { success = true };
    }

    // Platform names are compared in display form ("AnyCPU" and "Any CPU" are the same platform).
    static (string?, string?, bool, bool) Normalize((string? BuildType, string? Platform, bool Build, bool Deploy) value) =>
        (value.BuildType, value.Platform == null ? null : ConfigurationPair.DisplayPlatform(value.Platform), value.Build, value.Deploy);

    // Actions on the entry of a project in the solution file: configuration mapping, Remove, move, Rename and
    // Project Dependencies. The caller saves the solution and commits `changes`.
    static async Task ProjectEntry(Solution solution, SolutionProjectModel entry, Request request, Changes changes, SolutionFolderModel? folder)
    {
        var model = solution.Model;
        var path = solution.FullPath(entry);
        switch (request.Action)
        {
            case "mapProject":
            case "setProjectConfiguration":
            {
                var scope = request.Scope ?? solution.Active;
                if (!model.BuildTypes.Contains(scope.ConfigurationName) || !model.Platforms.Contains(scope.Platform))
                    throw new InvalidOperationException(L.T("The solution configuration was not found."));
                var table = Table(model, entry);
                var row = table[(scope.ConfigurationName, scope.Platform)];
                if (request.Mapping is { } mapping)
                {
                    var choices = await Choices(solution, entry);
                    if (choices != null && !choices.Contains(mapping) || choices == null && Solution.Supported(path) && File.Exists(path))
                        throw new InvalidOperationException(L.T("This project configuration is not available."));
                    row = row with { Type = mapping.ConfigurationName, Platform = mapping.Platform };
                }
                if (request.Flag is { } build) row = row with { Build = build };
                if (request.Deploy is { } deploy) row = row with { Deploy = deploy };
                table[(scope.ConfigurationName, scope.Platform)] = row;
                Apply(model, new() { [entry] = table });
                break;
            }
            case "removeProject":
                RemoveProject(solution, entry);
                break;
            case "moveProject":
                entry.MoveToFolder(folder);
                break;
            case "renameProject":
            {
                var to = Destination(path, request.Name);
                if (!Solution.Supported(path)) throw new InvalidOperationException(L.T("This project type is not supported."));
                // Update the ProjectReferences of the other projects before moving the file.
                await Repath(solution, changes, full => Solution.Paths.Equals(full, path) ? to : null, true, Path.GetFileName(path), path);
                solution.RenameItem(path, to);
                solution.FilterProject(path, to);
                entry.FilePath = Path.GetRelativePath(solution.Directory, to);
                changes.Move(path, to);
                // The C++ filters and the per-user settings follow the project file name.
                foreach (var suffix in new[] { ".filters", ".user" })
                    if (File.Exists(path + suffix)) changes.Move(path + suffix, to + suffix);
                break;
            }
            case "setDependencies":
            {
                var targets = (request.Projects ?? []).Select(solution.Project).Distinct().ToList();
                if (targets.Contains(entry)) throw new InvalidOperationException(L.T("A project cannot depend on itself."));
                // The list replaces the current dependencies: clear them first so that the cycle check ignores them.
                foreach (var dependency in (entry.Dependencies ?? []).ToList()) entry.RemoveDependency(dependency);
                var graph = await Graph(solution);
                foreach (var target in targets)
                {
                    if (Reaches(graph, target, entry))
                        throw new InvalidOperationException(L.T("Circular dependency: {0} already depends on {1}.", target.ActualDisplayName, entry.ActualDisplayName));
                    entry.AddDependency(target);
                    graph[entry].Add(target);
                }
                break;
            }
            default:
                throw new ArgumentException(L.T("Unknown operation."));
        }
    }

    // Rewrites, in every project of the solution, the item paths (or ProjectReference paths when `project` is true) that
    // `map` relocates; C++ .filters files are updated too for items. `hint` is the file name being moved: ProjectXml
    // refuses computed paths that mention it (and any computed ProjectReference), since they cannot be updated safely.
    // With `opened`, edited documents are collected there instead of being saved, so that the caller can edit them
    // further before saving.
    static async Task Repath(Solution solution, Changes changes, Func<string, string?> map, bool project, string hint, string? except = null,
        Dictionary<string, ProjectXml>? opened = null)
    {
        using var batch = InProc.Batch();
        foreach (var entry in solution.Model.SolutionProjects)
        {
            var path = solution.FullPath(entry);
            if (!Solution.Supported(path) || !File.Exists(path) || Solution.Paths.Equals(path, except)) continue;
            string target;
            try { target = Evaluation.EditTarget(path); }
            catch (InvalidDataException) { continue; }
            var xml = opened?.GetValueOrDefault(target) ?? new ProjectXml(target);
            if (xml.Repath(map, project, hint))
            {
                if (opened == null) xml.Save(changes);
                else opened[target] = xml;
            }
            else if (project)
            {
                // Nothing to rewrite in the project file itself: make sure the reference does not come from an import.
                var evaluated = await Evaluation.Read(solution, entry, ignoreFramework: true, light: true);
                if (evaluated.References.Any(r => r.Kind == "ProjectReference" && r.Path != null && map(r.Path) != null))
                    throw new InvalidOperationException(L.T("\"{0}\" references this project through an imported file; update that reference manually.", path));
            }
            if (!project && File.Exists(path + ".filters"))
            {
                var filters = opened?.GetValueOrDefault(path + ".filters") ?? new ProjectXml(path + ".filters");
                if (filters.Repath(map, false, hint))
                {
                    if (opened == null) filters.Save(changes);
                    else opened[path + ".filters"] = filters;
                }
            }
        }
    }

    // Follow-up edit committed after the main one: when MSBuild evaluation does not show the expected result yet
    // (`done`), applies `fix` (its third argument opens the C++ .filters file on demand) and validates it.
    // Used when the need for an edit is only known once files exist on disk, e.g. whether a glob includes a new file.
    static async Task Ensure(Solution solution, SolutionProjectModel entry, Func<Evaluation, bool> done,
        Action<Evaluation, ProjectXml, Func<ProjectXml>> fix)
    {
        var evaluation = await Evaluation.Read(solution, entry);
        if (done(evaluation)) return;
        var project = solution.FullPath(entry);
        var changes = new Changes();
        var xml = new ProjectXml(Evaluation.EditTarget(project));
        ProjectXml? filters = null;
        fix(evaluation, xml, () => filters ??= ProjectXml.Filters(project, changes));
        xml.Save(changes);
        filters?.Save(changes);
        await changes.Commit(async () =>
        {
            if (!done(await Evaluation.Read(solution, entry))) throw new InvalidOperationException(Rejected);
        });
    }

    // Every file of `path` when it is a folder, otherwise `path` itself.
    static IEnumerable<string> Expand(string path) =>
        Directory.Exists(path) ? Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories) : [path];

    // Free path for `name` in `directory`; on conflict, uses Visual Studio's copy names "Name - Copy", "Name - Copy (2)"...
    static string Unique(string directory, string name)
    {
        var target = Path.Combine(directory, name);
        if (!Path.Exists(target)) return target;
        var stem = Directory.Exists(target) ? name : Path.GetFileNameWithoutExtension(name);
        var extension = Directory.Exists(target) ? "" : Path.GetExtension(name);
        for (var i = 1; ; i++)
        {
            target = Path.Combine(directory, $"{stem} - Copy{(i == 1 ? "" : $" ({i})")}{extension}");
            if (!Path.Exists(target)) return target;
        }
    }

    // Applies a project action (ProjectActions) to the project file, or to the .projitems file of a shared project, and
    // to the C++ .filters file. The transaction is committed only if MSBuild re-evaluation confirms the change (`done`);
    // `after` then runs follow-up edits that depend on the committed files (see Ensure).
    static async Task Project(Solution solution, SolutionProjectModel entry, Request request)
    {
        var project = solution.FullPath(entry);
        var target = Evaluation.EditTarget(project);
        var root = Path.GetDirectoryName(target)!;
        var before = await Evaluation.Read(solution, entry, extra: request.Property);
        if (before.Engine == "folder") throw new InvalidOperationException(L.T("This project type is read-only."));
        var cpp = before.Language == "cpp";
        var changes = new Changes();
        ProjectXml? xmlValue = null, filtersValue = null;
        ProjectXml Xml() => xmlValue ??= new ProjectXml(target);
        ProjectXml FiltersXml() => filtersValue ??= ProjectXml.Filters(project, changes);
        Func<Evaluation, bool>? done = null;
        Func<Task>? after = null;
        var kinds = (string file) => before.Files.Where(f => Solution.Paths.Equals(f.Path, file)).Select(f => f.Kind).Distinct().ToList();
        switch (request.Action)
        {
            case "addFile":
            case "includeFiles":
            {
                var files = Files(request).ToList();
                var pending = files.Where(f => !Has(before, f)).ToList();
                if (pending.Count == 0) throw new InvalidOperationException(L.T("The item is already included by MSBuild."));
                foreach (var file in pending)
                {
                    if (!File.Exists(file)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", file));
                    var type = request.Item ?? ItemType(project, file);
                    // Add as Link: the file stays where it is and is shown in the `Link` folder (the project root when empty).
                    var metadata = request.Link is { } link
                        ? new Dictionary<string, string> { ["Link"] = (link.TrimEnd('/', '\\') + "/" + Path.GetFileName(file)).TrimStart('/').Replace('/', '\\') }
                        : null;
                    if (request.Link == "") metadata = new() { ["Link"] = Path.GetFileName(file) };
                    Xml().Append(type, "Include", file, metadata: metadata);
                    if (cpp && request.Folder != null) FiltersXml().SetFilter(type, file, request.Folder);
                }
                done = e => files.All(f => Has(e, f));
                break;
            }
            case "createFile":
            {
                var file = request.File ?? throw new ArgumentException(L.T("No file was specified."));
                Under(root, file);
                CheckName(Path.GetFileName(file));
                var missing = new Stack<string>();
                for (var directory = Path.GetDirectoryName(file)!; !Directory.Exists(directory); directory = Path.GetDirectoryName(directory)!)
                    missing.Push(directory);
                while (missing.TryPop(out var directory)) changes.CreateDirectory(directory);
                changes.Create(file, Encoding.UTF8.GetBytes(request.Value ?? ""));
                var type = request.Item ?? ItemType(project, file);
                // Only once the file exists can MSBuild tell whether a glob (SDK-style default items) already includes it.
                after = () => Ensure(solution, entry, e => Has(e, file) && (!cpp || request.Folder == null ||
                    e.Files.Any(f => Solution.Paths.Equals(f.Path, file) && f.LogicalPath.StartsWith(request.Folder + "/", StringComparison.OrdinalIgnoreCase))),
                    (e, xml, filters) =>
                    {
                        if (!Has(e, file)) xml.Append(type, "Include", file);
                        if (cpp && request.Folder != null) filters().SetFilter(type, file, request.Folder);
                    });
                break;
            }
            case "removeFile":
            {
                var files = Files(request).ToList();
                foreach (var file in files)
                {
                    if (!Has(before, file)) throw new InvalidOperationException(L.T("The item is not part of the project."));
                    Xml().Forget(full => Solution.Paths.Equals(full, file));
                    if (cpp && File.Exists(project + ".filters")) FiltersXml().Forget(full => Solution.Paths.Equals(full, file));
                }
                // Files still included by a glob after removing their explicit items get a Remove item.
                after = () => Ensure(solution, entry, e => files.All(f => !Has(e, f)), (e, xml, _) =>
                {
                    foreach (var file in files)
                    foreach (var kind in e.Files.Where(f => Solution.Paths.Equals(f.Path, file)).Select(f => f.Kind).Distinct())
                        xml.Append(kind, "Remove", file);
                });
                break;
            }
            case "forgetFiles":
            {
                // Before files or folders are deleted from disk: drops every item that names them, Remove items included.
                // Nothing to validate, since globs keep including the files until they are deleted.
                var paths = Files(request).Select(Path.TrimEndingDirectorySeparator).ToList();
                bool Match(string full) => paths.Any(p => ProjectXml.Under(full, p, p) != null);
                Xml().Forget(Match, name => Evaluation.FileTypes.Contains(name) || before.ItemTypes.Contains(name), removals: true);
                if (cpp && File.Exists(project + ".filters")) FiltersXml().Forget(Match, removals: true);
                break;
            }
            case "renameFile":
            {
                var file = request.File ?? throw new ArgumentException(L.T("No file was specified."));
                Under(root, file);
                if (Solution.Supported(file) || Path.GetExtension(file).ToLowerInvariant() is ".sln" or ".slnx" or ".slnf" or ".props" or ".targets")
                    throw new InvalidOperationException(L.T("Only local project files can be renamed here (not projects, solutions, .props or .targets files)."));
                var destination = Destination(file, request.Name);
                // The paths in every project of the solution, the DependentUpon of nested files (e.g. Form1.Designer.cs)
                // and matching solution items follow the rename.
                var opened = new Dictionary<string, ProjectXml>(Solution.Paths);
                await Repath(solution, changes, full => Solution.Paths.Equals(full, file) ? destination : null, false,
                    Path.GetFileName(file), opened: opened);
                var dependent = opened.GetValueOrDefault(target) ?? new ProjectXml(target);
                if (dependent.RenameDependentUpon(Path.GetFileName(file), Path.GetFileName(destination))) opened[target] = dependent;
                foreach (var xml in opened.Values) xml.Save(changes);
                if (solution.RenameItem(file, destination)) await solution.Save(changes);
                changes.Move(file, destination);
                var wasIncluded = Has(before, file);
                done = e => !Has(e, file) && Has(e, destination) == wasIncluded;
                break;
            }
            case "moveFiles":
            case "copyFiles":
            {
                // Moving inside the project rewrites the item paths in place. Copying, or moving to another project (the
                // source project then forgets the items), includes the files in the receiving project afterwards.
                var copy = request.Action == "copyFiles";
                var destination = request.Destination ?? throw new ArgumentException(L.T("No destination was specified."));
                var receiver = request.Target == null ? entry : solution.Project(request.Target);
                var receiverPath = solution.FullPath(receiver);
                var receiverRoot = Path.GetDirectoryName(Evaluation.EditTarget(receiverPath))!;
                if (!Directory.Exists(destination)) throw new DirectoryNotFoundException(L.T("The folder \"{0}\" was not found.", destination));
                Under(receiverRoot, destination);
                var moved = new List<(string From, string To, string Kind)>();
                var opened = new Dictionary<string, ProjectXml>(Solution.Paths);
                foreach (var source in Files(request).Select(Path.TrimEndingDirectorySeparator))
                {
                    if (!Path.Exists(source)) throw new FileNotFoundException(L.T("The item \"{0}\" was not found.", source));
                    var to = copy ? Unique(destination, Path.GetFileName(source)) : Path.Combine(destination, Path.GetFileName(source));
                    if (!copy && Solution.Paths.Equals(to, source)) continue;
                    if (ProjectXml.Under(destination, source, source) != null)
                        throw new InvalidOperationException(L.T("A folder cannot be placed inside itself."));
                    if (Directory.Exists(source) && solution.Model.SolutionProjects.Any(p => ProjectXml.Under(solution.FullPath(p), source, source) != null))
                        throw new InvalidOperationException(L.T("This folder contains a project of the solution."));
                    foreach (var file in Expand(source))
                    {
                        var moved_to = ProjectXml.Under(file, source, to)!;
                        foreach (var kind in kinds(file).DefaultIfEmpty(""))
                            moved.Add((file, moved_to, kind));
                    }
                    if (copy)
                    {
                        if (Directory.Exists(source))
                        {
                            changes.CreateDirectory(to);
                            foreach (var directory in Directory.EnumerateDirectories(source, "*", SearchOption.AllDirectories))
                                changes.CreateDirectory(ProjectXml.Under(directory, source, to)!);
                            foreach (var file in Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories))
                                changes.Copy(file, ProjectXml.Under(file, source, to)!);
                        }
                        else changes.Copy(source, to);
                    }
                    else
                    {
                        if (receiver == entry)
                            await Repath(solution, changes, full => ProjectXml.Under(full, source, to), false, Path.GetFileName(source), opened: opened);
                        else
                        {
                            var xml = opened.GetValueOrDefault(target) ?? new ProjectXml(target);
                            xml.Forget(full => ProjectXml.Under(full, source, source) != null);
                            opened[target] = xml;
                            if (cpp && File.Exists(project + ".filters"))
                            {
                                var filters = opened.GetValueOrDefault(project + ".filters") ?? new ProjectXml(project + ".filters");
                                filters.Forget(full => ProjectXml.Under(full, source, source) != null);
                                opened[project + ".filters"] = filters;
                            }
                        }
                        if (solution.RenameItem(source, to)) await solution.Save(changes);
                        changes.Move(source, to);
                    }
                }
                foreach (var xml in opened.Values) xml.Save(changes);
                if (receiver == entry && !copy)
                {
                    var included = moved.Where(m => m.Kind.Length > 0).ToList();
                    done = e => included.All(m => Has(e, m.To) && !Has(e, m.From));
                    break;
                }
                var targets = moved.DistinctBy(m => m.To, Solution.Paths).ToList();
                var receiverCpp = Evaluation.LanguageOf(receiverPath) == "cpp";
                // Files not picked up by a glob are included explicitly, keeping their item type inside the same project.
                after = () => Ensure(solution, receiver, e => targets.All(m => Has(e, m.To)), (e, xml, filters) =>
                {
                    foreach (var (_, to, kind) in targets.Where(m => !Has(e, m.To)))
                    {
                        var type = receiver == entry && kind.Length > 0 ? kind : ItemType(receiverPath, to);
                        xml.Append(type, "Include", to);
                        if (receiverCpp && !string.IsNullOrEmpty(request.Folder)) filters().SetFilter(type, to, request.Folder);
                    }
                });
                break;
            }
            case "createFolder":
            {
                var directory = Path.TrimEndingDirectorySeparator(request.Destination ?? throw new ArgumentException(L.T("No folder was specified.")));
                Under(root, directory);
                CheckName(Path.GetFileName(directory));
                if (Path.Exists(directory)) throw new IOException(L.T("The folder \"{0}\" already exists.", directory));
                if (!Directory.Exists(Path.GetDirectoryName(directory))) throw new DirectoryNotFoundException(L.T("The parent folder was not found."));
                changes.CreateDirectory(directory);
                // A Folder item keeps an empty folder visible in .NET projects; C++ projects use filters instead.
                if (!cpp)
                {
                    Xml().Append("Folder", "Include", directory + Path.DirectorySeparatorChar);
                    done = e => e.Files.Any(f => f.Kind == "Folder" && Solution.Paths.Equals(Path.TrimEndingDirectorySeparator(f.Path), directory));
                }
                break;
            }
            case "renameDirectory":
            {
                var directory = Path.TrimEndingDirectorySeparator(request.File ?? throw new ArgumentException(L.T("No folder was specified.")));
                Under(root, directory);
                CheckName(request.Name);
                if (!Directory.Exists(directory)) throw new DirectoryNotFoundException(L.T("The folder \"{0}\" was not found.", directory));
                var to = Path.Combine(Path.GetDirectoryName(directory)!, request.Name!);
                if (solution.Model.SolutionProjects.Any(p => ProjectXml.Under(solution.FullPath(p), directory, directory) != null))
                    throw new InvalidOperationException(L.T("This folder contains a project of the solution. Rename it outside MS Solution Manager."));
                await Repath(solution, changes, full => ProjectXml.Under(full, directory, to), false, Path.GetFileName(directory));
                if (solution.RenameItem(directory, to)) await solution.Save(changes);
                changes.Move(directory, to);
                // Every file of the folder must still be included, under its new path.
                var count = before.Files.Count(f => f.Kind != "Folder" && ProjectXml.Under(f.Path, directory, directory) != null);
                done = e => e.Files.Count(f => f.Kind != "Folder" && ProjectXml.Under(f.Path, to, to) != null) == count &&
                    !e.Files.Any(f => f.Kind != "Folder" && ProjectXml.Under(f.Path, directory, directory) != null);
                break;
            }
            case "createFilter":
            {
                if (!cpp) throw new InvalidOperationException(L.T("Filters are only available in C++ projects."));
                CheckName(request.Name);
                var path = string.IsNullOrEmpty(request.Folder) ? request.Name! : request.Folder.TrimEnd('/') + "/" + request.Name;
                if (before.Filters.Any(f => f.Equals(path, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException(L.T("This filter already exists."));
                FiltersXml().AddFilter(path);
                done = e => e.Filters.Any(f => f.Equals(path, StringComparison.OrdinalIgnoreCase));
                break;
            }
            case "renameFilter":
            {
                if (!cpp || request.Folder == null) throw new InvalidOperationException(L.T("No C++ filter was specified."));
                CheckName(request.Name);
                var parent = request.Folder.Contains('/') ? request.Folder[..request.Folder.LastIndexOf('/')] + "/" : "";
                var path = parent + request.Name;
                if (before.Filters.Any(f => f.Equals(path, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException(L.T("This filter already exists."));
                if (!FiltersXml().RenameFilter(request.Folder, path)) throw new InvalidOperationException(L.T("The filter was not found."));
                done = e => !e.Files.Any(f => f.LogicalPath.StartsWith(request.Folder + "/", StringComparison.OrdinalIgnoreCase));
                break;
            }
            case "removeFilter":
            {
                if (!cpp || request.Folder == null) throw new InvalidOperationException(L.T("No C++ filter was specified."));
                if (!FiltersXml().RemoveFilter(request.Folder)) throw new InvalidOperationException(L.T("The filter was not found."));
                // Removing a filter keeps its files in the project.
                var count = before.Files.Count(f => f.Kind != "Folder");
                done = e => e.Files.Count(f => f.Kind != "Folder") == count &&
                    !e.Filters.Any(f => f.Equals(request.Folder, StringComparison.OrdinalIgnoreCase));
                break;
            }
            case "setFilter":
            {
                if (!cpp) throw new InvalidOperationException(L.T("Filters are only available in C++ projects."));
                var filter = string.IsNullOrEmpty(request.Folder) ? null : request.Folder;
                if (filter != null && !before.Filters.Any(f => f.Equals(filter, StringComparison.OrdinalIgnoreCase)))
                    FiltersXml().AddFilter(filter);
                var files = Files(request).ToList();
                foreach (var file in files)
                foreach (var kind in kinds(file))
                    FiltersXml().SetFilter(kind, file, filter);
                done = e => files.All(file => e.Files.Any(f => Solution.Paths.Equals(f.Path, file) &&
                    f.LogicalPath.Equals((filter == null ? "" : filter + "/") + Path.GetFileName(file), StringComparison.OrdinalIgnoreCase)));
                break;
            }
            case "setItemType":
            {
                var type = request.Item ?? throw new ArgumentException(L.T("No item type was specified."));
                if (!Evaluation.FileTypes.Contains(type) && !before.ItemTypes.Contains(type) || type == "Folder")
                    throw new ArgumentException(L.T("This Build Action is not supported."));
                var files = Files(request).ToList();
                foreach (var file in files)
                {
                    var current = kinds(file);
                    if (current.Count == 0) throw new InvalidOperationException(L.T("The item is not part of the project."));
                    foreach (var kind in current.Where(k => k != type))
                    {
                        // No literal element to retype (e.g. the item comes from a glob): remove it from its type and include it in the new one.
                        if (!Xml().SetItemType(file, kind, type))
                        {
                            Xml().Append(kind, "Remove", file);
                            Xml().Append(type, "Include", file);
                        }
                        if (cpp && File.Exists(project + ".filters")) FiltersXml().SetItemType(file, kind, type);
                    }
                }
                done = e => files.All(file => e.Files.Any(f => Solution.Paths.Equals(f.Path, file)) &&
                    e.Files.Where(f => Solution.Paths.Equals(f.Path, file)).All(f => f.Kind == type));
                break;
            }
            case "setMetadata":
            case "excludeFromConfiguration":
            {
                // C++ projects exclude a file with ExcludedFromBuild metadata; .NET projects with a Remove item conditioned on
                // the configuration, which is why an excluded file (no longer evaluated) falls back to its default item type.
                var exclude = request.Action == "excludeFromConfiguration";
                var name = exclude ? "ExcludedFromBuild" : request.Metadata ?? throw new ArgumentException(L.T("No metadata name was specified."));
                if (!EditableMetadata.Contains(name)) throw new ArgumentException(L.T("This metadata is not supported."));
                var scope = request.Scope;
                if (exclude && scope == null) throw new ArgumentException(L.T("No configuration was specified."));
                var condition = scope?.Condition();
                var value = exclude ? (request.Flag == false ? null : "true") : string.IsNullOrEmpty(request.Value) ? null : request.Value;
                var files = Files(request).ToList();
                foreach (var file in files)
                foreach (var kind in kinds(file).DefaultIfEmpty(exclude && !cpp ? ItemType(project, file) : ""))
                {
                    if (kind.Length == 0) throw new InvalidOperationException(L.T("The item is not part of the project."));
                    if (exclude && !cpp)
                    {
                        if (request.Flag == false) Xml().RemoveConditional(kind, "Remove", file, condition!);
                        else Xml().Append(kind, "Remove", file, condition: condition);
                    }
                    else Xml().SetMetadata(kind, file, name, value, condition);
                }
                // The result can only be checked when the edited configuration is the evaluated one and the value
                // contains no MSBuild expression.
                var active = new ConfigurationPair(before.Configuration, before.Platform);
                var checkable = scope == null || scope.ConfigurationName == active.ConfigurationName &&
                    (scope.Platform == "Any CPU" ? "AnyCPU" : scope.Platform) == active.Platform;
                if (checkable && (value == null || value.IndexOfAny(['$', '%', '@']) < 0))
                    done = exclude && !cpp
                        ? e => files.All(f => Has(e, f) == (request.Flag == false))
                        : e => files.All(file => e.Files.Where(f => Solution.Paths.Equals(f.Path, file))
                            .All(f => (f.Metadata.GetValueOrDefault(name) ?? "").Equals(value ?? "", StringComparison.OrdinalIgnoreCase)));
                break;
            }
            case "setProperty":
            {
                var name = request.Property ?? throw new ArgumentException(L.T("No property name was specified."));
                if (!PropertyName().IsMatch(name)) throw new ArgumentException(L.T("The MSBuild property name is invalid."));
                var value = request.Value;
                var condition = request.Scope?.Condition();
                // `Kind` names an item definition (e.g. ClCompile) whose default metadata is edited instead of a property.
                if (request.Kind is { } definition)
                {
                    if (!cpp || !Evaluation.DefinitionMetadata.ContainsKey(definition)) throw new ArgumentException(L.T("This item definition is not supported."));
                    Xml().SetDefinition(definition, name, value, condition);
                }
                else if (cpp && CppGlobals.Contains(name))
                    Xml().SetProperty(name, value, null, "Globals");
                else
                    Xml().SetProperty(name, value, condition, cpp && CppConfigurationProperties.Contains(name) ? "Configuration" : null);
                if (value != null && value.IndexOfAny(['$', '%', '@']) < 0)
                {
                    var scope = request.Scope;
                    // List properties such as DefineConstants are extended by the SDK after the project body, so the
                    // evaluated value only has to contain every entry that was set.
                    bool Matches(string? actual)
                    {
                        if (actual == value) return true;
                        if (actual == null) return false;
                        var parts = actual.Split(';', StringSplitOptions.TrimEntries);
                        var wanted = value.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
                        return wanted.Length > 0 && wanted.All(parts.Contains);
                    }
                    done = e => scope != null && (scope.ConfigurationName != e.Configuration ||
                            (scope.Platform == "Any CPU" ? "AnyCPU" : scope.Platform) != e.Platform) ||
                        Matches(request.Kind == null ? e.Properties.GetValueOrDefault(name)
                            : e.Definitions.GetValueOrDefault(request.Kind)?.GetValueOrDefault(name));
                }
                break;
            }
            case "addReference":
            {
                var file = request.File ?? throw new ArgumentException(L.T("No project was specified."));
                if (before.References.Any(r => r.Kind == "ProjectReference" && Solution.Paths.Equals(r.Path, file)))
                    throw new InvalidOperationException(L.T("The item is already included by MSBuild."));
                var referenced = solution.Project(file);
                var graph = await Graph(solution);
                if (Reaches(graph, referenced, entry)) throw new InvalidOperationException(L.T("This reference would create a dependency cycle."));
                // Like Visual Studio, record the referenced project's GUID when it declares one.
                Guid? id = null;
                try { id = new ProjectXml(file).GuidValue; }
                catch (InvalidDataException) { }
                Xml().Append("ProjectReference", "Include", file, id);
                done = e => e.References.Count(r => r.Kind == "ProjectReference" && Solution.Paths.Equals(r.Path, file)) == 1;
                break;
            }
            case "removeReference":
            {
                // Project and analyzer references are identified by path; other references by name (assembly names
                // are compared without version or culture).
                var kind = request.Kind ?? "ProjectReference";
                var identity = kind is "ProjectReference" or "Analyzer" ? request.File : request.Name;
                if (identity == null) throw new ArgumentException(L.T("No reference was specified."));
                bool Present(Evaluation e) => e.References.Any(r => r.Kind == kind && (kind is "ProjectReference" or "Analyzer"
                    ? Solution.Paths.Equals(r.Path, identity)
                    : r.Name.Split(',')[0].Trim().Equals(identity.Split(',')[0].Trim(), StringComparison.OrdinalIgnoreCase)));
                if (!Present(before)) throw new InvalidOperationException(L.T("The item is not part of the project."));
                Xml().ForgetReference(kind, identity);
                // A reference still present is defined outside the project file: path-based ones can be cancelled with a Remove item.
                after = () => Ensure(solution, entry, e => !Present(e), (_, xml, _) =>
                {
                    if (kind is "ProjectReference" or "Analyzer") xml.Append(kind, "Remove", identity);
                    else throw new InvalidOperationException(L.T("The reference \"{0}\" is defined outside the project; remove it manually.", identity));
                });
                break;
            }
            case "addAssemblyReference":
            {
                var file = request.File;
                var name = request.Name ?? (file == null ? null : Path.GetFileNameWithoutExtension(file))
                    ?? throw new ArgumentException(L.T("No assembly was specified."));
                if (before.References.Any(r => r.Kind == "Reference" && r.Name.Split(',')[0].Trim().Equals(name, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException(L.T("This reference already exists."));
                var metadata = new Dictionary<string, string>();
                if (file != null)
                {
                    if (!File.Exists(file)) throw new FileNotFoundException(L.T("The assembly \"{0}\" was not found.", file));
                    metadata["HintPath"] = Xml().Relative(file);
                }
                Xml().AppendReference("Reference", name, metadata);
                done = e => e.References.Any(r => r.Kind == "Reference" && r.Name.Split(',')[0].Trim().Equals(name, StringComparison.OrdinalIgnoreCase));
                break;
            }
            case "addFrameworkReference":
            {
                var name = request.Name ?? throw new ArgumentException(L.T("No framework was specified."));
                if (before.References.Any(r => r.Kind == "FrameworkReference" && r.Name.Equals(name, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException(L.T("This reference already exists."));
                Xml().AppendReference("FrameworkReference", name, []);
                done = e => e.References.Any(r => r.Kind == "FrameworkReference" && r.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
                break;
            }
            case "addComReference":
            {
                // `Value` is the type library GUID, `Metadata` its "major.minor" version and `Kind` its LCID.
                var name = request.Name ?? throw new ArgumentException(L.T("No COM library was specified."));
                if (!Guid.TryParse(request.Value, out var guid)) throw new ArgumentException(L.T("The COM library GUID is invalid."));
                var version = (request.Metadata ?? "1.0").Split('.');
                if (before.References.Any(r => r.Kind == "COMReference" && r.Name.Equals(name, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException(L.T("This reference already exists."));
                // Same metadata as a COM reference added by Visual Studio.
                Xml().AppendReference("COMReference", name, new()
                {
                    ["Guid"] = guid.ToString("B"), ["VersionMajor"] = version[0], ["VersionMinor"] = version.ElementAtOrDefault(1) ?? "0",
                    ["Lcid"] = request.Kind ?? "0", ["WrapperTool"] = "tlbimp", ["Isolated"] = "False", ["EmbedInteropTypes"] = "True"
                });
                done = e => e.References.Any(r => r.Kind == "COMReference" && r.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
                break;
            }
            default:
                throw new ArgumentException(L.T("Unknown operation."));
        }
        xmlValue?.Save(changes);
        filtersValue?.Save(changes);
        await changes.Commit(async () =>
        {
            // A property set for a specific configuration is checked by evaluating that configuration.
            if (done != null && !done(await Evaluation.Read(solution, entry, extra: request.Property, configuration: request.Scope is { } scope &&
                request.Action == "setProperty" ? scope : null)))
                throw new InvalidOperationException(Rejected);
            if (after != null) await after();
        });
    }
}
