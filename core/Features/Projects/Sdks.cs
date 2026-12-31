using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml.Linq;

// Project SDK Manager: the MSBuild project SDKs of a project (Sdk attribute, <Sdk> elements or <Import Sdk>), the
// global.json that applies to it (SDK version, roll-forward policy, msbuild-sdks) and the installed .NET SDKs.
static partial class Sdks
{
    public sealed record Reference(string Name, string? Version, string? MinimumVersion, int Line);

    [GeneratedRegex(@"^[A-Za-z0-9_][A-Za-z0-9_.\-]*$")]
    private static partial Regex SdkName();

    [GeneratedRegex(@"^[0-9A-Za-z][0-9A-Za-z.\-+]*$")]
    private static partial Regex SdkVersion();

    static readonly JsonDocumentOptions Lenient = new() { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true };
    static readonly string[] RollForward = ["patch", "feature", "minor", "major", "latestPatch", "latestFeature", "latestMinor", "latestMajor", "disable"];

    // How the project references its SDKs: "attribute" (<Project Sdk="A;B/1.0">), "element" (<Sdk Name="A" />),
    // "import" (<Import Project="Sdk.props" Sdk="A" />) or "none" (legacy project).
    static (string Form, List<Reference> Sdks) Read(XElement root)
    {
        if (root.Attribute("Sdk") is { } attribute)
        {
            var list = attribute.Value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(part => part.Split('/', 2)).Select(p => new Reference(p[0].Trim(), p.Length > 1 ? p[1].Trim() : null, null, ProjectTools.Line(root)))
                .ToList();
            return ("attribute", list);
        }
        var elements = root.Elements().Where(e => e.Name.LocalName == "Sdk" && e.Attribute("Name") != null).ToList();
        if (elements.Count > 0)
            return ("element", elements.Select(e => new Reference(e.Attribute("Name")!.Value, e.Attribute("Version")?.Value,
                e.Attribute("MinimumVersion")?.Value, ProjectTools.Line(e))).ToList());
        var imports = root.Elements().Where(e => e.Name.LocalName == "Import" && e.Attribute("Sdk") != null).ToList();
        if (imports.Count > 0)
            return ("import", imports.GroupBy(e => e.Attribute("Sdk")!.Value, StringComparer.OrdinalIgnoreCase)
                .Select(g => new Reference(g.Key, g.First().Attribute("Version")?.Value, g.First().Attribute("MinimumVersion")?.Value,
                    ProjectTools.Line(g.First()))).ToList());
        return ("none", []);
    }

