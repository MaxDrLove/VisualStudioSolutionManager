using System.Text;
using System.Xml.Linq;

// MSBuild decides membership. XML is used only to persist an explicit edit, leaving the rest of the file untouched
// (whitespace, comments, declaration, BOM and line endings are preserved).
partial class ProjectXml
{
    const string ThisDirectory = "$(MSBuildThisFileDirectory)";
    readonly string file;
    readonly byte[] original;
    readonly string text;
    readonly XDocument document;
    readonly XElement root;
    readonly string directory;
    readonly XNamespace ns;
    readonly bool shared;

    public ProjectXml(string file, byte[]? content = null)
    {
        this.file = file;
        directory = Path.GetDirectoryName(file)!;
        original = content ?? File.ReadAllBytes(file);
        text = new UTF8Encoding(false, true).GetString(original).TrimStart('\uFEFF');
        document = XDocument.Parse(text, LoadOptions.PreserveWhitespace);
        root = document.Root!;
        ns = root.Name.Namespace;
        shared = file.EndsWith(".projitems", StringComparison.OrdinalIgnoreCase);
        if (root.Name.LocalName != "Project" || document.DocumentType != null ||
            document.Declaration?.Encoding is { } enc && !enc.Equals("utf-8", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException(L.T("Cannot edit \"{0}\": only UTF-8 XML project files can be modified.", file));
    }

    // Project element and MSBuild namespace, for feature edits built on the helpers below (AddChild, Detach, Group and
    // Indent keep the layout).
    public XElement Root => root;
    public XNamespace Namespace => ns;

    // Opens the .vcxproj.filters file of a C++ project, or stages an empty one when it does not exist yet.
    public static ProjectXml Filters(string project, Changes changes)
    {
        var path = project + ".filters";
        if (File.Exists(path)) return new ProjectXml(path);
        var template = "\uFEFF<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<Project ToolsVersion=\"4.0\" " +
            "xmlns=\"http://schemas.microsoft.com/developer/msbuild/2003\">\r\n</Project>";
        var bytes = Encoding.UTF8.GetBytes(template);
        changes.Create(path, []);
        return new ProjectXml(path, bytes) { created = true };
    }
    bool created;

    public Guid? GuidValue => Guid.TryParse(root.Descendants().FirstOrDefault(e =>
        e.Name.LocalName.Equals("ProjectGuid", StringComparison.OrdinalIgnoreCase))?.Value, out var id) ? id : null;

    // Stages the new content, keeping the original XML declaration text, line endings and BOM.
    public void Save(Changes changes)
    {
        var declaration = document.Declaration == null ? "" : text[..(text.IndexOf("?>", StringComparison.Ordinal) + 2)];
        var xml = declaration + document.ToString(SaveOptions.DisableFormatting);
        // XmlWriter writes the line breaks of text nodes as Environment.NewLine: restore the file's own line endings.
        xml = xml.ReplaceLineEndings(text.Contains("\r\n") ? "\r\n" : "\n");
        if (original.AsSpan().StartsWith(Encoding.UTF8.Preamble)) xml = "\uFEFF" + xml;
        changes.Replace(file, created ? [] : original, Encoding.UTF8.GetBytes(xml));
    }

    // Full path of a literal item value, or null when it uses wildcards, properties, item lists, metadata or several entries.
    public string? Literal(string value)
    {
        var plain = value.Replace(ThisDirectory, "", StringComparison.OrdinalIgnoreCase);
        if (plain.Length == 0 || plain.IndexOfAny([';', '%', '$', '@', '*', '?']) >= 0) return null;
        return Path.TrimEndingDirectorySeparator(Solution.Resolve(directory, plain));
    }

    // Project-relative item path. `style` is the value being replaced: its separators, trailing separator and
    // $(MSBuildThisFileDirectory) prefix are kept. Shared items (.projitems) always get that prefix.
    public string Relative(string path, string? style = null)
    {
        var relative = Path.GetRelativePath(directory, path);
        if (relative.IndexOfAny([';', '%', '$', '@', '*', '?']) >= 0)
            throw new InvalidOperationException(L.T("The path \"{0}\" contains MSBuild special characters and cannot be written literally.", relative));
        if (style != null && style.Contains('/') && !style.Contains('\\')) relative = relative.Replace('\\', '/');
        if (style != null && (style.EndsWith('\\') || style.EndsWith('/'))) relative += style[^1];
        return (shared || style?.StartsWith(ThisDirectory, StringComparison.OrdinalIgnoreCase) == true ? ThisDirectory : "") + relative;
    }

    public static string Indent(XElement element) =>
        element.PreviousNode is XText space && string.IsNullOrWhiteSpace(space.Value)
            ? space.Value[(space.Value.LastIndexOf('\n') + 1)..] : "";

    // Adds a child element on its own line, indented one level deeper than its parent.
    public static XElement AddChild(XElement parent, XElement child)
    {
        var indent = Indent(parent);
        if (parent.LastNode is XText last && string.IsNullOrWhiteSpace(last.Value))
            last.AddBeforeSelf("\n" + indent + "  ", child);
        else
            parent.Add("\n" + indent + "  ", child, "\n" + indent);
        return child;
    }

    // Removes an element with its indentation, then its parent group when it became empty (labeled groups are kept).
    public static void Detach(XElement element)
    {
        if (element.PreviousNode is XText space && string.IsNullOrWhiteSpace(space.Value)) space.Remove();
        var parent = element.Parent;
        element.Remove();
        if (parent != null && parent.Name.LocalName is "ItemGroup" or "PropertyGroup" or "ItemDefinitionGroup" &&
            !parent.Elements().Any() && parent.Attribute("Label") == null)
            Detach(parent);
        else if (parent != null && !parent.Elements().Any() && parent.Attributes().Any() == false && parent.Parent?.Name.LocalName == "ItemDefinitionGroup")
            Detach(parent);
    }

    // Inserts a new group after `after`, before `before`, or at the end of the project.
    public XElement Group(string name, XElement? after = null, XElement? before = null, string? condition = null, string? label = null)
    {
        var group = new XElement(ns + name);
        if (condition != null) group.Add(new XAttribute("Condition", condition));
        if (label != null) group.Add(new XAttribute("Label", label));
        if (after != null) after.AddAfterSelf("\n" + Indent(after), group);
        else if (before != null) before.AddBeforeSelf(group, "\n" + Indent(before));
        else if (root.LastNode is XText space && string.IsNullOrWhiteSpace(space.Value)) space.AddBeforeSelf("\n  ", group);
        else root.Add("\n  ", group, "\n");
        return group;
    }

    // Reuses the last plain ItemGroup holding only this item type, like Visual Studio.
    XElement ItemGroupFor(string type) =>
        root.Elements(ns + "ItemGroup").LastOrDefault(g => g.Attribute("Condition") == null && g.Attribute("Label") == null &&
            g.Elements().Any() && g.Elements().All(e => e.Name.LocalName == type)) ?? Group("ItemGroup");

    IEnumerable<XElement> SharedImportElements() => root.Descendants(ns + "Import")
        .Where(e => e.Attribute("Label")?.Value == "Shared" && e.Attribute("Project") != null).ToList();

    // Full paths of the shared projects (.projitems, .vcxitems) imported with <Import Project="..." Label="Shared" />.
    public IEnumerable<string> SharedImports() => SharedImportElements()
        .Select(e => Solution.Resolve(directory, e.Attribute("Project")!.Value.Replace(ThisDirectory, "", StringComparison.OrdinalIgnoreCase)));

    // Adds a shared project import where Visual Studio does: in the C++ "Shared" import group, after the last shared
    // import, before the language targets of classic projects, or at the end of the project.
    public void AddSharedImport(string path)
    {
        var import = new XElement(ns + "Import", new XAttribute("Project", Path.GetRelativePath(directory, path)), new XAttribute("Label", "Shared"));
        static bool Targets(XElement e) => e.Attribute("Project")?.Value is { } value &&
            new[] { "Microsoft.CSharp.targets", "Microsoft.VisualBasic.targets", "Microsoft.FSharp.targets" }
                .Any(t => value.EndsWith(t, StringComparison.OrdinalIgnoreCase));
        if (root.Elements(ns + "ImportGroup").FirstOrDefault(g => g.Attribute("Label")?.Value == "Shared") is { } group) AddChild(group, import);
        else if (SharedImportElements().LastOrDefault() is { } last) last.AddAfterSelf("\n" + Indent(last), import);
        else if (root.Elements(ns + "Import").FirstOrDefault(Targets) is { } targets) targets.AddBeforeSelf(import, "\n" + Indent(targets));
        else if (root.LastNode is XText space && string.IsNullOrWhiteSpace(space.Value)) space.AddBeforeSelf("\n  ", import);
        else root.Add("\n  ", import, "\n");
    }

    // Removes the shared import of `path`; false when the project does not import it.
    public bool RemoveSharedImport(string path)
    {
        var element = SharedImportElements().FirstOrDefault(e => Solution.Paths.Equals(
            Solution.Resolve(directory, e.Attribute("Project")!.Value.Replace(ThisDirectory, "", StringComparison.OrdinalIgnoreCase)), path));
        if (element == null) return false;
        Detach(element);
        return true;
    }

    public void Append(string type, string operation, string path, Guid? projectId = null,
        IDictionary<string, string>? metadata = null, string? condition = null)
    {
        var item = new XElement(ns + type, new XAttribute(operation, Relative(path)));
        if (condition != null) item.Add(new XAttribute("Condition", condition));
        var group = ItemGroupFor(type);
        AddChild(group, item);
        if (projectId.HasValue) AddChild(item, new XElement(ns + "Project", projectId.Value.ToString("B")));
        foreach (var (name, value) in metadata ?? new Dictionary<string, string>()) AddChild(item, new XElement(ns + name, value));
    }

    public void AppendReference(string type, string include, Dictionary<string, string> metadata)
    {
        var item = AddChild(ItemGroupFor(type), new XElement(ns + type, new XAttribute("Include", include)));
        foreach (var (name, value) in metadata) AddChild(item, new XElement(ns + name, value));
    }

    public bool RenameDependentUpon(string from, string to)
    {
        var changed = false;
        foreach (var item in Items(IsFileType))
        {
            if (item.Attribute("DependentUpon") is { } attribute && attribute.Value.Equals(from, StringComparison.OrdinalIgnoreCase))
            {
                attribute.Value = to;
                changed = true;
            }
            foreach (var element in item.Elements(ns + "DependentUpon").Where(e => e.Value.Equals(from, StringComparison.OrdinalIgnoreCase)))
            {
                element.Value = to;
                changed = true;
            }
        }
        return changed;
    }

    IEnumerable<XElement> Items(Func<string, bool> types) =>
        root.Elements(ns + "ItemGroup").Elements().Where(e => types(e.Name.LocalName));

    // File item types: the known ones and the custom ones declared by this project (AvailableItemName).
    bool IsFileType(string name) => Evaluation.FileTypes.Contains(name) ||
        Items(n => n == "AvailableItemName").Any(e => (e.Attribute("Include")?.Value ?? "").Split(';', StringSplitOptions.TrimEntries)
            .Contains(name, StringComparer.OrdinalIgnoreCase));

    // Rewrites literal Include/Remove/Update paths through `map`. Computed values (wildcards, properties) cannot be
    // updated safely: the edit is refused when one may refer to the moved path (any project reference, or a file value
    // containing `hint`) rather than leaving it stale.
    public bool Repath(Func<string, string?> map, bool project, string hint)
    {
        var changed = false;
        foreach (var item in Items(name => project ? name == "ProjectReference" : IsFileType(name)).ToList())
        foreach (var attr in item.Attributes().Where(a => a.Name.LocalName is "Include" or "Remove" or "Update").ToList())
        {
            var full = Literal(attr.Value);
            if (full == null)
            {
                if (project || attr.Value.Contains(hint, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException(L.T("The computed reference \"{0}\" in \"{1}\" must be updated manually.", attr.Value, file));
                continue;
            }
            if (map(full) is not { } target) continue;
            attr.Value = Relative(target, attr.Value);
            if (project && item.Element(ns + "Name") is { } name) name.Value = Path.GetFileNameWithoutExtension(target);
            changed = true;
        }
        return changed;
    }

    public bool Rename(string from, string to, bool project) =>
        Repath(full => Solution.Paths.Equals(full, from) ? to : null, project, Path.GetFileName(from));

    // Maps `full` to its new location when it is `from` or lies under the `from` folder; null otherwise.
    public static string? Under(string full, string from, string to)
    {
        if (Solution.Paths.Equals(full, from)) return to;
        var prefix = Path.TrimEndingDirectorySeparator(from) + Path.DirectorySeparatorChar;
        return full.StartsWith(prefix, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)
            ? Path.Combine(to, full[prefix.Length..]) : null;
    }

    // Removes literal Include and Update elements. Remove rules stay because they protect other globs.
    public bool Forget(Func<string, bool> match, Func<string, bool>? types = null, bool removals = false)
    {
        var removed = false;
        foreach (var item in Items(types ?? IsFileType).ToList())
        {
            var value = item.Attribute("Include")?.Value ?? item.Attribute("Update")?.Value ?? (removals ? item.Attribute("Remove")?.Value : null);
            if (value == null || Literal(value) is not { } full || !match(full)) continue;
            Detach(item);
            removed = true;
        }
        return removed;
    }

    // Removes references matching `identity`: by full path for project references, analyzers and path values,
    // otherwise by simple name (the part before the first comma of an assembly name).
    public bool ForgetReference(string type, string identity)
    {
        var removed = false;
        foreach (var item in Items(name => name == type).ToList())
        {
            var value = item.Attribute("Include")?.Value;
            if (value == null) continue;
            var same = type is "ProjectReference" or "Analyzer" || value.Contains('\\') || value.Contains('/')
                ? Literal(value) is { } full && Solution.Paths.Equals(full, identity)
                : value.Split(',')[0].Trim().Equals(identity.Split(',')[0].Trim(), StringComparison.OrdinalIgnoreCase);
            if (!same) continue;
            Detach(item);
            removed = true;
        }
        return removed;
    }

    // Changes the item type of a file (Build Action), like Visual Studio. Explicit items are renamed, and fold back into
    // the glob of the new type when they had been removed from it. A file that only comes from a glob of the old type
    // gets an explicit item of the new type plus a Remove from the old glob.
    public bool SetItemType(string full, string from, string to)
    {
        bool Matches(XElement item, string operation) =>
            item.Attribute(operation)?.Value is { } value && Literal(value) is { } path && Solution.Paths.Equals(path, full);
        var items = Items(name => name == from).ToList();
        var includes = items.Where(item => Matches(item, "Include")).ToList();
        var updates = items.Where(item => Matches(item, "Update")).ToList();
        if (includes.Count == 0 && updates.Count == 0) return false;
        static bool Unconditional(XElement item) => item.Attribute("Condition") == null && item.Parent?.Attribute("Condition") == null;
        static void Swap(XElement item, string from, string to) =>
            item.ReplaceAttributes(item.Attributes().ToList().Select(a => a.Name.LocalName == from ? new XAttribute(to, a.Value) : a));
        var removals = Items(name => name == to).Where(item => Matches(item, "Remove") && Unconditional(item)).ToList();
        foreach (var item in includes.Concat(updates)) item.Name = ns + to;
        if (includes.Count > 0)
        {
            // Back to the glob that provides the file: the explicit item becomes an Update again.
            if (removals.Count > 0)
            {
                removals.ForEach(Detach);
                foreach (var item in includes)
                    if (item.Elements().Any() || item.Attributes().Count() > 1) Swap(item, "Include", "Update");
                    else Detach(item);
            }
            return true;
        }
        // Implicit (glob) item customised by Update elements: the explicit item must precede them so their metadata still applies.
        var first = updates[0];
        if (Unconditional(first)) Swap(first, "Update", "Include");
        else
        {
            var include = new XElement(ns + to, new XAttribute("Include", first.Attribute("Update")!.Value));
            if (first.Parent?.Attribute("Condition") != null) AddChild(Group("ItemGroup", before: first.Parent), include);
            else first.AddBeforeSelf(include, "\n" + Indent(first));
        }
        Append(from, "Remove", full);
        return true;
    }

    // Compares MSBuild conditions ignoring whitespace, quote style and case.
    public static bool Same(string? a, string? b)
    {
        static string Normalize(string? value) => new string((value ?? "").Where(c => !char.IsWhiteSpace(c)).ToArray())
            .Replace('"', '\'');
        return Normalize(a).Equals(Normalize(b), StringComparison.OrdinalIgnoreCase);
    }

    public bool RemoveConditional(string type, string operation, string full, string condition)
    {
        var removed = false;
        foreach (var item in Items(name => name == type).ToList())
            if (item.Attribute(operation)?.Value is { } value && Literal(value) is { } path && Solution.Paths.Equals(path, full) &&
                Same(item.Attribute("Condition")?.Value, condition))
            {
                Detach(item);
                removed = true;
            }
        return removed;
    }

    // Sets (or removes, when value is null) metadata stored either as an attribute or as a child element with this condition.
    internal static void SetValue(XElement target, string name, string? value, string? condition, XNamespace ns)
    {
        if (condition == null && target.Attribute(name) is { } attribute)
        {
            if (value == null) attribute.Remove();
            else attribute.Value = value;
            return;
        }
        var existing = target.Elements(ns + name).LastOrDefault(e => Same(e.Attribute("Condition")?.Value, condition));
        if (existing != null)
        {
            if (value == null) Detach(existing);
            else existing.Value = value;
        }
        else if (value != null)
        {
            var element = new XElement(ns + name, value);
            if (condition != null) element.Add(new XAttribute("Condition", condition));
            AddChild(target, element);
        }
    }

    // Sets item metadata on the file's Include or Update element, adding an Update element when the file only comes from a glob.
    public void SetMetadata(string type, string full, string name, string? value, string? condition = null)
    {
        XElement? Find(string operation) => Items(n => n == type).LastOrDefault(e =>
            e.Attribute(operation)?.Value is { } v && Literal(v) is { } path && Solution.Paths.Equals(path, full));
        var target = Find("Include") ?? Find("Update");
        if (target == null)
        {
            if (value == null) return;
            target = AddChild(Group("ItemGroup"), new XElement(ns + type, new XAttribute("Update", Relative(full))));
        }
        SetValue(target, name, value, condition, ns);
    }

    // Unconditional items of `type` (e.g. AssemblyAttribute) identified by their literal Include: replaces the metadata of
    // the item with `metadata`, adds the item when missing, or removes it when `metadata` is null.
    public void SetIncludeItem(string type, string include, IReadOnlyDictionary<string, string>? metadata)
    {
        var items = Items(n => n == type).Where(e => e.Attribute("Include")?.Value == include &&
            e.Attribute("Condition") == null && e.Parent?.Attribute("Condition") == null).ToList();
        if (metadata == null)
        {
            items.ForEach(Detach);
            return;
        }
        if (items.Count == 0)
        {
            AppendReference(type, include, new Dictionary<string, string>(metadata));
            return;
        }
        var item = items[^1];
        foreach (var child in item.Elements().Where(e => !metadata.ContainsKey(e.Name.LocalName)).ToList()) Detach(child);
        foreach (var (name, value) in metadata) SetValue(item, name, value, null, ns);
    }

    XElement? Import(string suffix) => root.Elements(ns + "Import").FirstOrDefault(e =>
        e.Attribute("Project")?.Value.EndsWith(suffix, StringComparison.OrdinalIgnoreCase) == true);

    // Sets (or removes, when value is null) a property in a group with the same condition. New groups are placed where
    // Visual Studio puts them in C++ projects: "Configuration" groups before Microsoft.Cpp.props, others after it.
    public void SetProperty(string name, string? value, string? condition, string? label = null)
    {
        var groups = root.Elements(ns + "PropertyGroup").Where(g => Same(g.Attribute("Condition")?.Value, condition)).ToList();
        var existing = groups.SelectMany(g => g.Elements(ns + name)).LastOrDefault(e => e.Attribute("Condition") == null);
        if (existing != null)
        {
            if (value == null) Detach(existing);
            else existing.Value = value;
            return;
        }
        if (value == null) return;
        var group = groups.LastOrDefault(g => label == null ? g.Attribute("Label") is null or { Value: not ("Globals" or "Configuration") }
            : g.Attribute("Label")?.Value == label);
        if (group == null)
        {
            var all = root.Elements(ns + "PropertyGroup").ToList();
            var cppProps = Import("Microsoft.Cpp.props");
            if (label == "Configuration")
                group = Group("PropertyGroup", after: all.LastOrDefault(g => g.Attribute("Label")?.Value == label),
                    before: cppProps, condition: condition, label: label);
            else if (cppProps != null)
                group = Group("PropertyGroup", after: all.LastOrDefault(g => g.IsAfter(cppProps)),
                    before: Import("Microsoft.Cpp.targets"), condition: condition);
            else
                group = Group("PropertyGroup", after: all.LastOrDefault(), before: root.Elements().FirstOrDefault(), condition: condition);
        }
        AddChild(group, new XElement(ns + name, value));
    }

    // Sets (or removes) an item definition, e.g. ClCompile/WarningLevel, in the ItemDefinitionGroup with this condition.
    public void SetDefinition(string type, string metadata, string? value, string? condition)
    {
        var groups = root.Elements(ns + "ItemDefinitionGroup").Where(g => Same(g.Attribute("Condition")?.Value, condition)).ToList();
        var existing = groups.SelectMany(g => g.Elements(ns + type)).SelectMany(e => e.Elements(ns + metadata))
            .LastOrDefault(e => e.Attribute("Condition") == null);
        if (existing != null)
        {
            if (value == null) Detach(existing);
            else existing.Value = value;
            return;
        }
        if (value == null) return;
        var group = groups.LastOrDefault() ?? Group("ItemDefinitionGroup",
            after: root.Elements(ns + "ItemDefinitionGroup").LastOrDefault(),
            before: Import("Microsoft.Cpp.targets"), condition: condition);
        var element = group.Elements(ns + type).LastOrDefault() ?? AddChild(group, new XElement(ns + type));
        AddChild(element, new XElement(ns + metadata, value));
    }

    // .vcxproj.filters: assigns a file to a filter (null moves it back to the project root).
    public void SetFilter(string type, string full, string? filter)
    {
        var item = Items(n => n == type).FirstOrDefault(e => e.Attribute("Include")?.Value is { } v &&
            Literal(v) is { } path && Solution.Paths.Equals(path, full));
        if (item == null)
        {
            if (filter == null) return;
            var group = root.Elements(ns + "ItemGroup").LastOrDefault(g => g.Elements(ns + type).Any()) ?? Group("ItemGroup");
            item = AddChild(group, new XElement(ns + type, new XAttribute("Include", Relative(full))));
        }
        SetValue(item, "Filter", filter?.Replace('/', '\\'), null, ns);
    }

    public bool HasFilter(string name) => Items(n => n == "Filter").Any(e =>
        string.Equals(e.Attribute("Include")?.Value.TrimEnd('\\'), name.Replace('/', '\\'), StringComparison.OrdinalIgnoreCase));

    // Adds a filter and any missing parent filters ("A\B" also creates "A").
    public void AddFilter(string name)
    {
        name = name.Replace('/', '\\').Trim('\\');
        var parts = name.Split('\\');
        for (var i = 1; i <= parts.Length; i++)
        {
            var path = string.Join('\\', parts[..i]);
            if (HasFilter(path)) continue;
            var group = root.Elements(ns + "ItemGroup").FirstOrDefault(g => g.Elements(ns + "Filter").Any())
                ?? Group("ItemGroup", before: root.Elements(ns + "ItemGroup").FirstOrDefault());
            var filter = AddChild(group, new XElement(ns + "Filter", new XAttribute("Include", path)));
            AddChild(filter, new XElement(ns + "UniqueIdentifier", Guid.NewGuid().ToString("B")));
        }
    }

    static string? Prefixed(string value, string from, string to)
    {
        if (value.Equals(from, StringComparison.OrdinalIgnoreCase)) return to;
        return value.StartsWith(from + "\\", StringComparison.OrdinalIgnoreCase) ? to + value[from.Length..] : null;
    }

    // Renames a filter and its sub-filters, and updates the files assigned to them.
    public bool RenameFilter(string from, string to)
    {
        from = from.Replace('/', '\\');
        to = to.Replace('/', '\\');
        var changed = false;
        foreach (var filter in Items(n => n == "Filter"))
            if (filter.Attribute("Include") is { } include && Prefixed(include.Value, from, to) is { } value)
            {
                include.Value = value;
                changed = true;
            }
        foreach (var element in root.Descendants(ns + "Filter").Where(e => e.Parent?.Name.LocalName != "ItemGroup"))
            if (Prefixed(element.Value, from, to) is { } value)
            {
                element.Value = value;
                changed = true;
            }
        return changed;
    }

    // Removes a filter, its sub-filters and the filter assignments of their files (the files stay in the project).
    public bool RemoveFilter(string name)
    {
        name = name.Replace('/', '\\');
        var changed = false;
        foreach (var filter in Items(n => n == "Filter").ToList())
            if (filter.Attribute("Include") is { } include && Prefixed(include.Value, name, "") != null)
            {
                Detach(filter);
                changed = true;
            }
        foreach (var element in root.Descendants(ns + "Filter").Where(e => e.Parent?.Name.LocalName != "ItemGroup").ToList())
            if (Prefixed(element.Value, name, "") != null)
            {
                Detach(element);
                changed = true;
            }
        return changed;
    }
}
