using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.Win32;

// Retarget Projects (Windows SDK version and Platform Toolset of C++ projects) and the installed C++ toolsets:
// every Visual Studio / Build Tools instance (vswhere), its VC targets versions with the toolsets per platform, its
// MSVC compiler versions and Clang (ClangCL), plus the installed Windows SDKs.
static class CppRetarget
{
    // Visual Studio version of each platform toolset, for the labels ("Visual Studio 2022 (v143)").
    static readonly Dictionary<string, string> Products = new(StringComparer.OrdinalIgnoreCase)
    {
        ["v145"] = "Visual Studio 2026", ["v143"] = "Visual Studio 2022", ["v142"] = "Visual Studio 2019", ["v141"] = "Visual Studio 2017",
        ["v140"] = "Visual Studio 2015", ["v120"] = "Visual Studio 2013", ["v110"] = "Visual Studio 2012", ["v100"] = "Visual Studio 2010",
        ["ClangCL"] = "LLVM (clang-cl)"
    };

    static string Label(string toolset)
    {
        var baseName = Regex.Replace(toolset, @"_xp$", "", RegexOptions.IgnoreCase);
        return Products.TryGetValue(baseName, out var product)
            ? $"{product} ({toolset})" + (baseName != toolset ? " - Windows XP" : "") : toolset;
    }

