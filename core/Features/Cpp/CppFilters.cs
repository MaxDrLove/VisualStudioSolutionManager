using System.Xml.Linq;

// Filters editor: the filter tree of the .vcxproj.filters file (Extensions, UniqueIdentifier, ParseFiles,
// SourceControlFiles) and the filter of every project file. Edits keep the format of the .filters file.
static class CppFilters
{
    public static object Read(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var path = project + ".filters";
        var xml = new ProjectXml(project);
        ProjectXml? filters = File.Exists(path) ? new ProjectXml(path) : null;
        var ns = filters == null ? XNamespace.None : CppProject.Ns(filters.Root);
        var assigned = new Dictionary<string, string>(Solution.Paths);
        if (filters != null)
            foreach (var (element, type, full) in CppProject.Items(filters))
                if (element.Element(ns + "Filter")?.Value is { Length: > 0 } filter) assigned[$"{type}|{full}"] = filter;
        return new
        {
            project,
            path,
            exists = filters != null,
            filters = filters == null ? [] : filters.Root.Elements(ns + "ItemGroup").Elements(ns + "Filter").Select(f => new
            {
                name = f.Attribute("Include")?.Value.Trim('\\') ?? "",
                uniqueIdentifier = f.Element(ns + "UniqueIdentifier")?.Value,
                extensions = f.Element(ns + "Extensions")?.Value,
                parseFiles = f.Element(ns + "ParseFiles")?.Value,
                sourceControlFiles = f.Element(ns + "SourceControlFiles")?.Value
            }).Where(f => f.name.Length > 0).ToList(),
            files = CppProject.Items(xml).DistinctBy(i => $"{i.Type}|{i.Path}", Solution.Paths).Select(i => new
            {
                path = i.Path,
                type = i.Type,
                filter = assigned.GetValueOrDefault($"{i.Type}|{i.Path}")
            }).ToList()
        };
    }

    // data.operations: [{ op: create|rename|delete|move|set|assign, ... }] applied in order in one transaction.
    public static async Task<object> Edit(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var operations = request.Data?["operations"]?.AsArray() ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", "operations"));
        await CppProject.Edit(project, (xml, open, _) =>
        {
            var filters = open();
            var ns = CppProject.Ns(filters.Root);
            XElement Filter(string name) => filters.Root.Elements(ns + "ItemGroup").Elements(ns + "Filter").FirstOrDefault(f =>
                string.Equals(f.Attribute("Include")?.Value.Trim('\\'), Clean(name), StringComparison.OrdinalIgnoreCase))
                ?? throw new InvalidOperationException(L.T("The filter \"{0}\" does not exist.", name));
            foreach (var node in operations)
            {
                string Text(string name) => node?[name]?.GetValue<string>() ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", name));
                string? Optional(string name) => node?[name]?.GetValue<string?>();
                switch (Text("op"))
                {
                    case "create":
                    {
                        var name = Clean(Text("name"));
                        Check(name);
                        if (filters.HasFilter(name)) throw new InvalidOperationException(L.T("The filter \"{0}\" already exists.", name));
                        filters.AddFilter(name);
                        if (Optional("extensions") is { Length: > 0 } extensions) Set(Filter(name), "Extensions", extensions);
                        break;
                    }
                    case "rename":
                    case "move":
                    {
                        var from = Clean(Text("name"));
                        Filter(from);
                        var leaf = from.Split('\\')[^1];
                        var to = Text("op") == "rename"
                            ? string.Join('\\', from.Split('\\')[..^1].Append(Clean(Text("to"))))
                            : Optional("parent") is { Length: > 0 } parent ? Clean(parent) + "\\" + leaf : leaf;
                        to = Clean(to);
                        Check(to);
                        if (to.Equals(from, StringComparison.OrdinalIgnoreCase)) break;
                        if (to.StartsWith(from + "\\", StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException(L.T("A filter cannot be moved into itself."));
                        if (filters.HasFilter(to)) throw new InvalidOperationException(L.T("The filter \"{0}\" already exists.", to));
                        var parentName = to.Contains('\\') ? to[..to.LastIndexOf('\\')] : null;
                        if (parentName != null && !filters.HasFilter(parentName)) filters.AddFilter(parentName);
                        filters.RenameFilter(from, to);
                        break;
                    }
                    case "delete":
                        Filter(Text("name"));
                        filters.RemoveFilter(Clean(Text("name")));
                        break;
                    case "set":
                    {
                        var filter = Filter(Text("name"));
                        var field = Text("field");
                        var value = Optional("value");
                        if (field is not ("Extensions" or "UniqueIdentifier" or "ParseFiles" or "SourceControlFiles"))
                            throw new NotSupportedException(field);
                        if (field == "UniqueIdentifier" && value != null)
                        {
                            if (!Guid.TryParse(value, out var guid)) throw new InvalidOperationException(L.T("\"{0}\" is not a valid GUID.", value));
                            value = guid.ToString("B");
                        }
                        if (field is "ParseFiles" or "SourceControlFiles" && value is not (null or "true" or "false"))
                            throw new InvalidOperationException(L.T("Invalid value: {0}", value));
                        Set(filter, field, value);
                        break;
                    }
                    case "assign":
                    {
                        foreach (var entry in node?["files"]?.AsArray() ?? [])
                        {
                            var file = Path.GetFullPath(entry?["path"]?.GetValue<string>() ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", "path")));
                            var filter = entry?["filter"]?.GetValue<string?>() is { Length: > 0 } value ? Clean(value) : null;
                            var types = CppProject.Items(xml).Where(i => Solution.Paths.Equals(i.Path, file)).Select(i => i.Type).Distinct().ToList();
                            if (types.Count == 0) throw new InvalidOperationException(L.T("The file \"{0}\" is not explicitly part of the project.", file));
                            if (filter != null && !filters.HasFilter(filter)) filters.AddFilter(filter);
                            foreach (var type in types) filters.SetFilter(type, file, filter);
                        }
                        break;
                    }
                    default:
                        throw new NotSupportedException(Text("op"));
                }
            }
        });
        return new { success = true };
    }

    static string Clean(string name) => name.Replace('/', '\\').Trim().Trim('\\');

    static void Check(string name)
    {
        if (name.Length == 0 || name.Split('\\').Any(part => part.Trim().Length == 0 || part.IndexOfAny(['/', ':', '*', '?', '"', '<', '>', '|', ';', '%', '$', '@']) >= 0))
            throw new InvalidOperationException(L.T("Invalid filter name: {0}", name));
    }

    // Sets (or removes, when null) a child element of a Filter item, on its own line.
    static void Set(XElement filter, string name, string? value)
    {
        var ns = filter.Name.Namespace;
        var existing = filter.Element(ns + name);
        if (value == null)
        {
            if (existing != null) ProjectXml.Detach(existing);
        }
        else if (existing != null) existing.Value = value;
        else ProjectXml.AddChild(filter, new XElement(ns + name, value));
    }
}
