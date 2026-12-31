using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DrLoveDiagnostics;

// Machine facts shared by the diagnostics windows: installed .NET SDKs, global.json, .NET Framework targeting packs,
// MSBuild command lines whose exit code is reported instead of thrown, and NuGet.Frameworks (loaded from the SDK).
record InstalledSdk(string Version, string Path);
record GlobalJson(string Path, string? Version, string? RollForward, bool? AllowPrerelease, Dictionary<string, string> MsBuildSdks, string? Error);
record ProcessResult(int ExitCode, string Output, string Errors, double Milliseconds);
record DiagnosticMessage(string Severity, string? Code, string Message, string? File, int Line, int Column);

static partial class DiagnosticEnvironment
{
    static (DateTime Time, List<InstalledSdk> Sdks)? sdkCache;
    static readonly SemaphoreSlim sdkGate = new(1, 1);

    // Runs a tool and returns its exit code and output; only a failure to start or a timeout throws.
    public static async Task<ProcessResult> Capture(ProcessStartInfo start, int seconds = 300)
    {
        Evaluation.Isolate(start);
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = start.RedirectStandardError = start.RedirectStandardInput = true;
        start.Environment["DOTNET_CLI_UI_LANGUAGE"] = "en-US";
        start.Environment["VSLANG"] = "1033";
        start.Environment["DOTNET_NOLOGO"] = "1";
        var watch = Stopwatch.StartNew();
        using var process = Process.Start(start) ?? throw new IOException(L.T("Unable to start \"{0}\".", start.FileName));
        process.StandardInput.Close();
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(seconds));
        try { await process.WaitForExitAsync(timeout.Token); }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            throw new TimeoutException(L.T("{0} timed out.", Path.GetFileName(start.FileName)));
        }
        return new(process.ExitCode, await stdout, await stderr, watch.Elapsed.TotalMilliseconds);
    }

    // "file(line,col): error CODE: message [project]" lines of MSBuild console output.
    [GeneratedRegex(@"^\s*(?<file>[^\r\n]+?)\((?<line>\d+)(?:,(?<column>\d+))?(?:,\d+,\d+)?\)\s*:\s*(?:[\w ]+\s)?(?<severity>error|warning)\s+(?<code>[A-Za-z]+\d+)\s*:\s*(?<message>.*?)(?:\s+\[[^\]]+\])?\s*$")]
    private static partial Regex LocatedMessage();

    // "file : error CODE: message" or "MSBUILD : error CODE: message".
    [GeneratedRegex(@"^\s*(?:(?<file>[^\r\n]+?)\s*:\s*)?(?<severity>error|warning)\s+(?<code>[A-Za-z]+\d+)\s*:\s*(?<message>.*?)(?:\s+\[[^\]]+\])?\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex PlainMessage();

    public static List<DiagnosticMessage> ParseMessages(string output)
    {
        var result = new List<DiagnosticMessage>();
        foreach (var line in output.Split('\n'))
        {
            if (LocatedMessage().Match(line) is { Success: true } located)
                result.Add(new(located.Groups["severity"].Value.ToLowerInvariant(), located.Groups["code"].Value, located.Groups["message"].Value,
                    located.Groups["file"].Value.Trim(), int.Parse(located.Groups["line"].Value),
                    located.Groups["column"].Success ? int.Parse(located.Groups["column"].Value) : 0));
            else if (PlainMessage().Match(line) is { Success: true } plain)
            {
                var file = plain.Groups["file"].Success ? plain.Groups["file"].Value.Trim() : "";
                result.Add(new(plain.Groups["severity"].Value.ToLowerInvariant(), plain.Groups["code"].Value, plain.Groups["message"].Value,
                    file.Length > 0 && !file.Equals("MSBUILD", StringComparison.OrdinalIgnoreCase) ? file : null, 0, 0));
            }
        }
        return result.Distinct().ToList();
    }

    // `dotnet --list-sdks` ("<version> [<root>]" lines), cached for a minute.
    public static async Task<List<InstalledSdk>> InstalledSdks()
    {
        await sdkGate.WaitAsync();
        try
        {
            if (sdkCache is { } cache && DateTime.UtcNow - cache.Time < TimeSpan.FromMinutes(1)) return cache.Sdks;
            var result = new List<InstalledSdk>();
            try
            {
                var output = await Capture(new ProcessStartInfo(Environment.ProcessPath!) { ArgumentList = { "--list-sdks" }, WorkingDirectory = Path.GetTempPath() }, 60);
                foreach (var line in output.Output.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
                {
                    var space = line.IndexOf(' ');
                    if (space <= 0) continue;
                    var root = line[(space + 1)..].Trim('[', ']', ' ');
                    result.Add(new(line[..space], Path.Combine(root, line[..space])));
                }
            }
            catch (Exception error) when (error is IOException or TimeoutException or System.ComponentModel.Win32Exception) { }
            sdkCache = (DateTime.UtcNow, result);
            return result;
        }
        finally { sdkGate.Release(); }
    }

    // SDK selected by the dotnet host from `directory` (global.json applies), or the host's error.
    public static async Task<(string? Version, string? Error)> CliSdk(string directory)
    {
        try
        {
            var result = await Capture(new ProcessStartInfo(Environment.ProcessPath!) { ArgumentList = { "--version" }, WorkingDirectory = directory }, 60);
            if (result.ExitCode == 0) return (result.Output.Trim(), null);
            var text = string.Join(" ", (result.Errors + "\n" + result.Output).Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries));
            return (null, text.Length > 0 ? text : L.T("dotnet --version failed (exit code {0}).", result.ExitCode));
        }
        catch (Exception error) when (error is IOException or TimeoutException or System.ComponentModel.Win32Exception) { return (null, error.Message); }
    }

    static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime Time, Task<(string? Version, string? Error)> Result)> cliCache =
        new(StringComparer.OrdinalIgnoreCase);

    // CliSdk, cached for a minute per directory (the load diagnostics of a solution ask once per project folder).
    public static Task<(string? Version, string? Error)> CliSdkCached(string directory)
    {
        var now = DateTime.UtcNow;
        var entry = cliCache.AddOrUpdate(directory, _ => (now, CliSdk(directory)),
            (_, old) => now - old.Time < TimeSpan.FromMinutes(1) ? old : (now, CliSdk(directory)));
        return entry.Result;
    }

    // Nearest global.json above `directory`, like the dotnet host.
    public static GlobalJson? FindGlobalJson(string directory)
    {
        for (var folder = new DirectoryInfo(directory); folder != null; folder = folder.Parent)
        {
            var file = Path.Combine(folder.FullName, "global.json");
            if (!File.Exists(file)) continue;
            try
            {
                var options = new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true };
                var root = JsonNode.Parse(File.ReadAllText(file), null, options)!;
                var sdk = root["sdk"];
                var sdks = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                if (root["msbuild-sdks"] is JsonObject list)
                    foreach (var (name, value) in list) sdks[name] = value?.ToString() ?? "";
                bool? prerelease = sdk?["allowPrerelease"] is JsonValue allow && allow.TryGetValue<bool>(out var flag) ? flag : null;
                return new(file, sdk?["version"]?.ToString(), sdk?["rollForward"]?.ToString(), prerelease, sdks, null);
            }
            catch (Exception error) when (error is JsonException or IOException or InvalidOperationException)
            {
                return new(file, null, null, null, new(), error.Message);
            }
        }
        return null;
    }

    // Installed .NET Framework reference assemblies (targeting packs), e.g. "v4.7.2".
    public static List<string> FrameworkPacks()
    {
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Reference Assemblies", "Microsoft", "Framework", ".NETFramework");
        if (!Directory.Exists(root)) return [];
        return Directory.EnumerateDirectories(root, "v*").Where(d => Directory.EnumerateFiles(d, "*.dll").Any())
            .Select(Path.GetFileName).OfType<string>().Order(StringComparer.OrdinalIgnoreCase).ToList();
    }

    // Directory of the in-process MSBuild (the SDK folder), once Locator is ready.
    public static string? MsBuildDirectory() => Locator.Ready() ? MsBuildLocation() : null;

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    static string? MsBuildLocation() => Path.GetDirectoryName(typeof(Microsoft.Build.Evaluation.Project).Assembly.Location);
}

