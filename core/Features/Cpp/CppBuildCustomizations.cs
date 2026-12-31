using System.Xml.Linq;

// Build Customizations (Build Dependencies > Build Customizations...): the .props/.targets pairs of
// $(VCTargetsPath)\BuildCustomizations (masm, marmasm, lc, CUDA...) or elsewhere ("Find Existing..."), imported in the
// "ExtensionSettings" and "ExtensionTargets" import groups; and the per-file Custom Build Tool (CustomBuild items).
static class CppBuildCustomizations
{
    const string Settings = "ExtensionSettings";
    const string Targets = "ExtensionTargets";
    const string Prefix = @"$(VCTargetsPath)\BuildCustomizations\";

    public static async Task<object> Read(Solution solution, Request request)
    {
        var (entry, project) = CppProject.Of(solution, request);
        var root = XDocument.Load(project).Root!;
        var pair = CppProject.Configurations(root).FirstOrDefault() ?? new ConfigurationPair("Debug", "x64");
        var evaluation = (await CppProject.Evaluate(solution, entry, project, [pair], ["VCTargetsPath", "PlatformToolset"], [])).Single();
        var vcTargets = evaluation.Properties.GetValueOrDefault("VCTargetsPath") ?? "";
        var folder = Path.Combine(vcTargets, "BuildCustomizations");
        var imported = Imports(root).Select(i => (i.Group, Value: i.Import.Attribute("Project")?.Value ?? "",
            Path: CppProject.Resolve(i.Import.Attribute("Project")?.Value ?? "", project, solution.Directory, pair, vcTargets))).ToList();
        bool Imported(string targets) => imported.Any(i => i.Group == Targets && i.Path != null && Solution.Paths.Equals(i.Path, targets));
        var available = Directory.Exists(folder)
            ? Directory.EnumerateFiles(folder, "*.targets").Order(StringComparer.OrdinalIgnoreCase).ToList()
            : [];
        var custom = imported.Where(i => i.Group == Targets && i.Path != null && !available.Contains(i.Path, Solution.Paths)).Select(i => i.Path!).Distinct(Solution.Paths);
        return new
        {
            project,
            vcTargetsPath = vcTargets,
            folder,
            customizations = available.Concat(custom).Select(targets => new
            {
                name = Path.GetFileNameWithoutExtension(targets),
                targets,
                props = File.Exists(Path.ChangeExtension(targets, ".props")) ? Path.ChangeExtension(targets, ".props") : null,
                rules = File.Exists(Path.ChangeExtension(targets, ".xml")) ? Path.ChangeExtension(targets, ".xml") : null,
                builtIn = available.Contains(targets, Solution.Paths),
                exists = File.Exists(targets),
                enabled = Imported(targets)
            }).ToList(),
            // Imports whose path cannot be resolved here (other macros), shown as is.
            unresolved = imported.Where(i => i.Path == null).Select(i => new { group = i.Group, project = i.Value }).ToList()
        };
    }

    static IEnumerable<(string Group, XElement Import)> Imports(XElement root) =>
        new[] { Settings, Targets }.SelectMany(label => CppProject.ImportGroups(root, label)
            .SelectMany(g => g.Elements(CppProject.Ns(root) + "Import")).Select(i => (label, i)));