    static object? GlobalJson(string? path)
    {
        if (path == null) return null;
        string? error = null;
        JsonObject? json = null;
        var comments = false;
        try
        {
            var bytes = File.ReadAllBytes(path);
            if (bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble)) bytes = bytes[3..];
            json = JsonNode.Parse(bytes, documentOptions: Lenient) as JsonObject
                ?? throw new InvalidDataException(L.T("global.json must contain a JSON object."));
            var reader = new Utf8JsonReader(bytes,
                new JsonReaderOptions { CommentHandling = JsonCommentHandling.Allow, AllowTrailingCommas = true });
            while (reader.Read()) if (reader.TokenType == JsonTokenType.Comment) { comments = true; break; }
        }
        catch (Exception failure) { error = failure.Message; }
        var sdk = json?["sdk"] as JsonObject;
        string? Text(JsonNode? node) => node is JsonValue value && value.TryGetValue<string>(out var text) ? text : node?.ToJsonString();
        bool? Flag(JsonNode? node) => node is JsonValue value && value.TryGetValue<bool>(out var flag) ? flag : null;
        return new
        {
            path,
            version = Text(sdk?["version"]),
            rollForward = Text(sdk?["rollForward"]),
            allowPrerelease = Flag(sdk?["allowPrerelease"]),
            msbuildSdks = (json?["msbuild-sdks"] as JsonObject)?.ToDictionary(p => p.Key, p => Text(p.Value) ?? ""),
            other = json?.Select(p => p.Key).Where(k => k is not ("sdk" or "msbuild-sdks")).ToArray() ?? [],
            comments,
            error
        };
    }

    public static async Task<object> Info(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var directory = Path.GetDirectoryName(file)!;
        var (form, references) = Read(ProjectTools.Load(file).Root!);
        List<ProjectTools.InstalledSdk> installed = [];
        string? listError = null;
        try { installed = await ProjectTools.ListSdks(directory); }
        catch (Exception failure) { listError = Host.Message(failure); }
        var (resolved, resolveError) = await ProjectTools.ResolvedSdk(directory);
        List<Inspection.ResolvedSdk> resolvedSdks = [];
        string? evaluationError = null;
        string? msbuild = null;
        if (form != "none")
        {
            try
            {
                var inspection = await Inspection.Run(solution, entry, ["NETCoreSdkVersion", "MSBuildVersion"], ["ProjectCapability"], wellKnown: false);
                resolvedSdks = inspection.Sdks;
                msbuild = inspection.Property("MSBuildVersion");
            }
            catch (Exception failure) { evaluationError = Host.Message(failure); }
        }
        var globalJson = ProjectTools.FindGlobalJson(directory);
        return new
        {
            file,
            form,
            sdks = references,
            globalJson = GlobalJson(globalJson),
            defaultGlobalJson = Path.Combine(solution.Directory, "global.json"),
            installed,
            resolved,
            resolveError = resolveError ?? listError,
            resolvedSdks,
            msbuild,
            evaluationError
        };
    }

    // Writes the project SDKs in the form the project already uses.
    public static async Task<object> Set(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var wanted = (request.Field<SdkEntry[]>("sdks") ?? []).Select(s => new SdkEntry(s.Name.Trim(), string.IsNullOrWhiteSpace(s.Version) ? null : s.Version.Trim()))
            .Where(s => s.Name.Length > 0).ToList();
        if (wanted.Count == 0) throw new ArgumentException(L.T("A project needs at least one SDK."));
        foreach (var sdk in wanted)
        {
            if (!SdkName().IsMatch(sdk.Name)) throw new ArgumentException(L.T("\"{0}\" is not a valid SDK name.", sdk.Name));
            if (sdk.Version != null && !SdkVersion().IsMatch(sdk.Version))
                throw new ArgumentException(L.T("\"{0}\" is not a valid SDK version.", sdk.Version));
        }
        if (wanted.GroupBy(s => s.Name, StringComparer.OrdinalIgnoreCase).FirstOrDefault(g => g.Count() > 1) is { } twice)
            throw new ArgumentException(L.T("The SDK {0} is listed twice.", twice.Key));
        var xml = new ProjectXml(file);
        var root = xml.Root;
        var ns = xml.Namespace;
        var (form, current) = Read(root);
        switch (form)
        {
            case "attribute":
                root.SetAttributeValue("Sdk", string.Join(";", wanted.Select(s => s.Version == null ? s.Name : $"{s.Name}/{s.Version}")));
                break;
            case "element":
            {
                var elements = root.Elements().Where(e => e.Name.LocalName == "Sdk" && e.Attribute("Name") != null).ToList();
                for (var i = 0; i < wanted.Count; i++)
                {
                    var element = i < elements.Count ? elements[i] : null;
                    if (element == null)
                    {
                        element = new XElement(ns + "Sdk", new XAttribute("Name", wanted[i].Name));
                        elements[^1].AddAfterSelf("\n" + ProjectXml.Indent(elements[^1]), element);
                        elements.Add(element);
                    }
                    element.SetAttributeValue("Name", wanted[i].Name);
                    element.SetAttributeValue("Version", wanted[i].Version);
                }
                foreach (var extra in elements.Skip(wanted.Count)) ProjectXml.Detach(extra);
                break;
            }
            case "import":
            {
                if (wanted.Count != current.Count)
                    throw new InvalidOperationException(L.T("This project imports its SDKs explicitly (<Import Sdk=\"...\" />): they can be renamed or versioned, not added or removed."));
                var imports = root.Elements().Where(e => e.Name.LocalName == "Import" && e.Attribute("Sdk") != null).ToList();
                for (var i = 0; i < current.Count; i++)
                    foreach (var import in imports.Where(e => e.Attribute("Sdk")!.Value.Equals(current[i].Name, StringComparison.OrdinalIgnoreCase)))
                    {
                        import.SetAttributeValue("Sdk", wanted[i].Name);
                        import.SetAttributeValue("Version", wanted[i].Version);
                    }
                break;
            }
            default:
                throw new InvalidOperationException(L.T("This project does not use MSBuild project SDKs (it is not an SDK-style project)."));
        }
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit(async () =>
        {
            var evaluation = await Evaluation.Read(solution, entry, ignoreFramework: true);
            if (evaluation.Engine == "folder") throw new InvalidOperationException(L.T("The project cannot be evaluated with these SDKs."));
        });
        return new { sdks = wanted };
    }

    public sealed record SdkEntry(string Name, string? Version);
    public sealed record SdkSettings(string? Version, string? RollForward, bool? AllowPrerelease);

    // Creates, updates or deletes a global.json. Unknown settings are kept; comments cannot be (JSON rewrite).
    public static async Task<object> SaveGlobalJson(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var directory = Path.GetDirectoryName(file)!;
        var path = Path.GetFullPath(request.Text("path"));
        if (!Path.GetFileName(path).Equals("global.json", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException(L.T("The file must be named global.json."));
        var folder = Path.GetDirectoryName(path)!;
        bool Contains(string parent, string child) => Solution.Paths.Equals(parent, child) ||
            child.StartsWith(Path.TrimEndingDirectorySeparator(parent) + Path.DirectorySeparatorChar, OperatingSystem.IsWindows()
                ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
        if (!Contains(folder, directory) && !Contains(folder, solution.Directory))
            throw new ArgumentException(L.T("global.json must be in the folder of the solution or of the project, or in one of their parent folders."));
        if (request.Data?["delete"]?.GetValue<bool>() == true)
        {
            if (!File.Exists(path)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", path));
            File.Delete(path);
            InProc.Invalidate();
            return new { path, deleted = true, resolved = (await ProjectTools.ResolvedSdk(directory)).Version };
        }
        var exists = File.Exists(path);
        var bytes = exists ? File.ReadAllBytes(path) : [];
        var text = new UTF8Encoding(false, true).GetString(bytes).TrimStart('\uFEFF');
        var json = exists ? JsonNode.Parse(text, documentOptions: Lenient) as JsonObject
            ?? throw new InvalidDataException(L.T("global.json must contain a JSON object.")) : new JsonObject();
        var data = request.Data as JsonObject;
        if (data?.ContainsKey("sdk") == true)
        {
            var settings = request.Field<SdkSettings>("sdk");
            var sdk = json["sdk"] as JsonObject ?? new JsonObject();
            if (settings != null)
            {
                if (settings.Version is { Length: > 0 } version && !SdkVersion().IsMatch(version.Trim()))
                    throw new ArgumentException(L.T("\"{0}\" is not a valid SDK version.", version));
                if (settings.RollForward is { Length: > 0 } policy && !RollForward.Contains(policy))
                    throw new ArgumentException(L.T("\"{0}\" is not a valid roll-forward policy.", policy));
                Set(sdk, "version", settings.Version?.Trim() is { Length: > 0 } v ? JsonValue.Create(v) : null);
                Set(sdk, "rollForward", settings.RollForward is { Length: > 0 } r ? JsonValue.Create(r) : null);
                Set(sdk, "allowPrerelease", settings.AllowPrerelease is { } p ? JsonValue.Create(p) : null);
            }
            if (settings == null || sdk.Count == 0) json.Remove("sdk");
            else if (sdk.Parent == null) json["sdk"] = sdk;
        }
        if (data?.ContainsKey("msbuildSdks") == true)
        {
            var sdks = request.Field<Dictionary<string, string>>("msbuildSdks") ?? [];
            foreach (var (name, version) in sdks)
            {
                if (!SdkName().IsMatch(name)) throw new ArgumentException(L.T("\"{0}\" is not a valid SDK name.", name));
                if (!SdkVersion().IsMatch(version)) throw new ArgumentException(L.T("\"{0}\" is not a valid SDK version.", version));
            }
            var target = json["msbuild-sdks"] as JsonObject ?? new JsonObject();
            foreach (var name in target.Select(p => p.Key).ToList())
                if (!sdks.ContainsKey(name)) target.Remove(name);
            foreach (var (name, version) in sdks) target[name] = version;
            if (target.Count == 0) json.Remove("msbuild-sdks");
            else if (target.Parent == null) json["msbuild-sdks"] = target;
        }
        var newline = exists ? (text.Contains("\r\n") ? "\r\n" : "\n") : Environment.NewLine;
        var indent = exists && Regex.Match(text, @"\n([ \t]+)\S") is { Success: true } match ? match.Groups[1].Value : "  ";
        var output = Format(json, indent, newline);
        if (!exists || text.EndsWith('\n')) output += newline;
        var content = Encoding.UTF8.GetBytes(output);
        if (bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble)) content = [.. Encoding.UTF8.Preamble, .. content];
        var changes = new Changes();
        if (exists) changes.Replace(path, bytes, content);
        else changes.Create(path, content);
        string? resolved = null;
        await changes.Commit(async () =>
        {
            var (version, error) = await ProjectTools.ResolvedSdk(directory);
            resolved = version ?? throw new InvalidOperationException(L.T("The .NET SDK cannot be resolved with this global.json: {0}", error ?? ""));
        });
        return new { path, resolved };
    }

    static void Set(JsonObject target, string name, JsonNode? value)
    {
        if (value == null) target.Remove(name);
        else target[name] = value;
    }

    // Indented JSON with the indentation unit and line endings of the original file.
    static string Format(JsonObject json, string indent, string newline)
    {
        var text = json.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
        var lines = text.Replace("\r\n", "\n").Split('\n').Select(line =>
        {
            var spaces = line.Length - line.TrimStart(' ').Length;
            return string.Concat(Enumerable.Repeat(indent, spaces / 2)) + line[spaces..];
        });
        return string.Join(newline, lines);
    }
}
