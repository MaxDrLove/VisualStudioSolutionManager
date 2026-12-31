using System.Xml.Linq;

// Property Manager: the property sheets imported by each configuration of a C++ project, i.e. the imports of the
// <ImportGroup Label="PropertySheets"> groups that apply to it (user sheets and Microsoft.Cpp.$(Platform).user.props).
static class CppPropertySheets
{
    const string Label = "PropertySheets";

    // Sheets per configuration, in import order (the last one has the highest precedence), with the sheets they import.
    public static object Read(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var root = XDocument.Load(project).Root!;
        var ns = CppProject.Ns(root);
        var configurations = CppProject.Configurations(root);
        return new
        {
            project,
            configurations = configurations.Select(pair => new
            {
                name = CppProject.Name(pair),
                configuration = pair.ConfigurationName,
                platform = pair.Platform,
                sheets = Sheets(root, pair).Select(import =>
                {
                    var value = import.Attribute("Project")?.Value ?? "";
                    var full = CppProject.Resolve(value, project, solution.Directory, pair);
                    return new
                    {
                        project = value,
                        path = full,
                        exists = full != null && File.Exists(full),
                        user = import.Attribute("Label")?.Value == "LocalAppDataPlatform" || value.Contains(".user.props", StringComparison.OrdinalIgnoreCase),
                        condition = import.Attribute("Condition")?.Value,
                        children = full != null && File.Exists(full) ? Children(full, solution.Directory, project, pair, [full]) : []
                    };
                }).ToList()
            }).ToList()
        };
    }

    static IEnumerable<XElement> Sheets(XElement root, ConfigurationPair pair) =>
        CppProject.ImportGroups(root, Label).Where(g => CppProject.Applies(g.Attribute("Condition")?.Value, pair))
            .SelectMany(g => g.Elements(CppProject.Ns(root) + "Import"));

    // Sheets imported by a sheet (its own PropertySheets groups), for the tree; cycles and unreadable files are skipped.
    static List<object> Children(string sheet, string solutionDirectory, string project, ConfigurationPair pair, HashSet<string> seen)
    {
        var result = new List<object>();
        XElement root;
        try { root = XDocument.Load(sheet).Root!; }
        catch (Exception) { return result; }
        foreach (var import in root.Elements(CppProject.Ns(root) + "ImportGroup").Elements(CppProject.Ns(root) + "Import"))
        {
            if (!CppProject.Applies(import.Parent?.Attribute("Condition")?.Value, pair)) continue;
            var value = import.Attribute("Project")?.Value ?? "";
            var full = CppProject.Resolve(value.Replace("$(MSBuildThisFileDirectory)", Path.GetDirectoryName(sheet) + Path.DirectorySeparatorChar,
                StringComparison.OrdinalIgnoreCase), sheet, solutionDirectory, pair);
            var exists = full != null && File.Exists(full);
            result.Add(new
            {
                project = value, path = full, exists,
                children = exists && seen.Add(full!) ? Children(full!, solutionDirectory, project, pair, seen) : []
            });
        }
        return result;
    }

    // Visual Studio's "Property Sheet (.props)" template.
    const string Skeleton = """
        <?xml version="1.0" encoding="utf-8"?>
        <Project ToolsVersion="4.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
          <ImportGroup Label="PropertySheets" />
          <PropertyGroup Label="UserMacros" />
          <PropertyGroup />
          <ItemDefinitionGroup />
          <ItemGroup />
        </Project>
        """;