    public static async Task<object> Tools()
    {
        var instances = new List<object>();
        var vswhere = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft Visual Studio", "Installer", "vswhere.exe");
        var toolsets = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        void AddToolsets(string vcRoot, string? instance, List<object> versions)
        {
            foreach (var version in Directory.Exists(vcRoot) ? Directory.EnumerateDirectories(vcRoot).Order(StringComparer.OrdinalIgnoreCase).ToList() : [])
            {
                var platforms = Path.Combine(version, "Platforms");
                if (!Directory.Exists(platforms)) continue;
                var perPlatform = new SortedDictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
                foreach (var platform in Directory.EnumerateDirectories(platforms))
                {
                    var folder = Path.Combine(platform, "PlatformToolsets");
                    var names = Directory.Exists(folder) ? Directory.EnumerateDirectories(folder).Select(Path.GetFileName).OfType<string>().Order().ToArray() : [];
                    if (names.Length == 0) continue;
                    perPlatform[Path.GetFileName(platform)] = names;
                    foreach (var name in names)
                    {
                        if (!toolsets.TryGetValue(name, out var set)) toolsets[name] = set = new(StringComparer.OrdinalIgnoreCase);
                        set.Add(Path.GetFileName(platform));
                    }
                }
                versions.Add(new { version = Path.GetFileName(version), path = version, platforms = perPlatform });
            }
        }
        if (OperatingSystem.IsWindows() && File.Exists(vswhere))
        {
            var start = new ProcessStartInfo(vswhere);
            foreach (var arg in new[] { "-all", "-prerelease", "-products", "*", "-format", "json", "-utf8" }) start.ArgumentList.Add(arg);
            string json;
            try { json = await Evaluation.Run(start, 60); }
            catch (Exception) { json = "[]"; }
            try
            {
                foreach (var instance in JsonDocument.Parse(json).RootElement.EnumerateArray())
                {
                    var path = instance.GetProperty("installationPath").GetString()!;
                    var vc = new List<object>();
                    AddToolsets(Path.Combine(path, "MSBuild", "Microsoft", "VC"), path, vc);
                    var msvc = Path.Combine(path, "VC", "Tools", "MSVC");
                    var compilers = Directory.Exists(msvc) ? Directory.EnumerateDirectories(msvc).Select(version => new
                    {
                        version = Path.GetFileName(version),
                        // Host x64 then x86 compilers, per target (x86, x64, arm, arm64).
                        targets = new[] { "Hostx64", "Hostx86", "Hostarm64" }.Select(host => Path.Combine(version, "bin", host)).Where(Directory.Exists)
                            .SelectMany(host => Directory.EnumerateDirectories(host).Where(t => File.Exists(Path.Combine(t, "cl.exe"))).Select(Path.GetFileName))
                            .Distinct(StringComparer.OrdinalIgnoreCase).Order().ToArray()
                    }).Where(v => v.targets.Length > 0).OrderByDescending(v => v.version, StringComparer.OrdinalIgnoreCase).ToList() : [];
                    var llvm = new[] { Path.Combine(path, "VC", "Tools", "Llvm", "x64", "bin", "clang-cl.exe"), Path.Combine(path, "VC", "Tools", "Llvm", "bin", "clang-cl.exe") }
                        .FirstOrDefault(File.Exists);
                    var catalog = instance.TryGetProperty("catalog", out var c) ? c : default;
                    instances.Add(new
                    {
                        name = instance.TryGetProperty("displayName", out var display) ? display.GetString() : path,
                        version = instance.GetProperty("installationVersion").GetString(),
                        productLine = catalog.ValueKind == JsonValueKind.Object && catalog.TryGetProperty("productLineVersion", out var line) ? line.GetString() : null,
                        product = instance.TryGetProperty("productId", out var product) ? product.GetString() : null,
                        path,
                        vc,
                        msvc = compilers,
                        clang = llvm
                    });
                }
            }
            catch (JsonException) { }
        }
        // Visual Studio 2015 and older toolsets are installed outside the instances.
        var legacy = new List<object>();
        AddToolsets(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "MSBuild", "Microsoft.Cpp", "v4.0"), null, legacy);
        var preferred = (CppTools)await global::Tools.CppToolsets();
        return new
        {
            instances,
            legacy,
            toolsets = toolsets.OrderByDescending(t => t.Key.StartsWith('v')).ThenByDescending(t => t.Key, StringComparer.OrdinalIgnoreCase)
                .Select(t => new { name = t.Key, label = Label(t.Key), platforms = t.Value.Order(StringComparer.OrdinalIgnoreCase).ToArray() }).ToList(),
            preferred = new { preferred.Toolsets, preferred.Platforms, preferred.MsBuild },
            sdks = WindowsSdks()
        };
    }

    // Installed Windows SDKs (the Include folder must hold the "um" headers), newest first; Windows 8.1 last.
    public static List<string> WindowsSdks()
    {
        var versions = new List<string>();
        if (!OperatingSystem.IsWindows()) return versions;
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var key = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view).OpenSubKey(@"SOFTWARE\Microsoft\Windows Kits\Installed Roots");
            if (key?.GetValue("KitsRoot10") is string root && Directory.Exists(Path.Combine(root, "Include")))
                versions.AddRange(Directory.EnumerateDirectories(Path.Combine(root, "Include"))
                    .Where(d => Directory.Exists(Path.Combine(d, "um"))).Select(Path.GetFileName).OfType<string>()
                    .Where(v => v.StartsWith("10.") && Version.TryParse(v, out _)));
            if (key?.GetValue("KitsRoot81") is string old && Directory.Exists(Path.Combine(old, "Include", "um"))) versions.Add("8.1");
        }
        return versions.Distinct().OrderByDescending(v => Version.TryParse(v, out var parsed) ? parsed : new Version(0, 0)).ToList();
    }

    // C++ projects of the solution (or the requested ones) with their literal SDK version and toolsets per configuration.
    public static object Projects(Solution solution, Request request)
    {
        var only = request.Field<string[]>("projects");
        var result = new List<object>();
        foreach (var entry in solution.Model.SolutionProjects)
        {
            var path = solution.FullPath(entry);
            if (Evaluation.LanguageOf(path) != "cpp" || !path.EndsWith(".vcxproj", StringComparison.OrdinalIgnoreCase)) continue;
            if (only != null && !only.Any(p => Solution.Paths.Equals(Path.GetFullPath(p), path))) continue;
            if (!File.Exists(path))
            {
                result.Add(new { path, name = Path.GetFileNameWithoutExtension(path), exists = false });
                continue;
            }
            try
            {
                var root = XDocument.Load(path).Root!;
                var configurations = CppProject.Configurations(root);
                var ns = CppProject.Ns(root);
                result.Add(new
                {
                    path,
                    name = Path.GetFileNameWithoutExtension(path),
                    exists = true,
                    windowsTargetPlatformVersion = root.Descendants(ns + "WindowsTargetPlatformVersion").Select(e => e.Value).Distinct().ToArray(),
                    toolsets = configurations.ToDictionary(CppProject.Name, pair => CppProject.Property(root, "PlatformToolset", pair)),
                    platforms = configurations.Select(c => c.Platform).Distinct(StringComparer.OrdinalIgnoreCase).ToArray()
                });
            }
            catch (Exception error) when (error is System.Xml.XmlException or IOException)
            {
                result.Add(new { path, name = Path.GetFileNameWithoutExtension(path), exists = true, error = Host.Message(error) });
            }
        }
        return new { projects = result, sdks = WindowsSdks() };
    }

    // data: { projects: [paths], sdk: "10.0.x" | "10.0" (latest installed) | null (no change), toolset: "v143" | null (No Upgrade) }.
    // Like Visual Studio, every WindowsTargetPlatformVersion / PlatformToolset of the project is replaced; a project
    // without one gets it in its Globals group / in each "Configuration" group. All projects change in one transaction.
    public static async Task<object> Apply(Solution solution, Request request)
    {
        var projects = request.Field<string[]>("projects") ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", "projects"));
        var sdk = request.OptionalText("sdk");
        var toolset = request.OptionalText("toolset");
        if (sdk == null && toolset == null) throw new InvalidOperationException(L.T("Nothing to retarget: choose a Windows SDK version or a platform toolset."));
        if (sdk != null && !Regex.IsMatch(sdk, @"^\d+(\.\d+){1,3}$")) throw new InvalidOperationException(L.T("Invalid value: {0}", sdk));
        if (toolset != null && !Regex.IsMatch(toolset, @"^[\w.-]+$")) throw new InvalidOperationException(L.T("Invalid value: {0}", toolset));
        var changes = new Changes();
        var changed = new List<string>();
        foreach (var project in projects.Select(Path.GetFullPath).Distinct(Solution.Paths))
        {
            var entry = solution.Project(project);
            var path = solution.FullPath(entry);
            if (Evaluation.LanguageOf(path) != "cpp") throw new InvalidOperationException(L.T("\"{0}\" is not a C++ project (.vcxproj).", path));
            var xml = new ProjectXml(path);
            var root = xml.Root;
            var ns = CppProject.Ns(root);
            if (sdk != null)
            {
                var existing = root.Descendants(ns + "WindowsTargetPlatformVersion").ToList();
                if (existing.Count > 0) existing.ForEach(e => e.Value = sdk);
                else xml.SetProperty("WindowsTargetPlatformVersion", sdk, null, "Globals");
            }
            if (toolset != null)
            {
                var existing = root.Elements(ns + "PropertyGroup").Elements(ns + "PlatformToolset").ToList();
                if (existing.Count > 0) existing.ForEach(e => e.Value = toolset);
                foreach (var pair in CppProject.Configurations(root))
                    if (CppProject.Property(root, "PlatformToolset", pair) == null)
                        xml.SetProperty("PlatformToolset", toolset, pair.Condition(), "Configuration");
            }
            xml.Save(changes);
            changed.Add(path);
        }
        await changes.Commit();
        return new { success = true, projects = changed };
    }
}
