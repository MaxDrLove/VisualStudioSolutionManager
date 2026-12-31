using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// Out-of-process evaluation result of one C++ project configuration (Visual Studio MSBuild, -getProperty/-getItem).
sealed class CppEvaluation
{
    public required ConfigurationPair Configuration { get; init; }
    public Dictionary<string, string> Properties { get; } = new(StringComparer.OrdinalIgnoreCase);
    public List<RawItem> Items { get; } = [];
    // ClCompile item definition (project-level compiler settings), from the probe item imported after Microsoft.Cpp.targets.
    public Dictionary<string, string> Compile { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

// Shared helpers of the C++ feature windows: project configurations and conditions, evaluation per configuration,
// path macros, and transactions editing the .vcxproj (and its .filters) while preserving their format.
static class CppProject
{
    const string ProbeFile = "__drlove_definition__";

    // Project file of the request, which must be a C++ project of the solution.
    public static (SolutionProjectModel Entry, string Path) Of(Solution solution, Request request)
    {
        var entry = solution.Project(request.Project);
        var path = solution.FullPath(entry);
        if (Evaluation.LanguageOf(path) != "cpp" || !File.Exists(path))
            throw new InvalidOperationException(L.T("\"{0}\" is not a C++ project (.vcxproj).", path));
        return (entry, path);
    }

    public static XNamespace Ns(XElement root) => root.Name.Namespace;

    // Configurations declared in the ProjectConfigurations item group ("Debug|x64"...), in file order.
    public static List<ConfigurationPair> Configurations(XElement root) =>
        root.Descendants().Where(e => e.Name.LocalName == "ProjectConfiguration")
            .Select(e => e.Attribute("Include")?.Value.Split('|'))
            .Where(parts => parts is { Length: 2 } && parts[0].Length > 0 && parts[1].Length > 0)
            .Select(parts => new ConfigurationPair(parts![0].Trim(), parts[1].Trim())).Distinct().ToList();

    public static List<ConfigurationPair> Configurations(string project) => Configurations(XDocument.Load(project).Root!);

    public static string Name(ConfigurationPair pair) => $"{pair.ConfigurationName}|{pair.Platform}";

    // "Debug|x64" values of the request (data.configurations), validated against the project; all of them when omitted.
    public static List<ConfigurationPair> Selected(Request request, List<ConfigurationPair> all)
    {
        var names = request.Field<string[]>("configurations");
        if (names == null || names.Length == 0) return all;
        return names.Select(name => all.FirstOrDefault(c => Name(c).Equals(name, StringComparison.OrdinalIgnoreCase))
            ?? throw new InvalidOperationException(L.T("Unknown configuration: {0}", name))).ToList();
    }

    static string Normalize(string value) => new string(value.Where(c => !char.IsWhiteSpace(c)).ToArray()).Replace('"', '\'');

    // Whether a condition applies to a configuration. Only the usual Visual Studio forms are understood
    // ('$(Configuration)|$(Platform)'=='Debug|x64', '$(Configuration)'=='Debug', '$(Platform)'=='x64', with == or !=);
    // other conditions are considered to apply (they are left to MSBuild).
    public static bool Applies(string? condition, ConfigurationPair pair)
    {
        if (string.IsNullOrWhiteSpace(condition)) return true;
        var match = Regex.Match(Normalize(condition), @"^'([^']*)'(==|!=)'([^']*)'$");
        if (!match.Success) return true;
        var right = match.Groups[3].Value;
        bool? equal = match.Groups[1].Value.ToLowerInvariant() switch
        {
            "$(configuration)|$(platform)" => right.Equals(Name(pair), StringComparison.OrdinalIgnoreCase),
            "$(configuration)" => right.Equals(pair.ConfigurationName, StringComparison.OrdinalIgnoreCase),
            "$(platform)" => right.Equals(pair.Platform, StringComparison.OrdinalIgnoreCase),
            _ => null
        };
        if (equal == null) return true;
        return match.Groups[2].Value == "==" ? equal.Value : !equal.Value;
    }

    // Whether a condition selects exactly this configuration (the per-configuration groups Visual Studio writes).
    public static bool Exactly(string? condition, ConfigurationPair pair) => ProjectXml.Same(condition, pair.Condition());

    // Expands the macros usable in import paths; returns null when a value cannot be resolved here.
    public static string? Resolve(string value, string project, string solutionDirectory, ConfigurationPair pair, string? vcTargets = null)
    {
        var directory = Path.GetDirectoryName(project)!;
        static string Slash(string path) => Path.TrimEndingDirectorySeparator(path) + Path.DirectorySeparatorChar;
        var macros = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["UserRootDir"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "MSBuild", "v4.0"),
            ["Platform"] = pair.Platform,
            ["Configuration"] = pair.ConfigurationName,
            ["ProjectDir"] = Slash(directory),
            ["MSBuildProjectDirectory"] = directory,
            ["MSBuildThisFileDirectory"] = Slash(directory),
            ["SolutionDir"] = Slash(solutionDirectory),
            ["ProjectName"] = Path.GetFileNameWithoutExtension(project),
            ["MSBuildProjectName"] = Path.GetFileNameWithoutExtension(project)
        };
        if (vcTargets != null) macros["VCTargetsPath"] = Slash(vcTargets);
        var text = Regex.Replace(value.Trim(), @"\$\(([A-Za-z_][\w.]*)\)",
            m => macros.TryGetValue(m.Groups[1].Value, out var replacement) ? replacement : m.Value);
        if (text.Contains("$(") || text.IndexOfAny(['*', '?', ';', '%', '@']) >= 0 || text.Length == 0) return null;
        try { return Path.GetFullPath(Path.Combine(directory, text.Replace('/', Path.DirectorySeparatorChar))); }
        catch (Exception error) when (error is ArgumentException or NotSupportedException or PathTooLongException) { return null; }
    }

    // Path written in the project: relative to the project folder when possible, like Visual Studio.
    public static string RelativeTo(string project, string path)
    {
        var relative = Path.GetRelativePath(Path.GetDirectoryName(project)!, path);
        if (relative.IndexOfAny([';', '%', '$', '@', '*', '?']) >= 0)
            throw new InvalidOperationException(L.T("The path \"{0}\" contains MSBuild special characters and cannot be written literally.", relative));
        return relative;
    }

    // Evaluates configurations in parallel with Visual Studio MSBuild. `probe` imports probe.targets after
    // Microsoft.Cpp.targets to expose the ClCompile item definition (project-level compiler settings).
    public static async Task<List<CppEvaluation>> Evaluate(Solution solution, SolutionProjectModel entry, string project,
        IEnumerable<ConfigurationPair> configurations, string[] properties, string[] items, bool probe = false)
    {
        var tasks = configurations.Select(pair => EvaluateOne(solution, entry, project, pair, properties, items, probe)).ToList();
        return (await Task.WhenAll(tasks)).ToList();
    }

    static async Task<CppEvaluation> EvaluateOne(Solution solution, SolutionProjectModel entry, string project, ConfigurationPair pair,
        string[] properties, string[] items, bool probe)
    {
        var start = new ProcessStartInfo(await Evaluation.NativeMsBuildFor(project)) { WorkingDirectory = Path.GetDirectoryName(project)! };
        var args = start.ArgumentList;
        args.Add(project);
        args.Add("-nologo");
        args.Add("-noAutoResponse");
        foreach (var (name, value) in Evaluation.Globals(solution, entry, configuration: pair)) start.Property(name, value);
        var probeFile = Path.Combine(AppContext.BaseDirectory, "probe.targets");
        var probing = probe && File.Exists(probeFile) && !File.ReadAllText(project).Contains("ForceImportAfterCppTargets", StringComparison.OrdinalIgnoreCase);
        if (probing) start.Property("ForceImportAfterCppTargets", probeFile);
        var itemTypes = items.ToList();
        if (probing && !itemTypes.Contains("ClCompile", StringComparer.OrdinalIgnoreCase)) itemTypes.Add("ClCompile");
        // At least two properties keep the JSON output format (a single property prints its raw value).
        args.Add("-getProperty:" + string.Join(",", properties.Concat(["Configuration", "Platform"]).Distinct(StringComparer.OrdinalIgnoreCase)));
        if (itemTypes.Count > 0) args.Add("-getItem:" + string.Join(",", itemTypes.Distinct(StringComparer.OrdinalIgnoreCase)));
        var output = Path.GetTempFileName();
        try
        {
            args.Add("-getResultOutputFile:" + output);
            await Evaluation.Run(start);
            using var document = JsonDocument.Parse(await File.ReadAllBytesAsync(output));
            var result = new CppEvaluation { Configuration = pair };
            var root = document.RootElement;
            if (root.TryGetProperty("Properties", out var values))
                foreach (var property in values.EnumerateObject()) result.Properties[property.Name] = property.Value.GetString() ?? "";
            if (root.TryGetProperty("Items", out var groups))
            foreach (var group in groups.EnumerateObject())
            foreach (var item in group.Value.EnumerateArray())
            {
                var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var field in item.EnumerateObject())
                    if (field.Value.ValueKind == JsonValueKind.String) metadata[field.Name] = field.Value.GetString() ?? "";
                var identity = metadata.GetValueOrDefault("Identity") ?? "";
                if (Path.GetFileNameWithoutExtension(identity).Equals(ProbeFile, StringComparison.OrdinalIgnoreCase))
                {
                    if (group.Name == "ClCompile") result.Compile = metadata;
                    continue;
                }
                if (!items.Contains(group.Name, StringComparer.OrdinalIgnoreCase)) continue;
                result.Items.Add(new(group.Name, identity, metadata));
            }
            return result;
        }
        finally { File.Delete(output); }
    }