    // operation: add (existing sheet), create (new sheet from the template, then add), remove, up, down
    // (up raises the precedence: the import moves later in the file). data: { operation, configurations, sheet | project }.
    public static async Task<object> Edit(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var operation = request.Text("operation");
        string? created = null;
        await CppProject.Edit(project, (xml, _, changes) =>
        {
            var root = xml.Root;
            var all = CppProject.Configurations(root);
            var selected = CppProject.Selected(request, all);
            Split(root, selected, all);
            switch (operation)
            {
                case "create":
                case "add":
                {
                    var sheet = Path.GetFullPath(request.Text("sheet"));
                    if (!sheet.EndsWith(".props", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException(L.T("A property sheet must be a .props file."));
                    if (operation == "create")
                    {
                        if (File.Exists(sheet)) throw new IOException(L.T("The destination \"{0}\" already exists.", sheet));
                        if (!Directory.Exists(Path.GetDirectoryName(sheet))) changes.CreateDirectory(Path.GetDirectoryName(sheet)!);
                        changes.Create(sheet, CppProject.NewText(Skeleton + "\r\n"));
                        created = sheet;
                    }
                    else if (!File.Exists(sheet)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", sheet));
                    var value = CppProject.RelativeTo(project, sheet);
                    var added = 0;
                    foreach (var pair in selected)
                    {
                        if (Sheets(root, pair).Any(i => Solution.Paths.Equals(CppProject.Resolve(i.Attribute("Project")?.Value ?? "", project, solution.Directory, pair), sheet)))
                            continue;
                        ProjectXml.AddChild(GroupFor(root, pair), new XElement(CppProject.Ns(root) + "Import", new XAttribute("Project", value)));
                        added++;
                    }
                    if (added == 0 && operation == "add") throw new InvalidOperationException(L.T("The property sheet is already imported by the selected configurations."));
                    break;
                }
                case "remove":
                {
                    var value = request.Text("project");
                    var removed = 0;
                    foreach (var pair in selected)
                    foreach (var import in Sheets(root, pair).Where(i => Same(i, value)).ToList())
                    {
                        ProjectXml.Detach(import);
                        removed++;
                    }
                    if (removed == 0) throw new InvalidOperationException(L.T("The property sheet \"{0}\" is not imported by the selected configurations.", value));
                    break;
                }
                case "up":
                case "down":
                {
                    var value = request.Text("project");
                    foreach (var pair in selected) Move(root, pair, value, operation == "up");
                    break;
                }
                default:
                    throw new NotSupportedException(operation);
            }
        });
        return new { success = true, path = created };
    }

    static bool Same(XElement import, string value) => string.Equals(import.Attribute("Project")?.Value.Trim(), value.Trim(), StringComparison.OrdinalIgnoreCase);

    // Moves an import one step later (up: higher precedence) or earlier among the sheets of a configuration.
    static void Move(XElement root, ConfigurationPair pair, string value, bool later)
    {
        var sheets = Sheets(root, pair).ToList();
        var index = sheets.FindIndex(i => Same(i, value));
        if (index < 0) throw new InvalidOperationException(L.T("The property sheet \"{0}\" is not imported by the selected configurations.", value));
        var target = later ? index + 1 : index - 1;
        if (target < 0 || target >= sheets.Count) return;
        var element = sheets[index];
        var neighbor = sheets[target];
        var copy = new XElement(element);
        ProjectXml.Detach(element);
        if (later) CppProject.InsertAfter(neighbor, copy);
        else CppProject.InsertBefore(neighbor, copy);
    }

    // PropertySheets group of a configuration, created like Visual Studio after the existing ones when missing.
    static XElement GroupFor(XElement root, ConfigurationPair pair)
    {
        var groups = CppProject.ImportGroups(root, Label).ToList();
        var own = groups.LastOrDefault(g => CppProject.Exactly(g.Attribute("Condition")?.Value, pair));
        if (own != null) return own;
        return CppProject.LabeledGroup(root, Label, pair.Condition(), groups.LastOrDefault(),
            CppProject.ImportGroups(root, "Shared").LastOrDefault(), CppProject.ImportGroups(root, "ExtensionSettings").LastOrDefault(),
            CppProject.Import(root, "Microsoft.Cpp.props"));
    }

    // A PropertySheets group shared by selected and unselected configurations (no condition, or a configuration-only
    // condition) is split into per-configuration groups, so the edit only affects the selected configurations.
    static void Split(XElement root, List<ConfigurationPair> selected, List<ConfigurationPair> all)
    {
        foreach (var group in CppProject.ImportGroups(root, Label).ToList())
        {
            var condition = group.Attribute("Condition")?.Value;
            var covered = all.Where(p => CppProject.Applies(condition, p)).ToList();
            if (covered.Count <= 1 || covered.All(selected.Contains) || !covered.Any(selected.Contains)) continue;
            var anchor = group;
            foreach (var pair in covered)
            {
                var copy = new XElement(group);
                copy.SetAttributeValue("Condition", pair.Condition());
                // Label first, then Condition, like Visual Studio.
                var label = copy.Attribute("Label")!;
                copy.ReplaceAttributes(new[] { label }.Concat(copy.Attributes().Where(a => a.Name != label.Name)).ToList());
                anchor = CppProject.InsertAfter(anchor, copy);
            }
            ProjectXml.Detach(group);
        }
    }
}
