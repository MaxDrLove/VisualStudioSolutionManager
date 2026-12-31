using System.Text.Json.Nodes;
using System.Xml.Linq;

// Build Events (Visual Studio "Build Events" property page): pre-build and post-build command lines.
// .NET SDK-style projects: <Target Name="PreBuild" BeforeTargets="PreBuildEvent"><Exec Command="..." /></Target> and
// <Target Name="PostBuild" AfterTargets="PostBuildEvent">, exactly as Visual Studio writes them, plus RunPostBuildEvent.
// Legacy .NET projects: the PreBuildEvent/PostBuildEvent properties. C++ projects: PreBuildEvent, PreLinkEvent and
// PostBuildEvent item definitions (Command, Message) per configuration.
static class BuildEvents
{
    public sealed record Event(string Kind, string Command, string Form, bool Editable, int Line, string? Xml);
    public sealed record CppEvent(string Kind, string Command, string Message, bool UseInBuild);
    public sealed record Macro(string Name, string Value);

    static readonly string[] Macros = [
        "Configuration", "Platform", "PlatformName", "ProjectDir", "ProjectPath", "ProjectName", "ProjectFileName", "ProjectExt",
        "TargetDir", "TargetPath", "TargetName", "TargetFileName", "TargetExt", "OutDir", "OutputPath", "IntermediateOutputPath",
        "SolutionDir", "SolutionPath", "SolutionName", "SolutionFileName", "SolutionExt", "TargetFramework", "RootNamespace",
        "AssemblyName", "MSBuildProjectDirectory", "NuGetPackageRoot", "DevEnvDir"
    ];
    static readonly string[] CppMacros = ["IntDir", "PlatformToolset", "VCInstallDir", "WindowsSdkDir", "ConfigurationType", "PlatformTarget"];
    static readonly string[] CppKinds = ["PreBuildEvent", "PreLinkEvent", "PostBuildEvent"];
    static readonly string[] RunPolicies = ["Always", "OnBuildSuccess", "OnOutputUpdated"];

    static bool Dotnet(string file) => Evaluation.LanguageOf(file) is "cs" or "vb" or "fs";

    // The Visual Studio build event target: Name="PreBuild" or BeforeTargets="PreBuildEvent" (post: AfterTargets).
    static XElement? Target(XElement root, bool post) => root.Elements().Where(e => e.Name.LocalName == "Target").LastOrDefault(e =>
        e.Attribute("Name")?.Value == (post ? "PostBuild" : "PreBuild") ||
        (post ? e.Attribute("AfterTargets") : e.Attribute("BeforeTargets"))?.Value.Trim() == (post ? "PostBuildEvent" : "PreBuildEvent"));

    // A target Visual Studio can edit: no other attribute than Name/BeforeTargets/AfterTargets and one Exec with only a Command.
    static XElement? Exec(XElement target)
    {
        if (target.Attributes().Any(a => a.Name.LocalName is not ("Name" or "BeforeTargets" or "AfterTargets"))) return null;
        var children = target.Elements().ToList();
        return children is [{ Name.LocalName: "Exec" } exec] && exec.Attributes().All(a => a.Name.LocalName == "Command") &&
            exec.Attribute("Command") != null ? exec : null;
    }

    static XElement? Legacy(XElement root, string name) => root.Elements().Where(g => g.Name.LocalName == "PropertyGroup" &&
        g.Attribute("Condition") == null).Elements().LastOrDefault(e => e.Name.LocalName == name && e.Attribute("Condition") == null);

    static Event Describe(XElement root, bool post)
    {
        var kind = post ? "PostBuildEvent" : "PreBuildEvent";
        if (Target(root, post) is { } target)
        {
            var exec = Exec(target);
            return new(kind, exec?.Attribute("Command")!.Value ?? "", "target", exec != null, ProjectTools.Line(target),
                exec == null ? target.ToString(SaveOptions.DisableFormatting) : null);
        }
        if (Legacy(root, kind) is { } property)
            return new(kind, property.Value, "property", true, ProjectTools.Line(property), null);
        return new(kind, "", "none", true, 0, null);
    }

    static ConfigurationPair[] Configurations(XElement root) => root.Descendants()
        .Where(e => e.Name.LocalName == "ProjectConfiguration").Select(e => e.Attribute("Include")?.Value.Split('|'))
        .OfType<string[]>().Where(p => p.Length == 2).Select(p => new ConfigurationPair(p[0], p[1])).Distinct().ToArray();