    // Full path of an evaluated item.
    public static string FullPath(RawItem item, string project) =>
        item.Metadata.GetValueOrDefault("FullPath") is { Length: > 0 } full ? full : Path.GetFullPath(Path.Combine(Path.GetDirectoryName(project)!, item.Identity));

    static readonly HashSet<string> NotFiles = new(StringComparer.OrdinalIgnoreCase)
    {
        "ProjectConfiguration", "ProjectReference", "Reference", "COMReference", "PackageReference", "Filter", "ProjectCapability",
        "PropertyPageSchema", "AvailableItemName", "BuildMacro", "SharedProjectReference"
    };

    // Literal file items of the project (any item type with a literal Include path), in file order.
    public static IEnumerable<(XElement Element, string Type, string Path)> Items(ProjectXml xml, Func<string, bool>? types = null)
    {
        var ns = Ns(xml.Root);
        foreach (var element in xml.Root.Elements(ns + "ItemGroup").Elements().ToList())
        {
            var type = element.Name.LocalName;
            if (NotFiles.Contains(type) || types != null && !types(type)) continue;
            if (element.Attribute("Include")?.Value is { } include && xml.Literal(include) is { } full) yield return (element, type, full);
        }
    }

    // Value of an item's metadata whose condition applies to the configuration; the last one wins like MSBuild.
    public static string? Metadata(XElement item, string name, ConfigurationPair pair)
    {
        var ns = item.Name.Namespace;
        var value = item.Attribute(name)?.Value;
        foreach (var element in item.Elements(ns + name))
            if (Applies(element.Attribute("Condition")?.Value, pair)) value = element.Value;
        return value;
    }

