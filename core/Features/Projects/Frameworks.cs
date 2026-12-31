using System.Text.RegularExpressions;
using System.Xml.Linq;

// Target Framework Manager: the TargetFramework/TargetFrameworks declarations of an SDK-style .NET project, the target
// frameworks the installed SDK supports (with targeting packs and reference assemblies) and multi-targeting edits.
static partial class Frameworks
{
    public sealed record Declaration(string Name, string Value, string? Condition, int Line, bool Primary);
    public sealed record Conditioned(string Element, string? Name, string Condition, int Line, string[] Frameworks);
    public sealed record Supported(string Alias, string DisplayName, string Identifier, string Version);
    public sealed record Pack(string Framework, string Reference, string Name, string Version, bool Installed);
    public sealed record Platform(string Name, string DisplayName, bool Installed);
    public sealed record WindowsVersion(string Version, string MinimumNet);

    [GeneratedRegex(@"^[A-Za-z][A-Za-z0-9.]*(-[A-Za-z][A-Za-z0-9.]*)?$")]
    private static partial Regex Moniker();

    [GeneratedRegex(@"(?<![A-Za-z0-9.])(net(?:coreapp|standard)?\d[A-Za-z0-9.]*(?:-[A-Za-z][A-Za-z0-9.]*)?)", RegexOptions.IgnoreCase)]
    private static partial Regex Mentioned();

    static readonly string[] Properties = [
        "NETCoreAppMaximumVersion", "_MinimumNonEolSupportedNetCoreTargetFramework", "NETCoreSdkVersion",
        "BundledNETCoreAppPackageVersion", "TargetPlatformIdentifier", "TargetPlatformVersion", "SupportedOSPlatformVersion",
        "TargetFrameworkIdentifier", "TargetFrameworkVersion", "MSBuildVersion", "UseWindowsForms", "UseWPF", "OutputType"
    ];
    static readonly string[] Items = ["SupportedTargetFramework", "SdkSupportedTargetPlatformIdentifier",
        "WindowsSdkSupportedTargetPlatformVersion", "KnownFrameworkReference"];
    static readonly string[] Frameworks_ = ["Microsoft.NETCore.App", "Microsoft.WindowsDesktop.App", "Microsoft.AspNetCore.App", "NETStandard.Library"];
    // Workload targeting packs (in dotnet/packs) of the OS-specific target frameworks other than windows.
    static readonly (string Platform, string DisplayName, string Prefix)[] Workloads = [
        ("android", "Android", "Microsoft.Android.Ref"), ("ios", "iOS", "Microsoft.iOS.Ref"),
        ("maccatalyst", "Mac Catalyst", "Microsoft.MacCatalyst.Ref"), ("macos", "macOS", "Microsoft.macOS.Ref"),
        ("tvos", "tvOS", "Microsoft.tvOS.Ref"), ("tizen", "Tizen", "Samsung.Tizen.Ref")
    ];

    static string Check(Solution solution, Microsoft.VisualStudio.SolutionPersistence.Model.SolutionProjectModel entry)
    {
        var file = ProjectTools.EditableProject(solution, entry);
        if (Evaluation.LanguageOf(file) is not ("cs" or "vb" or "fs") || !Evaluation.IsSdkStyle(file))
            throw new InvalidOperationException(L.T("Target frameworks can only be managed for SDK-style .NET projects."));
        return file;
    }

    static bool Unconditional(XElement element) =>
        element.Attribute("Condition") == null && element.Parent?.Attribute("Condition") == null;

    static IEnumerable<XElement> Declarations(XElement root) => root.Elements()
        .Where(g => g.Name.LocalName == "PropertyGroup").Elements()
        .Where(e => e.Name.LocalName is "TargetFramework" or "TargetFrameworks");

