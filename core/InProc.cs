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

    // True when in-process evaluation is available. False when it is disabled (MS_INPROC=0) or no SDK was found;
    // evaluation then falls back to the MSBuild command line. The result is computed once.
    public static bool Ready()
    {
        lock (gate)
        {
            if (ready == null)
            {
                try
                {
                    if (Environment.GetEnvironmentVariable("MS_INPROC") != "0" && !MSBuildLocator.IsRegistered)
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

    // Evaluations of one request that loops over the projects of a solution (dependency graph, configurations of every
    // project). The tracked files are checked once, before the first evaluation, and MSBuild shares one evaluation
    // context: SDK resolutions, file existence checks and glob results are cached until the batch ends.
    sealed class Scope : IDisposable
    {
        // Microsoft.Build.Evaluation.Context.EvaluationContext, created by the first in-process evaluation.
        public object? Context;
        public bool Checked;
        public void Dispose() => current.Value = null;
    }

    sealed class Nested : IDisposable
    {
        public static readonly Nested Instance = new();
        public void Dispose() { }
    }

    // Async-local: concurrent requests keep evaluating with fresh caches.
    static readonly AsyncLocal<Scope?> current = new();

    // Starts a batch for the calling request until disposed (synchronous so that the async-local value flows to the
    // evaluations awaited by the caller). Inside a batch, it returns a no-op so that the outer batch continues.
    public static IDisposable Batch()
    {
        if (current.Value != null) return Nested.Instance;
        var scope = new Scope();
        current.Value = scope;
        return scope;
    }

    static (DateTime, long) Stamp(string file)
    {
        var info = new FileInfo(file);
        return info.Exists ? (info.LastWriteTimeUtc, info.Length) : (DateTime.MinValue, -1);
    }

    public static async Task<RawEvaluation> Evaluate(string file, IDictionary<string, string> globals,
        IEnumerable<string> properties, IEnumerable<string> items, IEnumerable<string> metadata)
    {
        await gate.WaitAsync();
        try
        {
            for (var attempt = 1; ; attempt++)
            {
                try { return Load(file, globals, properties, items, metadata); }
                // A project file being replaced (Changes.Write, an editor saving it) is locked for a moment, or missing for
                // an instant while File.Replace swaps it: retried like the helper's own reads and writes.
                catch (Exception error) when ((attempt < 30 && Locked(error)) || (attempt < 5 && Replaced(error, file))) { Thread.Sleep(100); }
            }
        }
        finally { gate.Release(); }
    }

    // Sharing or lock violation, possibly wrapped by MSBuild (InvalidProjectFileException).
    static bool Locked(Exception? error)
    {
        for (; error != null; error = error.InnerException)
            if (error is IOException && (error.HResult & 0xFFFF) is 32 or 33) return true;
        return false;
    }

    // The project file itself not found, possibly wrapped by MSBuild ("The project file could not be loaded. Could not
    // find file"): seen while the file is replaced. Missing projects are reported before the evaluation.
    static bool Replaced(Exception? error, string file)
    {
        for (; error != null; error = error.InnerException)
            if (error is FileNotFoundException { FileName: { } name } && Solution.Paths.Equals(Path.GetFullPath(name), Path.GetFullPath(file))) return true;
        return false;
    }

    // Runs MSBuild object model work of a feature (with its own ProjectCollection) while no other in-process evaluation
    // runs. The Locator must be ready.
    public static async Task<T> Exclusive<T>(Func<T> work)
    {
        await gate.WaitAsync();
        try { return work(); }
        finally { gate.Release(); }
    }

    // Evaluates `file` with the given global properties and returns the requested properties and the items of the
    // requested types, with FullPath, DefiningProjectFullPath and the requested metadata (when not empty).
    static RawEvaluation Load(string file, IDictionary<string, string> globals,
        IEnumerable<string> properties, IEnumerable<string> items, IEnumerable<string> metadata)
    {
        var projects = (Microsoft.Build.Evaluation.ProjectCollection)(collection ??= new Microsoft.Build.Evaluation.ProjectCollection());
        var started = DateTime.UtcNow;
        var batch = current.Value;
        // The XML cache is not refreshed from disk automatically: drop it after our own writes or when a tracked file changed.
        if (stale || batch?.Checked != true && stamps.Any(entry => Stamp(entry.Key) != entry.Value))
        {
            stale = false;
            projects.UnloadAllProjects();
            stamps.Clear();
            // The cached file existence checks and globs of the batch may be outdated too.
            if (batch != null) batch.Context = null;
        }
        if (batch != null) batch.Checked = true;
        var project = Microsoft.Build.Evaluation.Project.FromFile(file, new Microsoft.Build.Definition.ProjectOptions
        {
            GlobalProperties = globals,
            ProjectCollection = projects,
            // Elements whose condition is false are only needed by ItemsIgnoringCondition and ConditionedProperties, which
            // are not read here; skipping them avoids expanding their globs.
            LoadSettings = Microsoft.Build.Evaluation.ProjectLoadSettings.DoNotEvaluateElementsWithFalseCondition,
            EvaluationContext = batch == null ? null : (Microsoft.Build.Evaluation.Context.EvaluationContext)(batch.Context ??=
                Microsoft.Build.Evaluation.Context.EvaluationContext.Create(Microsoft.Build.Evaluation.Context.EvaluationContext.SharingPolicy.Shared))
        });
        var xml = new List<Microsoft.Build.Construction.ProjectRootElement> { project.Xml };
        try
        {
            xml.AddRange(project.Imports.Select(import => import.ImportedProject));
            var result = new RawEvaluation();
            result.Imports.AddRange(xml.Select(element => element.FullPath).Where(path => !string.IsNullOrEmpty(path)).Distinct(Solution.Paths));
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
                // A tracked file that changed while its XML was cached (inside a batch, files are not checked before each
                // evaluation; a tool may also restore an older time) may have been evaluated with its old content:
                // everything is reloaded before the next evaluation.
                if (stamps.TryGetValue(element.FullPath, out var known) && known != stamp) stale = true;
                stamps[element.FullPath] = stamp;
                // A file written during the evaluation may have been read before the write, and its new stamp would hide
                // the change: its XML is dropped from the cache so that the next evaluation reads it again.
                if (stamp.Item1 >= started - Granularity) projects.UnloadProject(element);
            }
        }
    }
}