    // Sets (null removes) item metadata of a file for the selected configurations, like Visual Studio's file property
    // pages. Metadata without a condition would still apply to the selected configurations: it is first moved to
    // conditioned elements for the other configurations, which keep their value.
    public static void SetItemMetadata(ProjectXml xml, string type, string file, string name, string? value,
        IReadOnlyCollection<ConfigurationPair> selected, IReadOnlyCollection<ConfigurationPair> all)
    {
        var item = Items(xml, t => t == type).Where(i => Solution.Paths.Equals(i.Path, file)).Select(i => i.Element).LastOrDefault();
        if (item != null)
        {
            var ns = item.Name.Namespace;
            var plain = item.Elements(ns + name).Where(e => e.Attribute("Condition") == null).ToList();
            if (item.Attribute(name) != null || plain.Count > 0)
            {
                var others = all.Where(p => !selected.Contains(p)).Select(p => (Pair: p, Value: Metadata(item, name, p))).ToList();
                item.Attribute(name)?.Remove();
                foreach (var element in plain) ProjectXml.Detach(element);
                foreach (var (pair, kept) in others) xml.SetMetadata(type, file, name, kept, pair.Condition());
            }
        }
        foreach (var pair in selected) xml.SetMetadata(type, file, name, value, pair.Condition());
        // <ClCompile Include="a.cpp"></ClCompile> left without metadata becomes <ClCompile Include="a.cpp" /> again.
        if (item != null && !item.Elements().Any() && item.Nodes().All(n => n is XText text && string.IsNullOrWhiteSpace(text.Value))) item.RemoveNodes();
    }

    // Literal item definition value (e.g. ClCompile/PrecompiledHeader) applying to a configuration, or null.
    public static string? Definition(XElement root, string type, string name, ConfigurationPair pair)
    {
        var ns = Ns(root);
        string? value = null;
        foreach (var group in root.Elements(ns + "ItemDefinitionGroup"))
        {
            if (!Applies(group.Attribute("Condition")?.Value, pair)) continue;
            foreach (var definition in group.Elements(ns + type))
            {
                if (!Applies(definition.Attribute("Condition")?.Value, pair)) continue;
                foreach (var element in definition.Elements(ns + name))
                    if (Applies(element.Attribute("Condition")?.Value, pair)) value = element.Value;
            }
        }
        return value;
    }