    public static async Task<object> Info(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = Check(solution, entry);
        var directory = Path.GetDirectoryName(file)!;
        var document = ProjectTools.Load(file);
        var root = document.Root!;
        var elements = Declarations(root).ToList();
        var primary = elements.LastOrDefault(Unconditional);
        var declarations = elements.Select(e => new Declaration(e.Name.LocalName, e.Value.Trim(), ProjectTools.Condition(e),
            ProjectTools.Line(e), e == primary)).ToList();
        var conditioned = root.Descendants().Where(e => e.Attribute("Condition")?.Value is { } c &&
                c.Contains("TargetFramework", StringComparison.OrdinalIgnoreCase))
            .Select(e => new Conditioned(e.Name.LocalName, e.Attribute("Include")?.Value ?? e.Attribute("Name")?.Value ??
                    (e.Name.LocalName.EndsWith("Group") ? null : e.Name.LocalName),
                e.Attribute("Condition")!.Value, ProjectTools.Line(e),
                Mentioned().Matches(e.Attribute("Condition")!.Value).Select(m => m.Value.ToLowerInvariant()).Distinct().ToArray()))
            .ToList();

        Inspection? inspection = null;
        string? error = null;
        try { inspection = await Inspection.Run(solution, entry, Properties, Items, wellKnown: false); }
        catch (Exception failure) { error = Host.Message(failure); }
        var evaluated = Inspection.Values(inspection?.Property("TargetFrameworks"));
        if (evaluated.Length == 0 && inspection?.Property("TargetFramework") is { Length: > 0 } single) evaluated = [single];

        var dotnet = ProjectTools.DotnetRoot();
        var supported = (inspection?.Of("SupportedTargetFramework") ?? [])
            .Select(item => (item, parts: item.Identity.Split(",Version=v")))
            .Where(x => x.parts.Length == 2 && x.item.Metadata.GetValueOrDefault("Alias") is { Length: > 0 })
            .Select(x => new Supported(x.item.Metadata["Alias"], x.item.Metadata.GetValueOrDefault("DisplayName") ?? x.item.Identity,
                x.parts[0], x.parts[1]))
            .DistinctBy(s => s.Alias, StringComparer.OrdinalIgnoreCase).ToList();
        var packs = (inspection?.Of("KnownFrameworkReference") ?? [])
            .Where(item => Frameworks_.Contains(item.Identity, StringComparer.OrdinalIgnoreCase))
            .Select(item => (item, framework: item.Metadata.GetValueOrDefault("TargetFramework") ?? "",
                name: item.Metadata.GetValueOrDefault("TargetingPackName") ?? "", version: item.Metadata.GetValueOrDefault("TargetingPackVersion") ?? ""))
            .Where(x => x.framework.Length > 0 && x.name.Length > 0 && x.version.Length > 0 && !x.version.Contains("**"))
            .Select(x => new Pack(x.framework, x.item.Identity, x.name, x.version,
                Directory.Exists(Path.Combine(dotnet, "packs", x.name, x.version))))
            .DistinctBy(p => (p.Framework.ToLowerInvariant(), p.Reference.ToLowerInvariant())).ToList();
        var platforms = new List<Platform>();
        foreach (var item in inspection?.Of("SdkSupportedTargetPlatformIdentifier") ?? [])
            platforms.Add(new(item.Identity.ToLowerInvariant(), item.Metadata.GetValueOrDefault("DisplayName") ?? item.Identity, true));
        if (!platforms.Any(p => p.Name == "windows")) platforms.Insert(0, new("windows", "Windows", true));
        var packFolders = Directory.Exists(Path.Combine(dotnet, "packs"))
            ? Directory.GetDirectories(Path.Combine(dotnet, "packs")).Select(Path.GetFileName).OfType<string>().ToArray() : [];
        foreach (var (name, display, prefix) in Workloads)
        {
            var installed = packFolders.Any(f => f.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
            platforms.RemoveAll(p => p.Name == name);
            platforms.Add(new(name, display, installed));
        }
        // The SDK lists each version once per CsWinRT generation (MinimumNETVersion 5.0, 10.0...): keep the lowest .NET version.
        var windows = (inspection?.Of("WindowsSdkSupportedTargetPlatformVersion") ?? [])
            .Select(item => new WindowsVersion(item.Identity, item.Metadata.GetValueOrDefault("MinimumNETVersion") ?? ""))
            .Where(v => !v.Version.EndsWith(".1"))
            .GroupBy(v => v.Version)
            .Select(g => g.OrderBy(v => Version.TryParse(v.MinimumNet, out var parsed) ? parsed : new Version()).First())
            .OrderByDescending(v => Version.TryParse(v.Version, out var parsed) ? parsed : new Version()).ToList();
        var referenceRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            "Reference Assemblies", "Microsoft", "Framework", ".NETFramework");
        var references = Directory.Exists(referenceRoot)
            ? Directory.GetDirectories(referenceRoot, "v*").Where(d => File.Exists(Path.Combine(d, "RedistList", "FrameworkList.xml")))
                .Select(Path.GetFileName).OfType<string>().ToArray()
            : [];
        List<ProjectTools.InstalledSdk> sdks = [];
        string? sdkError = null;
        try { sdks = await ProjectTools.ListSdks(directory); }
        catch (Exception failure) { sdkError = Host.Message(failure); }
        var (resolved, resolveError) = await ProjectTools.ResolvedSdk(directory);
        return new
        {
            file,
            declarations,
            property = primary?.Name.LocalName,
            inherited = primary == null && evaluated.Length > 0,
            evaluated,
            displayed = solution.Framework(file),
            conditioned,
            supported,
            packs,
            platforms,
            windowsVersions = windows,
            referenceAssemblies = references,
            sdk = new
            {
                version = inspection?.Property("NETCoreSdkVersion"),
                maximum = inspection?.Property("NETCoreAppMaximumVersion"),
                minimumSupported = inspection?.Property("_MinimumNonEolSupportedNetCoreTargetFramework"),
                resolved,
                error = resolveError ?? sdkError,
                installed = sdks
            },
            error
        };
    }

