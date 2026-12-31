using Microsoft.Build.Locator;

// Registers the MSBuild of the .NET SDK once so that projects can be evaluated in-process.
// Microsoft.Build types must not be touched before MSBuildLocator registration.
static class Locator
{
    static readonly object gate = new();
    static bool? ready;
    // Description of the registered MSBuild, shown in the tools report.
    public static string? Instance { get; private set; }
    // Solution folder, used to resolve the SDK (global.json) like the CLI does.
    public static string? Root { get; set; }

    // True when in-process evaluation is available. False when it is disabled (DRLOVE_INPROC=0) or no SDK was found;
    // evaluation then falls back to the MSBuild command line. The result is computed once.
    public static bool Ready()
    {
        lock (gate)
        {
            if (ready == null)
            {
                try
                {
                    if (Environment.GetEnvironmentVariable("DRLOVE_INPROC") != "0" && !MSBuildLocator.IsRegistered)
                    {
                        // Resolve the SDK like the CLI would from the solution folder, including global.json.
                        var instance = MSBuildLocator.QueryVisualStudioInstances(new VisualStudioInstanceQueryOptions
                        {
                            DiscoveryTypes = DiscoveryType.DotNetSdk,
                            WorkingDirectory = Root ?? Environment.CurrentDirectory
                        }).FirstOrDefault();
                        if (instance != null)
                        {
                            MSBuildLocator.RegisterInstance(instance);
                            Instance = $"MSBuild {instance.Version} ({instance.MSBuildPath})";
                        }
                    }
                    ready = MSBuildLocator.IsRegistered;
                }
                catch (Exception) { ready = false; }
            }
            return ready.Value;
        }
    }
}

// In-process MSBuild evaluation sharing one ProjectCollection, so that the parsed XML of common imports is reused.
static class InProc
{
    // Typed as object so that this class can be loaded before Microsoft.Build is registered by Locator.
    static object? collection;
    static volatile bool stale;
    // Timestamp and size of every evaluated project and import, to detect files changed outside the extension.
    static readonly Dictionary<string, (DateTime, long)> stamps = new(Solution.Paths);
    // ProjectCollection is not thread-safe: evaluations run one at a time.
    static readonly SemaphoreSlim gate = new(1, 1);

    // File times can be as coarse as 2 seconds (FAT): a file whose time is not older than this before an evaluation
    // started may have been written while the evaluation read it.
    static readonly TimeSpan Granularity = TimeSpan.FromSeconds(2);

    // Called after the extension writes files so that the next evaluation reloads them from disk.
    public static void Invalidate() => stale = true;

    static (DateTime, long) Stamp(string file)
    {
        var info = new FileInfo(file);
        return info.Exists ? (info.LastWriteTimeUtc, info.Length) : (DateTime.MinValue, -1);
    }

    public static async Task<RawEvaluation> Evaluate(string file, IDictionary<string, string> globals,
        IEnumerable<string> properties, IEnumerable<string> items, IEnumerable<string> metadata)
    {
        await gate.WaitAsync();
        try { return Load(file, globals, properties, items, metadata); }
        finally { gate.Release(); }
    }

    // Evaluates `file` with the given global properties and returns the requested properties and the items of the
    // requested types, with FullPath, DefiningProjectFullPath and the requested metadata (when not empty).
    static RawEvaluation Load(string file, IDictionary<string, string> globals,
        IEnumerable<string> properties, IEnumerable<string> items, IEnumerable<string> metadata)
    {
        var projects = (Microsoft.Build.Evaluation.ProjectCollection)(collection ??= new Microsoft.Build.Evaluation.ProjectCollection());
        var started = DateTime.UtcNow;
        // The XML cache is not refreshed from disk automatically: drop it after our own writes or when a tracked file changed.
        if (stale || stamps.Any(entry => Stamp(entry.Key) != entry.Value))
        {
            stale = false;
            projects.UnloadAllProjects();
            stamps.Clear();
        }
        var project = new Microsoft.Build.Evaluation.Project(file, globals, null, projects);
        var xml = new List<Microsoft.Build.Construction.ProjectRootElement> { project.Xml };
        try
        {
            xml.AddRange(project.Imports.Select(import => import.ImportedProject));
            var result = new RawEvaluation();
            foreach (var name in properties) result.Properties[name] = project.GetPropertyValue(name);
            foreach (var type in items)
            foreach (var item in project.GetItems(type))
            {
                var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                {
                    ["FullPath"] = item.GetMetadataValue("FullPath"),
                    ["DefiningProjectFullPath"] = item.GetMetadataValue("DefiningProjectFullPath")
                };
                foreach (var name in metadata)
                    if (item.GetMetadataValue(name) is { Length: > 0 } value) values[name] = value;
                result.Items.Add(new(type, item.EvaluatedInclude, values));
            }
            return result;
        }
        finally
        {
            projects.UnloadProject(project);
            foreach (var element in xml)
            {
                var stamp = Stamp(element.FullPath);
                stamps[element.FullPath] = stamp;
                // A file written during the evaluation may have been read before the write, and its new stamp would hide
                // the change: its XML is dropped from the cache so that the next evaluation reads it again.
                if (stamp.Item1 >= started - Granularity) projects.UnloadProject(element);
            }
        }
    }
}
