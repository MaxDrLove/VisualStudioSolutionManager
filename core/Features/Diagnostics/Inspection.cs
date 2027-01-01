using System.Collections;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Build.Framework;

namespace MsDiagnostics;

// One project evaluation seen by the diagnostics windows: load status, evaluation time, import chain (including the
// imports skipped by their condition), evaluation errors and warnings, and on request every property, item, item
// definition and target. .NET projects are evaluated in-process (the engine the extension uses); C++ projects, and legacy
// projects the .NET SDK cannot load, with Visual Studio MSBuild through a binary log of the evaluation.
record ImportEntry(int Id, int Parent, string? File, string Project, string? Importer, int Line, int Column, string? Condition,
    string Status, string? Message, bool Implicit, string? Sdk, string? SdkVersion);
record SdkEntry(string Name, string? Version, string? Path);
record Location(string? File, int Line, int Column);
record PropertyEntry(string Name, string Value, string? Unevaluated, string Kind, Location? Location, string? Condition, List<PropertyStep>? History);
record PropertyStep(string? Unevaluated, Location? Location);
record MetadataEntry(string Name, string Value, string? Unevaluated, Location? Location);
record ItemEntry(string Type, string Include, string? Unevaluated, bool Imported, Location? Location, List<MetadataEntry> Metadata);
record DefinitionEntry(string Type, List<MetadataEntry> Metadata);
record TargetEntry(string Name, string? DependsOn, string? Before, string? After, string? Condition, string? Inputs, string? Outputs,
    string? Returns, Location? Location, List<string> Tasks);

