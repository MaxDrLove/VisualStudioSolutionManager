using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// Legacy C# projects (.NET Framework, non-SDK format) converted to SDK-style projects that keep their target framework,
// like the .NET Upgrade Assistant and try-convert. The conversion is driven by MSBuild evaluation rather than fixed rules:
// - properties are dropped when the .NET SDK gives them the same value in every configuration of the project; the
//   properties the compiler depends on (output type, defines, bitness...) are written when the SDK default differs from
//   the legacy one; AppendTargetFrameworkToOutputPath=false keeps the build output where it was;
// - Compile, EmbeddedResource and None items (Page and ApplicationDefinition in WPF projects) come from the SDK wildcards:
//   files the project did not include get Remove items (a whole folder as "folder\**"), item metadata becomes Update
//   items, files outside the wildcards (links, other folders) keep their Include; a type with conditional or wildcard
//   items keeps its explicit list (EnableDefault...Items=false);
// - the framework references the SDK adds implicitly, the Project and Name metadata of project references, Folder items
//   of folders that are not empty, T4 Service items and the Microsoft.Common.props and Microsoft.CSharp.targets imports
//   are removed; other imports and targets keep their order, with explicit Sdk.props/Sdk.targets imports when elements
//   came before Microsoft.Common.props or after Microsoft.CSharp.targets (AfterBuild targets, build events).
// Before anything is shown, the converted project is evaluated in memory for every configuration of the project: its
// properties, items and references must match the legacy project, else the conversion is refused with the differences.
// The file is then replaced in one transaction with a backup and a report in <solution>\MigrationBackup\<id>\<project>\,
// and evaluated again from disk (undone when it differs).
static class SdkConversion
{
    public record Analysis(string Project, bool Supported, string? Reason, string? Framework, string? Text,
        string[] Configurations, List<string> Warnings, List<string> Changes);

    sealed class Refusal(string message) : Exception(message);

    const string Sdk = "Microsoft.NET.Sdk";
    const StringComparison Ignore = StringComparison.OrdinalIgnoreCase;
    static readonly XNamespace MsBuild = "http://schemas.microsoft.com/developer/msbuild/2003";

    const string CSharpType = "FAE04EC0-301F-11D3-BF4B-00C04F79EFBC";
    const string WpfType = "60DC8134-EBA5-43B8-BCC9-BB4BC16C2548";
    const string TestType = "3AC096D0-A1C2-E12C-1390-A8335801FDAB";
    // Project flavors whose project system needs the legacy format (or a dedicated migration).
    static readonly Dictionary<string, string> Flavors = new(StringComparer.OrdinalIgnoreCase)
    {
        ["349C5851-65DF-11DA-9384-00065B846F21"] = "ASP.NET Web Application",
        ["E24C65DC-7377-472B-9ABA-BC803B73C61A"] = "Web Site",
        ["603C0E0B-DB56-11DC-BE95-000D561079B0"] = "ASP.NET MVC",
        ["F85E285D-A4E0-4152-9332-AB1D724D3325"] = "ASP.NET MVC",
        ["E53F8FEA-EAE0-44A6-8774-FFD645390401"] = "ASP.NET MVC",
        ["E3E379DF-F4C6-4180-9B81-6769533ABE47"] = "ASP.NET MVC",
        ["3D9AD99F-2412-4246-B90B-4EAA41C64699"] = "WCF Service Library",
        ["14822709-B5A1-4724-98CA-57A101D1B079"] = "Windows Workflow",
        ["BAA0C2D2-18E2-41B9-852F-F413020CAA33"] = "Office (VSTO)",
        ["BB1F664B-9266-4FD6-B973-E1E44974B511"] = "SharePoint",
        ["593B0543-81F6-4436-BA1E-4747859CAAE2"] = "SharePoint",
        ["A1591282-1198-4647-A2B1-27E5FF5F6F3B"] = "Silverlight",
        ["786C830F-07A1-408B-BD7F-6EE04809D6DB"] = "Portable Class Library",
        ["A5A43C5B-DE2A-4C0C-9213-0A381AF9435A"] = "Universal Windows Platform",
        ["EFBA0AD7-5A72-4C68-AF49-83D382785DCF"] = "Xamarin.Android",
        ["FEACFBD2-3405-455C-9665-78FE426C6842"] = "Xamarin.iOS",
        ["82B43B9B-A64C-4715-B499-D71E9CA2BD60"] = "Visual Studio extension (VSIX)",
        ["4D628B5B-2FBC-4AA6-8C16-197242AEB884"] = "Smart Device"
    };

