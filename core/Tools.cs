using System.Diagnostics;
using System.Text.Json;
using Microsoft.Win32;

record CppTools(string[] Toolsets, string[] Platforms, string? MsBuild);

static class Tools
{
    // Runs a tool and returns its trimmed output, or the error text so the report still shows something useful.
    static async Task<string> Capture(string file, string directory, params string[] args)
    {
        try
        {
            var start = new ProcessStartInfo(file) { WorkingDirectory = directory };
            foreach (var arg in args) start.ArgumentList.Add(arg);
            start.Environment["DOTNET_NOLOGO"] = "1";
            return (await Evaluation.Run(start, 60)).Trim();
        }
        catch (Exception error) { return L.T("Error: {0}", Host.Message(error)); }
    }

    // Platform toolsets and platforms of the preferred Visual Studio instance, keeping only the platforms whose
    // MSVC compiler (cl.exe) is actually installed.
    public static async Task<object> CppToolsets()
    {
        var msbuild = await Evaluation.FindNativeMsBuild();
        if (msbuild == null) return new CppTools([], [], null);
        var root = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(msbuild)!, "..", "..", ".."));
        var vc = Path.Combine(root, "MSBuild", "Microsoft", "VC");
        var platforms = new Dictionary<string, HashSet<string>>();
        foreach (var version in Directory.Exists(vc) ? Directory.EnumerateDirectories(vc) : [])
        foreach (var platform in Directory.Exists(Path.Combine(version, "Platforms")) ? Directory.EnumerateDirectories(Path.Combine(version, "Platforms")) : [])
        foreach (var toolset in Directory.Exists(Path.Combine(platform, "PlatformToolsets")) ? Directory.EnumerateDirectories(Path.Combine(platform, "PlatformToolsets")) : [])
        {
            var name = Path.GetFileName(platform);
            if (!platforms.TryGetValue(name, out var set)) platforms[name] = set = [];
            set.Add(Path.GetFileName(toolset));
        }
        var compilers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var msvc = Path.Combine(root, "VC", "Tools", "MSVC");
        foreach (var version in Directory.Exists(msvc) ? Directory.EnumerateDirectories(msvc) : [])
        foreach (var host in Directory.Exists(Path.Combine(version, "bin")) ? Directory.EnumerateDirectories(Path.Combine(version, "bin")) : [])
        foreach (var target in Directory.EnumerateDirectories(host))
            if (File.Exists(Path.Combine(target, "cl.exe"))) compilers.Add(Path.GetFileName(target));
        var available = platforms.Where(p => compilers.Contains(p.Key switch { "Win32" => "x86", var other => other.ToLowerInvariant() }))
            .ToDictionary(p => p.Key, p => p.Value);
        var toolsets = available.Values.SelectMany(v => v).Where(t => t.StartsWith('v') && t.Length == 4)
            .Distinct().OrderByDescending(t => t).ToArray();
        string[] order = ["x64", "Win32", "ARM64", "ARM"];
        var names = available.Keys.OrderBy(p => Array.IndexOf(order, p) is var i && i < 0 ? 99 : i).ToArray();
        return new CppTools(toolsets, names, msbuild);
    }

    // Registered type libraries (HKCR\TypeLib), as listed by Visual Studio's Add COM Reference dialog.
    public static object ComLibraries()
    {
        var result = new List<object>();
        if (!OperatingSystem.IsWindows()) return result;
        using var libraries = Registry.ClassesRoot.OpenSubKey("TypeLib");
        foreach (var id in libraries?.GetSubKeyNames() ?? [])
        {
            if (!Guid.TryParse(id, out var guid)) continue;
            using var library = libraries!.OpenSubKey(id);
            foreach (var version in library?.GetSubKeyNames() ?? [])
            {
                using var entry = library!.OpenSubKey(version);
                var name = entry?.GetValue(null) as string;
                var parts = version.Split('.');
                if (string.IsNullOrWhiteSpace(name) || parts.Length != 2 ||
                    !int.TryParse(parts[0], System.Globalization.NumberStyles.HexNumber, null, out var major) ||
                    !int.TryParse(parts[1], System.Globalization.NumberStyles.HexNumber, null, out var minor)) continue;
                var lcid = entry!.GetSubKeyNames().FirstOrDefault(n => int.TryParse(n, out _)) ?? "0";
                result.Add(new { guid = guid.ToString("B"), name, version = $"{major}.{minor}", lcid });
            }
        }
        return result;
    }

    // Installed Windows 10/11 SDK versions, newest first.
    public static List<string> WindowsSdks()
    {
        var versions = new List<string>();
        if (!OperatingSystem.IsWindows()) return versions;
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var key = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view).OpenSubKey(@"SOFTWARE\Microsoft\Windows Kits\Installed Roots");
            if (key?.GetValue("KitsRoot10") is string root && Directory.Exists(Path.Combine(root, "Include")))
                versions.AddRange(Directory.EnumerateDirectories(Path.Combine(root, "Include")).Select(Path.GetFileName)
                    .Where(v => v != null && v.StartsWith("10."))!);
        }
        return versions.Distinct().OrderDescending().ToList();
    }

    // vcpkg executable from VCPKG_ROOT, then PATH, then the copy bundled with Visual Studio (directory).
    public static string? Vcpkg(string? directory = null)
    {
        var candidates = new List<string>();
        if (Environment.GetEnvironmentVariable("VCPKG_ROOT") is { Length: > 0 } root)
            candidates.Add(Path.Combine(root, OperatingSystem.IsWindows() ? "vcpkg.exe" : "vcpkg"));
        foreach (var folder in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            candidates.Add(Path.Combine(folder, OperatingSystem.IsWindows() ? "vcpkg.exe" : "vcpkg"));
        if (directory != null) candidates.Add(Path.Combine(directory, "VC", "vcpkg", "vcpkg.exe"));
        return candidates.FirstOrDefault(File.Exists);
    }

    // Data of the "Detected SDKs and Compilers" report: .NET SDKs and runtimes, MSBuild, Visual Studio instances,
    // C++ toolsets, Windows SDKs and vcpkg, as seen from the solution folder (global.json applies).
    public static async Task<object> Describe(string solution)
    {
        var directory = File.Exists(solution) ? Path.GetDirectoryName(solution)! : Directory.Exists(solution) ? solution : Environment.CurrentDirectory;
        string? globalJson = null;
        for (var current = directory; current != null; current = Path.GetDirectoryName(current))
            if (File.Exists(Path.Combine(current, "global.json")))
            {
                globalJson = Path.Combine(current, "global.json");
                break;
            }
        var dotnet = Environment.ProcessPath!;
        var instances = new List<object>();
        var vswhere = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft Visual Studio", "Installer", "vswhere.exe");
        string? vsRoot = null;
        if (OperatingSystem.IsWindows() && File.Exists(vswhere))
        {
            var json = await Capture(vswhere, directory, "-all", "-prerelease", "-products", "*", "-format", "json", "-utf8");
            try
            {
                foreach (var instance in JsonDocument.Parse(json).RootElement.EnumerateArray())
                {
                    var path = instance.GetProperty("installationPath").GetString()!;
                    vsRoot ??= path;
                    var msbuild = Path.Combine(path, "MSBuild", "Current", "Bin", "MSBuild.exe");
                    var msvc = Path.Combine(path, "VC", "Tools", "MSVC");
                    instances.Add(new
                    {
                        name = instance.TryGetProperty("displayName", out var display) ? display.GetString() : path,
                        version = instance.GetProperty("installationVersion").GetString(),
                        path,
                        msbuild = File.Exists(msbuild) ? msbuild : null,
                        msvc = Directory.Exists(msvc) ? Directory.EnumerateDirectories(msvc).Select(Path.GetFileName).ToArray() : []
                    });
                }
            }
            catch (JsonException) { }
        }
        var cpp = (CppTools)await CppToolsets();
        return new
        {
            dotnet = new
            {
                path = dotnet,
                version = await Capture(dotnet, directory, "--version"),
                sdks = (await Capture(dotnet, directory, "--list-sdks")).Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries),
                runtimes = (await Capture(dotnet, directory, "--list-runtimes")).Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries),
                workloads = await Capture(dotnet, directory, "workload", "list"),
                globalJson,
                globalJsonContent = globalJson == null ? null : await File.ReadAllTextAsync(globalJson)
            },
            msbuild = new
            {
                inProcess = Locator.Ready() ? Locator.Instance : null,
                native = await Evaluation.FindNativeMsBuild()
            },
            visualStudio = instances,
            cpp = new { cpp.Toolsets, cpp.Platforms, windowsSdks = WindowsSdks() },
            vcpkg = Vcpkg(vsRoot)
        };
    }
}