    public static async Task<object> Info(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var root = ProjectTools.Load(file).Root!;
        var cpp = Evaluation.LanguageOf(file) == "cpp";
        if (!cpp && !Dotnet(file)) throw new InvalidOperationException(L.T("Build events are available for .NET and C++ projects."));
        var scope = request.Field<ConfigurationPair>("scope");
        List<Macro> macros = [];
        string? error = null;
        try
        {
            var inspection = await Inspection.Run(solution, entry, cpp ? [.. Macros, .. CppMacros] : Macros, ["_DrLoveNoItem"],
                wellKnown: false, configuration: scope);
            macros = (cpp ? Macros.Concat(CppMacros) : Macros).Select(name => new Macro(name, inspection.Property(name))).ToList();
        }
        catch (Exception failure) { error = Host.Message(failure); }
        if (cpp)
        {
            var condition = scope?.Condition();
            var groups = root.Elements().Where(g => g.Name.LocalName == "ItemDefinitionGroup" &&
                ProjectXml.Same(g.Attribute("Condition")?.Value, condition)).ToList();
            string Value(string kind, string name) => groups.SelectMany(g => g.Elements().Where(e => e.Name.LocalName == kind))
                .SelectMany(e => e.Elements().Where(m => m.Name.LocalName == name && m.Attribute("Condition") == null))
                .LastOrDefault()?.Value ?? "";
            return new
            {
                file,
                kind = "cpp",
                configurations = Configurations(root),
                scope,
                events = CppKinds.Select(kind => new CppEvent(kind, Value(kind, "Command"), Value(kind, "Message"),
                    !Value(kind, "UseInBuild").Equals("false", StringComparison.OrdinalIgnoreCase))),
                macros,
                error
            };
        }
        var run = Legacy(root, "RunPostBuildEvent")?.Value.Trim();
        return new
        {
            file,
            kind = "dotnet",
            sdkStyle = Evaluation.IsSdkStyle(file),
            pre = Describe(root, false),
            post = Describe(root, true),
            runPostBuildEvent = string.IsNullOrEmpty(run) ? "OnBuildSuccess" : run,
            macros,
            error
        };
    }

    static string? Command(Request request, string name, string newline)
    {
        var text = request.OptionalText(name);
        if (string.IsNullOrWhiteSpace(text)) return null;
        return text.Replace("\r\n", "\n").Replace("\n", newline);
    }

    public static async Task<object> Set(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = ProjectTools.EditableProject(solution, entry);
        var data = request.Data as JsonObject ?? new JsonObject();
        var xml = new ProjectXml(file);
        var root = xml.Root;
        var ns = xml.Namespace;
        if (Evaluation.LanguageOf(file) == "cpp")
        {
            var condition = request.Field<ConfigurationPair>("scope")?.Condition();
            foreach (var kind in CppKinds)
            {
                if (data[kind] is not JsonObject values) continue;
                foreach (var name in new[] { "Command", "Message" })
                    if (values.ContainsKey(name))
                    {
                        var value = values[name]?.GetValue<string>();
                        // Element text: line endings follow the project file when it is saved.
                        xml.SetDefinition(kind, name, string.IsNullOrWhiteSpace(value) ? null : value.Replace("\r\n", "\n"), condition);
                    }
            }
        }
        else
        {
            if (!Dotnet(file)) throw new InvalidOperationException(L.T("Build events are available for .NET and C++ projects."));
            var sdkStyle = Evaluation.IsSdkStyle(file);
            // Exec commands are attributes: their line breaks are stored as &#xD;&#xA; like Visual Studio does.
            var newline = OperatingSystem.IsWindows() ? "\r\n" : "\n";
            foreach (var post in new[] { false, true })
            {
                var key = post ? "post" : "pre";
                if (!data.ContainsKey(key)) continue;
                var command = Command(request, key, newline);
                var kind = post ? "PostBuildEvent" : "PreBuildEvent";
                if (Target(root, post) is { } target)
                {
                    var exec = Exec(target) ?? throw new InvalidOperationException(
                        L.T("The {0} target was customized in the project file; edit it there.", target.Attribute("Name")?.Value ?? kind));
                    if (command == null) ProjectXml.Detach(target);
                    else exec.SetAttributeValue("Command", command);
                }
                else if (Legacy(root, kind) is { } property)
                {
                    if (command == null) ProjectXml.Detach(property);
                    else property.Value = command;
                }
                else if (command != null && !sdkStyle) xml.SetProperty(kind, command, null);
                else if (command != null)
                {
                    var element = new XElement(ns + "Target", new XAttribute("Name", post ? "PostBuild" : "PreBuild"),
                        new XAttribute(post ? "AfterTargets" : "BeforeTargets", kind));
                    // The pre-build target goes before an existing post-build target, like Visual Studio.
                    if (!post && Target(root, true) is { } next)
                        next.AddBeforeSelf(element, next.PreviousNode is XText space && string.IsNullOrWhiteSpace(space.Value)
                            ? space.Value : "\n\n" + ProjectXml.Indent(next));
                    else ProjectTools.Append(xml, element, blankLine: true);
                    ProjectTools.AddChild(xml, element, new XElement(ns + "Exec", new XAttribute("Command", command)));
                }
            }
            if (data.ContainsKey("runPostBuildEvent"))
            {
                var run = request.OptionalText("runPostBuildEvent");
                if (run != null && !RunPolicies.Contains(run))
                    throw new ArgumentException(L.T("\"{0}\" is not a valid value for RunPostBuildEvent.", run));
                // OnBuildSuccess is the default: Visual Studio removes the property.
                xml.SetProperty("RunPostBuildEvent", run is null or "OnBuildSuccess" ? null : run, null);
            }
        }
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit(async () => await Evaluation.Read(solution, entry, ignoreFramework: true));
        return new { file };
    }
}