// NuGet.Frameworks from the .NET SDK, through reflection: the same framework compatibility rules as restore and MSBuild
// (GetReferenceNearestTargetFrameworkTask) without adding a package to the helper.
sealed class FrameworkRules
{
    readonly Type framework;
    readonly MethodInfo parse;
    readonly object reducer;
    readonly MethodInfo nearest;
    readonly MethodInfo shortName;

    FrameworkRules(Assembly assembly)
    {
        framework = assembly.GetType("NuGet.Frameworks.NuGetFramework", true)!;
        parse = framework.GetMethod("Parse", BindingFlags.Public | BindingFlags.Static, [typeof(string)])!;
        var reducerType = assembly.GetType("NuGet.Frameworks.FrameworkReducer", true)!;
        reducer = Activator.CreateInstance(reducerType)!;
        var enumerable = typeof(IEnumerable<>).MakeGenericType(framework);
        nearest = reducerType.GetMethod("GetNearest", [framework, enumerable])!;
        shortName = framework.GetMethod("GetShortFolderName", Type.EmptyTypes)!;
    }

    static readonly object gate = new();
    static FrameworkRules? instance;
    static string? failure;

    public static FrameworkRules? Load(out string? error)
    {
        lock (gate)
        {
            if (instance == null && failure == null)
            {
                try
                {
                    var assembly = AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(a => a.GetName().Name == "NuGet.Frameworks");
                    if (assembly == null)
                    {
                        var directory = DiagnosticEnvironment.MsBuildDirectory() ?? throw new FileNotFoundException(L.T("No .NET SDK was found."));
                        var file = Path.Combine(directory, "NuGet.Frameworks.dll");
                        assembly = File.Exists(file) ? Assembly.LoadFrom(file) : Assembly.Load("NuGet.Frameworks");
                    }
                    instance = new FrameworkRules(assembly);
                }
                catch (Exception e) { failure = e.Message; }
            }
            error = failure;
            return instance;
        }
    }