    // Visual Studio project system data of legacy projects; the target framework becomes TargetFramework.
    static readonly HashSet<string> Obsolete = new(StringComparer.OrdinalIgnoreCase)
    {
        "ProjectGuid", "ProjectTypeGuids", "SchemaVersion", "ProductVersion", "OldToolsVersion", "FileUpgradeFlags",
        "UpgradeBackupLocation", "TargetFrameworkVersion", "TargetFrameworkProfile", "TargetFrameworkIdentifier", "NuGetPackageImportStamp"
    };
    // ClickOnce settings that Visual Studio writes with these values in projects that were never published.
    static readonly Dictionary<string, string> ClickOnceDefaults = new(StringComparer.OrdinalIgnoreCase)
    {
        ["IsWebBootstrapper"] = "false", ["PublishUrl"] = "publish\\", ["Install"] = "true", ["InstallFrom"] = "Disk",
        ["UpdateEnabled"] = "false", ["UpdateMode"] = "Foreground", ["UpdateInterval"] = "7", ["UpdateIntervalUnits"] = "Days",
        ["UpdatePeriodically"] = "false", ["UpdateRequired"] = "false", ["MapFileExtensions"] = "true", ["ApplicationRevision"] = "0",
        ["ApplicationVersion"] = "1.0.0.%2a", ["UseApplicationTrust"] = "false", ["BootstrapperEnabled"] = "true"
    };
    // Properties the compiler and the build output depend on: when the project does not set them, their legacy default
    // is written explicitly if the .NET SDK default differs (Exe output, Prefer32Bit, no TRACE...).
    static readonly string[] Semantic = [
        "OutputType", "AssemblyName", "RootNamespace", "PlatformTarget", "Prefer32Bit", "Optimize", "DefineConstants",
        "WarningLevel", "TreatWarningsAsErrors", "WarningsAsErrors", "NoWarn", "CheckForOverflowUnderflow", "AllowUnsafeBlocks",
        "LangVersion", "SignAssembly", "DelaySign", "AssemblyOriginatorKeyFile", "StartupObject", "ApplicationIcon",
        "ApplicationManifest", "Win32Resource", "NoStdLib", "DocumentationFile", "RegisterForComInterop",
        "GenerateSerializationAssemblies", "CodePage"
    ];
    // Properties other SDK defaults depend on, with their SDK default: the baseline keeps them as written.
    static readonly Dictionary<string, string> Drivers = new(StringComparer.OrdinalIgnoreCase) { ["OutputType"] = "Library" };
    // Written properties kept as they are: the SDK default of PlatformTarget depends on the operating system that
    // evaluates the project (x86 for .NET Framework executables on Windows only).
    static readonly HashSet<string> Kept = new(StringComparer.OrdinalIgnoreCase) { "PlatformTarget" };
    // Compiler value of an empty property, to compare a legacy default with an SDK one.
    static readonly Dictionary<string, string> EmptyMeans = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Prefer32Bit"] = "false", ["Optimize"] = "false", ["TreatWarningsAsErrors"] = "false", ["CheckForOverflowUnderflow"] = "false",
        ["AllowUnsafeBlocks"] = "false", ["SignAssembly"] = "false", ["DelaySign"] = "false", ["NoStdLib"] = "false",
        ["RegisterForComInterop"] = "false", ["DebugSymbols"] = "false", ["Deterministic"] = "false", ["WarningLevel"] = "4",
        ["PlatformTarget"] = "AnyCPU", ["ErrorReport"] = "prompt", ["FileAlignment"] = "512", ["GenerateSerializationAssemblies"] = "Auto",
        ["AutoGenerateBindingRedirects"] = "false", ["GenerateDocumentationFile"] = "false", ["HighEntropyVA"] = "true",
        ["Utf8Output"] = "true"
    };
    static readonly HashSet<string> PathProperties = new(StringComparer.OrdinalIgnoreCase)
    {
        "TargetPath", "OutputPath", "DocumentationFile", "AssemblyOriginatorKeyFile", "ApplicationIcon", "ApplicationManifest",
        "Win32Resource", "BaseOutputPath", "IntermediateOutputPath", "CodeAnalysisRuleSet"
    };
    static readonly string[] FileTypes = ["Compile", "EmbeddedResource", "None", "Content", "Page", "ApplicationDefinition", "Resource"];
    static readonly string[] ReferenceTypes = ["Reference", "ProjectReference", "PackageReference", "COMReference", "COMFileReference", "Analyzer"];
    static readonly Dictionary<string, string> EnableDefaults = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Compile"] = "EnableDefaultCompileItems", ["EmbeddedResource"] = "EnableDefaultEmbeddedResourceItems",
        ["None"] = "EnableDefaultNoneItems", ["Page"] = "EnableDefaultPageItems", ["ApplicationDefinition"] = "EnableDefaultApplicationDefinition"
    };
    // Item attributes that are not metadata.
    static readonly HashSet<string> ItemOperations = new(StringComparer.OrdinalIgnoreCase)
    {
        "Include", "Exclude", "Remove", "Update", "Condition", "KeepMetadata", "RemoveMetadata", "KeepDuplicates", "MatchOnMetadata",
        "MatchOnMetadataOptions", "Label"
    };
    static readonly Regex ConfigurationAndPlatform = new(@"^\s*'\$\(Configuration\)\|\$\(Platform\)'\s*==\s*'([^'|]+)\|([^']+)'\s*$", RegexOptions.IgnoreCase);
    static readonly Regex ConfigurationOnly = new(@"^\s*'\$\(Configuration\)'\s*==\s*'([^']+)'\s*$", RegexOptions.IgnoreCase);
    static readonly Regex DefaultOf = new(@"^\s*'\$\((Configuration|Platform)\)'\s*==\s*''\s*$", RegexOptions.IgnoreCase);
    static readonly Regex AssemblyAttribute = new(
        @"\[\s*assembly\s*:\s*(?:global::)?(?:System\.Reflection\.)?Assembly(?:Title|Description|Configuration|Company|Product|Copyright|Trademark|Version|FileVersion|InformationalVersion)(?:Attribute)?\s*\(");
    static readonly Regex WildcardVersion = new(
        @"\[\s*assembly\s*:\s*(?:global::)?(?:System\.Reflection\.)?Assembly(?:File)?Version(?:Attribute)?\s*\(\s*""[^""]*\*");

    enum Kind { StaticProperties, ConfigProperties, StaticItems, Verbatim }

    // The legacy project file, without the MSBuild namespace, split around Microsoft.Common.props and
    // Microsoft.CSharp.targets.
    sealed class Source
    {
        public required string File;
        public required string Directory;
        public required byte[] Bytes;
        public required bool Bom;
        public required string Newline;
        public readonly List<XAttribute> Attributes = [];
        public readonly List<XNode> Before = [], Body = [], After = [];
        public readonly List<XElement> Extensions = [];
        public bool Explicit;
        public readonly Dictionary<XElement, Kind> Kinds = [];
        // Configuration groups with a Configuration|Platform condition, and the configuration of Configuration-only groups.
        public readonly Dictionary<XElement, ConfigurationPair> Pair = [];
        public readonly Dictionary<XElement, string> Configuration = [];
        public XElement? Main;
        public readonly List<ConfigurationPair> Pairs = [];
        // Properties set outside targets, and every item element outside targets with whether it is in a plain item
        // group of the body.
        public readonly HashSet<string> Written = new(StringComparer.OrdinalIgnoreCase);
        public readonly List<(XElement Item, bool Plain)> Items = [];
        public readonly List<string> Notes = [];
        public readonly List<string> Warnings = [];

        public ConfigurationPair[] Scope(XElement group) =>
            Pair.TryGetValue(group, out var pair) ? [pair]
            : Configuration.TryGetValue(group, out var name) ? Pairs.Where(p => p.ConfigurationName.Equals(name, Ignore)).ToArray()
            : [.. Pairs];
    }

    // What the converted project keeps, drops and adds; rendered by Render.
    sealed class Decisions
    {
        public string Framework = "";
        public XElement? FrameworkElement;
        public readonly HashSet<XElement> Dropped = [];
        public readonly Dictionary<XElement, XElement> Replaced = [];
        // Default item types whose items of the plain groups are regenerated (Remove/Include/Update).
        public readonly HashSet<string> Regenerated = new(StringComparer.OrdinalIgnoreCase);
        public bool OmitReferences;
        public readonly List<(string Name, string Value)> Main = [];
        public readonly Dictionary<ConfigurationPair, List<(string Name, string Value)>> PerPair = [];
        public readonly List<XElement> Removes = [], Includes = [], Updates = [];

        public Decisions Copy()
        {
            var copy = new Decisions { Framework = Framework, FrameworkElement = FrameworkElement, OmitReferences = OmitReferences };
            copy.Dropped.UnionWith(Dropped);
            foreach (var (key, value) in Replaced) copy.Replaced[key] = value;
            copy.Regenerated.UnionWith(Regenerated);
            copy.Main.AddRange(Main);
            foreach (var (key, value) in PerPair) copy.PerPair[key] = [.. value];
            copy.Removes.AddRange(Removes);
            copy.Includes.AddRange(Includes);
            copy.Updates.AddRange(Updates);
            return copy;
        }
    }

    sealed record Item(string Type, string Identity, string FullPath, Dictionary<string, string> Metadata, HashSet<string> Direct, bool Implicit);

    sealed class Snapshot
    {
        public readonly Dictionary<string, string> Properties = new(StringComparer.OrdinalIgnoreCase);
        public readonly List<Item> Items = [];
        public string Property(string name) => Properties.GetValueOrDefault(name) ?? "";
        public IEnumerable<Item> Of(string type) => Items.Where(i => i.Type.Equals(type, Ignore));
    }

    // MSBuild objects of one analysis, typed as object so that this class loads before the Locator registers MSBuild:
    // a collection for the files on disk, another for the converted text evaluated in place of the project file.
    sealed class Session(Solution solution, SolutionProjectModel entry, string file, string[] properties, string[] types) : IDisposable
    {
        public Solution Solution => solution;
        public SolutionProjectModel Entry => entry;
        public string File => file;
        public string[] Properties => properties;
        public string[] Types => types;
        public object? Disk, Memory, Context;
        public void Dispose() => Close(this);
    }

    sealed class Plan
    {
        public required Source Source;
        public required string Text;
        public required string Framework;
        public required Dictionary<ConfigurationPair, Snapshot> Legacy;
        public required HashSet<string> Compared;
        public required string[] Types;
        public List<string> Changes = [];
    }

    // Entry points ------------------------------------------------------------------------------------------------------

    public static async Task<Analysis> Analyze(Solution solution, SolutionProjectModel entry)
    {
        var file = solution.FullPath(entry);
        try
        {
            var plan = await Prepare(solution, entry, file);
            return new(file, true, null, plan.Framework, plan.Text, plan.Source.Pairs.Select(Name).ToArray(), plan.Source.Warnings, plan.Changes);
        }
        catch (Refusal refusal)
        {
            return new(file, false, refusal.Message, null, null, [], [], []);
        }
    }

    // Converts the project when its conversion still gives `expected` (the text shown in the preview).
    public static async Task<object> Convert(Solution solution, SolutionProjectModel entry, string expected)
    {
        var file = solution.FullPath(entry);
        Plan plan;
        try { plan = await Prepare(solution, entry, file); }
        catch (Refusal refusal) { throw new InvalidOperationException(refusal.Message); }
        if (plan.Text != expected)
            throw new InvalidOperationException(L.T("{0} changed after the preview; convert it again.", Path.GetFileName(file)));
        var backup = Path.Combine(solution.Directory, "MigrationBackup", Guid.NewGuid().ToString("N")[..8], Path.GetFileNameWithoutExtension(file));
        var report = Path.Combine(backup, "SdkConversionReport.md");
        var changes = new Changes();
        var missing = new Stack<string>();
        for (var directory = backup; directory != null && !Directory.Exists(directory); directory = Path.GetDirectoryName(directory)) missing.Push(directory);
        foreach (var directory in missing) changes.CreateDirectory(directory);
        changes.Copy(file, Path.Combine(backup, Path.GetFileName(file)));
        changes.Replace(file, plan.Source.Bytes, Encoding.UTF8.GetBytes((plan.Source.Bom ? "\uFEFF" : "") + plan.Text));
        changes.Create(report, Encoding.UTF8.GetBytes(Report(plan, backup)));
        await changes.Commit(async () =>
        {
            var differences = await InProc.Exclusive(() => Verify(solution, entry, plan));
            if (differences.Count > 0)
                throw new InvalidOperationException(L.T("MSBuild evaluates the converted project differently ({0}); the conversion was undone.",
                    string.Join("; ", differences.Take(5))));
        });
        return new { backup, report, framework = plan.Framework, warnings = plan.Source.Warnings };
    }

    static async Task<Plan> Prepare(Solution solution, SolutionProjectModel entry, string file)
    {
        if (!Evaluation.LanguageOf(file).Equals("cs")) throw new Refusal(L.T("Only C# projects can be converted to SDK-style projects."));
        if (!File.Exists(file)) throw new Refusal(L.T("The project \"{0}\" cannot be found.", file));
        if (Evaluation.IsSdkStyle(file)) throw new Refusal(L.T("{0} is already an SDK-style project.", Path.GetFileName(file)));
        if (PackagesConfig.FileOf(file) is { } config)
            throw new Refusal(L.T("{0} uses {1}: migrate it to PackageReference first (Migrate packages.config to PackageReference...).",
                Path.GetFileName(file), Path.GetFileName(config)));
        var source = Parse(file);
        if (!Locator.Ready()) throw new Refusal(L.T("The conversion needs the in-process MSBuild of the .NET SDK."));
        return await InProc.Exclusive(() => Build(solution, entry, source));
    }

    static string Name(ConfigurationPair pair) => $"{pair.ConfigurationName}|{pair.Platform}";

    // Parsing -----------------------------------------------------------------------------------------------------------

    static Source Parse(string file)
    {
        var bytes = File.ReadAllBytes(file);
        string text;
        XDocument document;
        try
        {
            text = new UTF8Encoding(false, true).GetString(bytes);
            document = XDocument.Parse(text.TrimStart('\uFEFF'));
        }
        catch (Exception error) when (error is DecoderFallbackException or XmlException)
        {
            throw new Refusal(L.T("{0} is not a valid UTF-8 XML project file: {1}", Path.GetFileName(file), error.Message));
        }
        var root = document.Root;
        if (root == null || root.Name != MsBuild + "Project") throw new Refusal(L.T("{0} is not a legacy MSBuild project file.", Path.GetFileName(file)));
        foreach (var element in root.DescendantsAndSelf().ToList())
        {
            if (element.Name.Namespace == MsBuild) element.Name = element.Name.LocalName;
            element.Attributes().Where(a => a.IsNamespaceDeclaration).ToList().ForEach(a => a.Remove());
        }
        var source = new Source
        {
            File = file, Directory = Path.GetDirectoryName(file)!, Bytes = bytes, Bom = text.StartsWith('\uFEFF'),
            Newline = text.Contains("\r\n") ? "\r\n" : "\n"
        };
        foreach (var attribute in root.Attributes())
        {
            var name = attribute.Name.LocalName;
            if (name is "ToolsVersion" or "xmlns" || name == "DefaultTargets" && attribute.Value.Trim() == "Build") continue;
            source.Attributes.Add(new XAttribute(attribute));
        }
        static string Imported(XElement e) => e.Name.LocalName == "Import" && e.Attribute("Project")?.Value is { } value
            ? value.Trim().Split('\\', '/')[^1] : "";
        var nodes = root.Nodes().ToList();
        var props = nodes.FindIndex(n => n is XElement e && Imported(e).Equals("Microsoft.Common.props", Ignore));
        var targets = nodes.FindIndex(n => n is XElement e && Imported(e).Equals("Microsoft.CSharp.targets", Ignore));
        if (targets < 0 || nodes.Count(n => n is XElement e && Imported(e).Equals("Microsoft.CSharp.targets", Ignore)) > 1)
            throw new Refusal(L.T("{0} does not import Microsoft.CSharp.targets once in the project file.", Path.GetFileName(file)));
        if (props > targets) throw new Refusal(L.T("{0} imports Microsoft.Common.props after Microsoft.CSharp.targets.", Path.GetFileName(file)));
        var wpf = nodes.OfType<XElement>().Any(e => e.Name.LocalName == "ItemGroup" && e.Elements().Any(i => i.Name.LocalName is "Page" or "ApplicationDefinition"));
        for (var i = 0; i < nodes.Count; i++)
        {
            var node = nodes[i];
            if (i == props || i == targets) continue;
            if (node is XText) continue;
            if (node is XElement { Name.LocalName: "ProjectExtensions" } extension) { source.Extensions.Add(extension); continue; }
            var region = i < props ? source.Before : i < targets ? source.Body : source.After;
            if (region == source.After && Boilerplate(node)) continue;
            if (node is XElement winfx && Imported(winfx).Equals("Microsoft.WinFX.targets", Ignore) && wpf)
            {
                source.Notes.Add(L.T("Removed the import of {0}: UseWPF imports the WPF build.", "Microsoft.WinFX.targets"));
                continue;
            }
            region.Add(node);
        }
        source.Explicit = source.Before.Concat(source.After).Any(n => n is XElement);
        source.Notes.Add(L.T("Removed the imports of {0} and {1}, which the .NET SDK imports.", "Microsoft.Common.props", "Microsoft.CSharp.targets"));
        if (source.Explicit)
            source.Notes.Add(L.T("Explicit Sdk.props and Sdk.targets imports keep the elements that came before Microsoft.Common.props or after Microsoft.CSharp.targets (targets, build events) in the same order."));
        // Property groups, item groups and the configurations they declare.
        var configurations = new List<string>();
        foreach (var element in source.Body.OfType<XElement>())
        {
            var condition = element.Attribute("Condition")?.Value;
            var kind = Kind.Verbatim;
            if (element.Name.LocalName == "PropertyGroup")
            {
                if (condition == null) kind = Kind.StaticProperties;
                else if (ConfigurationAndPlatform.Match(condition) is { Success: true } both)
                {
                    kind = Kind.ConfigProperties;
                    var pair = new ConfigurationPair(both.Groups[1].Value.Trim(), both.Groups[2].Value.Trim());
                    source.Pair[element] = pair;
                    if (!source.Pairs.Contains(pair)) source.Pairs.Add(pair);
                }
                else if (ConfigurationOnly.Match(condition) is { Success: true } only)
                {
                    kind = Kind.ConfigProperties;
                    source.Configuration[element] = only.Groups[1].Value.Trim();
                    configurations.Add(only.Groups[1].Value.Trim());
                }
            }
            else if (element.Name.LocalName == "ItemGroup" && condition == null) kind = Kind.StaticItems;
            source.Kinds[element] = kind;
            if (kind == Kind.StaticProperties) source.Main ??= element;
        }
        var platforms = source.Pairs.Select(p => p.Platform).Distinct(StringComparer.OrdinalIgnoreCase).DefaultIfEmpty("AnyCPU").ToList();
        foreach (var configuration in configurations)
        foreach (var platform in platforms)
            if (!source.Pairs.Any(p => p.ConfigurationName.Equals(configuration, Ignore) && p.Platform.Equals(platform, Ignore)))
                source.Pairs.Add(new(configuration, platform));
        if (source.Pairs.Count == 0) source.Pairs.AddRange([new("Debug", "AnyCPU"), new("Release", "AnyCPU")]);
        // Properties and items outside targets, in every region (Choose included).
        static IEnumerable<XElement> Groups(IEnumerable<XNode> nodes, string name) => nodes.OfType<XElement>()
            .SelectMany(e => e.Name.LocalName == "Choose" ? e.Descendants().Where(d => d.Name.LocalName == name) : e.Name.LocalName == name ? [e] : []);
        var all = source.Before.Concat(source.Body).Concat(source.After).ToList();
        foreach (var group in Groups(all, "PropertyGroup"))
            foreach (var property in group.Elements()) source.Written.Add(property.Name.LocalName);
        foreach (var group in Groups(all, "ItemGroup"))
            foreach (var item in group.Elements())
                source.Items.Add((item, source.Kinds.GetValueOrDefault(group) == Kind.StaticItems));
        return source;
    }

    // Visual Studio's "To modify your build process..." comment and empty BeforeBuild/AfterBuild targets.
    static bool Boilerplate(XNode node) => node switch
    {
        XComment comment => comment.Value.Contains("To modify your build process", Ignore),
        XElement { Name.LocalName: "Target" } target => target.Attribute("Name")?.Value is "BeforeBuild" or "AfterBuild" &&
            target.Attributes().Count() == 1 && !target.Nodes().Any(n => n is XElement || n is XText t && !string.IsNullOrWhiteSpace(t.Value)),
        _ => false
    };

    // Item values without wildcards, properties, item lists, metadata or several entries (%XX escapes are allowed).
    static bool Literal(string value) => value.Trim().Length > 0 && value.IndexOfAny(['*', '?', ';', '$', '@']) < 0 &&
        !Regex.IsMatch(value, "%(?![0-9A-Fa-f]{2})");

    // Plain items: one literal path, metadata as simple child elements or attributes, no condition or other operation.
    static bool Plain(XElement item) =>
        item.Attribute("Include") is { } include && Literal(include.Value) &&
        !item.Attributes().Any(a => a.Name.LocalName != "Include" && ItemOperations.Contains(a.Name.LocalName)) &&
        !item.Elements().Any(m => m.HasElements || m.Attribute("Condition") != null);

    // Evaluation ----------------------------------------------------------------------------------------------------

    static Session Open(Solution solution, SolutionProjectModel entry, string file, string[] properties, string[] types) =>
        new(solution, entry, file, properties, types)
        {
            Disk = new Microsoft.Build.Evaluation.ProjectCollection(),
            Memory = new Microsoft.Build.Evaluation.ProjectCollection(),
            Context = Microsoft.Build.Evaluation.Context.EvaluationContext.Create(Microsoft.Build.Evaluation.Context.EvaluationContext.SharingPolicy.Shared)
        };

    static void Close(Session session)
    {
        ((Microsoft.Build.Evaluation.ProjectCollection?)session.Disk)?.Dispose();
        ((Microsoft.Build.Evaluation.ProjectCollection?)session.Memory)?.Dispose();
    }

    // Evaluates the project file, or `text` in memory in its place, for one configuration.
    static Snapshot Evaluate(Session session, string? text, ConfigurationPair pair)
    {
        var collection = (Microsoft.Build.Evaluation.ProjectCollection)(text == null ? session.Disk : session.Memory)!;
        var options = new Microsoft.Build.Definition.ProjectOptions
        {
            GlobalProperties = Evaluation.Globals(session.Solution, session.Entry, configuration: pair),
            ProjectCollection = collection,
            EvaluationContext = (Microsoft.Build.Evaluation.Context.EvaluationContext)session.Context!
        };
        Microsoft.Build.Construction.ProjectRootElement? xml = null;
        Microsoft.Build.Evaluation.Project project;
        try
        {
            if (text != null)
            {
                using var reader = XmlReader.Create(new StringReader(text));
                xml = Microsoft.Build.Construction.ProjectRootElement.Create(reader, collection, preserveFormatting: false);
                xml.FullPath = session.File;
                project = Microsoft.Build.Evaluation.Project.FromProjectRootElement(xml, options);
            }
            else project = Microsoft.Build.Evaluation.Project.FromFile(session.File, options);
        }
        catch (Exception error) when (error is Microsoft.Build.Exceptions.InvalidProjectFileException or XmlException)
        {
            if (xml != null) collection.UnloadProject(xml);
            throw new Refusal(text == null
                ? L.T("MSBuild cannot evaluate {0}: {1}", Path.GetFileName(session.File), error.Message)
                : L.T("MSBuild cannot evaluate the converted project: {0}", error.Message));
        }
        try
        {
            var snapshot = new Snapshot();
            foreach (var name in session.Properties) snapshot.Properties[name] = project.GetPropertyValue(name);
            foreach (var type in session.Types)
            foreach (var item in project.GetItems(type))
            {
                var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var value in item.Metadata) metadata[value.Name] = value.EvaluatedValue;
                snapshot.Items.Add(new(type, item.EvaluatedInclude, item.GetMetadataValue("FullPath"), metadata,
                    item.DirectMetadata.Select(m => m.Name).ToHashSet(StringComparer.OrdinalIgnoreCase),
                    string.Equals(item.GetMetadataValue("IsImplicitlyDefined"), "true", Ignore)));
            }
            return snapshot;
        }
        finally
        {
            collection.UnloadProject(project);
            if (xml != null) collection.UnloadProject(xml);
        }
    }

    static Dictionary<ConfigurationPair, Snapshot> EvaluateAll(Session session, string? text, IEnumerable<ConfigurationPair> pairs) =>
        pairs.ToDictionary(pair => pair, pair => Evaluate(session, text, pair));

    static string Escape(string path) => Microsoft.Build.Evaluation.ProjectCollection.Escape(path);
    static string Unescape(string value) => Microsoft.Build.Evaluation.ProjectCollection.Unescape(value);

    // Property values written by the conversion: MSBuild would expand $, @ and % sequences.
    static string EscapeValue(string value) => value.Replace("%", "%25").Replace("$", "%24").Replace("@", "%40");

    // Conversion --------------------------------------------------------------------------------------------------------

    static Plan Build(Solution solution, SolutionProjectModel entry, Source source)
    {
        var properties = source.Written.Concat(Semantic).Concat(["TargetPath", "TargetFrameworkIdentifier", "TargetFrameworkVersion",
            "TargetFrameworkProfile", "ProjectTypeGuids", "ImplicitConfigurationDefine", "Deterministic", "OutputPath"])
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var types = FileTypes.Concat(ReferenceTypes).Concat(source.Items.Select(i => i.Item.Name.LocalName))
            .Where(Evaluation.IsItemTypeName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        using var session = Open(solution, entry, source.File, properties, types);
        var pairs = source.Pairs;
        var legacy = EvaluateAll(session, null, pairs);
        var first = legacy[pairs[0]];
        var warnings = source.Warnings;
        var changes = new List<string>();

        // Target framework and project flavors.
        var identifier = first.Property("TargetFrameworkIdentifier");
        var version = first.Property("TargetFrameworkVersion");
        if (!identifier.Equals(".NETFramework", Ignore))
            throw new Refusal(L.T("Only .NET Framework projects can be converted (target framework: {0}).", $"{identifier},Version={version}"));
        if (pairs.Any(p => legacy[p].Property("TargetFrameworkVersion") != version))
            throw new Refusal(L.T("The target framework differs between configurations; it cannot become one TargetFramework."));
        var digits = Regex.Match(version, @"^v(\d+(?:\.\d+)*)$");
        if (!digits.Success) throw new Refusal(L.T("The target framework version {0} cannot be converted.", version));
        var framework = "net" + digits.Groups[1].Value.Replace(".", "");
        var profile = first.Property("TargetFrameworkProfile");
        if (profile.Length > 0 && !profile.Equals("Client", Ignore))
            throw new Refusal(L.T("The {0} profile of the .NET Framework cannot be converted.", profile));
        if (profile.Length > 0) warnings.Add(L.T("The .NET Framework Client Profile is replaced by the full .NET Framework {0}.", version));
        var flavors = Regex.Matches(first.Property("ProjectTypeGuids"), "[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}").Select(m => m.Value.ToUpperInvariant()).ToList();
        foreach (var flavor in flavors.Where(f => f is not (CSharpType or WpfType or TestType)))
            throw new Refusal(Flavors.TryGetValue(flavor, out var kind)
                ? L.T("{0} projects are not converted: their project system needs the legacy project format.", kind)
                : L.T("The project type {0} is not converted: its project system may need the legacy project format.", "{" + flavor + "}"));
        if (flavors.Contains(TestType))
            warnings.Add(L.T("This is a legacy MSTest project: reference Microsoft.NET.Test.Sdk and a test adapter (MSTest.TestAdapter) to run its tests with dotnet test."));
        var wpf = flavors.Contains(WpfType) || source.Items.Any(i => i.Item.Name.LocalName is "Page" or "ApplicationDefinition") ||
            first.Of("Reference").Any(r => SimpleName(r.Identity).Equals("PresentationFramework", Ignore));

        var decisions = new Decisions { Framework = framework };
        changes.Add(L.T("TargetFrameworkVersion {0} becomes TargetFramework {1}.", version, framework));
        var dropped = new List<string>();
        var obsolete = new List<string>();
        // Candidates: unconditioned properties of plain and configuration groups, dropped when the SDK gives the same value.
        var candidates = new List<(XElement Element, ConfigurationPair[] Scope)>();
        var clickOnce = new List<XElement>();
        foreach (var group in source.Body.OfType<XElement>().Where(g => source.Kinds[g] is Kind.StaticProperties or Kind.ConfigProperties))
        foreach (var property in group.Elements())
        {
            var name = property.Name.LocalName;
            if (property.Attribute("Condition")?.Value is { } condition)
            {
                if (source.Kinds[group] != Kind.StaticProperties || DefaultOf.Match(condition) is not { Success: true } match) continue;
                decisions.Dropped.Add(property);
                var expected = match.Groups[1].Value.Equals("Configuration", Ignore) ? "Debug" : "AnyCPU";
                if (!property.Value.Trim().Equals(expected, Ignore))
                    warnings.Add(L.T("The default {0} {1} is not kept: SDK-style projects default to {2} when the build does not set it.",
                        match.Groups[1].Value, property.Value.Trim(), expected));
                continue;
            }
            if (Obsolete.Contains(name))
            {
                if (name.Equals("TargetFrameworkVersion", Ignore) && decisions.FrameworkElement == null && group == source.Main)
                {
                    decisions.FrameworkElement = property;
                    decisions.Replaced[property] = new XElement("TargetFramework", framework);
                }
                else decisions.Dropped.Add(property);
                if (!name.Equals("TargetFrameworkVersion", Ignore) && !obsolete.Contains(name, StringComparer.OrdinalIgnoreCase)) obsolete.Add(name);
                continue;
            }
            if (ClickOnceDefaults.ContainsKey(name)) clickOnce.Add(property);
            if (!Kept.Contains(name)) candidates.Add((property, source.Scope(group)));
        }
        if (obsolete.Count > 0) changes.Add(L.T("Removed Visual Studio project data: {0}.", string.Join(", ", obsolete)));
        var clickOnceDropped = clickOnce.Count > 0 && clickOnce.All(p => p.Value.Trim().Equals(ClickOnceDefaults[p.Name.LocalName], Ignore));
        if (clickOnceDropped)
        {
            foreach (var property in clickOnce) decisions.Dropped.Add(property);
            candidates.RemoveAll(c => clickOnce.Contains(c.Element));
            foreach (var (item, _) in source.Items.Where(i => i.Plain && i.Item.Name.LocalName == "BootstrapperPackage")) decisions.Dropped.Add(item);
            changes.Add(L.T("Removed the default ClickOnce settings that Visual Studio writes in projects that were never published."));
        }
        else if (clickOnce.Count > 0)
            warnings.Add(L.T("The ClickOnce settings are kept; publish ClickOnce applications from Visual Studio."));

        // Settings the SDK needs to build the project like before.
        decisions.Main.Add(("AppendTargetFrameworkToOutputPath", "false"));
        changes.Add(L.T("AppendTargetFrameworkToOutputPath=false keeps the build output in the same folders (for example bin\\Debug\\)."));
        var sources = first.Of("Compile").Where(c => File.Exists(c.FullPath) && new FileInfo(c.FullPath).Length < 2_000_000)
            .Select(c => (c.FullPath, Text: File.ReadAllText(c.FullPath))).ToList();
        var attributes = sources.Where(s => AssemblyAttribute.IsMatch(s.Text)).Select(s => Path.GetRelativePath(source.Directory, s.FullPath)).ToList();
        if (attributes.Count > 0 && !source.Written.Contains("GenerateAssemblyInfo"))
        {
            decisions.Main.Add(("GenerateAssemblyInfo", "false"));
            changes.Add(L.T("GenerateAssemblyInfo=false: the assembly attributes stay in {0}.", string.Join(", ", attributes)));
        }
        if (sources.Any(s => WildcardVersion.IsMatch(s.Text)) && !source.Written.Contains("Deterministic") &&
            pairs.All(p => !legacy[p].Property("Deterministic").Equals("true", Ignore)))
        {
            decisions.Main.Add(("Deterministic", "false"));
            changes.Add(L.T("Deterministic=false: the assembly version uses a wildcard."));
        }
        if (wpf)
        {
            decisions.Main.Add(("UseWPF", "true"));
            changes.Add(L.T("UseWPF=true builds the XAML files of the WPF project."));
        }
        var platforms = pairs.Select(p => p.Platform).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (platforms.Count != 1 || !platforms[0].Equals("AnyCPU", Ignore))
            decisions.Main.Add(("Platforms", string.Join(';', platforms)));
        var configurations = pairs.Select(p => p.ConfigurationName).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (!configurations.ToHashSet(StringComparer.OrdinalIgnoreCase).SetEquals(["Debug", "Release"]))
            decisions.Main.Add(("Configurations", string.Join(';', configurations)));
        // The SDK also defines the configuration name (DEBUG, RELEASE...): disabled when a configuration did not define it
        // and the code depends on it (Debug methods are conditioned on DEBUG; #if and [Conditional] can use any name).
        var implicitDefines = pairs.Where(p => !Symbols(legacy[p].Property("DefineConstants"), false).Contains(Define(p.ConfigurationName)))
            .Select(p => Define(p.ConfigurationName)).Distinct(StringComparer.Ordinal)
            .Where(define => define == "DEBUG" || sources.Any(s => Uses(s.Text, define))).ToList();
        if (implicitDefines.Count > 0 && !source.Written.Contains("DisableImplicitConfigurationDefines"))
        {
            decisions.Main.Add(("DisableImplicitConfigurationDefines", "true"));
            changes.Add(L.T("DisableImplicitConfigurationDefines=true: the .NET SDK would define {0}, which the legacy configurations do not define.",
                string.Join(", ", implicitDefines)));
        }
        // The backups of this conversion and of the other migrations go to the MigrationBackup folder of the solution; the
        // SDK wildcards would include them when the solution is in the project folder.
        var backups = Path.GetRelativePath(source.Directory, Path.Combine(solution.Directory, "MigrationBackup"));
        if (!source.Written.Contains("DefaultItemExcludes") && !Path.IsPathRooted(backups) &&
            backups != ".." && !backups.StartsWith(".." + Path.DirectorySeparatorChar))
        {
            var folder = backups.Replace(Path.DirectorySeparatorChar, '\\') + '\\';
            decisions.Main.Add(("DefaultItemExcludes", $"$(DefaultItemExcludes);{Escape(folder)}**"));
            changes.Add(L.T("DefaultItemExcludes: the SDK wildcards skip {0}, where the solution keeps its migration backups.", folder));
        }
        // Default item types (wildcards) whose items cannot all be regenerated keep their explicit list.
        string[] defaults = wpf ? ["Compile", "EmbeddedResource", "None", "Page", "ApplicationDefinition"] : ["Compile", "EmbeddedResource", "None"];
        foreach (var type in defaults)
        {
            var items = source.Items.Where(i => i.Item.Name.LocalName.Equals(type, Ignore)).ToList();
            var paths = items.Where(i => i.Plain && Plain(i.Item)).Select(i => Solution.Resolve(source.Directory, Unescape(i.Item.Attribute("Include")!.Value.Trim()))).ToList();
            if (items.All(i => i.Plain && Plain(i.Item)) && paths.Distinct(Solution.Paths).Count() == paths.Count)
                decisions.Regenerated.Add(type);
            else
            {
                decisions.Main.Add((EnableDefaults[type], "false"));
                changes.Add(L.T("{0}=false: {1} items use wildcards, conditions or other operations and keep their explicit list.", EnableDefaults[type], type));
            }
        }
        // Items that SDK-style projects do not need.
        int folders = 0, services = 0;
        foreach (var (item, plain) in source.Items.Where(i => i.Plain))
        {
            var type = item.Name.LocalName;
            if (type == "Service" && plain) { decisions.Dropped.Add(item); services++; }
            else if (type == "Folder" && Plain(item))
            {
                var folder = Solution.Resolve(source.Directory, Unescape(item.Attribute("Include")!.Value.Trim()));
                if (Directory.Exists(folder) && Directory.EnumerateFileSystemEntries(folder).Any()) { decisions.Dropped.Add(item); folders++; }
            }
            else if (type == "ProjectReference" && item.Elements().Any(m => m.Name.LocalName is "Project" or "Name"))
            {
                var copy = new XElement(item);
                copy.Elements().Where(m => m.Name.LocalName is "Project" or "Name").Remove();
                decisions.Replaced[item] = copy;
            }
        }
        if (folders > 0) changes.Add(L.T("Removed {0} Folder items of folders that contain files (SDK-style projects show them).", folders));
        if (services > 0) changes.Add(L.T("Removed {0} Service items (Visual Studio registrations that SDK-style projects do not need).", services));
        var stripped = decisions.Replaced.Keys.Count(k => k.Name.LocalName == "ProjectReference");
        if (stripped > 0) changes.Add(L.T("Removed the Project and Name metadata of {0} project references.", stripped));

        // Baseline: the SDK defaults of every candidate property, and the references the SDK adds implicitly. OutputType
        // stays: other SDK defaults depend on it (binding redirects, the default RuntimeIdentifier of executables).
        var baseline = decisions.Copy();
        foreach (var (element, _) in candidates)
            if (!Drivers.ContainsKey(element.Name.LocalName)) baseline.Dropped.Add(element);
        baseline.OmitReferences = true;
        var defaultsOf = EvaluateAll(session, Render(source, baseline), pairs);
        var removed = new List<string>();
        foreach (var (element, scope) in candidates)
        {
            var name = element.Name.LocalName;
            if (!scope.All(p => Drivers.TryGetValue(name, out var sdkDefault)
                ? Same(name, legacy[p].Property(name), sdkDefault, defaultsOf[p])
                : Same(name, legacy[p].Property(name), defaultsOf[p].Property(name), defaultsOf[p]))) continue;
            decisions.Dropped.Add(element);
            if (!removed.Contains(name, StringComparer.OrdinalIgnoreCase)) removed.Add(name);
        }
        if (removed.Count > 0) changes.Add(L.T("Removed properties that the .NET SDK sets to the same values: {0}.", string.Join(", ", removed)));
        var implicitReferences = defaultsOf[pairs[0]].Of("Reference").Where(r => r.Implicit).Select(r => r.Identity).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var droppedReferences = new List<string>();
        foreach (var (item, plain) in source.Items.Where(i => i.Plain && i.Item.Name.LocalName == "Reference"))
        {
            var include = item.Attribute("Include")?.Value.Trim() ?? "";
            if (!Literal(include) || include.Contains(',') || !implicitReferences.Contains(include) || item.Attribute("Condition") != null ||
                item.Attributes().Any(a => a.Name.LocalName != "Include") || item.Elements().Any(m => m.Name.LocalName != "RequiredTargetFramework")) continue;
            decisions.Dropped.Add(item);
            droppedReferences.Add(include);
        }
        if (droppedReferences.Count > 0)
            changes.Add(L.T("Removed the references that the .NET SDK adds implicitly: {0}.", string.Join(", ", droppedReferences)));

        // Items: the SDK wildcards of the converted project, then Remove/Include/Update items for the differences.
        var globbed = Evaluate(session, Render(source, decisions), pairs[0]);
        foreach (var type in decisions.Regenerated)
        {
            var written = source.Items.Where(i => i.Item.Name.LocalName.Equals(type, Ignore))
                .ToDictionary(i => Solution.Resolve(source.Directory, Unescape(i.Item.Attribute("Include")!.Value.Trim())), i => i.Item, Solution.Paths);
            var included = first.Of(type).Select(i => i.FullPath).ToHashSet(Solution.Paths);
            var wildcards = globbed.Of(type).GroupBy(i => i.FullPath, Solution.Paths).ToDictionary(g => g.Key, g => g.First(), Solution.Paths);
            var extra = wildcards.Keys.Where(path => !included.Contains(path)).ToHashSet(Solution.Paths);
            var removes = Removals(source.Directory, wildcards.Keys, extra);
            foreach (var path in removes) decisions.Removes.Add(new XElement(type, new XAttribute("Remove", path)));
            int includes = 0, updates = 0;
            foreach (var (path, element) in written)
            {
                var metadata = Metadata(element);
                if (!wildcards.TryGetValue(path, out var globbedItem))
                {
                    var copy = new XElement(element.Name, new XAttribute("Include", element.Attribute("Include")!.Value), metadata);
                    decisions.Includes.Add(copy);
                    includes++;
                }
                else if (metadata.Count > 0 && metadata.Any(m => !string.Equals(globbedItem.Metadata.GetValueOrDefault(MetadataName(m)) ?? "", MetadataValue(m), Ignore)))
                {
                    decisions.Updates.Add(new XElement(element.Name, new XAttribute("Update", element.Attribute("Include")!.Value), metadata));
                    updates++;
                }
            }
            var fromWildcards = written.Keys.Count(wildcards.ContainsKey);
            if (written.Count > 0 || removes.Count > 0)
                changes.Add(L.T("{0}: {1} items come from the SDK wildcards; {2} Remove, {3} Include and {4} Update items.",
                    type, fromWildcards, removes.Count, includes, updates));
        }

        // Converted project, with the legacy defaults the SDK does not share; then the same with every written property
        // kept if MSBuild still sees a difference.
        var compared = source.Written.Where(n => !Obsolete.Contains(n) && !(clickOnceDropped && ClickOnceDefaults.ContainsKey(n)))
            .Concat(Semantic).Concat(["TargetPath", "TargetFrameworkIdentifier", "TargetFrameworkVersion"])
            .Where(n => n is not ("Configuration" or "Platform" or "Platforms" or "Configurations"))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var plan = new Plan { Source = source, Text = "", Framework = framework, Legacy = legacy, Compared = compared, Types = types };
        var text = Render(source, decisions);
        var converted = EvaluateAll(session, text, pairs);
        var added = new List<string>();
        foreach (var name in Semantic.Where(n => !source.Written.Contains(n)))
        {
            if (pairs.All(p => Same(name, legacy[p].Property(name), converted[p].Property(name), converted[p]))) continue;
            var values = pairs.Select(p => Format(name, Meaning(name, legacy[p].Property(name)))).ToList();
            if (values.Distinct(StringComparer.Ordinal).Count() == 1) decisions.Main.Add((name, values[0]));
            else for (var i = 0; i < pairs.Count; i++) (decisions.PerPair.TryGetValue(pairs[i], out var list) ? list : decisions.PerPair[pairs[i]] = []).Add((name, values[i]));
            added.Add(values.Distinct().Count() == 1 ? $"{name}={values[0]}" : name);
        }
        if (added.Count > 0)
        {
            changes.Add(L.T("Wrote the legacy defaults that differ in SDK-style projects: {0}.", string.Join(", ", added)));
            text = Render(source, decisions);
            converted = EvaluateAll(session, text, pairs);
        }
        var differences = Differences(plan, converted);
        if (differences.Count > 0)
        {
            var conservative = decisions.Copy();
            foreach (var (element, _) in candidates) conservative.Dropped.Remove(element);
            var fallback = Render(source, conservative);
            if (Differences(plan, EvaluateAll(session, fallback, pairs)).Count > 0)
                throw new Refusal(L.T("The converted project would not build like the legacy one: {0}", string.Join("; ", differences.Take(8))));
            text = fallback;
            changes.RemoveAll(c => removed.Count > 0 && c == L.T("Removed properties that the .NET SDK sets to the same values: {0}.", string.Join(", ", removed)));
            changes.Add(L.T("The properties of the project are kept as written: removing them changes the MSBuild evaluation."));
            converted = EvaluateAll(session, text, pairs);
        }
        var addedReferences = pairs.SelectMany(p => converted[p].Of("Reference").Where(r => r.Implicit &&
            !legacy[p].Of("Reference").Any(l => l.FullPath.Equals(r.FullPath, Ignore))).Select(r => r.Identity)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (addedReferences.Count > 0)
            changes.Add(L.T("References that the .NET SDK adds implicitly: {0}.", string.Join(", ", addedReferences)));
        if (first.Of("COMReference").Any())
            warnings.Add(L.T("COM references are kept: dotnet build cannot resolve them, build the project with Visual Studio MSBuild."));
        var unresolved = Unresolved(first, version, implicitReferences);
        if (unresolved.Count > 0)
            warnings.Add(L.T("These references have no HintPath and are not .NET Framework assemblies: {0}. SDK-style projects do not search the GAC or the assembly folders; add a HintPath or a PackageReference if the build cannot find them.",
                string.Join(", ", unresolved)));
        changes.AddRange(source.Notes);
        changes.Add(L.T("MSBuild evaluates the converted project like the legacy one in {0}.", string.Join(", ", pairs.Select(Name))));
        plan.Text = text;
        plan.Changes = changes;
        return plan;
    }

    // Project-relative Remove values for the `extra` files among `globbed`: "folder\**" when every globbed file under
    // a folder is extra. Backslashes on every operating system, like Visual Studio writes them.
    static List<string> Removals(string directory, IEnumerable<string> globbed, HashSet<string> extra)
    {
        const char separator = '\\';
        var result = new List<string>();
        var relative = globbed.Select(path => (Full: path, Relative: Path.GetRelativePath(directory, path).Replace(Path.DirectorySeparatorChar, separator))).ToList();
        foreach (var outside in relative.Where(r => r.Relative.StartsWith("..") || Path.IsPathRooted(r.Relative)))
            if (extra.Contains(outside.Full)) result.Add(Escape(outside.Full));
        void Walk(string prefix, List<(string Full, string Relative)> files)
        {
            foreach (var file in files.Where(f => f.Relative.IndexOf(separator, prefix.Length) < 0)
                .OrderBy(f => f.Relative, StringComparer.OrdinalIgnoreCase))
                if (extra.Contains(file.Full)) result.Add(Escape(file.Relative));
            foreach (var folder in files.Where(f => f.Relative.IndexOf(separator, prefix.Length) >= 0)
                .GroupBy(f => f.Relative[..(f.Relative.IndexOf(separator, prefix.Length) + 1)], StringComparer.OrdinalIgnoreCase)
                .OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase))
            {
                if (folder.All(f => extra.Contains(f.Full))) result.Add(Escape(folder.Key) + "**");
                else if (folder.Any(f => extra.Contains(f.Full))) Walk(folder.Key, [.. folder]);
            }
        }
        Walk("", relative.Where(r => !r.Relative.StartsWith("..") && !Path.IsPathRooted(r.Relative)).ToList());
        return result;
    }

    // Metadata of a legacy item (attributes and child elements), without SubType=Code, which is the default.
    static List<XObject> Metadata(XElement item)
    {
        var metadata = new List<XObject>();
        foreach (var attribute in item.Attributes().Where(a => !ItemOperations.Contains(a.Name.LocalName)))
            if (!(attribute.Name.LocalName == "SubType" && attribute.Value.Trim().Equals("Code", Ignore))) metadata.Add(new XAttribute(attribute));
        foreach (var element in item.Elements())
            if (!(element.Name.LocalName == "SubType" && element.Value.Trim().Equals("Code", Ignore))) metadata.Add(new XElement(element));
        return metadata;
    }

    static string MetadataName(XObject metadata) => metadata is XAttribute a ? a.Name.LocalName : ((XElement)metadata).Name.LocalName;
    static string MetadataValue(XObject metadata) => Unescape(metadata is XAttribute a ? a.Value : ((XElement)metadata).Value).Trim();

    static string SimpleName(string identity) => identity.Split(',')[0].Trim();

    // Configuration name as the SDK defines it (ImplicitConfigurationDefine): DEBUG, RELEASE...
    static string Define(string configuration) =>
        configuration.ToUpperInvariant().Replace('-', '_').Replace('.', '_').Replace(' ', '_');

    // Whether C# code tests a conditional compilation symbol: #if/#elif or [Conditional("SYMBOL")].
    static bool Uses(string code, string symbol) =>
        Regex.IsMatch(code, $@"^[ \t]*#[ \t]*(?:if|elif)\b[^\r\n]*\b{Regex.Escape(symbol)}\b|\bConditional(?:Attribute)?\s*\(\s*""{Regex.Escape(symbol)}""",
            RegexOptions.Multiline);

    // Value the compiler uses for a property: the meaning of an empty value (PlatformTarget AnyCPU...).
    static string Meaning(string name, string value) =>
        value.Trim().Length == 0 && EmptyMeans.TryGetValue(name, out var meaning) ? meaning : value;

    static HashSet<string> Symbols(string value, bool ignoreCase) =>
        value.Split([';', ','], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToHashSet(ignoreCase ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);

    static string Format(string name, string value)
    {
        if (name.Equals("OutputType", Ignore))
            value = value.ToLowerInvariant() switch
            {
                "exe" => "Exe", "winexe" => "WinExe", "library" => "Library", "module" => "Module",
                "appcontainerexe" => "AppContainerExe", "winmdobj" => "WinMDObj", _ => value
            };
        return EscapeValue(value);
    }

    // Whether a property has the same meaning for the compiler in the legacy and the converted evaluations.
    static bool Same(string name, string legacy, string converted, Snapshot result)
    {
        legacy = legacy.Trim();
        converted = converted.Trim();
        if (name.Equals("DefineConstants", Ignore))
        {
            var before = Symbols(legacy, false);
            var after = Symbols(converted, false);
            // The SDK adds the configuration name (RELEASE...), harmless when the legacy project did not use it.
            if (result.Property("ImplicitConfigurationDefine") is { Length: > 0 } added && !before.Contains(added)) after.Remove(added);
            return before.SetEquals(after);
        }
        if (name.Equals("NoWarn", Ignore) || name.Equals("WarningsAsErrors", Ignore) || name.Equals("WarningsNotAsErrors", Ignore))
        {
            var before = Symbols(legacy, true);
            var after = Symbols(converted, true);
            // Assembly unification warnings, which the SDK hides; NU1605 (package downgrade) is a restore error in SDK-style
            // projects, not a compiler warning.
            if (name.Equals("NoWarn", Ignore)) foreach (var code in new[] { "1701", "1702" }) if (!before.Contains(code)) after.Remove(code);
            if (name.Equals("WarningsAsErrors", Ignore) && !before.Contains("NU1605")) after.Remove("NU1605");
            return before.SetEquals(after);
        }
        if (EmptyMeans.TryGetValue(name, out var empty))
        {
            if (legacy.Length == 0) legacy = empty;
            if (converted.Length == 0) converted = empty;
            return legacy.Equals(converted, Ignore);
        }
        if (PathProperties.Contains(name))
            return Path.TrimEndingDirectorySeparator(legacy.Replace('/', '\\')).Equals(Path.TrimEndingDirectorySeparator(converted.Replace('/', '\\')), Ignore);
        return name.Equals("OutputType", Ignore) ? legacy.Equals(converted, Ignore) : legacy == converted;
    }

    // Differences between the legacy evaluations and the converted ones: properties, items and references.
    static List<string> Differences(Plan plan, Dictionary<ConfigurationPair, Snapshot> converted)
    {
        var differences = new List<string>();
        string Relative(string path) => Path.GetRelativePath(plan.Source.Directory, path);
        foreach (var pair in plan.Source.Pairs)
        {
            var before = plan.Legacy[pair];
            var after = converted[pair];
            var name = Name(pair);
            foreach (var property in plan.Compared.Order(StringComparer.OrdinalIgnoreCase))
                if (!Same(property, before.Property(property), after.Property(property), after))
                    differences.Add(L.T("{0}: {1} is \"{2}\" instead of \"{3}\"", name, property, after.Property(property), before.Property(property)));
            foreach (var type in plan.Types.Where(t => t is not ("Folder" or "Service" or "BootstrapperPackage")))
            {
                var old = before.Of(type).GroupBy(i => i.FullPath, Solution.Paths).ToDictionary(g => g.Key, g => g.First(), Solution.Paths);
                var now = after.Of(type).GroupBy(i => i.FullPath, Solution.Paths).ToDictionary(g => g.Key, g => g.First(), Solution.Paths);
                var missing = old.Keys.Where(k => !now.ContainsKey(k)).ToList();
                var extra = now.Where(n => !old.ContainsKey(n.Key) && !n.Value.Implicit).Select(n => n.Key).ToList();
                if (missing.Count > 0) differences.Add(L.T("{0}: {1} items missing: {2}", name, type, string.Join(", ", missing.Take(5).Select(Relative))));
                if (extra.Count > 0) differences.Add(L.T("{0}: {1} items added: {2}", name, type, string.Join(", ", extra.Take(5).Select(Relative))));
                foreach (var (path, item) in old)
                {
                    if (!now.TryGetValue(path, out var other)) continue;
                    foreach (var metadata in item.Direct)
                    {
                        var value = item.Metadata.GetValueOrDefault(metadata) ?? "";
                        if (metadata.Equals("SubType", Ignore) && value.Equals("Code", Ignore) || metadata.Equals("RequiredTargetFramework", Ignore) ||
                            type == "ProjectReference" && (metadata.Equals("Project", Ignore) || metadata.Equals("Name", Ignore))) continue;
                        var now2 = other.Metadata.GetValueOrDefault(metadata) ?? "";
                        if (!value.Equals(now2, Ignore))
                            differences.Add(L.T("{0}: the {1} metadata of {2} is \"{3}\" instead of \"{4}\"", name, metadata, Relative(path), now2, value));
                    }
                }
            }
        }
        return differences;
    }

    // Evaluates the written project from disk (new collections, nothing cached) and compares it with the legacy project.
    static List<string> Verify(Solution solution, SolutionProjectModel entry, Plan plan)
    {
        using var session = Open(solution, entry, plan.Source.File, [.. plan.Compared.Concat(["ImplicitConfigurationDefine"])], plan.Types);
        try { return Differences(plan, EvaluateAll(session, null, plan.Source.Pairs)); }
        catch (Refusal refusal) { return [refusal.Message]; }
    }

    // References without HintPath that are neither .NET Framework reference assemblies nor implicit SDK references:
    // legacy builds find them in the GAC or the assembly folders, SDK-style builds do not search there.
    static List<string> Unresolved(Snapshot legacy, string version, HashSet<string> implicitReferences)
    {
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var framework = Path.Combine(programs, "Reference Assemblies", "Microsoft", "Framework", ".NETFramework", version);
        if (programs.Length == 0 || !Directory.Exists(framework)) return [];
        return legacy.Of("Reference")
            .Where(r => !r.Metadata.ContainsKey("HintPath") || r.Metadata["HintPath"].Length == 0)
            .Select(r => SimpleName(r.Identity))
            .Where(name => !name.Contains('\\') && !name.Contains('/') && !name.EndsWith(".dll", Ignore) && !implicitReferences.Contains(name) &&
                !File.Exists(Path.Combine(framework, name + ".dll")) && !File.Exists(Path.Combine(framework, "Facades", name + ".dll")))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    // Rendering ---------------------------------------------------------------------------------------------------------

    static XNode Clone(XNode node) => node switch
    {
        XElement element => new XElement(element),
        XComment comment => new XComment(comment),
        XCData data => new XCData(data),
        XText text => new XText(text),
        XProcessingInstruction instruction => new XProcessingInstruction(instruction),
        _ => throw new NotSupportedException(node.NodeType.ToString())
    };

    static XElement Shallow(XElement element) => new(element.Name, element.Attributes().Select(a => new XAttribute(a)));

    static XElement Group(string name, IEnumerable<object> content) => new(name, content);

    static IEnumerable<XElement> Properties(IEnumerable<(string Name, string Value)> properties) =>
        properties.Select(p => new XElement(p.Name, p.Value));

    static XElement SdkImport(string file) => new("Import", new XAttribute("Project", file), new XAttribute("Sdk", Sdk));

    static string Render(Source source, Decisions d)
    {
        var project = new XElement("Project");
        if (!source.Explicit) project.Add(new XAttribute("Sdk", Sdk));
        foreach (var attribute in source.Attributes) project.Add(new XAttribute(attribute));
        foreach (var node in source.Before) project.Add(Clone(node));
        if (source.Explicit) project.Add(SdkImport("Sdk.props"));
        var body = new List<XNode>();
        int items = -1, properties = 0;
        XElement? main = null;
        var perPair = d.PerPair.ToDictionary(p => p.Key, p => p.Value);
        foreach (var node in source.Body)
        {
            if (node is not XElement element) { body.Add(Clone(node)); continue; }
            var kind = source.Kinds[element];
            if (kind is Kind.StaticProperties or Kind.ConfigProperties)
            {
                var group = Shallow(element);
                foreach (var child in element.Nodes())
                {
                    if (child is not XElement property) group.Add(Clone(child));
                    else if (d.Replaced.TryGetValue(property, out var replacement)) group.Add(new XElement(replacement));
                    else if (!d.Dropped.Contains(property)) group.Add(Clone(property));
                }
                if (element == source.Main)
                {
                    main = group;
                    if (d.FrameworkElement == null) group.AddFirst(new XElement("TargetFramework", d.Framework));
                    group.Add(Properties(d.Main));
                }
                if (source.Pair.TryGetValue(element, out var pair) && perPair.Remove(pair, out var extra)) group.Add(Properties(extra));
                if (group.HasElements) body.Add(group);
                else body.AddRange(group.Nodes().Select(Clone));
                properties = body.Count;
                continue;
            }
            if (kind == Kind.StaticItems)
            {
                if (items < 0) items = body.Count;
                var group = Shallow(element);
                foreach (var child in element.Nodes())
                {
                    if (child is not XElement item) group.Add(Clone(child));
                    else if (d.Dropped.Contains(item) || d.Regenerated.Contains(item.Name.LocalName) ||
                        d.OmitReferences && item.Name.LocalName == "Reference") continue;
                    else group.Add(d.Replaced.TryGetValue(item, out var replacement) ? new XElement(replacement) : Clone(item));
                }
                if (group.HasElements) body.Add(group);
                continue;
            }
            if (items < 0 && element.Name.LocalName is "ItemGroup" or "Choose") items = body.Count;
            body.Add(Clone(element));
        }
        var generated = new[] { d.Removes, d.Includes, d.Updates }.Where(list => list.Count > 0)
            .Select(list => (XNode)Group("ItemGroup", list.Select(e => new XElement(e)))).ToList();
        var configurations = perPair.Select(p => (XNode)new XElement("PropertyGroup",
            new XAttribute("Condition", $" '$(Configuration)|$(Platform)' == '{p.Key.ConfigurationName}|{p.Key.Platform}' "), Properties(p.Value))).ToList();
        if (items < 0) items = body.Count;
        foreach (var (index, nodes) in new[] { (items, generated), (properties, configurations) }.OrderByDescending(i => i.Item1))
            body.InsertRange(index, nodes);
        if (main == null) body.Insert(0, new XElement("PropertyGroup", new XElement("TargetFramework", d.Framework), Properties(d.Main)));
        project.Add(body);
        if (source.Explicit) project.Add(SdkImport("Sdk.targets"));
        foreach (var node in source.After) project.Add(Clone(node));
        foreach (var extension in source.Extensions) project.Add(Clone(extension));
        var settings = new XmlWriterSettings
        {
            OmitXmlDeclaration = true, Indent = true, IndentChars = "  ", NewLineChars = source.Newline, NewLineHandling = NewLineHandling.Replace
        };
        var text = new StringBuilder();
        using (var writer = XmlWriter.Create(text, settings)) project.WriteTo(writer);
        return text.Append(source.Newline).ToString();
    }

    // Report ------------------------------------------------------------------------------------------------------------

    static string Report(Plan plan, string backup)
    {
        var text = new StringBuilder();
        void Line(string line = "") => text.Append(line).Append('\n');
        var file = plan.Source.File;
        Line($"# {L.T("SDK-style conversion report: {0}", Path.GetFileNameWithoutExtension(file))}");
        Line();
        Line($"- {L.T("Project: {0}", file)}");
        Line($"- {L.T("Date: {0}", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"))}");
        Line($"- {L.T("Target framework: {0}", plan.Framework)}");
        Line($"- {L.T("Backup of {0}: {1}", Path.GetFileName(file), backup)}");
        Line();
        Line($"## {L.T("Project file changes")}");
        Line();
        foreach (var change in plan.Changes) Line($"- {change}");
        Line();
        Line($"## {L.T("Warnings")}");
        Line();
        foreach (var warning in plan.Source.Warnings) Line($"- {warning}");
        if (plan.Source.Warnings.Count == 0) Line($"_{L.T("none")}_");
        Line();
        Line($"## {L.T("Next steps")}");
        Line();
        Line($"- {L.T("Delete the bin and obj folders of the project, restore the NuGet packages, then build and test it.")}");
        Line($"- {L.T("To use the SDK output folders (bin\\Debug\\{0}\\), remove AppendTargetFrameworkToOutputPath.", plan.Framework)}");
        Line($"- {L.T("To move to a newer .NET, use Target Frameworks... and the Project Compatibility Checker.")}");
        Line($"- {L.T("To roll back, copy {0} from the backup folder to {1}, then delete its obj folder.", Path.GetFileName(file), Path.GetDirectoryName(file)!)}");
        return text.ToString();
    }
}
