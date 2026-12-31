using System.Xml.Linq;

// Item Types editor and custom Build Actions: every project item grouped by item type, the available item types
// (known, AvailableItemName and the custom ones declared by the project) and <AvailableItemName> edits.
static class ItemTypes
{
    public sealed record Entry(string Type, string Path, string Logical, bool Imported, bool Exists, bool Link, string? DefinedIn);
    public sealed record TypeInfo(string Name, string Source, int Count);

    // Item types that are not Build Actions, or that MSBuild and the SDK reserve.
    static readonly string[] Reserved = ["AvailableItemName", "ProjectCapability", "PropertyPageSchema", "Folder", "Using",
        "ProjectConfiguration", "SupportedTargetFramework", "KnownFrameworkReference"];

    // The Build Actions Visual Studio always offers for the language (same lists as the file properties, properties.ts).
    static string[] Standard(string language) => language switch
    {
        "cs" or "vb" or "fs" or "shared" => ["Compile", "None", "Content", "EmbeddedResource", "Resource", "Page", "ApplicationDefinition", "AdditionalFiles"],
        "cpp" => ["ClCompile", "ClInclude", "None", "ResourceCompile", "CustomBuild", "Natvis", "Image", "Text", "Midl", "MASM", "CopyFileToFolders", "Font", "Xml", "Manifest"],
        _ => []
    };

    public static async Task<object> Info(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var target = Evaluation.EditTarget(file);
        var root = Path.GetDirectoryName(target)!;
        var declared = Evaluation.DeclaredItemTypes(target);
        var types = Evaluation.FileTypes.Where(t => t != "Folder").Concat(declared).ToArray();
        var inspection = await Inspection.Run(solution, entry, ["MSBuildProjectDirectory"], types, wellKnown: false, available: true);
        var available = inspection.Of("AvailableItemName").Select(i => i.Identity).Where(Evaluation.IsItemTypeName)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var shared = Evaluation.LanguageOf(file) == "shared";
        var entries = new List<Entry>();
        var included = new HashSet<string>(Solution.Paths) { file, file + ".filters", file + ".user" };
        foreach (var item in inspection.Items)
        {
            if (item.Type is "AvailableItemName" or "Folder" || Evaluation.ReferenceTypes.Contains(item.Type)) continue;
            string? Metadata(string key) => item.Metadata.GetValueOrDefault(key);
            var full = Metadata("FullPath") ?? Solution.Resolve(root, item.Identity);
            included.Add(full);
            if (Metadata("Visible")?.Equals("false", StringComparison.OrdinalIgnoreCase) == true) continue;
            var defining = Metadata("DefiningProjectFullPath");
            if (!shared && defining?.EndsWith(".projitems", StringComparison.OrdinalIgnoreCase) == true) continue;
            var relative = Path.GetRelativePath(root, full);
            var outside = relative.StartsWith("..") || Path.IsPathRooted(relative);
            var logical = Metadata("Link") is { Length: > 0 } alias ? alias : outside ? Path.GetFileName(full) : relative;
            var elsewhere = ProjectTools.DefinedElsewhere(solution, target, defining);
            entries.Add(new(item.Type, full, logical.Replace('\\', '/'), elsewhere != null, File.Exists(full),
                outside || Metadata("Link") is { Length: > 0 }, elsewhere));
        }
        var counts = entries.GroupBy(e => e.Type, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.Count(), StringComparer.OrdinalIgnoreCase);
        var typeList = new List<TypeInfo>();
        void Add(string name, string source)
        {
            if (!typeList.Any(t => t.Name.Equals(name, StringComparison.OrdinalIgnoreCase)))
                typeList.Add(new(name, source, counts.GetValueOrDefault(name)));
        }
        foreach (var name in declared) Add(name, "custom");
        foreach (var name in Standard(Evaluation.LanguageOf(file))) Add(name, "known");
        foreach (var name in available) Add(name, Evaluation.FileTypes.Contains(name) ? "known" : "available");
        foreach (var name in counts.Keys) Add(name, Evaluation.FileTypes.Contains(name) ? "known" : "available");
        var extra = new List<string>();
        if (request.Data?["showAll"]?.GetValue<bool>() == true)
            foreach (var path in Evaluation.Disk(root, 5000))
                if (!included.Contains(path) && !Path.GetExtension(path).Equals(".user", StringComparison.OrdinalIgnoreCase))
                    extra.Add(path);
        return new
        {
            file,
            language = Evaluation.LanguageOf(file),
            items = entries.OrderBy(e => e.Type, StringComparer.OrdinalIgnoreCase).ThenBy(e => e.Logical, StringComparer.OrdinalIgnoreCase),
            types = typeList.OrderBy(t => t.Name, StringComparer.OrdinalIgnoreCase),
            declared,
            fileTypes = Evaluation.FileTypes.Where(t => t != "Folder"),
            extra,
            engine = inspection.Engine
        };
    }

