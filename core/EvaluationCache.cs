using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

// Persistent MSBuild evaluation cache (large solutions): the results of Evaluation.Raw are kept in memory and in the
// folder given by the extension (MS_CACHE), so that later requests and later sessions reuse them while nothing they
// depend on changed. An entry is valid when the same helper and MSBuild (.NET SDK or Visual Studio) evaluated it and
// these stamps (time and size) are unchanged:
// - the project and its imports outside the MSBuild installation and the NuGet package folder (their files are covered
//   by the MSBuild instance and the package versions); the .user file and the Directory.Build.props/.targets and
//   Directory.Packages.props files MSBuild looks for in the parent folders, present or not;
// - the folders searched by globs and wildcard imports: the project folder tree (build output, package, hidden and
//   version control folders excepted), the folders of imports and of items located outside it. A file added, removed
//   or renamed changes the time of its folder.
// Entries whose files changed less than two seconds before the evaluation are not kept: the evaluation may have read
// them before the change, and file times can be that coarse.
static class EvaluationCache
{
    sealed class Entry
    {
        public string Engine { get; set; } = "";
        public string Instance { get; set; } = "";
        public Dictionary<string, string> Properties { get; set; } = [];
        public List<RawItem> Items { get; set; } = [];
        public List<string> Imports { get; set; } = [];
        public List<Stamp> Files { get; set; } = [];
        public List<Stamp> Folders { get; set; } = [];
    }

    // Time (UTC ticks) and size of a file, -1 when it does not exist; folders have a size of 0.
    public sealed record Stamp(string Path, long Time, long Length);

    // Properties read with every cached evaluation: the installation folders whose files are not stamped, and the build
    // output folders left out of the project folder tree.
    public static readonly string[] Properties = [
        "MSBuildExtensionsPath", "MSBuildToolsPath", "MSBuildSDKsPath", "NetCoreRoot", "NuGetPackageRoot", "VCTargetsPath",
        "BaseOutputPath", "BaseIntermediateOutputPath", "OutputPath", "IntermediateOutputPath", "OutDir", "IntDir",
        "MSBuildProjectExtensionsPath"
    ];
    static readonly string[] NamedImports = ["Directory.Build.props", "Directory.Build.targets", "Directory.Packages.props"];
    static readonly HashSet<string> Skipped = new(StringComparer.OrdinalIgnoreCase) { "bin", "obj", ".vs", ".git", "node_modules", "packages" };
    static readonly TimeSpan Granularity = TimeSpan.FromSeconds(2);
    // The folder keeps at most this many entries and bytes (least recently used removed first, down to three quarters);
    // each process keeps the last entries it used in memory.
    const int Limit = 20000;
    const long SizeLimit = 512L * 1024 * 1024;
    const int MemoryLimit = 256;
    const int FolderLimit = 5000;

    static readonly string? root = Environment.GetEnvironmentVariable("MS_CACHE") is { Length: > 0 } value ? Path.GetFullPath(value) : null;
    static readonly ConcurrentDictionary<string, Entry> memory = new(StringComparer.Ordinal);
    static readonly string helper = typeof(EvaluationCache).Assembly.ManifestModule.ModuleVersionId.ToString("N");
    static int pruned;
    static int generation;

    public static bool Enabled => root != null;
    // Incremented by Forget: evaluations that started before it are not kept (Reload Solution during an evaluation).
    public static int Generation => Volatile.Read(ref generation);