sealed class ProjectInspection
{
    public string Project { get; set; } = "";
    public string Engine { get; set; } = "msbuild";
    public string? MsBuild { get; set; }
    public string Status { get; set; } = "loaded";
    public double EvaluationMs { get; set; }
    public List<DiagnosticMessage> Messages { get; set; } = [];
    public List<ImportEntry> Imports { get; set; } = [];
    public List<SdkEntry> Sdks { get; set; } = [];
    public Dictionary<string, string> Values { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, string> Globals { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<PropertyEntry>? Properties { get; set; }
    public List<ItemEntry>? Items { get; set; }
    public List<DefinitionEntry>? Definitions { get; set; }
    public List<TargetEntry>? Targets { get; set; }
    // Binary log of an out-of-process evaluation (kept for the log viewer).
    public string? Log { get; set; }
    public bool ImportEvents { get; set; }
}

// Collects the events of one evaluation, from an in-process logger or a replayed binary log.
sealed class EvaluationCollector(string file)
{
    public readonly List<DiagnosticMessage> Messages = [];
    public readonly List<(string Importer, int Line, int Column, string Unexpanded, string? Imported, bool Ignored, string? Message)> Imports = [];
    public DateTime Started, Finished;
    public int Evaluation = int.MinValue;
    public List<KeyValuePair<string, string>>? Globals, Properties;
    public List<LogItem>? Items;

    bool Main(BuildEventContext? context) => context == null || Evaluation == int.MinValue || context.EvaluationId == Evaluation ||
        context.EvaluationId == BuildEventContext.InvalidEvaluationId;

    public void Add(BuildEventArgs e)
    {
        switch (e)
        {
            case ProjectEvaluationStartedEventArgs started when Solution.Paths.Equals(started.ProjectFile, file):
                // A new evaluation of the project (retry ignoring missing imports) replaces the previous one.
                Evaluation = started.BuildEventContext?.EvaluationId ?? -1;
                Started = started.Timestamp;
                Imports.Clear();
                break;
            case ProjectEvaluationFinishedEventArgs finished when finished.BuildEventContext?.EvaluationId == Evaluation:
                Finished = finished.Timestamp;
                if (finished.GlobalProperties != null) Globals = Pairs(finished.GlobalProperties);
                if (finished.Properties != null) Properties = Pairs(finished.Properties);
                if (finished.Items != null) Items = ItemsOf(finished.Items);
                break;
            case ProjectImportedEventArgs imported when Main(imported.BuildEventContext):
                Imports.Add((imported.ProjectFile ?? "", imported.LineNumber, imported.ColumnNumber, imported.UnexpandedProject ?? "",
                    imported.ImportedProjectFile, imported.ImportIgnored, imported.Message));
                break;
            case BuildErrorEventArgs error:
                Add(new DiagnosticMessage("error", error.Code, error.Message ?? "", Rooted(error.File, error.ProjectFile), error.LineNumber, error.ColumnNumber));
                break;
            case BuildWarningEventArgs warning:
                Add(new DiagnosticMessage("warning", warning.Code, warning.Message ?? "", Rooted(warning.File, warning.ProjectFile), warning.LineNumber, warning.ColumnNumber));
                break;
        }
    }

    public void Add(DiagnosticMessage message)
    {
        if (!Messages.Any(m => m.Code == message.Code && m.Line == message.Line && m.Message == message.Message &&
            Solution.Paths.Equals(m.File ?? "", message.File ?? ""))) Messages.Add(message);
    }

    static string? Rooted(string? path, string? project)
    {
        if (string.IsNullOrEmpty(path)) return project;
        if (Path.IsPathRooted(path) || string.IsNullOrEmpty(project)) return path;
        try { return Path.GetFullPath(Path.Combine(Path.GetDirectoryName(project)!, path)); }
        catch (Exception) { return path; }
    }

    static List<KeyValuePair<string, string>> Pairs(IEnumerable values)
    {
        var result = new List<KeyValuePair<string, string>>();
        foreach (var entry in values)
        {
            if (entry is DictionaryEntry pair) result.Add(new(pair.Key?.ToString() ?? "", pair.Value?.ToString() ?? ""));
            else if (entry is KeyValuePair<string, string> typed) result.Add(typed);
        }
        return result;
    }

    static List<LogItem> ItemsOf(IEnumerable values)
    {
        var result = new List<LogItem>();
        foreach (var entry in values)
        {
            if (entry is not DictionaryEntry { Value: ITaskItem item } pair) continue;
            var metadata = new List<KeyValuePair<string, string>>();
            try
            {
                foreach (DictionaryEntry m in item.CloneCustomMetadata()) metadata.Add(new(m.Key?.ToString() ?? "", m.Value?.ToString() ?? ""));
            }
            catch (Exception) { }
            result.Add(new(pair.Key?.ToString() ?? "", item.ItemSpec, [.. metadata]));
        }
        return result;
    }
}

sealed class CollectorLogger(EvaluationCollector collector) : ILogger
{
    public LoggerVerbosity Verbosity { get; set; } = LoggerVerbosity.Diagnostic;
    public string? Parameters { get; set; }
    public void Initialize(IEventSource eventSource) => eventSource.AnyEventRaised += (_, e) => { lock (collector) collector.Add(e); };
    public void Shutdown() { }
}

static class Inspector
{
    // Properties every inspection reports (SDK, toolset, restore and output facts).
    public static readonly string[] Facts =
    [
        "Configuration", "Platform", "TargetFramework", "TargetFrameworks", "TargetFrameworkIdentifier", "TargetFrameworkVersion",
        "TargetFrameworkMoniker", "TargetPlatformVersion", "OutputType", "PlatformTarget", "Prefer32Bit", "UsingMicrosoftNETSdk",
        "NETCoreSdkVersion", "NETCoreSdkRuntimeIdentifier", "BundledNETCoreAppPackageVersion", "MSBuildSDKsPath", "MSBuildVersion",
        "MSBuildToolsVersion", "MSBuildBinPath", "MSBuildExtensionsPath", "VisualStudioVersion", "MSBuildProjectExtensionsPath",
        "BaseIntermediateOutputPath", "ProjectAssetsFile", "RestoreProjectStyle", "NuGetPackageRoot", "RestoreSources",
        "ManagePackageVersionsCentrally", "DirectoryPackagesPropsPath", "DirectoryBuildPropsPath", "DirectoryBuildTargetsPath",
        "ImportDirectoryBuildProps", "ImportDirectoryBuildTargets", "ConfigurationType", "PlatformToolset", "PlatformToolsetVersion",
        "VCToolsVersion", "VCTargetsPath", "VCInstallDir", "WindowsTargetPlatformVersion", "WindowsSDKDir", "CLRSupport", "Language",
        "TargetPath", "LangVersion"
    ];

    static bool importEvents;

    // Makes the evaluator log ProjectImportedEventArgs (also for imports skipped by their condition), like the binary logger
    // does (Traits.EscapeHatches.LogProjectImports). Without it, the import chain lists the resolved imports only.
    [MethodImpl(MethodImplOptions.NoInlining)]
    static bool EnableImportEvents()
    {
        if (importEvents) return true;
        foreach (var assembly in new[] { typeof(ILogger).Assembly, typeof(Microsoft.Build.Evaluation.Project).Assembly })
        foreach (var name in new[] { "Microsoft.Build.Framework.Traits", "Microsoft.Build.Utilities.Traits", "Microsoft.Build.Shared.Traits" })
        {
            try
            {
                var traits = assembly.GetType(name);
                var flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
                var instance = traits?.GetProperty("Instance", flags)?.GetValue(null);
                if (instance == null) continue;
                var hatches = traits!.GetField("EscapeHatches", flags)?.GetValue(instance) ?? traits.GetProperty("EscapeHatches", flags)?.GetValue(instance);
                var field = hatches?.GetType().GetField("LogProjectImports", flags);
                if (field != null && !field.IsInitOnly)
                {
                    field.SetValue(hatches, true);
                    importEvents = true;
                }
                else if (hatches?.GetType().GetProperty("LogProjectImports", flags) is { CanWrite: true } property)
                {
                    property.SetValue(hatches, true);
                    importEvents = true;
                }
            }
            catch (Exception) { }
        }
        return importEvents;
    }

    public static string Hash(string text) => Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(text.ToLowerInvariant())))[..16];

