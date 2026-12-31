using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// .NET helper actions of the "solution" feature area (src/features/solution.ts). See core/Features.cs.
// Solution items (create, rename, move between solution folders), moves of solution folders and projects, shared
// project references and new shared projects, web site projects, locating unavailable projects and the dependency
// closure used by "Load Direct Dependencies" / "Load Entire Dependency Tree" of solution filters.
class SolutionFeatures : Feature
{
    // Project type of web site projects (no project file: the solution entry points to a folder).
    public static readonly Guid WebsiteType = new("E24C65DC-7377-472B-9ABA-BC803B73C61A");
    const string ItemsFolder = "/Solution Items/";

    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>
    {
        "solution.dependencies", "solution.createItem", "solution.renameItem", "solution.move", "solution.sharedProjects",
        "solution.setSharedReferences", "solution.createSharedProject", "solution.addWebSite", "solution.websiteProperties",
        "solution.locateProject"
    };

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string>
    {
        "solution.dependencies", "solution.sharedProjects", "solution.websiteProperties"
    };

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        var current = solution ?? throw new InvalidOperationException(request.Action);
        return request.Action switch
        {
            "solution.dependencies" => await Dependencies(current, request),
            "solution.createItem" => await CreateItem(current, request),
            "solution.renameItem" => await RenameItem(current, request),
            "solution.move" => await Move(current, request),
            "solution.sharedProjects" => SharedProjects(current, request),
            "solution.setSharedReferences" => await SetSharedReferences(current, request),
            "solution.createSharedProject" => await CreateSharedProject(current, request),
            "solution.addWebSite" => await AddWebSite(current, request),
            "solution.websiteProperties" => WebsiteProperties(current, request),
            "solution.locateProject" => await LocateProject(current, request),
            _ => throw new NotSupportedException(request.Action)
        };
    }

    static void CheckName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            name.IndexOfAny(['/', '\\', ';', '%', '$', '@', '*', '?', '"', '|']) >= 0 || name != name.Trim() || name.EndsWith('.'))
            throw new ArgumentException(L.T("Enter a simple name without reserved characters."));
    }

    static async Task<object> Save(Solution solution, Changes changes)
    {
        await solution.Save(changes);
        await changes.Commit();
        return new { success = true };
    }

    // Solution folder named by `path`, or the "Solution Items" folder (created when needed) when `path` is null.
    static SolutionFolderModel ItemFolder(SolutionModel model, string? path) => path == null
        ? model.FindFolder(ItemsFolder) ?? model.AddFolder(ItemsFolder)
        : model.FindFolder(path) ?? throw new InvalidOperationException(L.T("The solution folder was not found."));

    static bool HasItem(Solution solution, SolutionFolderModel folder, string file) =>
        (folder.Files ?? []).Any(f => Solution.Paths.Equals(Solution.Resolve(solution.Directory, f), file));

    static void RemoveItem(Solution solution, SolutionFolderModel folder, string file)
    {
        var entry = (folder.Files ?? []).FirstOrDefault(f => Solution.Paths.Equals(Solution.Resolve(solution.Directory, f), file))
            ?? throw new InvalidOperationException(L.T("The solution item was not found."));
        folder.RemoveFile(entry);
    }

    // ===== Solution filters =====
    // Projects that the given projects depend on (project references, shared project imports and solution build
    // dependencies), directly or, with `recursive`, through the whole dependency tree. The given projects are excluded.
    static async Task<object> Dependencies(Solution solution, Request request)
    {
        var model = solution.Model;
        var byPath = model.SolutionProjects.ToDictionary(solution.FullPath, Solution.Paths);
        var shared = new Dictionary<string, SolutionProjectModel>(Solution.Paths);
        foreach (var project in model.SolutionProjects)
            if (SharedItems(solution, project) is { } items) shared.TryAdd(items, project);
        var recursive = request.Data?["recursive"]?.GetValue<bool>() == true;
        var start = (request.Field<string[]>("projects") ?? []).Select(solution.Project).ToList();
        var seen = new HashSet<SolutionProjectModel>(start);
        var result = new List<SolutionProjectModel>();
        var pending = new Queue<SolutionProjectModel>(start);
        while (pending.TryDequeue(out var current))
        {
            var edges = (current.Dependencies ?? []).ToList();
            var file = solution.FullPath(current);
            if (Solution.Supported(file) && File.Exists(file))
            {
                try
                {
                    var evaluation = await Evaluation.Read(solution, current, ignoreFramework: true);
                    foreach (var reference in evaluation.References)
                        if (reference.Path != null && (reference.Kind == "ProjectReference" && byPath.TryGetValue(reference.Path, out var next) ||
                            reference.Kind == "SharedProject" && shared.TryGetValue(reference.Path, out next)))
                            edges.Add(next);
                }
                catch (Exception) { }
            }
            foreach (var next in edges)
            {
                if (!seen.Add(next)) continue;
                result.Add(next);
                if (recursive) pending.Enqueue(next);
            }
        }
        return new { projects = result.Select(solution.FullPath) };
    }

    // ===== Solution items =====
    // New Item on the solution or a solution folder: creates the file (next to the solution by default) and adds it
    // to the folder, or to "Solution Items" for the solution node.
    static async Task<object> CreateItem(Solution solution, Request request)
    {
        var file = request.Text("file");
        CheckName(Path.GetFileName(file));
        if (Path.Exists(file)) throw new InvalidOperationException(L.T("This file already exists: {0}", file));
        var folder = ItemFolder(solution.Model, request.OptionalText("folder"));
        var changes = new Changes();
        if (!Directory.Exists(Path.GetDirectoryName(file))) changes.CreateDirectory(Path.GetDirectoryName(file)!);
        changes.Create(file, Encoding.UTF8.GetBytes(request.OptionalText("content") ?? ""));
        folder.AddFile(Path.GetRelativePath(solution.Directory, file));
        return await Save(solution, changes);
    }

    // Renames a solution item on disk and in every solution folder that lists it.
    static async Task<object> RenameItem(Solution solution, Request request)
    {
        var file = request.Text("file");
        var name = request.Text("name");
        CheckName(name);
        var folder = ItemFolder(solution.Model, request.Text("folder"));
        if (!HasItem(solution, folder, file)) throw new InvalidOperationException(L.T("The solution item was not found."));
        var to = Path.Combine(Path.GetDirectoryName(file)!, name);
        if (Solution.Paths.Equals(to, file)) return new { success = true, path = to };
        if (Path.Exists(to)) throw new InvalidOperationException(L.T("This file already exists: {0}", to));
        var changes = new Changes();
        if (File.Exists(file)) changes.Move(file, to);
        solution.RenameItem(file, to);
        await Save(solution, changes);
        return new { success = true, path = to };
    }

    // Moves projects, solution folders and solution items to a solution folder (or to the solution root: items then go
    // to "Solution Items"), in one edit. Entries already in the destination are left alone; entries inside a moved
    // folder move with it; a folder cannot be moved into itself or next to a folder with the same name.
    static async Task<object> Move(Solution solution, Request request)
    {
        var model = solution.Model;
        var destinationPath = request.OptionalText("destination");
        var destination = destinationPath == null ? null : model.FindFolder(destinationPath)
            ?? throw new InvalidOperationException(L.T("The destination folder was not found."));
        var folders = (request.Field<string[]>("folders") ?? []).Select(path => model.FindFolder(path)
            ?? throw new InvalidOperationException(L.T("The solution folder was not found."))).Distinct().ToList();
        // A folder whose ancestor is also moved stays inside it.
        folders = folders.Where(f => !folders.Any(other => other != f && f.Path.StartsWith(other.Path, StringComparison.Ordinal))).ToList();
        bool Moved(SolutionFolderModel? folder) => folder != null && folders.Any(f => folder.Path.StartsWith(f.Path, StringComparison.Ordinal));
        var moved = 0;
        foreach (var folder in folders)
        {
            if (destination != null && destination.Path.StartsWith(folder.Path, StringComparison.Ordinal))
                throw new InvalidOperationException(L.T("A folder cannot be moved into itself."));
            if (folder.Parent == destination) continue;
            if (model.FindFolder((destination?.Path ?? "/") + folder.Name + "/") != null)
                throw new InvalidOperationException(L.T("A folder with the same name already exists at this location."));
            folder.MoveToFolder(destination);
            moved++;
        }
        foreach (var path in request.Field<string[]>("projects") ?? [])
        {
            var project = solution.Project(path);
            if (Moved(project.Parent) || project.Parent == destination) continue;
            project.MoveToFolder(destination);
            moved++;
        }
        var items = request.Field<Item[]>("items") ?? [];
        if (items.Length > 0)
        {
            var target = ItemFolder(model, destination?.Path);
            foreach (var item in items)
            {
                var source = ItemFolder(model, item.Folder);
                if (Moved(source) || source == target) continue;
                RemoveItem(solution, source, item.File);
                if (!HasItem(solution, target, item.File)) target.AddFile(Path.GetRelativePath(solution.Directory, item.File));
                moved++;
            }
        }
        if (moved == 0) return new { success = true, moved };
        await Save(solution, new Changes());
        return new { success = true, moved };
    }

    record Item(string Folder, string File);

    // ===== Shared projects =====
    static bool IsShared(string file) =>
        Path.GetExtension(file).ToLowerInvariant() is ".shproj" or ".vcxitems";

    // File imported by the projects that reference a shared project: the .projitems of a .shproj, or the .vcxitems itself.
    static string? SharedItems(Solution solution, SolutionProjectModel project)
    {
        var file = solution.FullPath(project);
        if (!IsShared(file) || !File.Exists(file)) return null;
        if (file.EndsWith(".vcxitems", StringComparison.OrdinalIgnoreCase)) return file;
        try { return Evaluation.EditTarget(file); }
        catch (Exception) { return null; }
    }

    // Shared projects a project can reference, like the "Shared Projects" tab of the Reference Manager: C# and Visual
    // Basic projects reference .shproj projects of their language, C++ projects reference .vcxitems projects.
    static object SharedProjects(Solution solution, Request request)
    {
        var consumer = request.Text("project");
        var language = Path.GetExtension(consumer).ToLowerInvariant();
        if (IsShared(consumer)) throw new InvalidOperationException(L.T("A shared project cannot reference another shared project."));
        var imported = new ProjectXml(consumer).SharedImports().ToHashSet(Solution.Paths);
        var list = new List<object>();
        foreach (var project in solution.Model.SolutionProjects)
        {
            var file = solution.FullPath(project);
            if (SharedItems(solution, project) is not { } items) continue;
            var cpp = file.EndsWith(".vcxitems", StringComparison.OrdinalIgnoreCase);
            if (language == ".vcxproj" != cpp) continue;
            if (!cpp && language is ".csproj" or ".vbproj")
            {
                var text = File.ReadAllText(file);
                var vb = text.Contains("CodeSharing.VisualBasic.targets", StringComparison.OrdinalIgnoreCase);
                if (vb != (language == ".vbproj") && (vb || text.Contains("CodeSharing.CSharp.targets", StringComparison.OrdinalIgnoreCase))) continue;
            }
            list.Add(new { name = project.ActualDisplayName, project = file, items, referenced = imported.Contains(items) });
        }
        // Shared imports of files that are not projects of this solution can still be removed.
        foreach (var items in imported)
            if (!solution.Model.SolutionProjects.Any(p => SharedItems(solution, p) is { } known && Solution.Paths.Equals(known, items)))
                list.Add(new { name = Path.GetFileNameWithoutExtension(items), project = items, items, referenced = true });
        return list;
    }

    // Adds and removes <Import Project="..\X\X.projitems" Label="Shared" /> elements in a project, keeping its format.
    static async Task<object> SetSharedReferences(Solution solution, Request request)
    {
        var consumer = request.Text("project");
        solution.Project(consumer);
        if (IsShared(consumer)) throw new InvalidOperationException(L.T("A shared project cannot reference another shared project."));
        var xml = new ProjectXml(consumer);
        var imported = xml.SharedImports().ToHashSet(Solution.Paths);
        var changed = false;
        foreach (var items in request.Field<string[]>("remove") ?? [])
        {
            if (!xml.RemoveSharedImport(items)) throw new InvalidOperationException(L.T("The shared project reference was not found."));
            changed = true;
        }
        foreach (var items in request.Field<string[]>("add") ?? [])
        {
            if (imported.Contains(items)) continue;
            if (!File.Exists(items)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", items));
            xml.AddSharedImport(items);
            imported.Add(items);
            changed = true;
        }
        if (!changed) return new { success = true };
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit();
        return new { success = true };
    }

    // New C# Shared Project, with the content of Visual Studio's "Shared Project" template, added to the solution.
    static async Task<object> CreateSharedProject(Solution solution, Request request)
    {
        var file = request.Text("file");
        if (!file.EndsWith(".shproj", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException(L.T("A shared project file must have the .shproj extension."));
        var name = Path.GetFileNameWithoutExtension(file);
        CheckName(name);
        var directory = Path.GetDirectoryName(file)!;
        var items = Path.Combine(directory, name + ".projitems");
        if (Path.Exists(file) || Path.Exists(items)) throw new InvalidOperationException(L.T("This file already exists: {0}", Path.Exists(file) ? file : items));
        var model = solution.Model;
        var folder = request.OptionalText("folder") is { } path ? model.FindFolder(path)
            ?? throw new InvalidOperationException(L.T("The solution folder was not found.")) : null;
        var id = Guid.NewGuid();
        var guid = id.ToString("D");
        var root = new XText(name).ToString();
        const string codeSharing = @"$(MSBuildExtensionsPath32)\Microsoft\VisualStudio\v$(VisualStudioVersion)\CodeSharing\";
        var project =
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n" +
            "<Project ToolsVersion=\"14.0\" DefaultTargets=\"Build\" xmlns=\"http://schemas.microsoft.com/developer/msbuild/2003\">\r\n" +
            "  <PropertyGroup Label=\"Globals\">\r\n" +
            $"    <ProjectGuid>{guid}</ProjectGuid>\r\n" +
            "    <MinimumVisualStudioVersion>14.0</MinimumVisualStudioVersion>\r\n" +
            "  </PropertyGroup>\r\n" +
            "  <Import Project=\"$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props\" Condition=\"Exists('$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props')\" />\r\n" +
            $"  <Import Project=\"{codeSharing}Microsoft.CodeSharing.Common.Default.props\" />\r\n" +
            $"  <Import Project=\"{codeSharing}Microsoft.CodeSharing.Common.props\" />\r\n" +
            "  <PropertyGroup />\r\n" +
            $"  <Import Project=\"{root}.projitems\" Label=\"Shared\" />\r\n" +
            $"  <Import Project=\"{codeSharing}Microsoft.CodeSharing.CSharp.targets\" />\r\n" +
            "</Project>";
        var shared =
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n" +
            "<Project xmlns=\"http://schemas.microsoft.com/developer/msbuild/2003\">\r\n" +
            "  <PropertyGroup>\r\n" +
            "    <MSBuildAllProjects Condition=\"'$(MSBuildVersion)' == '' Or '$(MSBuildVersion)' &lt; '16.0'\">$(MSBuildAllProjects);$(MSBuildThisFileFullPath)</MSBuildAllProjects>\r\n" +
            "    <HasSharedItems>true</HasSharedItems>\r\n" +
            $"    <SharedGUID>{guid}</SharedGUID>\r\n" +
            "  </PropertyGroup>\r\n" +
            "  <PropertyGroup Label=\"Configuration\">\r\n" +
            $"    <Import_RootNamespace>{root}</Import_RootNamespace>\r\n" +
            "  </PropertyGroup>\r\n" +
            "</Project>";
        var bom = Encoding.UTF8.GetPreamble();
        var changes = new Changes();
        if (!Directory.Exists(directory)) changes.CreateDirectory(directory);
        changes.Create(file, [.. bom, .. Encoding.UTF8.GetBytes(project)]);
        changes.Create(items, [.. bom, .. Encoding.UTF8.GetBytes(shared)]);
        var added = model.AddProject(Path.GetRelativePath(solution.Directory, file), folder: folder);
        added.Id = id;
        solution.FilterProject(null, file);
        await Save(solution, changes);
        return new { success = true, path = file, items };
    }

    // ===== Web site projects =====
    // Add Existing Web Site: a folder added as a web site project, as Visual Studio writes it (type
    // {E24C65DC-7377-472B-9ABA-BC803B73C61A}, "WebsiteProperties" section, every solution configuration mapped to
    // Debug|Any CPU). Microsoft.VisualStudio.SolutionPersistence keeps the same model for .sln and .slnx
    // (<Project Path="site/" Type="Website"> with a <Properties Name="WebsiteProperties"> bag).
    static async Task<object> AddWebSite(Solution solution, Request request)
    {
        var directory = Path.TrimEndingDirectorySeparator(Path.GetFullPath(request.Text("directory")));
        if (!Directory.Exists(directory)) throw new DirectoryNotFoundException(L.T("The folder \"{0}\" was not found.", directory));
        var model = solution.Model;
        if (model.SolutionProjects.Any(p => Solution.Paths.Equals(Path.TrimEndingDirectorySeparator(solution.FullPath(p)), directory)))
            throw new InvalidOperationException(L.T("This web site is already part of the solution."));
        var folder = request.OptionalText("folder") is { } path ? model.FindFolder(path)
            ?? throw new InvalidOperationException(L.T("The solution folder was not found.")) : null;
        var relative = Path.GetRelativePath(solution.Directory, directory) + "\\";
        var name = request.OptionalText("name") ?? Path.GetFileName(directory);
        CheckName(name);
        var names = model.SolutionProjects.Select(p => p.ActualDisplayName).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var display = name;
        for (var index = 1; names.Contains(display); index++) display = $"{name}({index})";
        var project = model.AddProject(relative, "Website", folder);
        project.DisplayName = display;
        var port = Random.Shared.Next(49152, 65535);
        var framework = WebsiteFramework(directory) ?? "4.8";
        string Quote(string value) => $"\"{value}\"";
        var properties = project.AddProperties("WebsiteProperties", PropertiesScope.PreLoad);
        properties.Add("UseIISExpress", Quote("true"));
        properties.Add("TargetFrameworkMoniker", Quote($".NETFramework,Version%3Dv{framework}"));
        foreach (var (type, debug) in new[] { ("Debug", "True"), ("Release", "False") })
        {
            properties.Add($"{type}.AspNetCompiler.VirtualPath", Quote($"/localhost_{port}"));
            properties.Add($"{type}.AspNetCompiler.PhysicalPath", Quote(relative));
            properties.Add($"{type}.AspNetCompiler.TargetPath", Quote($"PrecompiledWeb\\localhost_{port}\\"));
            properties.Add($"{type}.AspNetCompiler.Updateable", Quote("true"));
            properties.Add($"{type}.AspNetCompiler.ForceOverwrite", Quote("true"));
            properties.Add($"{type}.AspNetCompiler.FixedNames", Quote("false"));
            properties.Add($"{type}.AspNetCompiler.Debug", Quote(debug));
        }
        properties.Add("VWDPort", Quote(port.ToString()));
        properties.Add("SlnRelativePath", Quote(relative));
        // Web sites only have a Debug|Any CPU configuration.
        var rules = new List<ConfigurationRule>();
        foreach (var type in model.BuildTypes.DefaultIfEmpty("Debug"))
        foreach (var platform in model.Platforms.DefaultIfEmpty("Any CPU"))
        {
            rules.Add(new(BuildDimension.BuildType, type, platform, "Debug"));
            rules.Add(new(BuildDimension.Platform, type, platform, "Any CPU"));
            rules.Add(new(BuildDimension.Build, type, platform, "True"));
        }
        project.ProjectConfigurationRules = rules;
        model.DistillProjectConfigurations();
        solution.FilterProject(null, solution.FullPath(project));
        await Save(solution, new Changes());
        return new { success = true, path = solution.FullPath(project), name = display };
    }

    // Target framework version of a web site (<compilation targetFramework="4.8"> in web.config).
    static string? WebsiteFramework(string directory)
    {
        var config = Path.Combine(directory, "web.config");
        if (!File.Exists(config)) return null;
        try
        {
            var value = XDocument.Load(config).Descendants("compilation").FirstOrDefault()?.Attribute("targetFramework")?.Value;
            return value != null && Regex.IsMatch(value, @"^\d+(\.\d+)*$") ? value : null;
        }
        catch (Exception) { return null; }
    }

    // Properties of a web site project (WebsiteProperties section), without the quotes of the solution format.
    static object WebsiteProperties(Solution solution, Request request)
    {
        var project = solution.Project(request.Text("project"));
        var bag = project.FindProperties("WebsiteProperties");
        var properties = new Dictionary<string, string>();
        if (bag != null)
            foreach (var key in bag.PropertyNames)
            {
                var value = bag[key] ?? "";
                properties[key] = value.Length >= 2 && value.StartsWith('"') && value.EndsWith('"') ? value[1..^1] : value;
            }
        return new { website = project.TypeId == WebsiteType, properties };
    }

    // ===== Unavailable projects =====
    // Locate Project File: points the solution entry of an unavailable project to another file, keeping its solution
    // folder, configuration mappings, dependencies and the solution filter.
    static async Task<object> LocateProject(Solution solution, Request request)
    {
        var from = request.Text("project");
        var to = Path.GetFullPath(request.Text("file"));
        var entry = solution.Project(from);
        if (!File.Exists(to)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", to));
        if (solution.Model.SolutionProjects.Any(p => p != entry && Solution.Paths.Equals(solution.FullPath(p), to)))
            throw new InvalidOperationException(L.T("This project is already part of the solution."));
        if (!Path.GetExtension(from).Equals(Path.GetExtension(to), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException(L.T("Select a project file of the same type ({0}).", Path.GetExtension(from)));
        entry.FilePath = Path.GetRelativePath(solution.Directory, to);
        solution.FilterProject(from, to);
        await Save(solution, new Changes());
        return new { success = true, path = to };
    }
}