    // Literal property value applying to a configuration, or null.
    public static string? Property(XElement root, string name, ConfigurationPair pair)
    {
        var ns = Ns(root);
        string? value = null;
        foreach (var group in root.Elements(ns + "PropertyGroup"))
        {
            if (!Applies(group.Attribute("Condition")?.Value, pair)) continue;
            foreach (var element in group.Elements(ns + name))
                if (Applies(element.Attribute("Condition")?.Value, pair)) value = element.Value;
        }
        return value;
    }

    // Inserts `element` as a sibling right after (or before) `anchor`, on its own line with the same indentation.
    public static XElement InsertAfter(XElement anchor, XElement element)
    {
        anchor.AddAfterSelf("\n" + ProjectXml.Indent(anchor), element);
        return element;
    }

    public static XElement InsertBefore(XElement anchor, XElement element)
    {
        anchor.AddBeforeSelf(element, "\n" + ProjectXml.Indent(anchor));
        return element;
    }

    // Top-level <Import> whose Project ends with `suffix` (e.g. "Microsoft.Cpp.props").
    public static XElement? Import(XElement root, string suffix) => root.Elements(Ns(root) + "Import").FirstOrDefault(e =>
        e.Attribute("Project")?.Value.EndsWith(suffix, StringComparison.OrdinalIgnoreCase) == true);

    public static IEnumerable<XElement> ImportGroups(XElement root, string label) => root.Elements(Ns(root) + "ImportGroup")
        .Where(g => string.Equals(g.Attribute("Label")?.Value, label, StringComparison.OrdinalIgnoreCase));

    // Labeled ImportGroup, created when missing after the first existing anchor (or at the end of the project).
    public static XElement LabeledGroup(XElement root, string label, string? condition, params XElement?[] anchors)
    {
        var existing = ImportGroups(root, label).FirstOrDefault(g => ProjectXml.Same(g.Attribute("Condition")?.Value, condition));
        if (existing != null) return existing;
        var group = new XElement(Ns(root) + "ImportGroup", new XAttribute("Label", label));
        if (condition != null) group.Add(new XAttribute("Condition", condition));
        if (anchors.FirstOrDefault(a => a != null) is { } anchor) return InsertAfter(anchor, group);
        return ProjectXml.AddChild(root, group);
    }

    // Applies `edit` to the project (and on demand to its .filters file) in one transaction; other files are staged
    // by `edit` through `changes` (created or replaced). Everything is rolled back if a step fails.
    public static async Task Edit(string project, Action<ProjectXml, Func<ProjectXml>, Changes> edit)
    {
        var changes = new Changes();
        var xml = new ProjectXml(project);
        ProjectXml? filters = null;
        edit(xml, () => filters ??= ProjectXml.Filters(project, changes), changes);
        xml.Save(changes);
        filters?.Save(changes);
        await changes.Commit();
    }

    // UTF-8 (BOM) text with CRLF line endings, like the files Visual Studio creates.
    public static byte[] NewText(string text) => [.. Encoding.UTF8.Preamble, .. Encoding.UTF8.GetBytes(text.ReplaceLineEndings("\r\n"))];

    // Inserts a line at the start of a source file, keeping its BOM, encoding (UTF-8, ANSI or UTF-16) and line endings.
    public static byte[] InsertFirstLine(byte[] content, string line)
    {
        if (content.Length >= 2 && content[0] == 0xFF && content[1] == 0xFE)
        {
            var text = Encoding.Unicode.GetString(content, 2, content.Length - 2);
            var eol = text.Contains("\r\n") || !text.Contains('\n') ? "\r\n" : "\n";
            return [0xFF, 0xFE, .. Encoding.Unicode.GetBytes(line + eol + text)];
        }
        var bom = content.AsSpan().StartsWith(Encoding.UTF8.Preamble) ? 3 : 0;
        var body = content.AsSpan(bom);
        var lf = body.IndexOf((byte)'\n');
        var newline = lf < 0 || lf > 0 && body[lf - 1] == (byte)'\r' ? "\r\n" : "\n";
        return [.. content.AsSpan(0, bom), .. Encoding.ASCII.GetBytes(line + newline), .. body];
    }

    // Filter of a new file: the first filter of the .filters file whose Extensions list its extension (like Visual Studio).
    public static string? FilterFor(ProjectXml filters, string file)
    {
        var extension = Path.GetExtension(file).TrimStart('.');
        var ns = Ns(filters.Root);
        foreach (var filter in filters.Root.Elements(ns + "ItemGroup").Elements(ns + "Filter"))
        {
            var masks = filter.Element(ns + "Extensions")?.Value.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries) ?? [];
            if (masks.Any(m => m.TrimStart('*', '.').Equals(extension, StringComparison.OrdinalIgnoreCase)))
                return filter.Attribute("Include")?.Value;
        }
        return null;
    }
}