    static string Hash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text)))[..32];
    static string Normalize(string file) => OperatingSystem.IsWindows() ? Path.GetFullPath(file).ToUpperInvariant() : Path.GetFullPath(file);
    static string Folder(string file) => Hash(Normalize(file))[..16];

    // Key of an evaluation: the helper build, the project file, its global properties and the requested values.
    public static string Key(string file, IDictionary<string, string> globals, IEnumerable<string> properties, IEnumerable<string> items,
        IEnumerable<string> metadata)
    {
        var text = new StringBuilder(helper).Append('\n').Append(Normalize(file)).Append('\n');
        foreach (var (name, value) in globals.OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase))
            text.Append(name.ToUpperInvariant()).Append('=').Append(value).Append('\n');
        text.Append(string.Join(";", properties)).Append('\n').Append(string.Join(";", items)).Append('\n').Append(string.Join(";", metadata));
        return $"{Folder(file)}/{Hash(text.ToString())}";
    }

    // MSBuild that evaluates the project with this engine ("msbuild": the .NET SDK in process; "native": Visual Studio),
    // or null when it is not available.
    public static async Task<string?> Instance(string engine, string file)
    {
        if (engine == "msbuild") return Locator.Ready() ? Locator.Instance : null;
        if (await Evaluation.FindNativeMsBuild() == null) return null;
        return natives.GetOrAdd(await Evaluation.NativeMsBuildFor(file), exe =>
        {
            var info = new FileInfo(exe);
            return info.Exists ? $"{exe}|{FileVersionInfo.GetVersionInfo(exe).FileVersion}|{info.LastWriteTimeUtc.Ticks}" : null;
        });
    }

    static readonly ConcurrentDictionary<string, string?> natives = new(Solution.Paths);

    // Cached evaluation for `key`, when still valid.
    public static async Task<(RawEvaluation Raw, string Engine)?> Get(string key, string file)
    {
        if (root == null) return null;
        var path = Path.Combine(root, key + ".json");
        var loaded = false;
        if (!memory.TryGetValue(key, out var entry))
        {
            try
            {
                if (!File.Exists(path)) return null;
                entry = JsonSerializer.Deserialize<Entry>(await File.ReadAllBytesAsync(path), Host.Options);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return null; }
            if (entry == null) return null;
            loaded = true;
        }
        if (entry.Instance != await Instance(entry.Engine, file) || entry.Files.Any(s => StampFile(s.Path) != s) ||
            entry.Folders.Any(s => StampFolder(s.Path) != s))
        {
            memory.TryRemove(key, out _);
            return null;
        }
        Remember(key, entry);
        // Used entries are the last ones pruned.
        if (loaded)
        {
            try { File.SetLastWriteTimeUtc(path, DateTime.UtcNow); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        var raw = new RawEvaluation { Cached = true };
        foreach (var (name, value) in entry.Properties) raw.Properties[name] = value;
        foreach (var item in entry.Items)
            raw.Items.Add(item with { Metadata = new Dictionary<string, string>(item.Metadata, StringComparer.OrdinalIgnoreCase) });
        raw.Imports.AddRange(entry.Imports);
        return (raw, entry.Engine);
    }

    // Keeps an evaluation that started at `started` (UTC) in `generation`, unless a file it depends on changed too recently
    // or Forget was called since.
    public static async Task Put(string key, string file, RawEvaluation raw, string engine, DateTime started, int generation)
    {
        if (root == null || raw.Imports.Count == 0 || await Instance(engine, file) is not { } instance) return;
        var stamps = Stamps(file, raw);
        if (stamps == null) return;
        var (files, folders) = stamps.Value;
        var limit = (started - Granularity).Ticks;
        if (files.Any(s => s.Time >= limit) || folders.Any(s => s.Time >= limit)) return;
        var entry = new Entry
        {
            Engine = engine, Instance = instance, Properties = new(raw.Properties), Items = raw.Items, Imports = raw.Imports,
            Files = files, Folders = folders
        };
        if (generation != Generation) return;
        Remember(key, entry);
        var path = Path.Combine(root, key + ".json");
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            await File.WriteAllBytesAsync(temporary, JsonSerializer.SerializeToUtf8Bytes(entry, Host.Options));
            File.Move(temporary, path, overwrite: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        if (generation != Generation)
        {
            memory.TryRemove(key, out _);
            try { File.Delete(path); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        if (Interlocked.Exchange(ref pruned, 1) == 0) _ = Task.Run(Prune);
    }

    // Reload Solution: the next evaluations of these projects run MSBuild again.
    public static int Forget(IEnumerable<string> projects)
    {
        Interlocked.Increment(ref generation);
        var count = 0;
        foreach (var project in projects)
        foreach (var file in new[] { project, Target(project) }.Distinct(Solution.Paths))
        {
            var folder = Folder(file);
            foreach (var key in memory.Keys.Where(k => k.StartsWith(folder + "/", StringComparison.Ordinal)))
                if (memory.TryRemove(key, out _)) count++;
            if (root == null) continue;
            try
            {
                var path = Path.Combine(root, folder);
                if (Directory.Exists(path))
                {
                    count += Directory.GetFiles(path, "*.json").Length;
                    Directory.Delete(path, recursive: true);
                }
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return count;
    }

    static void Remember(string key, Entry entry)
    {
        if (memory.Count >= MemoryLimit && !memory.ContainsKey(key)) memory.Clear();
        memory[key] = entry;
    }

    // Removes the least recently used entries when the folder holds more entries or bytes than the limits, and the
    // temporary files of writes that did not finish.
    static void Prune()
    {
        try
        {
            var folder = new DirectoryInfo(root!);
            if (!folder.Exists) return;
            var expired = DateTime.UtcNow.AddHours(-1);
            foreach (var temporary in folder.EnumerateFiles("*.tmp", SearchOption.AllDirectories).Where(f => f.LastWriteTimeUtc < expired))
            {
                try { temporary.Delete(); } catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
            }
            var entries = folder.EnumerateFiles("*.json", SearchOption.AllDirectories).ToList();
            var (count, size) = (entries.Count, entries.Sum(e => e.Length));
            if (count <= Limit && size <= SizeLimit) return;
            foreach (var entry in entries.OrderBy(e => e.LastWriteTimeUtc))
            {
                if (count <= Limit * 3 / 4 && size <= SizeLimit * 3 / 4) break;
                try
                {
                    entry.Delete();
                    count--;
                    size -= entry.Length;
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    public static Stamp StampFile(string path)
    {
        var info = new FileInfo(path);
        return info.Exists ? new(path, info.LastWriteTimeUtc.Ticks, info.Length) : new(path, -1, -1);
    }

    static Stamp StampFolder(string path)
    {
        var info = new DirectoryInfo(path);
        return info.Exists ? new(path, info.LastWriteTimeUtc.Ticks, 0) : new(path, -1, -1);
    }

    static bool Under(string path, string folder) =>
        path.StartsWith(Path.TrimEndingDirectorySeparator(folder) + Path.DirectorySeparatorChar,
            OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);

    // Imported files outside the MSBuild installation and the NuGet package folder: the project's own imports.
    public static IEnumerable<string> UserImports(RawEvaluation raw)
    {
        var installation = new[] { "MSBuildExtensionsPath", "MSBuildToolsPath", "MSBuildSDKsPath", "NetCoreRoot", "NuGetPackageRoot", "VCTargetsPath" }
            .Select(name => raw.Properties.GetValueOrDefault(name)).Where(value => !string.IsNullOrWhiteSpace(value) && Path.IsPathFullyQualified(value!))
            .Select(value => Path.GetFullPath(value!)).ToList();
        return raw.Imports.Where(import => !installation.Any(folder => Under(import, folder))).Distinct(Solution.Paths);
    }

    // Stamps of the files and folders an evaluation depends on, or null when the project folder tree is too large to check.
    static (List<Stamp> Files, List<Stamp> Folders)? Stamps(string file, RawEvaluation raw)
    {
        var directory = Path.GetDirectoryName(Path.GetFullPath(file))!;
        var files = new Dictionary<string, Stamp>(Solution.Paths);
        void AddFile(string path) { if (!files.ContainsKey(path)) files[path] = StampFile(path); }
        AddFile(Path.GetFullPath(file));
        AddFile(Path.GetFullPath(file) + ".user");
        var imports = UserImports(raw).ToList();
        foreach (var import in imports) AddFile(import);
        for (var current = directory; current != null; current = Path.GetDirectoryName(current))
            foreach (var name in NamedImports) AddFile(Path.Combine(current, name));
        var folders = new Dictionary<string, Stamp>(Solution.Paths);
        void AddFolder(string path) { if (!folders.ContainsKey(path)) folders[path] = StampFolder(path); }
        // Build output folders inside the project folder change with every build: their content is not globbed.
        var output = new[] { "BaseOutputPath", "BaseIntermediateOutputPath", "OutputPath", "IntermediateOutputPath", "OutDir", "IntDir" }
            .Select(name => raw.Properties.GetValueOrDefault(name)).Where(value => !string.IsNullOrWhiteSpace(value))
            .Select(value => Path.TrimEndingDirectorySeparator(Solution.Resolve(directory, value!))).ToHashSet(Solution.Paths);
        var pending = new Stack<string>([directory]);
        while (pending.TryPop(out var current))
        {
            AddFolder(current);
            if (folders.Count > FolderLimit) return null;
            string[] children;
            try { children = Directory.GetDirectories(current); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { continue; }
            foreach (var child in children)
            {
                var name = Path.GetFileName(child);
                if (Skipped.Contains(name) || name.StartsWith('.') || output.Contains(child) ||
                    (new DirectoryInfo(child).Attributes & FileAttributes.ReparsePoint) != 0) continue;
                pending.Push(child);
            }
        }
        foreach (var import in imports) AddFolder(Path.GetDirectoryName(import)!);
        if (raw.Properties.GetValueOrDefault("MSBuildProjectExtensionsPath") is { Length: > 0 } extensions)
            AddFolder(Path.TrimEndingDirectorySeparator(Solution.Resolve(directory, extensions)));
        foreach (var item in raw.Items)
        {
            if (Evaluation.ReferenceTypes.Contains(item.Type) || item.Type == "PackageVersion") continue;
            var full = item.Metadata.GetValueOrDefault("FullPath");
            if (string.IsNullOrEmpty(full) || !Path.IsPathFullyQualified(full) || Under(full, directory)) continue;
            if (Path.GetDirectoryName(full) is { } parent) AddFolder(parent);
        }
        return (files.Values.ToList(), folders.Values.ToList());
    }

    // File whose evaluation is cached for a project: the .projitems file of a shared project, the project otherwise.
    static string Target(string project)
    {
        try { return Evaluation.EditTarget(project); }
        catch (Exception) { return project; }
    }
}
