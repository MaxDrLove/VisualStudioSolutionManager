using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml.Linq;

// Project Metadata Editor: all the metadata of selected items (defined in the project file, evaluated, well-known)
// and edits of arbitrary metadata on one or several items, stored like Visual Studio does (child elements).
static partial class ItemMetadata
{
    public sealed record Defined(string Name, string Value, string? Condition, string Operation, bool Attribute, int Line);
    public sealed record Target(string File, string Type);

    [GeneratedRegex(@"^[A-Za-z_][A-Za-z0-9_\-]*$")]
    private static partial Regex Name();

    // Attributes of item elements: they are not metadata.
    public static readonly string[] Reserved = ["Include", "Exclude", "Remove", "Update", "Condition", "KeepMetadata",
        "RemoveMetadata", "KeepDuplicates", "MatchOnMetadata", "MatchOnMetadataOptions", "Label"];

    static string[] Types(string target) => [.. Evaluation.FileTypes.Where(t => t != "Folder"), .. Evaluation.DeclaredItemTypes(target)];

    // Item elements of the project file naming this file (Include or Update with a literal path).
    static IEnumerable<(XElement Element, string Operation)> Elements(ProjectXml literal, XElement root, string type, string file) =>
        root.Elements().Where(g => g.Name.LocalName == "ItemGroup").Elements().Where(e => e.Name.LocalName == type)
            .SelectMany(e => new[] { "Include", "Update" }.Select(operation => (Element: e, Operation: operation)))
            .Where(x => x.Element.Attribute(x.Operation)?.Value is { } value && literal.Literal(value) is { } path &&
                Solution.Paths.Equals(path, file));

    public static async Task<object> Info(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var target = Evaluation.EditTarget(file);
        var files = request.Field<string[]>("files") ?? [];
        if (files.Length == 0) throw new ArgumentException(L.T("No file was specified."));
        var inspection = await Inspection.Run(solution, entry, ["MSBuildProjectDirectory"], Types(target));
        var literal = new ProjectXml(target);
        var root = ProjectTools.Load(target).Root!;
        var items = new List<object>();
        var missing = new List<string>();
        foreach (var path in files.Select(Path.GetFullPath))
        {
            var matches = inspection.Items.Where(i => i.Metadata.GetValueOrDefault("FullPath") is { } full && Solution.Paths.Equals(full, path)).ToList();
            if (matches.Count == 0) { missing.Add(path); continue; }
            foreach (var group in matches.GroupBy(m => m.Type))
            {
                var item = group.Last();
                var defined = Elements(literal, root, group.Key, path).SelectMany(x =>
                    x.Element.Attributes().Where(a => !Reserved.Contains(a.Name.LocalName)).Select(a =>
                        new Defined(a.Name.LocalName, a.Value, ProjectTools.Condition(x.Element), x.Operation, true, ProjectTools.Line(x.Element)))
                    .Concat(x.Element.Elements().Select(m => new Defined(m.Name.LocalName, m.Value,
                        m.Attribute("Condition")?.Value ?? ProjectTools.Condition(x.Element), x.Operation, false, ProjectTools.Line(m)))))
                    .ToList();
                var elsewhere = ProjectTools.DefinedElsewhere(solution, target, item.Metadata.GetValueOrDefault("DefiningProjectFullPath"));
                items.Add(new
                {
                    file = path,
                    type = group.Key,
                    identity = item.Identity,
                    imported = elsewhere != null,
                    definingProject = elsewhere,
                    evaluated = item.Metadata.Where(m => !Inspection.WellKnown.Contains(m.Key, StringComparer.OrdinalIgnoreCase))
                        .OrderBy(m => m.Key, StringComparer.OrdinalIgnoreCase).ToDictionary(m => m.Key, m => m.Value),
                    wellKnown = Inspection.WellKnown.Where(item.Metadata.ContainsKey).ToDictionary(n => n, n => item.Metadata[n]),
                    defined
                });
            }
        }
        return new { file, items, missing, reserved = Reserved, wellKnown = Inspection.WellKnown };
    }

    static void CheckName(string name)
    {
        if (!Name().IsMatch(name)) throw new ArgumentException(L.T("\"{0}\" is not a valid metadata name.", name));
        if (Reserved.Contains(name, StringComparer.OrdinalIgnoreCase) || Inspection.WellKnown.Contains(name, StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException(L.T("\"{0}\" is a reserved or well-known metadata name and cannot be set.", name));
    }

    // Removes what metadata removal left empty: an Update element without metadata, or the white space inside an Include element.
    static void Clean(ProjectXml xml, string type, string file)
    {
        foreach (var (element, operation) in Elements(xml, xml.Root, type, file).ToList())
        {
            if (element.HasElements) continue;
            if (operation == "Update" && element.Attributes().All(a => a.Name.LocalName == "Update")) ProjectXml.Detach(element);
            else if (!element.IsEmpty && element.Nodes().All(n => n is XText text && string.IsNullOrWhiteSpace(text.Value))) element.RemoveNodes();
        }
    }

    // Sets (value) or removes (null) a metadata on every target item; `previous` renames a metadata at the same time.
    public static async Task<object> Set(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var target = Evaluation.EditTarget(file);
        var targets = request.Field<Target[]>("items") ?? [];
        if (targets.Length == 0) throw new ArgumentException(L.T("No file was specified."));
        var name = request.Text("name").Trim();
        CheckName(name);
        var previous = request.OptionalText("previous")?.Trim();
        if (previous != null) CheckName(previous);
        var value = (request.Data as JsonObject)?["value"]?.GetValue<string>();
        var types = Types(target);
        var xml = new ProjectXml(target);
        foreach (var item in targets)
        {
            if (!types.Contains(item.Type)) throw new ArgumentException(L.T("This Build Action is not supported."));
            var path = Path.GetFullPath(item.File);
            xml.SetMetadata(item.Type, path, name, value);
            if (previous != null && !previous.Equals(name, StringComparison.OrdinalIgnoreCase))
                xml.SetMetadata(item.Type, path, previous, null);
            if (value == null || previous != null) Clean(xml, item.Type, path);
        }
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit(async () =>
        {
            var inspection = await Inspection.Run(solution, entry, ["MSBuildProjectDirectory"], targets.Select(t => t.Type).Distinct(), wellKnown: false);
            if (value == null || !ProjectTools.IsLiteral(value)) return;
            foreach (var item in targets)
            {
                var path = Path.GetFullPath(item.File);
                var actual = inspection.Of(item.Type).LastOrDefault(i => i.Metadata.GetValueOrDefault("FullPath") is { } full &&
                    Solution.Paths.Equals(full, path))?.Metadata.GetValueOrDefault(name) ?? "";
                if (actual != value)
                    throw new InvalidOperationException(L.T("After the change, the metadata {0} of {1} evaluates to \"{2}\": another item element or an import overrides it.",
                        name, Path.GetFileName(path), actual));
            }
        });
        return new { name, value };
    }
}
