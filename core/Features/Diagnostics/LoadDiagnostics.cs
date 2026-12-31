using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Xml.Linq;

namespace DrLoveDiagnostics;

// Project Load Diagnostics: how one project of the solution loads (evaluation status and time, SDK resolution, MSBuild and
// toolset, import chain, evaluation errors) and its restore state. The suggested fixes are computed by the window.
record RestoreState(string Style, string? AssetsFile, bool AssetsExists, DateTime? AssetsTime, string? AssetsProject,
    List<string> Frameworks, List<string> MissingFrameworks, List<string> NewerInputs, string? CacheFile, bool? CacheSuccess,
    int ExpectedPackages, int MissingPackageCount, List<string> MissingPackages, string? PackagesConfig, string? PackagesFolder, List<string> MissingConfigPackages,
    List<DiagnosticMessage> Messages);

static class LoadDiagnostics
{
    public static async Task<object> Project(Solution solution, Request request)
    {
        var entry = solution.Project(request.Project);
        var file = solution.FullPath(entry);
        if (!File.Exists(file)) throw new FileNotFoundException(L.T("The project \"{0}\" cannot be found.", file));
        if (!Solution.Supported(file)) throw new InvalidDataException(L.T("The project \"{0}\" is not an MSBuild project.", file));
        var configuration = solution.ResolveConfiguration(entry, request.Scope);
        var globals = global::Evaluation.Globals(solution, entry, configuration: configuration);
        var directory = Path.GetDirectoryName(file)!;
        var language = global::Evaluation.LanguageOf(file);
        var sdkStyle = language != "shared" && global::Evaluation.IsSdkStyle(file);
        var watch = Stopwatch.StartNew();
        var inspection = await Inspector.Inspect(file, globals, false);
        var total = watch.Elapsed.TotalMilliseconds;
        var dotnet = sdkStyle || language is "cs" or "vb" or "fs";
        var (cliSdk, cliError) = dotnet ? await DiagnosticEnvironment.CliSdkCached(directory) : (null, null);
        return new
        {
            project = file,
            name = Path.GetFileNameWithoutExtension(file),
            language,
            sdkStyle,
            configuration = new { configuration.ConfigurationName, Platform = configuration.Platform },
            totalMs = total,
            inspection,
            globalJson = DiagnosticEnvironment.FindGlobalJson(directory),
            cliSdk,
            cliError,
            restore = Restore(file, solution.Directory, inspection, sdkStyle)
        };
    }

    // Machine facts of the window header and of the compatibility checker.
    public static async Task<object> Environment(Solution solution)
    {
        var sdks = await DiagnosticEnvironment.InstalledSdks();
        var (cliSdk, cliError) = await DiagnosticEnvironment.CliSdkCached(solution.Directory);
        var cpp = (CppTools)await Tools.CppToolsets();
        return new
        {
            sdks,
            cliSdk,
            cliError,
            globalJson = DiagnosticEnvironment.FindGlobalJson(solution.Directory),
            inProcess = Locator.Ready() ? Locator.Instance : null,
            native = await global::Evaluation.FindNativeMsBuild(),
            frameworkPacks = DiagnosticEnvironment.FrameworkPacks(),
            windowsSdks = Tools.WindowsSdks(),
            toolsets = cpp.Toolsets,
            platforms = cpp.Platforms
        };
    }