    // Rewrites the primary declaration in place (keeping its position, group and comments around it): TargetFrameworks
    // for several frameworks, TargetFramework for one. Other unconditional declarations are removed.
    public static async Task<object> Set(Solution solution, Request request)
    {
        var entry = ProjectTools.Project(solution, request);
        var file = Check(solution, entry);
        var frameworks = (request.Field<string[]>("frameworks") ?? []).Select(f => f.Trim()).Where(f => f.Length > 0).ToArray();
        if (frameworks.Length == 0) throw new ArgumentException(L.T("Select at least one target framework."));
        foreach (var framework in frameworks)
            if (!Moniker().IsMatch(framework))
                throw new ArgumentException(L.T("\"{0}\" is not a valid target framework moniker.", framework));
        if (frameworks.GroupBy(f => f, StringComparer.OrdinalIgnoreCase).FirstOrDefault(g => g.Count() > 1) is { } twice)
            throw new ArgumentException(L.T("The target framework {0} is listed twice.", twice.Key));
        var property = request.OptionalText("property") ?? (frameworks.Length > 1 ? "TargetFrameworks" : "TargetFramework");
        if (property is not ("TargetFramework" or "TargetFrameworks") || property == "TargetFramework" && frameworks.Length > 1)
            throw new ArgumentException(L.T("Several target frameworks require the TargetFrameworks property."));
        var value = string.Join(';', frameworks);
        var xml = new ProjectXml(file);
        var declarations = Declarations(xml.Root).Where(Unconditional).ToList();
        var primary = declarations.LastOrDefault();
        if (primary != null)
        {
            foreach (var other in declarations.Where(d => d != primary)) ProjectXml.Detach(other);
            primary.Name = xml.Namespace + property;
            primary.Value = value;
        }
        else xml.SetProperty(property, value, null);
        var changes = new Changes();
        xml.Save(changes);
        string[] evaluated = [];
        await changes.Commit(async () =>
        {
            var evaluation = await Evaluation.Read(solution, entry, ignoreFramework: true);
            evaluated = evaluation.TargetFrameworks;
            if (!evaluated.ToHashSet(StringComparer.OrdinalIgnoreCase).SetEquals(frameworks))
                throw new InvalidOperationException(L.T("After the change, the project targets {0} instead of {1}: an imported file or a conditional property overrides the target frameworks.",
                    string.Join(";", evaluated), value));
        });
        return new { frameworks = evaluated, property };
    }
}