    // Declares a custom Build Action: <AvailableItemName Include="Name" />, in the project's AvailableItemName group.
    public static async Task<object> Add(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var target = Evaluation.EditTarget(file);
        var name = request.Text("name").Trim();
        if (!Evaluation.IsItemTypeName(name))
            throw new ArgumentException(L.T("\"{0}\" is not a valid item type name: use letters, digits, '_' or '-', starting with a letter or '_'.", name));
        if (Evaluation.FileTypes.Contains(name, StringComparer.OrdinalIgnoreCase) || Evaluation.ReferenceTypes.Contains(name, StringComparer.OrdinalIgnoreCase) ||
            Reserved.Contains(name, StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException(L.T("\"{0}\" is a built-in item type.", name));
        if (Evaluation.DeclaredItemTypes(target).Contains(name, StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException(L.T("The build action \"{0}\" is already defined.", name));
        var xml = new ProjectXml(target);
        var ns = xml.Namespace;
        var group = xml.Root.Elements(ns + "ItemGroup").LastOrDefault(g => g.Attribute("Condition") == null && g.Attribute("Label") == null &&
            g.Elements().Any() && g.Elements().All(e => e.Name.LocalName == "AvailableItemName"))
            ?? ProjectTools.Append(xml, new XElement(ns + "ItemGroup"));
        ProjectTools.AddChild(xml, group, new XElement(ns + "AvailableItemName", new XAttribute("Include", name)));
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit(async () => await Evaluation.Read(solution, entry, ignoreFramework: true));
        return new { name };
    }

    // Include In Project, first step: drops the <X Remove="file" /> items of the project file that exclude the files, so that
    // a file excluded from a default glob goes back exactly as it was. Returns the files that are still not included.
    public static async Task<object> Restore(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var target = Evaluation.EditTarget(file);
        var files = (request.Field<string[]>("files") ?? []).Select(Path.GetFullPath).ToList();
        if (files.Count == 0) throw new ArgumentException(L.T("No file was specified."));
        var xml = new ProjectXml(target);
        var removals = xml.Root.Elements(xml.Namespace + "ItemGroup").Where(g => g.Attribute("Condition") == null).Elements()
            .Where(e => e.Attribute("Condition") == null && !e.HasElements && e.Attributes().All(a => a.Name.LocalName == "Remove") &&
                xml.Literal(e.Attribute("Remove")!.Value) is { } path && files.Any(f => Solution.Paths.Equals(f, path)))
            .ToList();
        bool Included(Evaluation evaluation, string path) => evaluation.Files.Any(f => Solution.Paths.Equals(f.Path, path));
        if (removals.Count > 0)
        {
            foreach (var element in removals) ProjectXml.Detach(element);
            var changes = new Changes();
            xml.Save(changes);
            // Kept only if files are back (otherwise the Remove items were not what excluded them: rolled back).
            try
            {
                await changes.Commit(async () =>
                {
                    var after = await Evaluation.Read(solution, entry, ignoreFramework: true);
                    if (!files.Any(f => Included(after, f))) throw new NotRestoredException();
                });
            }
            catch (NotRestoredException) { }
        }
        var evaluation = await Evaluation.Read(solution, entry, ignoreFramework: true);
        return new { pending = files.Where(f => !Included(evaluation, f)).ToArray() };
    }

    sealed class NotRestoredException : Exception;

    // Removes a custom Build Action declared by the project, once no item uses it any more.
    public static async Task<object> Remove(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var target = Evaluation.EditTarget(file);
        var name = request.Text("name").Trim();
        var xml = new ProjectXml(target);
        var elements = xml.Root.Elements(xml.Namespace + "ItemGroup").Elements(xml.Namespace + "AvailableItemName")
            .Where(e => Inspection.Values(e.Attribute("Include")?.Value).Contains(name, StringComparer.OrdinalIgnoreCase)).ToList();
        if (elements.Count == 0)
            throw new InvalidOperationException(L.T("The build action \"{0}\" is not defined in the project file.", name));
        var before = await Evaluation.Read(solution, entry, ignoreFramework: true);
        var used = before.Files.Count(f => f.Kind.Equals(name, StringComparison.OrdinalIgnoreCase));
        if (used > 0)
            throw new InvalidOperationException(L.T("The build action \"{0}\" is still used by {1} file(s). Change their build action first.", name, used));
        foreach (var element in elements)
        {
            var rest = Inspection.Values(element.Attribute("Include")!.Value).Where(v => !v.Equals(name, StringComparison.OrdinalIgnoreCase)).ToArray();
            if (rest.Length == 0) ProjectXml.Detach(element);
            else element.SetAttributeValue("Include", string.Join(";", rest));
        }
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit(async () => await Evaluation.Read(solution, entry, ignoreFramework: true));
        return new { name };
    }

    // Project Overview and Capabilities: ProjectCapability items, key properties and item counts.
    public static async Task<object> Overview(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var language = Evaluation.LanguageOf(file);
        var minimal = request.Data?["capabilities"]?.GetValue<bool>() == true;
        string[] properties = language == "cpp"
            ? ["Configuration", "Platform", "ConfigurationType", "PlatformToolset", "WindowsTargetPlatformVersion", "CharacterSet",
               "TargetPath", "OutDir", "IntDir", "ProjectGuid", "RootNamespace", "VCToolsVersion", "MSBuildVersion"]
            : ["Configuration", "Platform", "OutputType", "AssemblyName", "RootNamespace", "TargetPath", "TargetFrameworkMoniker",
               "TargetFrameworkIdentifier", "LangVersion", "Nullable", "ImplicitUsings", "UsingMicrosoftNETSdk", "NETCoreSdkVersion",
               "OutputPath", "ProjectGuid", "PackageId", "Version", "IsPackable", "IsTestProject", "MSBuildVersion"];
        var declared = Evaluation.DeclaredItemTypes(Evaluation.EditTarget(file));
        string[] items = minimal ? ["ProjectCapability"]
            : ["ProjectCapability", .. Evaluation.FileTypes.Where(t => t != "Folder"), .. Evaluation.ReferenceTypes, .. declared];
        var inspection = await Inspection.Run(solution, entry, properties, items, wellKnown: false);
        var capabilities = inspection.Of("ProjectCapability").Select(i => i.Identity).Where(i => i.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.OrdinalIgnoreCase).ToArray();
        if (minimal) return new { file, capabilities };
        var counts = inspection.Items.Where(i => i.Type != "ProjectCapability" && i.Metadata.GetValueOrDefault("Visible") != "false")
            .GroupBy(i => i.Type, StringComparer.OrdinalIgnoreCase)
            .Select(g => new { type = g.Key, count = g.Count(), reference = Evaluation.ReferenceTypes.Contains(g.Key) })
            .OrderBy(c => c.reference).ThenBy(c => c.type, StringComparer.OrdinalIgnoreCase).ToArray();
        var root = ProjectTools.Load(file).Root!;
        var sdk = root.Attribute("Sdk")?.Value ?? string.Join(";", root.Elements().Where(e => e.Name.LocalName == "Sdk")
            .Select(e => e.Attribute("Name")?.Value).OfType<string>());
        return new
        {
            file,
            language,
            sdkStyle = language != "shared" && Evaluation.IsSdkStyle(file),
            sdk,
            engine = inspection.Engine,
            frameworks = Inspection.Values(inspection.Property("TargetFrameworks")) is { Length: > 0 } many ? many
                : Inspection.Values(inspection.Property("TargetFramework")),
            properties = inspection.Properties.Where(p => p.Value.Length > 0).OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(p => p.Key, p => p.Value),
            capabilities,
            counts,
            resolvedSdks = inspection.Sdks
        };
    }
}