    public object Parse(string value) => parse.Invoke(null, [value])!;

    public bool IsUnsupported(object value) => (bool)framework.GetProperty("IsUnsupported")!.GetValue(value)!;

    public string Short(object value)
    {
        try { return (string)shortName.Invoke(value, null)!; }
        catch (TargetInvocationException) { return value.ToString() ?? ""; }
    }

    public string Identifier(object value) => (string)framework.GetProperty("Framework")!.GetValue(value)!;

    public Version FrameworkVersion(object value) => (Version)framework.GetProperty("Version")!.GetValue(value)!;

    public string Platform(object value) => framework.GetProperty("Platform")?.GetValue(value) as string ?? "";

    // Index in `candidates` of the framework NuGet picks for `target`, or -1 when none is compatible.
    public int Nearest(string target, IReadOnlyList<string> candidates)
    {
        var parsed = Array.CreateInstance(framework, candidates.Count);
        for (var i = 0; i < candidates.Count; i++) parsed.SetValue(Parse(candidates[i]), i);
        var result = nearest.Invoke(reducer, [Parse(target), parsed]);
        if (result == null) return -1;
        for (var i = 0; i < candidates.Count; i++)
            if (ReferenceEquals(parsed.GetValue(i), result)) return i;
        for (var i = 0; i < candidates.Count; i++)
            if (Equals(parsed.GetValue(i), result)) return i;
        return -1;
    }
}
