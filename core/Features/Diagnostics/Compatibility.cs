using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace DrLoveDiagnostics;

// Project Compatibility Checker: the facts of every project of the solution (target frameworks, platform target, C++
// toolset and Windows SDK, project references with the framework NuGet picks for each of them, restore compatibility
// errors) and of the machine (SDKs, targeting packs, toolsets). The findings are computed by the window
// (src/core/Diagnostics.ts); the quick fixes are applied here.
record NearestFact(string Framework, string? Nearest);
record ReferenceFact(string Path, string Include, bool Exists, bool InSolution, string? File, int Line, int Column,
    Dictionary<string, string> Metadata, List<NearestFact> Nearest);
record ProjectFact(string Path, string Name, string Language, bool SdkStyle, string Kind, bool Loaded, string? Error,
    Dictionary<string, string> Properties, List<string> Frameworks, List<ReferenceFact> References, List<DiagnosticMessage> Restore)
{
    /// <summary>Optional MSVC libraries (MFC, ATL) a C++ project uses that are not installed with its toolset.</summary>
    public List<string> MissingLibraries { get; init; } = [];
}

static partial class Compatibility
{
    const string Extra = "PlatformTarget;Prefer32Bit;OutputType;TargetFrameworkVersion;TargetFrameworkIdentifier;TargetFrameworkMoniker;" +
        "ConfigurationType;PlatformToolset;WindowsTargetPlatformVersion;CLRSupport;ProjectAssetsFile;UsingMicrosoftNETSdk;RuntimeIdentifier;" +
        "UseOfMfc;UseOfAtl;MFC_KeyFile;ATL_KeyFile;SpectreMitigation;PlatformShortName;CheckMSVCComponents;UseEnv;VCToolsInstallDir";
    static readonly string[] ReferenceMetadata =
        ["ReferenceOutputAssembly", "SkipGetTargetFrameworkProperties", "SetTargetFramework", "SetPlatform", "SetConfiguration",
         "Private", "OutputItemType", "GlobalPropertiesToRemove", "UndefineProperties"];