    // data: { enable: [targets paths], disable: [targets paths] }.
    public static async Task<object> Set(Solution solution, Request request)
    {
        var (entry, project) = CppProject.Of(solution, request);
        var enable = request.Field<string[]>("enable") ?? [];
        var disable = request.Field<string[]>("disable") ?? [];
        var pairs = CppProject.Configurations(project);
        var pair = pairs.FirstOrDefault() ?? new ConfigurationPair("Debug", "x64");
        var vcTargets = (await CppProject.Evaluate(solution, entry, project, [pair], ["VCTargetsPath"], [])).Single().Properties.GetValueOrDefault("VCTargetsPath") ?? "";
        var folder = Path.Combine(vcTargets, "BuildCustomizations");
        await CppProject.Edit(project, (xml, _, _) =>
        {
            var root = xml.Root;
            var ns = CppProject.Ns(root);
            string? Resolve(XElement import) => CppProject.Resolve(import.Attribute("Project")?.Value ?? "", project, solution.Directory, pair, vcTargets);
            foreach (var targets in disable.Select(Path.GetFullPath))
            {
                var props = Path.ChangeExtension(targets, ".props");
                foreach (var (_, import) in Imports(root).ToList())
                    if (Resolve(import) is { } path && (Solution.Paths.Equals(path, targets) || Solution.Paths.Equals(path, props)))
                        ProjectXml.Detach(import);
            }
            foreach (var targets in enable.Select(Path.GetFullPath))
            {
                if (!File.Exists(targets)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", targets));
                if (!targets.EndsWith(".targets", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException(L.T("A build customization must be a .targets file."));
                var props = Path.ChangeExtension(targets, ".props");
                var builtIn = Solution.Paths.Equals(Path.GetDirectoryName(targets), Path.TrimEndingDirectorySeparator(folder));
                string Value(string path) => builtIn ? Prefix + Path.GetFileName(path) : CppProject.RelativeTo(project, path);
                bool Present(string label, string path) => CppProject.ImportGroups(root, label).SelectMany(g => g.Elements(ns + "Import"))
                    .Any(i => Resolve(i) is { } p && Solution.Paths.Equals(p, path));
                if (File.Exists(props) && !Present(Settings, props))
                {
                    var group = CppProject.ImportGroups(root, Settings).FirstOrDefault(g => g.Attribute("Condition") == null)
                        ?? CppProject.LabeledGroup(root, Settings, null, CppProject.Import(root, "Microsoft.Cpp.props"));
                    ProjectXml.AddChild(group, new XElement(ns + "Import", new XAttribute("Project", Value(props))));
                }
                if (!Present(Targets, targets))
                {
                    var group = CppProject.ImportGroups(root, Targets).FirstOrDefault(g => g.Attribute("Condition") == null)
                        ?? CppProject.LabeledGroup(root, Targets, null, CppProject.Import(root, "Microsoft.Cpp.targets"));
                    ProjectXml.AddChild(group, new XElement(ns + "Import", new XAttribute("Project", Value(targets))));
                }
            }
        });
        return new { success = true };
    }

    // Custom Build Tool settings of a file (CustomBuild item), per configuration.
    public static readonly string[] CustomBuild = ["Command", "Message", "Outputs", "AdditionalInputs", "LinkObjects", "TreatOutputAsContent", "BuildInParallel"];

    // Files of the project with their item type and, for CustomBuild items, the literal settings per configuration.
    public static object ReadCustomBuild(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var xml = new ProjectXml(project);
        var configurations = CppProject.Configurations(xml.Root);
        return new
        {
            project,
            configurations = configurations.Select(CppProject.Name).ToList(),
            files = CppProject.Items(xml).DistinctBy(i => i.Path, Solution.Paths).Select(i =>
            {
                var custom = CppProject.Items(xml, t => t == "CustomBuild").Where(c => Solution.Paths.Equals(c.Path, i.Path)).Select(c => c.Element).ToList();
                return new
                {
                    path = i.Path,
                    type = custom.Count > 0 ? "CustomBuild" : i.Type,
                    settings = custom.Count == 0 ? null : configurations.ToDictionary(CppProject.Name, pair =>
                        CustomBuild.ToDictionary(name => name, name => custom.Select(c => CppProject.Metadata(c, name, pair)).LastOrDefault(v => v != null)))
                };
            }).ToList()
        };
    }

    // data: { file, type?: new item type ("CustomBuild" to use the Custom Build Tool, or back to e.g. "ClCompile"/"None"),
    // configurations, values: { Command?, Message?, Outputs?, AdditionalInputs?, LinkObjects?, TreatOutputAsContent? } }.
    public static async Task<object> SetCustomBuild(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var file = Path.GetFullPath(request.Text("file"));
        var type = request.OptionalText("type");
        await CppProject.Edit(project, (xml, open, _) =>
        {
            var current = CppProject.Items(xml).Where(i => Solution.Paths.Equals(i.Path, file)).Select(i => i.Type).FirstOrDefault()
                ?? throw new InvalidOperationException(L.T("The file \"{0}\" is not explicitly part of the project.", file));
            if (type != null && type != current)
            {
                if (type.Length == 0 || type.Any(c => !char.IsLetterOrDigit(c) && c != '_')) throw new InvalidOperationException(L.T("Invalid value: {0}", type));
                xml.SetItemType(file, current, type);
                if (File.Exists(project + ".filters")) open().SetItemType(file, current, type);
                current = type;
            }
            var values = request.Data?["values"]?.AsObject();
            if (values == null || values.Count == 0) return;
            if (current != "CustomBuild") throw new InvalidOperationException(L.T("The file \"{0}\" does not use the Custom Build Tool.", file));
            var all = CppProject.Configurations(xml.Root);
            var selected = CppProject.Selected(request, all);
            foreach (var (name, node) in values)
            {
                if (!CustomBuild.Contains(name)) throw new NotSupportedException(name);
                var value = node?.GetValue<string?>();
                CppProject.SetItemMetadata(xml, "CustomBuild", file, name, value is { Length: > 0 } ? value : null, selected, all);
            }
        });
        return new { success = true };
    }
}