    // Folder for the files of one project's diagnostics (evaluation and design-time logs), replaced on each run.
    public static string WorkFolder(string file, string kind)
    {
        var folder = Path.Combine(Path.GetTempPath(), "ms-diagnostics", Hash(file), kind);
        if (Directory.Exists(folder))
            try { Directory.Delete(folder, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        Directory.CreateDirectory(folder);
        return folder;
    }

    public static async Task<ProjectInspection> Inspect(string file, Dictionary<string, string> globals, bool full)
    {
        var language = global::Evaluation.LanguageOf(file);
        var native = language == "cpp" && await global::Evaluation.FindNativeMsBuild() != null;
        ProjectInspection? result = null;
        if (!native && Locator.Ready())
        {
            result = InProcess(file, globals, full);
            // Legacy projects that the .NET SDK cannot load are evaluated by Visual Studio MSBuild, like the project system does.
            if (result.Status == "failed" && !global::Evaluation.IsSdkStyle(file) && await global::Evaluation.FindNativeMsBuild() != null)
            {
                var fallback = await OutOfProcess(file, globals, full, true);
                fallback.Messages.InsertRange(0, result.Messages.Where(m => !fallback.Messages.Contains(m)));
                return fallback;
            }
            return result;
        }
        return await OutOfProcess(file, globals, full, native);
    }

    static Microsoft.Build.Evaluation.ProjectLoadSettings Settings(bool tolerant)
    {
        var settings = Microsoft.Build.Evaluation.ProjectLoadSettings.RecordDuplicateButNotCircularImports;
        if (tolerant)
            settings |= Microsoft.Build.Evaluation.ProjectLoadSettings.IgnoreMissingImports | Microsoft.Build.Evaluation.ProjectLoadSettings.IgnoreInvalidImports |
                Microsoft.Build.Evaluation.ProjectLoadSettings.IgnoreEmptyImports;
        return settings;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static ProjectInspection InProcess(string file, Dictionary<string, string> globals, bool full)
    {
        var inspection = new ProjectInspection { Project = file, Engine = "msbuild", MsBuild = Locator.Instance, Globals = new(globals, StringComparer.OrdinalIgnoreCase) };
        inspection.ImportEvents = EnableImportEvents();
        var collector = new EvaluationCollector(file);
        using var collection = new Microsoft.Build.Evaluation.ProjectCollection(globals, [new CollectorLogger(collector)],
            Microsoft.Build.Evaluation.ToolsetDefinitionLocations.Default);
        Microsoft.Build.Evaluation.Project? project = null;
        var watch = Stopwatch.StartNew();
        try
        {
            project = new Microsoft.Build.Evaluation.Project(file, globals, null, collection, Settings(false));
            inspection.EvaluationMs = watch.Elapsed.TotalMilliseconds;
        }
        catch (Microsoft.Build.Exceptions.InvalidProjectFileException error)
        {
            inspection.EvaluationMs = watch.Elapsed.TotalMilliseconds;
            Record(collector, error);
            try
            {
                collection.UnloadAllProjects();
                watch.Restart();
                project = new Microsoft.Build.Evaluation.Project(file, globals, null, collection, Settings(true));
                inspection.Status = "partial";
                inspection.EvaluationMs = watch.Elapsed.TotalMilliseconds;
            }
            catch (Microsoft.Build.Exceptions.InvalidProjectFileException second)
            {
                Record(collector, second);
                inspection.Status = "failed";
            }
        }
        lock (collector) inspection.Messages = [.. collector.Messages];
        if (project == null) return inspection;
        foreach (var name in Facts) inspection.Values[name] = project.GetPropertyValue(name);
        var sdks = new Dictionary<string, SdkEntry>(StringComparer.OrdinalIgnoreCase);
        var sdkOf = new Dictionary<string, (string? Name, string? Version)>(Solution.Paths);
        foreach (var import in project.ImportsIncludingDuplicates)
        {
            if (import.SdkResult is { } sdk && sdk.SdkReference?.Name is { } sdkName)
            {
                sdks.TryAdd(sdkName, new(sdkName, sdk.Version, sdk.Path));
                sdkOf.TryAdd(import.ImportedProject.FullPath, (sdkName, sdk.Version));
            }
        }
        inspection.Sdks = [.. sdks.Values];
        List<(string Importer, int Line, int Column, string Unexpanded, string? Imported, bool Ignored, string? Message)> events;
        lock (collector) events = [.. collector.Imports];
        if (events.Count == 0)
        {
            // Import events unavailable: the resolved imports (no skipped ones).
            foreach (var import in project.ImportsIncludingDuplicates)
            {
                var element = import.ImportingElement;
                events.Add((element.ContainingProject.FullPath, element.Location.Line, element.Location.Column,
                    element.Project, import.ImportedProject.FullPath, false, null));
            }
        }
        inspection.Imports = Tree(file, events, sdkOf);
        foreach (var import in inspection.Imports)
            if (import.Sdk != null && import.Status == "imported" && sdks.TryAdd(import.Sdk, new(import.Sdk, import.SdkVersion, SdkFolder(import.File, import.Sdk))))
                inspection.Sdks.Add(sdks[import.Sdk]);
        if (full) Details(project, inspection);
        collection.UnloadAllProjects();
        return inspection;
    }

    static void Record(EvaluationCollector collector, Microsoft.Build.Exceptions.InvalidProjectFileException error)
    {
        lock (collector)
            collector.Add(new DiagnosticMessage("error", error.ErrorCode, error.BaseMessage, error.ProjectFile, error.LineNumber, error.ColumnNumber));
    }

    static Location? At(Microsoft.Build.Construction.ElementLocation? location) =>
        location == null || string.IsNullOrEmpty(location.File) ? null : new(location.File, location.Line, location.Column);

    static string? Condition(Microsoft.Build.Construction.ProjectElement? element)
    {
        var parts = new List<string>();
        for (var current = element; current != null && current is not Microsoft.Build.Construction.ProjectRootElement; current = current.Parent)
            if (!string.IsNullOrWhiteSpace(current.Condition)) parts.Insert(0, current.Condition.Trim());
        return parts.Count == 0 ? null : string.Join(" and ", parts);
    }

    // Properties, items, item definitions and targets of an in-process evaluation (Design-Time Build Inspector).
    static void Details(Microsoft.Build.Evaluation.Project project, ProjectInspection inspection)
    {
        var properties = new List<PropertyEntry>();
        foreach (var property in project.Properties)
        {
            var kind = property.IsGlobalProperty ? "global" : property.IsEnvironmentProperty ? "environment" : property.IsReservedProperty ? "reserved"
                : property.IsImported ? "imported" : "project";
            List<PropertyStep>? history = null;
            for (var previous = property.Predecessor; previous != null && (history?.Count ?? 0) < 20; previous = previous.Predecessor)
                (history ??= []).Add(new(previous.UnevaluatedValue, At(previous.Xml?.Location)));
            properties.Add(new(property.Name, property.EvaluatedValue, property.Xml == null ? null : property.UnevaluatedValue, kind,
                At(property.Xml?.Location), Condition(property.Xml), history));
        }
        inspection.Properties = [.. properties.OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase)];
        var items = new List<ItemEntry>();
        foreach (var group in project.Items.GroupBy(i => i.ItemType, StringComparer.OrdinalIgnoreCase))
        foreach (var item in group.Take(2000))
        {
            var metadata = item.Metadata.Select(m => new MetadataEntry(m.Name, m.EvaluatedValue, m.UnevaluatedValue, At(m.Xml?.Location))).ToList();
            items.Add(new(item.ItemType, item.EvaluatedInclude, item.UnevaluatedInclude, item.IsImported, At(item.Xml?.Location), metadata));
        }
        inspection.Items = items;
        inspection.Definitions = project.ItemDefinitions.Select(d => new DefinitionEntry(d.Key,
            d.Value.Metadata.Select(m => new MetadataEntry(m.Name, m.EvaluatedValue, m.UnevaluatedValue, At(m.Xml?.Location))).ToList()))
            .OrderBy(d => d.Type, StringComparer.OrdinalIgnoreCase).ToList();
        inspection.Targets = project.Targets.Values.Select(t => new TargetEntry(t.Name, Empty(t.DependsOnTargets), Empty(t.BeforeTargets),
            Empty(t.AfterTargets), Empty(t.Condition), Empty(t.Inputs), Empty(t.Outputs), Empty(t.Returns),
            t.Location == null ? null : new(t.FullPath, t.Location.Line, t.Location.Column), t.Tasks.Select(task => task.Name).ToList())).ToList();
    }

    static string? Empty(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    // Import tree from the import events in evaluation order: each import hangs under the latest import of its importing file.
    static List<ImportEntry> Tree(string file, List<(string Importer, int Line, int Column, string Unexpanded, string? Imported, bool Ignored, string? Message)> events,
        Dictionary<string, (string? Name, string? Version)> sdkOf)
    {
        var result = new List<ImportEntry> { new(0, -1, file, Path.GetFileName(file), null, 0, 0, null, "project", null, false, null, null) };
        var latest = new Dictionary<string, int>(Solution.Paths) { [file] = 0 };
        var documents = new Dictionary<string, XDocument?>(Solution.Paths);
        foreach (var e in events)
        {
            var parent = latest.GetValueOrDefault(e.Importer);
            var (condition, isImplicit, sdkAttribute) = Element(documents, e.Importer, e.Line, e.Column);
            var ignored = e.Ignored || e.Imported == null;
            var status = !ignored ? "imported"
                : e.Imported != null ? "missing"
                : condition != null ? "condition"
                : e.Unexpanded.Contains('*') || e.Unexpanded.Contains('?') ? "noMatch" : "empty";
            var (sdk, version) = e.Imported != null && sdkOf.TryGetValue(e.Imported, out var known) ? known : SdkFromPath(e.Imported);
            if (sdk == null && sdkAttribute != null) sdk = sdkAttribute;
            var entry = new ImportEntry(result.Count, parent, e.Imported, e.Unexpanded, e.Importer, e.Line, e.Column, condition, status,
                ignored ? e.Message : null, isImplicit, sdk, version);
            result.Add(entry);
            if (!ignored) latest[e.Imported!] = entry.Id;
        }
        return result;
    }

    // Condition (with the enclosing ImportGroup condition) of the <Import> at line:column, and whether it is an implicit SDK import.
    static (string? Condition, bool Implicit, string? Sdk) Element(Dictionary<string, XDocument?> documents, string file, int line, int column)
    {
        if (!documents.TryGetValue(file, out var document))
        {
            try { document = XDocument.Load(file, LoadOptions.SetLineInfo); }
            catch (Exception) { document = null; }
            documents[file] = document;
        }
        if (document?.Root == null) return (null, false, null);
        var candidates = document.Root.DescendantsAndSelf().Where(e => ((IXmlLineInfo)e).LineNumber == line).ToList();
        var element = candidates.OrderBy(e => Math.Abs(((IXmlLineInfo)e).LinePosition - column)).FirstOrDefault();
        if (element == null) return (null, false, null);
        if (element.Name.LocalName != "Import")
            return (null, true, element.Attribute("Sdk")?.Value ?? element.Attribute("Name")?.Value);
        var parts = new List<string>();
        if (element.Parent?.Name.LocalName == "ImportGroup" && element.Parent.Attribute("Condition")?.Value is { Length: > 0 } group) parts.Add(group.Trim());
        if (element.Attribute("Condition")?.Value is { Length: > 0 } own) parts.Add(own.Trim());
        return (parts.Count == 0 ? null : string.Join(" and ", parts), false, element.Attribute("Sdk")?.Value);
    }

    // Folder of an SDK ("...\Sdks\Microsoft.NET.Sdk" or the NuGet package folder) from one of its imported files.
    static string? SdkFolder(string? file, string sdk)
    {
        if (file == null) return null;
        var index = file.LastIndexOf(Path.DirectorySeparatorChar + sdk + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        return index < 0 ? null : file[..(index + sdk.Length + 1)];
    }

    // "...\sdk\<version>\Sdks\<name>\Sdk\Sdk.props" (.NET SDK) or "...\<name>\<version>\Sdk\Sdk.props" (NuGet SDK).
    static (string? Name, string? Version) SdkFromPath(string? path)
    {
        if (path == null) return (null, null);
        var parts = path.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        for (var i = parts.Length - 2; i >= 2; i--)
        {
            if (!parts[i].Equals("Sdk", StringComparison.OrdinalIgnoreCase)) continue;
            if (parts[i - 2].Equals("Sdks", StringComparison.OrdinalIgnoreCase))
            {
                var version = i >= 3 && parts[i - 3].Length > 0 && char.IsDigit(parts[i - 3][0]) ? parts[i - 3] : null;
                return (parts[i - 1], version);
            }
            if (parts[i - 1].Length > 0 && char.IsDigit(parts[i - 1][0])) return (parts[i - 2], parts[i - 1]);
        }
        return (null, null);
    }

    // Visual Studio MSBuild (or dotnet msbuild) evaluation: -targets lists the targets without building, -bl records the
    // evaluation (imports, properties, items, errors), replayed in-process.
    static async Task<ProjectInspection> OutOfProcess(string file, Dictionary<string, string> globals, bool full, bool native)
    {
        var exe = native ? await global::Evaluation.NativeMsBuildFor(file) : Environment.ProcessPath!;
        var inspection = new ProjectInspection
        {
            Project = file, Engine = native ? "native" : "msbuild", MsBuild = native ? exe : "dotnet msbuild",
            Globals = new(globals, StringComparer.OrdinalIgnoreCase), ImportEvents = true
        };
        var folder = WorkFolder(file, "evaluation");
        var log = Path.Combine(folder, "evaluation.binlog");
        var targetsFile = Path.Combine(folder, "targets.txt");
        var start = new ProcessStartInfo(exe) { WorkingDirectory = Path.GetDirectoryName(file)! };
        if (!native) start.ArgumentList.Add("msbuild");
        start.ArgumentList.Add(file);
        start.ArgumentList.Add("-nologo");
        start.ArgumentList.Add("-noAutoResponse");
        foreach (var (name, value) in globals) start.Property(name, value);
        start.ArgumentList.Add("-targets:" + targetsFile);
        start.ArgumentList.Add("-bl:" + log);
        var run = await DiagnosticEnvironment.Capture(start, 300);
        var collector = new EvaluationCollector(file);
        if (File.Exists(log) && Locator.Ready())
        {
            try { ReplayInto(collector, log); }
            catch (Exception error) { collector.Add(new DiagnosticMessage("warning", null, L.T("The evaluation log could not be read: {0}", error.Message), log, 0, 0)); }
            inspection.Log = log;
        }
        foreach (var message in DiagnosticEnvironment.ParseMessages(run.Output + "\n" + run.Errors)) collector.Add(message);
        inspection.Messages = collector.Messages;
        inspection.EvaluationMs = collector.Finished > collector.Started && collector.Started != default
            ? (collector.Finished - collector.Started).TotalMilliseconds : run.Milliseconds;
        inspection.Status = run.ExitCode == 0 ? "loaded" : collector.Properties != null ? "partial" : "failed";
        if (run.ExitCode != 0 && inspection.Messages.Count == 0)
            inspection.Messages.Add(new("error", null, (run.Errors + "\n" + run.Output).Trim() is { Length: > 0 } text ? text : L.T("MSBuild exited with code {0}.", run.ExitCode), file, 0, 0));
        var values = (collector.Properties ?? []).GroupBy(p => p.Key, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.Last().Value, StringComparer.OrdinalIgnoreCase);
        foreach (var name in Facts) inspection.Values[name] = values.GetValueOrDefault(name) ?? "";
        inspection.Imports = Tree(file, collector.Imports, new(Solution.Paths));
        inspection.Sdks = inspection.Imports.Where(i => i.Sdk != null && i.Status == "imported").GroupBy(i => i.Sdk!, StringComparer.OrdinalIgnoreCase)
            .Select(g => new SdkEntry(g.Key, g.First().SdkVersion, SdkFolder(g.First().File, g.Key))).ToList();
        if (full)
        {
            var reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var environment = Environment.GetEnvironmentVariables().Keys.Cast<object>().Select(k => k.ToString() ?? "").ToHashSet(StringComparer.OrdinalIgnoreCase);
            inspection.Properties = values.OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase).Select(p => new PropertyEntry(p.Key, p.Value, null,
                globals.ContainsKey(p.Key) ? "global" : p.Key.StartsWith("MSBuild", StringComparison.OrdinalIgnoreCase) && !p.Key.StartsWith("MSBuildExtensions", StringComparison.OrdinalIgnoreCase) ? "reserved"
                : environment.Contains(p.Key) ? "environment" : "project", null, null, null)).ToList();
            inspection.Items = (collector.Items ?? []).GroupBy(i => i.Type, StringComparer.OrdinalIgnoreCase).SelectMany(g => g.Take(2000))
                .Select(i => new ItemEntry(i.Type, i.Include, null, false, null, i.Metadata.Select(m => new MetadataEntry(m.Key, m.Value, null, null)).ToList())).ToList();
            inspection.Definitions = [];
            inspection.Targets = TargetsFromXml(file, inspection.Imports, File.Exists(targetsFile) ? File.ReadAllLines(targetsFile) : []);
        }
        return inspection;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void ReplayInto(EvaluationCollector collector, string log)
    {
        var source = new Microsoft.Build.Logging.BinaryLogReplayEventSource();
        source.GetType().GetProperty("AllowForwardCompatibility")?.SetValue(source, true);
        source.AnyEventRaised += (_, e) => collector.Add(e);
        source.Replay(log, CancellationToken.None);
    }

    // Target names that "Run MSBuild Target..." offers, listed by MSBuild's -targets switch (evaluation only, no build) with
    // the engine and global properties of the project's builds.
    public static async Task<string[]> TargetNames(string file, Dictionary<string, string> globals)
    {
        var native = await global::Evaluation.UsesNativeMsBuild(file);
        var start = new ProcessStartInfo(native ? await global::Evaluation.NativeMsBuildFor(file) : Environment.ProcessPath!)
        {
            WorkingDirectory = Path.GetDirectoryName(file)!
        };
        if (!native) start.ArgumentList.Add("msbuild");
        start.ArgumentList.Add(file);
        start.ArgumentList.Add("-nologo");
        start.ArgumentList.Add("-noAutoResponse");
        foreach (var (name, value) in globals) start.Property(name, value);
        var list = Path.GetTempFileName();
        try
        {
            start.ArgumentList.Add("-targets:" + list);
            var run = await DiagnosticEnvironment.Capture(start, 120);
            var names = File.ReadAllLines(list).Select(n => n.Trim()).Where(n => n.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (run.ExitCode != 0 || names.Length == 0)
                throw new InvalidOperationException(DiagnosticEnvironment.ParseMessages(run.Output + "\n" + run.Errors).FirstOrDefault(m => m.Severity == "error")?.Message
                    ?? L.T("MSBuild exited with code {0}.", run.ExitCode));
            return names;
        }
        finally { File.Delete(list); }
    }

    // Target definitions read from the project and its imports in evaluation order (the last definition wins, like MSBuild).
    static List<TargetEntry> TargetsFromXml(string file, List<ImportEntry> imports, string[] names)
    {
        var definitions = new Dictionary<string, TargetEntry>(StringComparer.OrdinalIgnoreCase);
        var files = new List<string> { file };
        files.AddRange(imports.Where(i => i.Status == "imported" && i.File != null).Select(i => i.File!));
        // The project's own targets come after the imports placed at its top (Sdk.props) and before the bottom ones:
        // evaluation order is approximated by the import order, then the project file.
        files.Remove(file);
        files.Add(file);
        foreach (var path in files.Distinct(Solution.Paths))
        {
            XDocument document;
            try { document = XDocument.Load(path, LoadOptions.SetLineInfo); }
            catch (Exception) { continue; }
            foreach (var target in document.Root?.Elements().Where(e => e.Name.LocalName == "Target") ?? [])
            {
                var name = target.Attribute("Name")?.Value;
                if (string.IsNullOrEmpty(name)) continue;
                string? Attribute(string attribute) => Empty(target.Attribute(attribute)?.Value);
                var info = (IXmlLineInfo)target;
                definitions[name] = new(name, Attribute("DependsOnTargets"), Attribute("BeforeTargets"), Attribute("AfterTargets"), Attribute("Condition"),
                    Attribute("Inputs"), Attribute("Outputs"), Attribute("Returns"), new(path, info.LineNumber, info.LinePosition),
                    target.Elements().Select(e => e.Name.LocalName).Where(n => n is not ("PropertyGroup" or "ItemGroup" or "OnError")).ToList());
            }
        }
        var result = new List<TargetEntry>();
        foreach (var name in names.Select(n => n.Trim()).Where(n => n.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase))
            result.Add(definitions.GetValueOrDefault(name) ?? new(name, null, null, null, null, null, null, null, null, []));
        if (result.Count == 0) result.AddRange(definitions.Values);
        return result;
    }
}