    public static async Task<object> Facts(Solution solution, Request request)
    {
        var unloaded = (solution.Settings?.Unloaded ?? []).ToHashSet(Solution.Paths);
        var loaded = (solution.Settings?.Loaded ?? []).ToHashSet(Solution.Paths);
        FrameworkRules? rules = null;
        string? rulesError = null;
        if (Locator.Ready()) rules = FrameworkRules.Load(out rulesError);
        else rulesError = L.T("Comparing target frameworks requires the .NET SDK (NuGet.Frameworks).");
        var projects = new List<ProjectFact>();
        foreach (var entry in solution.Model.SolutionProjects)
        {
            var file = solution.FullPath(entry);
            var language = global::Evaluation.LanguageOf(file);
            if (!Solution.Supported(file) || language == "shared" || Directory.Exists(file)) continue;
            var name = Path.GetFileNameWithoutExtension(file);
            if (unloaded.Contains(file) || solution.Filter != null && !solution.Filter.Contains(file) && !loaded.Contains(file))
            {
                projects.Add(new(file, name, language, false, "unknown", false, null, [], [], [], []));
                continue;
            }
            if (!File.Exists(file))
            {
                projects.Add(new(file, name, language, false, "unknown", true, L.T("The project \"{0}\" cannot be found.", file), [], [], [], []));
                continue;
            }
            try
            {
                var evaluation = await global::Evaluation.Read(solution, entry, ignoreFramework: true, extra: Extra,
                    configuration: solution.ResolveConfiguration(entry, request.Scope));
                var properties = new Dictionary<string, string>(evaluation.Properties, StringComparer.OrdinalIgnoreCase);
                var references = new List<ReferenceFact>();
                var elements = ReferenceElements(file);
                foreach (var reference in evaluation.References.Where(r => r.Kind == "ProjectReference" && r.Path != null))
                {
                    var element = elements.FirstOrDefault(e => Solution.Paths.Equals(e.Path, reference.Path));
                    references.Add(new(reference.Path!, element.Include ?? Path.GetFileName(reference.Path!), File.Exists(reference.Path),
                        solution.Model.SolutionProjects.Any(p => Solution.Paths.Equals(solution.FullPath(p), reference.Path)),
                        element.Include == null ? null : file, element.Line, element.Column, element.Metadata ?? [], []));
                }
                var frameworks = Frameworks(rules, language, evaluation.SdkStyle, properties, evaluation.TargetFrameworks);
                projects.Add(new(file, name, language, evaluation.SdkStyle, Kind(language, properties, frameworks), true, null, properties,
                    frameworks, references, RestoreLogs(properties.GetValueOrDefault("ProjectAssetsFile"), file))
                {
                    MissingLibraries = language == "cpp" ? MissingLibraries(properties, evaluation.Definitions) : []
                });
            }
            catch (Exception error)
            {
                projects.Add(new(file, name, language, global::Evaluation.IsSdkStyle(file), "unknown", true, Host.Message(error), [], [], [], []));
            }
        }
        // Referenced projects that are not part of the solution are evaluated with the referencing configuration.
        var known = projects.ToDictionary(p => p.Path, Solution.Paths);
        foreach (var project in projects.ToList())
        foreach (var reference in project.References.Where(r => r.Exists && !known.ContainsKey(r.Path)))
        {
            var language = global::Evaluation.LanguageOf(reference.Path);
            var globals = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["Configuration"] = project.Properties.GetValueOrDefault("Configuration") ?? solution.Active.ConfigurationName,
                ["Platform"] = project.Properties.GetValueOrDefault("Platform") ?? "AnyCPU",
                ["SolutionDir"] = Path.TrimEndingDirectorySeparator(solution.Directory) + Path.DirectorySeparatorChar
            };
            ProjectFact fact;
            try
            {
                var inspection = await Inspector.Inspect(reference.Path, globals, false);
                var properties = new Dictionary<string, string>(inspection.Values, StringComparer.OrdinalIgnoreCase);
                var sdkStyle = global::Evaluation.IsSdkStyle(reference.Path);
                var list = Split(properties.GetValueOrDefault("TargetFrameworks"));
                if (list.Length == 0) list = Split(properties.GetValueOrDefault("TargetFramework"));
                var frameworks = Frameworks(rules, language, sdkStyle, properties, list);
                fact = new(reference.Path, Path.GetFileNameWithoutExtension(reference.Path), language, sdkStyle, Kind(language, properties, frameworks),
                    true, inspection.Status == "failed" ? inspection.Messages.FirstOrDefault()?.Message : null, properties, frameworks, [], []);
            }
            catch (Exception error)
            {
                fact = new(reference.Path, Path.GetFileNameWithoutExtension(reference.Path), language, false, "unknown", true, Host.Message(error), [], [], [], []);
            }
            known[reference.Path] = fact;
            projects.Add(fact);
        }
        // The framework of each referenced project NuGet picks for every framework of the referencing project
        // (GetReferenceNearestTargetFrameworkTask); null when none is compatible (NU1201).
        foreach (var project in projects)
        foreach (var reference in project.References)
        {
            if (rules == null || !known.TryGetValue(reference.Path, out var target) || target.Frameworks.Count == 0) continue;
            foreach (var framework in project.Frameworks)
            {
                try
                {
                    var index = rules.Nearest(framework, target.Frameworks);
                    reference.Nearest.Add(new(framework, index < 0 ? null : target.Frameworks[index]));
                }
                catch (Exception) { }
            }
        }
        return new
        {
            projects,
            outside = projects.Where(p => !solution.Model.SolutionProjects.Any(s => Solution.Paths.Equals(solution.FullPath(s), p.Path))).Select(p => p.Path),
            rulesError,
            environment = await LoadDiagnostics.Environment(solution)
        };
    }

    static string[] Split(string? value) => (value ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    // MFC and ATL are optional components of the MSVC build tools. Same conditions as the MSB8041/MSB8042 checks of
    // Microsoft.CppBuild.targets (the key library of the toolset is missing), plus ATL enabled by UseOfAtl, whose headers
    // link atls.lib through #pragma comment(lib). Nothing is reported without MSVC tools (no VCToolsInstallDir); the
    // checker reports a missing toolset (MSB8020) instead of its libraries.
    static List<string> MissingLibraries(Dictionary<string, string> properties, Dictionary<string, Dictionary<string, string>> definitions)
    {
        string Value(string name) => properties.GetValueOrDefault(name)?.Trim() ?? "";
        bool Is(string name, params string[] values) => values.Any(v => Value(name).Equals(v, StringComparison.OrdinalIgnoreCase));
        bool Missing(string keyFile) => Value(keyFile).Length > 0 && !File.Exists(Value(keyFile));
        var result = new List<string>();
        if (!Is("CheckMSVCComponents", "true") || Is("UseEnv", "true") || !Directory.Exists(Value("VCToolsInstallDir"))) return result;
        if (Is("UseOfMfc", "static", "dynamic") && Missing("MFC_KeyFile")) result.Add("MFC");
        var linked = Is("ConfigurationType", "Application", "DynamicLibrary") &&
            (definitions.GetValueOrDefault("Link")?.GetValueOrDefault("AdditionalDependencies") ?? "").Contains("atls.lib", StringComparison.OrdinalIgnoreCase);
        if ((Is("UseOfAtl", "static", "dynamic") || linked) && Missing("ATL_KeyFile")) result.Add("ATL");
        return result;
    }

    // NuGet short framework names of a project: the TargetFrameworks of SDK projects, the TargetFrameworkMoniker of
    // classic .NET projects and C++/CLI projects. Native C++ projects have none.
    static List<string> Frameworks(FrameworkRules? rules, string language, bool sdkStyle, Dictionary<string, string> properties, IEnumerable<string> declared)
    {
        string Value(string name) => properties.GetValueOrDefault(name) ?? "";
        var result = new List<string>();
        if (language == "cpp")
        {
            var clr = Value("CLRSupport");
            if (clr.Equals("NetCore", StringComparison.OrdinalIgnoreCase)) result.AddRange(Split(Value("TargetFramework")));
            else if (clr.Length > 0 && !clr.Equals("false", StringComparison.OrdinalIgnoreCase) && Value("TargetFrameworkMoniker") is { Length: > 0 } moniker)
                result.Add(ShortName(rules, moniker));
            return result;
        }
        if (sdkStyle) result.AddRange(declared);
        if (result.Count == 0 && Value("TargetFrameworkMoniker") is { Length: > 0 } tfm) result.Add(ShortName(rules, tfm));
        return result.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    static string ShortName(FrameworkRules? rules, string moniker)
    {
        if (rules == null) return moniker;
        try { return rules.Short(rules.Parse(moniker)); }
        catch (Exception) { return moniker; }
    }

    static string Kind(string language, Dictionary<string, string> properties, List<string> frameworks) => language switch
    {
        "cpp" => frameworks.Count > 0 ? "cppcli" : "native",
        "cs" or "vb" or "fs" => "dotnet",
        _ => frameworks.Count > 0 ? "dotnet" : "other"
    };

    // ProjectReference elements of the project file with their location and the metadata that changes compatibility.
    static List<(string Path, string? Include, int Line, int Column, Dictionary<string, string>? Metadata)> ReferenceElements(string file)
    {
        var result = new List<(string, string?, int, int, Dictionary<string, string>?)>();
        XDocument document;
        try { document = XDocument.Load(file, LoadOptions.SetLineInfo); }
        catch (Exception) { return result; }
        var directory = Path.GetDirectoryName(file)!;
        foreach (var element in document.Descendants().Where(e => e.Name.LocalName == "ProjectReference"))
        {
            var include = element.Attribute("Include")?.Value;
            if (string.IsNullOrWhiteSpace(include) || include.IndexOfAny(['$', '@', '%', '*', ';']) >= 0) continue;
            var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var name in ReferenceMetadata)
            {
                var value = element.Attribute(name)?.Value ?? element.Elements().LastOrDefault(e => e.Name.LocalName == name)?.Value;
                if (value != null) metadata[name] = value.Trim();
            }
            var info = (IXmlLineInfo)element;
            result.Add((Solution.Resolve(directory, include.Replace("$(MSBuildThisFileDirectory)", "")), include, info.LineNumber, info.LinePosition, metadata));
        }
        return result;
    }

    // Restore errors and warnings recorded in project.assets.json (NU1201 project incompatible, NU1202 package incompatible...).
    static List<DiagnosticMessage> RestoreLogs(string? assets, string project)
    {
        var result = new List<DiagnosticMessage>();
        if (string.IsNullOrEmpty(assets) || !File.Exists(assets)) return result;
        try
        {
            if (JsonNode.Parse(File.ReadAllText(assets))?["logs"] is not JsonArray logs) return result;
            foreach (var log in logs)
            {
                if (log == null) continue;
                var level = log["level"]?.ToString()?.ToLowerInvariant();
                result.Add(new(level == "error" ? "error" : level == "warning" ? "warning" : "info", log["code"]?.ToString(), log["message"]?.ToString() ?? "",
                    log["filePath"]?.ToString() ?? log["projectPath"]?.ToString() ?? project, 0, 0));
            }
        }
        catch (Exception) { }
        return result;
    }

    // ----- Quick fixes -----

    static readonly HashSet<string> FixableProperties = new(StringComparer.OrdinalIgnoreCase)
        { "PlatformTarget", "PlatformToolset", "WindowsTargetPlatformVersion" };

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._\-]*$")]
    private static partial Regex Token();

    public static async Task<object> Fix(Solution solution, Request request)
    {
        var kind = request.Text("kind");
        var entry = solution.Project(request.Project);
        var file = solution.FullPath(entry);
        var language = global::Evaluation.LanguageOf(file);
        var value = request.OptionalText("value");
        var changes = new Changes();
        Func<global::Evaluation, bool> check;
        string? property = null;
        switch (kind)
        {
            case "addFramework":
            case "retarget":
            {
                if (value == null || !Token().IsMatch(value)) throw new ArgumentException(L.T("The target framework is invalid."));
                if (!global::Evaluation.IsSdkStyle(file)) throw new InvalidOperationException(L.T("Only SDK-style projects can be retargeted automatically."));
                var text = Text(file, out var bytes, out var bom);
                var single = Literal(text, "TargetFramework");
                var multi = Literal(text, "TargetFrameworks");
                string updated;
                if (kind == "retarget")
                {
                    if (multi.Count > 0 || single.Count != 1) throw new InvalidOperationException(L.T("The target framework is not defined by a single literal TargetFramework property in \"{0}\".", file));
                    updated = Replace(text, single[0], "TargetFramework", value);
                    check = e => e.TargetFrameworks.SequenceEqual([value], StringComparer.OrdinalIgnoreCase);
                }
                else if (multi.Count == 1 && single.Count == 0)
                {
                    var frameworks = Split(multi[0].Groups["value"].Value).ToList();
                    if (frameworks.Contains(value, StringComparer.OrdinalIgnoreCase)) throw new InvalidOperationException(L.T("The project already targets {0}.", value));
                    updated = Replace(text, multi[0], "TargetFrameworks", string.Join(";", frameworks.Append(value)));
                    check = e => e.TargetFrameworks.Contains(value, StringComparer.OrdinalIgnoreCase);
                }
                else if (multi.Count == 0 && single.Count == 1)
                {
                    var current = single[0].Groups["value"].Value.Trim();
                    if (current.Equals(value, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException(L.T("The project already targets {0}.", value));
                    updated = Replace(text, single[0], "TargetFrameworks", current + ";" + value);
                    check = e => e.TargetFrameworks.Contains(value, StringComparer.OrdinalIgnoreCase) && e.TargetFrameworks.Contains(current, StringComparer.OrdinalIgnoreCase);
                }
                else throw new InvalidOperationException(L.T("The target framework is not defined by a single literal TargetFramework property in \"{0}\".", file));
                changes.Replace(file, bytes, Encode(updated, bom));
                break;
            }
            case "referenceOutputAssembly":
            {
                var reference = request.Text("reference");
                var xml = new ProjectXml(file);
                xml.SetMetadata("ProjectReference", reference, "ReferenceOutputAssembly", "false");
                xml.SetMetadata("ProjectReference", reference, "SkipGetTargetFrameworkProperties", "true");
                xml.Save(changes);
                check = e => e.References.Any(r => r.Kind == "ProjectReference" && Solution.Paths.Equals(r.Path, reference));
                break;
            }
            case "property":
            {
                property = request.Text("name");
                if (!FixableProperties.Contains(property)) throw new ArgumentException(L.T("This property cannot be fixed automatically."));
                if (value == null || !Token().IsMatch(value)) throw new ArgumentException(L.T("The property value is invalid."));
                var previous = request.OptionalText("previous");
                var text = Text(file, out var bytes, out var bom);
                // Every literal definition with the incompatible value is replaced (one per configuration in C++ projects);
                // when the project file has none, the property is set in the project.
                var matches = Literal(text, property).Where(m => previous == null || m.Groups["value"].Value.Trim().Equals(previous, StringComparison.OrdinalIgnoreCase)).ToList();
                if (matches.Count > 0)
                {
                    var updated = text;
                    foreach (var match in matches.OrderByDescending(m => m.Index)) updated = Replace(updated, match, property, value);
                    changes.Replace(file, bytes, Encode(updated, bom));
                }
                else
                {
                    var xml = new ProjectXml(file);
                    var label = language != "cpp" ? null : property.Equals("WindowsTargetPlatformVersion", StringComparison.OrdinalIgnoreCase) ? "Globals"
                        : property.Equals("PlatformToolset", StringComparison.OrdinalIgnoreCase) ? "Configuration" : null;
                    xml.SetProperty(property, value, null, label);
                    xml.Save(changes);
                }
                var name = property;
                check = e => e.Properties.GetValueOrDefault(name)?.Equals(value, StringComparison.OrdinalIgnoreCase) == true;
                break;
            }
            default:
                throw new ArgumentException(L.T("Unknown operation."));
        }
        await changes.Commit(async () =>
        {
            var evaluation = await global::Evaluation.Read(solution, entry, ignoreFramework: true, extra: property,
                configuration: solution.ResolveConfiguration(entry, request.Scope));
            if (!check(evaluation)) throw new InvalidOperationException(L.T("Change rolled back: the MSBuild re-evaluation did not show the expected result."));
        });
        return new { file };
    }

    static string Text(string file, out byte[] bytes, out bool bom)
    {
        bytes = File.ReadAllBytes(file);
        bom = bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble);
        try { return new UTF8Encoding(false, true).GetString(bom ? bytes[3..] : bytes); }
        catch (DecoderFallbackException) { throw new InvalidDataException(L.T("Cannot edit \"{0}\": only UTF-8 XML project files can be modified.", file)); }
    }

    static byte[] Encode(string text, bool bom) => bom ? [.. Encoding.UTF8.Preamble, .. Encoding.UTF8.GetBytes(text)] : Encoding.UTF8.GetBytes(text);

    // <Name>literal</Name> elements (no condition on the element, no property, item or metadata reference in the value).
    static List<Match> Literal(string text, string name) =>
        Regex.Matches(text, $@"<{name}>(?<value>[^<$@%]*)</{name}>").Where(m => !Inside(text, m.Index)).ToList();

    // True when the position is inside an XML comment.
    static bool Inside(string text, int index)
    {
        var open = text.LastIndexOf("<!--", index, StringComparison.Ordinal);
        return open >= 0 && text.IndexOf("-->", open, StringComparison.Ordinal) is var close && (close < 0 || close > index);
    }

    static string Replace(string text, Match match, string name, string value) =>
        text[..match.Index] + $"<{name}>{SecurityEscape(value)}</{name}>" + text[(match.Index + match.Length)..];

    static string SecurityEscape(string value) => System.Security.SecurityElement.Escape(value) ?? value;
}