    static List<string> Split(string? value) =>
        (value ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();

    static bool Under(string path, string? root)
    {
        if (string.IsNullOrWhiteSpace(root)) return false;
        var folder = Path.TrimEndingDirectorySeparator(root.Trim());
        return path.StartsWith(folder + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
            path.StartsWith(folder + Path.AltDirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }

    static RestoreState Restore(string file, string solutionDirectory, ProjectInspection inspection, bool sdkStyle)
    {
        string Value(string name) => inspection.Values.GetValueOrDefault(name) ?? "";
        var directory = Path.GetDirectoryName(file)!;
        var messages = new List<DiagnosticMessage>();
        var frameworks = Split(Value("TargetFrameworks"));
        if (frameworks.Count == 0) frameworks = Split(Value("TargetFramework"));
        string? packagesConfig = Path.Combine(directory, "packages.config");
        if (!File.Exists(packagesConfig)) packagesConfig = null;
        var assets = Value("ProjectAssetsFile");
        string text;
        try { text = File.ReadAllText(file); }
        catch (IOException) { text = ""; }
        var packageReferences = sdkStyle || text.Contains("<PackageReference", StringComparison.OrdinalIgnoreCase) ||
            Value("RestoreProjectStyle").Equals("PackageReference", StringComparison.OrdinalIgnoreCase);
        var style = packagesConfig != null ? "PackagesConfig" : packageReferences && assets.Length > 0 ? "PackageReference" : "None";
        if (Value("RestoreProjectStyle") is { Length: > 0 } declared && packagesConfig == null) style = declared;

        string? assetsProject = null;
        DateTime? assetsTime = null;
        var assetsExists = assets.Length > 0 && File.Exists(assets);
        var missingFrameworks = new List<string>();
        var newer = new List<string>();
        string? cacheFile = null;
        bool? cacheSuccess = null;
        var expected = 0;
        var missingPackages = new List<string>();
        if (style == "PackageReference" && assets.Length > 0)
        {
            if (assetsExists)
            {
                assetsTime = File.GetLastWriteTimeUtc(assets);
                try
                {
                    var root = JsonNode.Parse(File.ReadAllText(assets));
                    assetsProject = root?["project"]?["restore"]?["projectPath"]?.ToString();
                    var restored = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    if (root?["project"]?["frameworks"] is JsonObject declaredFrameworks)
                        foreach (var (name, value) in declaredFrameworks)
                        {
                            restored.Add(name);
                            if (value?["targetAlias"]?.ToString() is { Length: > 0 } alias) restored.Add(alias);
                        }
                    missingFrameworks = frameworks.Where(f => !restored.Contains(f)).ToList();
                    if (root?["logs"] is JsonArray logs)
                        foreach (var log in logs)
                        {
                            if (log is null) continue;
                            var level = log["level"]?.ToString()?.ToLowerInvariant() ?? "warning";
                            messages.Add(new(level is "error" ? "error" : level is "warning" ? "warning" : "info", log["code"]?.ToString(),
                                log["message"]?.ToString() ?? "", log["filePath"]?.ToString() ?? log["projectPath"]?.ToString() ?? file,
                                log["startLineNumber"]?.GetValueKind() == JsonValueKind.Number ? log["startLineNumber"]!.GetValue<int>() : 0, 0));
                        }
                }
                catch (Exception error) when (error is JsonException or IOException or InvalidOperationException)
                {
                    messages.Add(new("error", null, L.T("The restore output \"{0}\" cannot be read: {1}", assets, error.Message), assets, 0, 0));
                }
                // Inputs of restore (the project, its own imports such as Directory.Build.props or Directory.Packages.props,
                // and NuGet.config files) changed after the last restore.
                var excluded = new[]
                {
                    Value("MSBuildBinPath"), Value("MSBuildExtensionsPath"), Value("MSBuildSDKsPath"), Value("NuGetPackageRoot"),
                    Value("VCTargetsPath"), Path.GetDirectoryName(assets), Path.GetDirectoryName(System.Environment.ProcessPath),
                    System.Environment.GetFolderPath(System.Environment.SpecialFolder.ProgramFiles),
                    System.Environment.GetFolderPath(System.Environment.SpecialFolder.ProgramFilesX86)
                };
                var inputs = new List<string> { file };
                inputs.AddRange(inspection.Imports.Where(i => i.Status == "imported" && i.File != null && !Path.GetFileName(i.File).Contains(".nuget.g.", StringComparison.OrdinalIgnoreCase) &&
                    !excluded.Any(root => Under(i.File, root))).Select(i => i.File!));
                for (var folder = new DirectoryInfo(directory); folder != null; folder = folder.Parent)
                    foreach (var name in new[] { "NuGet.Config", "nuget.config", "NuGet.config" })
                    {
                        var config = Path.Combine(folder.FullName, name);
                        if (File.Exists(config)) inputs.Add(config);
                    }
                foreach (var input in inputs.Distinct(Solution.Paths))
                    if (File.Exists(input) && File.GetLastWriteTimeUtc(input) > assetsTime) newer.Add(input);
            }
            var cache = Path.Combine(Path.GetDirectoryName(assets)!, "project.nuget.cache");
            if (File.Exists(cache))
            {
                cacheFile = cache;
                try
                {
                    var root = JsonNode.Parse(File.ReadAllText(cache));
                    cacheSuccess = root?["success"]?.GetValue<bool>();
                    if (root?["expectedPackageFiles"] is JsonArray files)
                    {
                        expected = files.Count;
                        foreach (var path in files.Select(f => f?.ToString()).OfType<string>())
                            if (!File.Exists(path)) missingPackages.Add(path);
                    }
                    if (root?["logs"] is JsonArray logs && !assetsExists)
                        foreach (var log in logs)
                            if (log != null)
                                messages.Add(new(log["level"]?.ToString()?.ToLowerInvariant() == "error" ? "error" : "warning", log["code"]?.ToString(),
                                    log["message"]?.ToString() ?? "", log["filePath"]?.ToString() ?? file, 0, 0));
                }
                catch (Exception error) when (error is JsonException or IOException or InvalidOperationException) { }
            }
        }

        string? packagesFolder = null;
        var missingConfig = new List<string>();
        if (packagesConfig != null)
        {
            packagesFolder = Path.Combine(solutionDirectory, "packages");
            try
            {
                foreach (var package in XDocument.Load(packagesConfig).Root?.Elements("package") ?? [])
                {
                    var id = package.Attribute("id")?.Value;
                    var version = package.Attribute("version")?.Value;
                    if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(version)) continue;
                    if (!Directory.Exists(Path.Combine(packagesFolder, $"{id}.{version}"))) missingConfig.Add($"{id} {version}");
                }
            }
            catch (Exception error) when (error is IOException or System.Xml.XmlException)
            {
                messages.Add(new("error", null, L.T("The file \"{0}\" cannot be read: {1}", packagesConfig, error.Message), packagesConfig, 0, 0));
            }
        }
        return new(style, assets.Length > 0 ? assets : null, assetsExists, assetsTime, assetsProject, frameworks, missingFrameworks, newer, cacheFile,
            cacheSuccess, expected, missingPackages.Count, missingPackages.Take(50).ToList(), packagesConfig, packagesFolder, missingConfig, messages);
    }
}
