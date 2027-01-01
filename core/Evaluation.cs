using System.Diagnostics;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

record ProjectFile(string Path, string LogicalPath, string Kind, bool Exists, bool Link, Dictionary<string, string> Metadata);
record Dependency(string Kind, string Name, string? Path, string? Version, bool Exists, bool Implicit);
record PackageNode(string Name, string Version, string Type, string[] Dependencies);
record Issue(string Severity, string Message, string? File);
record RawItem(string Type, string Identity, Dictionary<string, string> Metadata);

class RawEvaluation
{
    public Dictionary<string, string> Properties { get; } = new(StringComparer.OrdinalIgnoreCase);
    public List<RawItem> Items { get; } = [];
    // The project file and the files it imports (full paths), when the engine reports them.
    public List<string> Imports { get; } = [];
    // Served by the evaluation cache (EvaluationCache) without running MSBuild.
    public bool Cached { get; init; }
}

class Evaluation
{
    public string Configuration { get; set; } = "";
    public string Platform { get; set; } = "";
    public string TargetFramework { get; set; } = "";
    public string[] TargetFrameworks { get; set; } = [];
    public ConfigurationPair[] Choices { get; set; } = [];
    public string TargetPath { get; set; } = "";
    public bool Executable { get; set; }
    public string Engine { get; set; } = "msbuild";
    public string Language { get; set; } = "other";
    public bool SdkStyle { get; set; }
    public Dictionary<string, string> Properties { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, Dictionary<string, string>> Definitions { get; set; } = [];
    public List<ProjectFile> Files { get; set; } = [];
    public List<string> Filters { get; set; } = [];
    public List<string> Extra { get; set; } = [];
    public List<Dependency> References { get; set; } = [];
    public List<PackageNode> Packages { get; set; } = [];
    public List<Issue> Issues { get; set; } = [];
    public string? Vcpkg { get; set; }
    public List<string> VcpkgDependencies { get; set; } = [];
    // Custom item types declared by the project (<AvailableItemName Include="X" />): extra Build Actions.
    public string[] ItemTypes { get; set; } = [];
    // MSBuild was not run: the evaluation cache still held a valid result (large solutions, later sessions).
    public bool Cached { get; set; }

    public static readonly string[] FileTypes = [
        "Compile", "Content", "None", "EmbeddedResource", "Resource", "Page", "ApplicationDefinition",
        "AdditionalFiles", "TypeScriptCompile", "RazorComponent", "RazorGenerate", "Folder",
        "ClCompile", "ClInclude", "ResourceCompile", "CustomBuild", "Midl", "MASM", "Natvis", "Image", "Text",
        "Build", "PostDeploy", "PreDeploy", "Script", "Xml", "Manifest", "CopyFileToFolders", "Font"
    ];
    public static readonly string[] ReferenceTypes = [
        "ProjectReference", "PackageReference", "FrameworkReference", "Reference", "COMReference", "Analyzer"
    ];
    static readonly string[] MetadataNames = [
        "Link", "DependentUpon", "Visible", "CopyToOutputDirectory", "CopyToPublishDirectory", "ExcludedFromBuild",
        "HintPath", "Version", "VersionOverride", "IsImplicitlyDefined", "Private", "EmbedInteropTypes", "Guid",
        "VersionMajor", "VersionMinor", "WrapperTool", "Generator", "SubType", "LastGenOutput", "ReferenceOutputAssembly",
        "PrivateAssets", "IncludeAssets", "ExcludeAssets", "Aliases", "DeploymentContent", "FileType", "CustomToolNamespace"
    ];
    public static readonly string[] DotnetProperties = [
        "AssemblyName", "RootNamespace", "OutputType", "Nullable", "ImplicitUsings", "LangVersion", "Version",
        "Authors", "Company", "Product", "Description", "Copyright", "PackageId", "TreatWarningsAsErrors", "WarningLevel",
        "NoWarn", "DefineConstants", "Optimize", "DebugType", "PlatformTarget", "AllowUnsafeBlocks",
        "GenerateDocumentationFile", "OutputPath", "StartupObject", "ApplicationIcon", "UseWindowsForms", "UseWPF",
        "InvariantGlobalization", "PublishAot", "SelfContained", "RuntimeIdentifier", "GeneratePackageOnBuild",
        "IsPackable", "Deterministic", "AnalysisLevel", "EnableNETAnalyzers", "IsTestProject", "ProjectAssetsFile",
        "RunCommand", "RunArguments", "RunWorkingDirectory", "UsingMicrosoftNETSdk", "TargetFrameworkIdentifier"
    ];
    public static readonly string[] CppProperties = [
        "ConfigurationType", "PlatformToolset", "CharacterSet", "WindowsTargetPlatformVersion", "UseDebugLibraries",
        "WholeProgramOptimization", "OutDir", "IntDir", "TargetName", "TargetExt", "VcpkgEnableManifest", "VcpkgTriplet",
        "EnableASAN", "LinkIncremental", "LocalDebuggerCommand", "LocalDebuggerCommandArguments",
        "LocalDebuggerWorkingDirectory", "LocalDebuggerEnvironment", "RootNamespace"
    ];
    static readonly string[] BaseProperties = [
        "Configuration", "Platform", "Configurations", "Platforms", "TargetFramework", "TargetFrameworks", "TargetPath"
    ];
    public static readonly Dictionary<string, string[]> DefinitionMetadata = new()
    {
        ["ClCompile"] = ["WarningLevel", "TreatWarningAsError", "SDLCheck", "ConformanceMode", "LanguageStandard",
            "LanguageStandard_C", "PreprocessorDefinitions", "AdditionalIncludeDirectories", "Optimization", "RuntimeLibrary",
            "PrecompiledHeader", "PrecompiledHeaderFile", "MultiProcessorCompilation", "AdditionalOptions",
            "DebugInformationFormat", "FunctionLevelLinking", "IntrinsicFunctions", "CompileAs", "ForcedIncludeFiles"],
        ["Link"] = ["SubSystem", "AdditionalDependencies", "AdditionalLibraryDirectories", "GenerateDebugInformation",
            "EnableCOMDATFolding", "OptimizeReferences", "AdditionalOptions"],
        ["Lib"] = ["AdditionalDependencies", "AdditionalLibraryDirectories", "AdditionalOptions"]
    };
    const string Probe = "__ms_definition__";

    public static string LanguageOf(string file) => Path.GetExtension(file).ToLowerInvariant() switch
    {
        ".csproj" => "cs", ".vbproj" => "vb", ".fsproj" => "fs", ".vcxproj" => "cpp", ".shproj" => "shared", _ => "other"
    };

    public static bool IsSdkStyle(string file)
    {
        try
        {
            using var stream = Solution.OpenShared(file);
            var root = XDocument.Load(stream).Root;
            return root?.Attribute("Sdk") != null || root?.Elements().Any(e => e.Name.LocalName == "Sdk" ||
                e.Name.LocalName == "Import" && e.Attribute("Sdk") != null) == true;
        }
        catch (Exception) { return false; }
    }

    // MSBuildLocator exports the in-process SDK; children must resolve their own (global.json, Visual Studio MSBuild).
    static readonly string[] LocatorVariables = ["MSBUILD_EXE_PATH", "MSBuildExtensionsPath", "MSBuildSDKsPath"];

    public static void Isolate(ProcessStartInfo start)
    {
        foreach (var name in LocatorVariables) start.Environment.Remove(name);
    }

    // Runs a tool without a window and returns its standard output. A non-zero exit code or a timeout throws,
    // with the tool's output as the message.
    public static async Task<string> Run(ProcessStartInfo start, int seconds = 120)
    {
        Isolate(start);
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = start.RedirectStandardError = true;
        start.RedirectStandardInput = true;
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
        var result = await stdout;
        var errors = await stderr;
        if (process.ExitCode != 0)
            throw new InvalidOperationException($"{Path.GetFileName(start.FileName)} ({process.ExitCode}): {errors.Trim()} {result.Trim()}".Trim());
        return result;
    }

    public sealed record MsBuildInstance(string Path, Version Version, bool Cpp, bool Prerelease);

    // Visual Studio / Build Tools instances with MSBuild, found once with vswhere.
    static readonly Lazy<Task<List<MsBuildInstance>>> instances = new(async () =>
    {
        var vswhere = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            "Microsoft Visual Studio", "Installer", "vswhere.exe");
        if (!OperatingSystem.IsWindows() || !File.Exists(vswhere)) return [];
        async Task<HashSet<string>> Query(bool prerelease, string component)
        {
            var start = new ProcessStartInfo(vswhere) { ArgumentList = { "-all", "-products", "*", "-requires", component, "-property", "installationPath" } };
            if (prerelease) start.ArgumentList.Add("-prerelease");
            return (await Run(start)).Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).ToHashSet(Solution.Paths);
        }
        var cpp = await Query(true, "Microsoft.VisualStudio.Component.VC.Tools.x86.x64");
        var stable = await Query(false, "Microsoft.Component.MSBuild");
        var result = new List<MsBuildInstance>();
        foreach (var root in await Query(true, "Microsoft.Component.MSBuild"))
        {
            var exe = Path.Combine(root, "MSBuild", "Current", "Bin", "MSBuild.exe");
            if (!File.Exists(exe)) continue;
            var info = FileVersionInfo.GetVersionInfo(exe);
            result.Add(new(exe, new Version(info.FileMajorPart, info.FileMinorPart, info.FileBuildPart), cpp.Contains(root), !stable.Contains(root)));
        }
        // C++ toolset first, released before preview instances, newest first.
        return result.OrderByDescending(i => i.Cpp).ThenBy(i => i.Prerelease).ThenByDescending(i => i.Version).ToList();
    });

    // Preferred Visual Studio MSBuild (see the instance order above), or null when none is installed.
    public static async Task<string?> FindNativeMsBuild() => (await instances.Value).FirstOrDefault()?.Path;

    public static async Task<string> NativeMsBuild() => await FindNativeMsBuild()
        ?? throw new InvalidOperationException(L.T("Install Visual Studio or Build Tools (MSBuild {0} or later), with the C++ tools if needed.", "17.8"));

    // Projects that the .NET SDK cannot build use Visual Studio MSBuild when available:
    // C++, legacy (non-SDK) projects and COM references (ResolveComReference fails with MSB4803 under dotnet build).
    public static async Task<bool> UsesNativeMsBuild(string file) =>
        LanguageOf(file) == "cpp" || LanguageOf(file) != "shared" && (!IsSdkStyle(file) || HasComReferences(file)) &&
        await FindNativeMsBuild() != null;

    public static bool HasComReferences(string file)
    {
        try { return Solution.ReadSharedText(file).Contains("<COMReference", StringComparison.OrdinalIgnoreCase); }
        catch (IOException) { return false; }
    }

    // Whether an instance provides this C++ platform toolset (MSBuild\Microsoft\VC\<version>\Platforms\<platform>\PlatformToolsets\<toolset>).
    static bool HasToolset(MsBuildInstance instance, string toolset)
    {
        var vc = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(instance.Path)!, "..", "..", "Microsoft", "VC"));
        return Directory.Exists(vc) && Directory.EnumerateDirectories(vc).Any(version => Directory.Exists(Path.Combine(version, "Platforms")) &&
            Directory.EnumerateDirectories(Path.Combine(version, "Platforms")).Any(p => Directory.Exists(Path.Combine(p, "PlatformToolsets", toolset))));
    }

    // Visual Studio MSBuild providing the project's C++ toolsets, like opening it in the matching Visual Studio.
    public static async Task<string> NativeMsBuildFor(string file) =>
        await NativeMsBuildForToolsets(LanguageOf(file) == "cpp" ? Toolsets(file) : []) ?? await NativeMsBuild();

    public static async Task<string?> NativeMsBuildForToolsets(string[] toolsets) => toolsets.Length == 0 ? null
        : (await instances.Value).FirstOrDefault(i => i.Cpp && toolsets.All(t => HasToolset(i, t)))?.Path;

    // Literal <PlatformToolset> values of a C++ project (inherited values are left to MSBuild).
    public static string[] Toolsets(string file)
    {
        try
        {
            return LoadXml(file).Descendants().Where(e => e.Name.LocalName == "PlatformToolset")
                .Select(e => e.Value.Trim()).Where(v => v.Length > 0 && !v.Contains("$(")).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        }
        catch (Exception) { return []; }
    }

    // Visual Studio MSBuild resolves the same .NET SDK as dotnet (global.json included) and refuses it when too old:
    // pick the first instance able to load it, with the C++ toolset when C++ projects are built too.
    // The problem text follows a prefix explaining why Visual Studio MSBuild is needed (see Build.Engine).
    public static async Task<(string? MsBuild, string? Problem)> NativeMsBuildForSdk(string directory, string[]? toolsets)
    {
        var cpp = toolsets != null;
        var all = await instances.Value;
        var candidates = all.Where(i => !cpp || i.Cpp && toolsets!.All(t => HasToolset(i, t))).ToList();
        if (cpp && candidates.Count == 0 && all.Any(i => i.Cpp))
            return (null, L.T("no Visual Studio instance provides the C++ platform toolsets {0}.", string.Join(", ", toolsets!)));
        if (candidates.Count == 0) return (null, null);
        string version;
        Version? minimum = null;
        try
        {
            var dotnet = Environment.ProcessPath!;
            version = (await Run(new ProcessStartInfo(dotnet) { ArgumentList = { "--version" }, WorkingDirectory = directory })).Trim();
            var sdks = await Run(new ProcessStartInfo(dotnet) { ArgumentList = { "--list-sdks" }, WorkingDirectory = directory });
            // "dotnet --list-sdks" lines read "<version> [<sdk root>]"; the SDK folder declares its minimum MSBuild version.
            var line = sdks.Split('\n', StringSplitOptions.TrimEntries).FirstOrDefault(l => l.StartsWith(version + " [", StringComparison.Ordinal));
            var minimumFile = line == null ? null : Path.Combine(line[(version.Length + 2)..^1], version, "minimumMSBuildVersion");
            if (minimumFile != null && File.Exists(minimumFile)) Version.TryParse((await File.ReadAllTextAsync(minimumFile)).Trim(), out minimum);
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or TimeoutException) { return (candidates[0].Path, null); }
        if (minimum == null) return (candidates[0].Path, null);
        if (candidates.FirstOrDefault(i => i.Version >= minimum) is { } match) return (match.Path, null);
        return (null, cpp
            ? L.T("Visual Studio MSBuild {0} cannot load .NET SDK {1} (requires MSBuild {2} or later with {3}). Update Visual Studio or Build Tools, or pin a compatible SDK in global.json.",
                candidates[0].Version, version, minimum, string.Join(", ", toolsets!))
            : L.T("Visual Studio MSBuild {0} cannot load .NET SDK {1} (requires MSBuild {2} or later). Update Visual Studio or Build Tools, or pin a compatible SDK in global.json.",
                candidates[0].Version, version, minimum));
    }

    // Global properties Visual Studio passes when it builds a project of the solution.
    public static Dictionary<string, string> Globals(Solution solution, SolutionProjectModel project, string? framework = null,
        ConfigurationPair? configuration = null)
    {
        var active = configuration ?? solution.ResolveConfiguration(project);
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["SolutionDir"] = Path.TrimEndingDirectorySeparator(solution.Directory) + Path.DirectorySeparatorChar,
            ["SolutionPath"] = solution.FilePath,
            ["SolutionName"] = Path.GetFileNameWithoutExtension(solution.FilePath),
            ["SolutionFileName"] = Path.GetFileName(solution.FilePath),
            ["SolutionExt"] = Path.GetExtension(solution.FilePath),
            ["Configuration"] = active.ConfigurationName,
            ["Platform"] = active.Platform == "Any CPU" ? "AnyCPU" : active.Platform
        };
        if (framework != null) values["TargetFramework"] = framework;
        return values;
    }

    // Command line running `command` (build, clean, publish...) on one project with the solution's global properties,
    // through dotnet or, for projects the .NET SDK cannot build, Visual Studio MSBuild. `configuration` replaces the
    // project configuration of the active solution configuration (publish profiles).
    public static async Task<ProcessStartInfo> ProjectCommand(Solution solution, SolutionProjectModel project, string command,
        ConfigurationPair? configuration = null)
    {
        var file = solution.FullPath(project);
        if (!Solution.Supported(file) || !File.Exists(file))
            throw new InvalidDataException(L.T("The project \"{0}\" is not supported or cannot be found.", file));
        var nativeBuild = await UsesNativeMsBuild(file);
        var start = new ProcessStartInfo(nativeBuild ? await NativeMsBuildFor(file) : Environment.ProcessPath!)
        {
            WorkingDirectory = Path.GetDirectoryName(file)!
        };
        if (!nativeBuild) start.ArgumentList.Add(command);
        start.ArgumentList.Add(file);
        start.ArgumentList.Add("-nologo");
        start.ArgumentList.Add("-noAutoResponse");
        foreach (var (name, value) in Globals(solution, project, null, configuration)) start.Property(name, value);
        return start;
    }

    static string[] Values(string? list) =>
        (list ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    // Out-of-process evaluation with -getProperty/-getItem. For C++ projects, probe.targets is imported after
    // Microsoft.Cpp.targets to expose the item definitions (compiler and linker settings) as items.
    // `imports` also lists the imported files, read from the preprocessed project (-preprocess) written by the same run.
    internal static async Task<RawEvaluation> Cli(string file, Dictionary<string, string> globals, bool nativeEngine,
        string[] properties, string[] items, bool imports = false)
    {
        var start = new ProcessStartInfo(nativeEngine ? await NativeMsBuildFor(file) : Environment.ProcessPath!)
        {
            WorkingDirectory = Path.GetDirectoryName(file)!
        };
        var args = start.ArgumentList;
        if (!nativeEngine) args.Add("msbuild");
        args.Add(file);
        args.Add("-nologo");
        args.Add("-noAutoResponse");
        foreach (var (name, value) in globals) start.Property(name, value);
        var probe = Path.Combine(AppContext.BaseDirectory, "probe.targets");
        if (LanguageOf(file) == "cpp" && File.Exists(probe) &&
            !Solution.ReadSharedText(file).Contains("ForceImportAfterCppTargets", StringComparison.OrdinalIgnoreCase))
            start.Property("ForceImportAfterCppTargets", probe);
        args.Add("-getProperty:" + string.Join(",", properties));
        args.Add("-getItem:" + string.Join(",", items.Distinct()));
        // Keep structured results separate from localized MSBuild diagnostics.
        var output = Path.GetTempFileName();
        var preprocessed = imports ? Path.GetTempFileName() : null;
        try
        {
            args.Add("-getResultOutputFile:" + output);
            if (preprocessed != null) args.Add("-preprocess:" + preprocessed);
            await Run(start);
            using var document = JsonDocument.Parse(await File.ReadAllBytesAsync(output));
            var result = new RawEvaluation();
            var root = document.RootElement;
            if (root.TryGetProperty("Properties", out var values))
                foreach (var property in values.EnumerateObject()) result.Properties[property.Name] = property.Value.GetString() ?? "";
            if (root.TryGetProperty("Items", out var groups))
            foreach (var group in groups.EnumerateObject())
            foreach (var item in group.Value.EnumerateArray())
            {
                var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var entry in item.EnumerateObject())
                    if (entry.Value.ValueKind == JsonValueKind.String && entry.Value.GetString() is { Length: > 0 } text)
                        metadata[entry.Name] = text;
                result.Items.Add(new(group.Name, metadata.GetValueOrDefault("Identity") ?? "", metadata));
            }
            if (preprocessed != null) result.Imports.AddRange(PreprocessedImports(file, preprocessed));
            return result;
        }
        finally
        {
            File.Delete(output);
            if (preprocessed != null) File.Delete(preprocessed);
        }
    }

    // Files listed by a preprocessed project: MSBuild writes the full path of each import on its own line, in the comment
    // that opens and closes the imported content.
    static IEnumerable<string> PreprocessedImports(string file, string preprocessed)
    {
        var found = new HashSet<string>(Solution.Paths) { Path.GetFullPath(file) };
        foreach (var line in File.ReadLines(preprocessed))
        {
            var text = line.Trim();
            if (text.Length > 3 && !text.Contains('<') && !text.Contains('"') && Path.IsPathFullyQualified(text) && File.Exists(text))
                found.Add(Path.GetFullPath(text));
        }
        return found;
    }

    // Evaluates in process when the MSBuild locator is ready, otherwise with `dotnet msbuild`. C++ projects, and legacy
    // projects that fail to load in process, use Visual Studio MSBuild. Returns the engine name ("msbuild" or "native").
    // Results are reused from the evaluation cache while the files they depend on are unchanged (see EvaluationCache).
    internal static async Task<(RawEvaluation, string)> Raw(string file, Dictionary<string, string> globals, string[] properties, string[] items,
        string[]? metadata = null)
    {
        metadata ??= MetadataNames;
        var key = EvaluationCache.Enabled ? EvaluationCache.Key(file, globals, properties, items, metadata) : null;
        if (key != null && await EvaluationCache.Get(key, file) is { } hit) return hit;
        var generation = EvaluationCache.Generation;
        var started = DateTime.UtcNow;
        string[] requested = key == null ? properties : [.. properties, .. EvaluationCache.Properties.Except(properties, StringComparer.OrdinalIgnoreCase)];
        var result = await Evaluate(file, globals, requested, items, metadata, key != null);
        if (key != null) await EvaluationCache.Put(key, file, result.Item1, result.Item2, started, generation);
        return result;
    }

    static async Task<(RawEvaluation, string)> Evaluate(string file, Dictionary<string, string> globals, string[] properties, string[] items,
        string[] metadata, bool imports)
    {
        var nativeEngine = LanguageOf(file) == "cpp";
        if (!nativeEngine && Locator.Ready())
        {
            var fallback = !IsSdkStyle(file) && await FindNativeMsBuild() != null;
            try { return (await InProc.Evaluate(file, globals, properties, items, metadata), "msbuild"); }
            catch (Exception) when (fallback) { nativeEngine = true; }
        }
        var engine = nativeEngine ? "native" : "msbuild";
        if (imports)
        {
            // Without the list of imports (an MSBuild refusing -preprocess here), the result is not cached.
            try { return (await Cli(file, globals, nativeEngine, properties, items, imports: true), engine); }
            catch (Exception) { }
        }
        return (await Cli(file, globals, nativeEngine, properties, items), engine);
    }

    static readonly HashSet<string> Skipped = new(StringComparer.OrdinalIgnoreCase) { "bin", "obj", ".vs", ".git", "node_modules", "packages" };

    // Files under a folder (at most `limit`), skipping build output, package and hidden folders, and links.
    public static IEnumerable<string> Disk(string directory, int limit = 10000)
    {
        var pending = new Stack<string>([directory]);
        var count = 0;
        while (pending.TryPop(out var current))
        {
            IEnumerable<string> files, folders;
            try
            {
                files = Directory.EnumerateFiles(current).ToArray();
                folders = Directory.EnumerateDirectories(current).ToArray();
            }
            catch (UnauthorizedAccessException) { continue; }
            foreach (var file in files)
            {
                if (++count > limit) yield break;
                yield return file;
            }
            foreach (var folder in folders)
            {
                var name = Path.GetFileName(folder);
                if (!Skipped.Contains(name) && !name.StartsWith('.') &&
                    (new DirectoryInfo(folder).Attributes & (FileAttributes.Hidden | FileAttributes.ReparsePoint)) == 0)
                    pending.Push(folder);
            }
        }
    }

    // Read-only fallback for projects that cannot be evaluated: lists the folder contents with a warning.
    // Web sites (the project is a folder) list their subfolders too, so empty folders are shown, without the warning.
    static Evaluation FolderView(string location, string reason)
    {
        var website = Directory.Exists(location);
        var directory = website ? location : Path.GetDirectoryName(location)!;
        var evaluation = new Evaluation { Engine = "folder", Language = LanguageOf(location) };
        foreach (var file in Disk(directory, 5000))
        {
            if (Solution.Paths.Equals(file, location)) continue;
            evaluation.Files.Add(new(file, Path.GetRelativePath(directory, file).Replace('\\', '/'), "None", true, false, []));
        }
        if (website)
        {
            foreach (var folder in Folders(directory))
                evaluation.Files.Add(new(folder, Path.GetRelativePath(directory, folder).Replace('\\', '/'), "Folder", true, false, []));
            return evaluation;
        }
        evaluation.Issues.Add(new("warning", reason, location));
        return evaluation;
    }

    // Subfolders listed by Disk (the same skipped folders).
    static IEnumerable<string> Folders(string directory)
    {
        string[] folders;
        try { folders = Directory.GetDirectories(directory); }
        catch (UnauthorizedAccessException) { return []; }
        return folders.Where(folder =>
        {
            var name = Path.GetFileName(folder);
            return !Skipped.Contains(name) && !name.StartsWith('.') &&
                (new DirectoryInfo(folder).Attributes & (FileAttributes.Hidden | FileAttributes.ReparsePoint)) == 0;
        }).SelectMany(folder => Folders(folder).Prepend(folder)).Take(5000);
    }

    // .projitems file imported by a shared project (.shproj); it holds the shared items.
    static string Shared(string file)
    {
        var import = LoadXml(file).Descendants().FirstOrDefault(e => e.Name.LocalName == "Import" &&
            e.Attribute("Project")?.Value.EndsWith(".projitems", StringComparison.OrdinalIgnoreCase) == true);
        var value = import?.Attribute("Project")?.Value.Replace("$(MSBuildThisFileDirectory)", "")
            ?? throw new InvalidDataException(L.T("No .projitems file was found in the shared project."));
        return Solution.Resolve(Path.GetDirectoryName(file)!, value);
    }

    // File whose items are edited for a project: the .projitems file for shared projects, the project itself otherwise.
    public static string EditTarget(string project) =>
        LanguageOf(project) == "shared" ? Shared(project) : project;

    // Project XML read while the helper replaces the file (Changes.Write) can be locked for a moment, or missing for an
    // instant while File.Replace swaps it: retried like writes. Opened shared, so that an editor saving it meanwhile does
    // not fail the read either.
    static XDocument LoadXml(string file)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                using var stream = Solution.OpenShared(file);
                return XDocument.Load(stream);
            }
            catch (IOException error) when ((attempt < 30 && (error.HResult & 0xFFFF) is 32 or 33) || (attempt < 5 && error is FileNotFoundException))
            {
                Thread.Sleep(100);
            }
        }
    }

    // Custom item types declared literally in a project file (<AvailableItemName Include="X" />), the known ones excepted.
    public static string[] DeclaredItemTypes(string file)
    {
        try
        {
            return LoadXml(file).Root!.Elements().Where(e => e.Name.LocalName == "ItemGroup").Elements()
                .Where(e => e.Name.LocalName == "AvailableItemName")
                .SelectMany(e => Values(e.Attribute("Include")?.Value))
                .Where(name => IsItemTypeName(name) && !FileTypes.Contains(name, StringComparer.OrdinalIgnoreCase) &&
                    !ReferenceTypes.Contains(name, StringComparer.OrdinalIgnoreCase))
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        }
        catch (Exception) { return []; }
    }

    // MSBuild item type names: a letter or underscore, then letters, digits, underscores or hyphens.
    public static bool IsItemTypeName(string name) =>
        name.Length > 0 && (char.IsAsciiLetter(name[0]) || name[0] == '_') && name.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-');

    // Evaluates a project for the active (or given) configuration and target framework: files with their logical
    // location (link, C++ filter), references, packages, properties, C++ item definitions and issues.
    // showAll adds the files on disk that are not part of the project (Show All Files).
    // light only reads the properties, configurations and references, for operations on every project of a solution
    // (dependency graph, configuration choices): the default item globs (Compile, None...) are not expanded, and files,
    // C++ item definitions, packages and issues are left empty.
    public static async Task<Evaluation> Read(Solution solution, SolutionProjectModel project, bool ignoreFramework = false, bool showAll = false,
        string? extra = null, ConfigurationPair? configuration = null, bool light = false)
    {
        var file = solution.FullPath(project);
        if (!Path.Exists(file)) throw new FileNotFoundException(L.T("The project \"{0}\" cannot be found.", file));
        if (!Solution.Supported(file) || Directory.Exists(file))
            return FolderView(file, L.T("This project type is shown read-only (folder contents)."));
        var language = LanguageOf(file);
        var target = EditTarget(file);
        var directory = Path.GetDirectoryName(file)!;
        string[] properties = [.. BaseProperties, .. language == "cpp" ? CppProperties : DotnetProperties,
            .. extra == null ? [] : extra.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)];
        properties = properties.Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var declared = DeclaredItemTypes(target);
        // Central Package Management: package references without a version get the one of their PackageVersion item.
        string[] items = light ? [.. ReferenceTypes, "PackageVersion"]
            : [.. FileTypes, .. ReferenceTypes, "PackageVersion", .. declared, .. language == "cpp" ? DefinitionMetadata.Keys.ToArray() : []];
        var globals = Evaluation.Globals(solution, project, configuration: configuration);
        // The .NET SDK globs of the project folder take most of the evaluation time; references do not depend on them.
        if (light) globals["EnableDefaultItems"] = "false";
        RawEvaluation raw;
        string engine;
        try
        {
            (raw, engine) = await Raw(target, globals, properties, items);
        }
        catch (Exception error) when (language == "other")
        {
            return FolderView(file, L.T("MSBuild evaluation failed; showing the folder contents instead. {0}", error.Message));
        }
        string Value(string key) => raw.Properties.GetValueOrDefault(key) ?? "";
        var frameworks = Values(Value("TargetFrameworks"));
        if (frameworks.Length == 0) frameworks = Values(Value("TargetFramework"));
        var selected = ignoreFramework ? null : solution.Framework(file);
        if (selected != null && !frameworks.Contains(selected))
            throw new InvalidDataException(L.T("Target framework {0} is not available. Choose another framework for {1}.", selected, file));
        if (frameworks.Length > 0 && (selected ?? frameworks[0]) != Value("TargetFramework"))
        {
            globals["TargetFramework"] = selected ?? frameworks[0];
            (raw, engine) = await Raw(target, globals, properties, items);
        }
        var evaluation = new Evaluation
        {
            Configuration = Value("Configuration"), Platform = Value("Platform"), TargetFramework = Value("TargetFramework"),
            TargetFrameworks = frameworks, TargetPath = Value("TargetPath"), Engine = engine, Language = language,
            SdkStyle = language != "shared" && IsSdkStyle(file),
            Executable = language == "cpp" ? Value("ConfigurationType") == "Application"
                : Value("OutputType").ToLowerInvariant() is "exe" or "winexe",
            ItemTypes = declared, Cached = raw.Cached
        };
        foreach (var name in properties) evaluation.Properties[name] = Value(name);
        var choices = new List<ConfigurationPair>();
        // MSBuild 17.x tries to read FullPath for ProjectConfiguration items like Debug|x64.
        if (language == "cpp")
        {
            foreach (var item in LoadXml(file).Descendants().Where(e => e.Name.LocalName == "ProjectConfiguration"))
                if (item.Attribute("Include")?.Value.Split('|') is [var type, var platform])
                    choices.Add(new(type, platform));
        }
        if (choices.Count == 0)
        {
            foreach (var type in Values(Value("Configurations")).DefaultIfEmpty(Value("Configuration")))
            foreach (var platform in Values(Value("Platforms")).DefaultIfEmpty(Value("Platform")))
                choices.Add(new(type, ConfigurationPair.DisplayPlatform(platform)));
        }
        evaluation.Choices = choices.Where(c => c.ConfigurationName.Length > 0).Distinct().ToArray();
        var filters = new Dictionary<string, string>(Solution.Paths);
        if (!light && language == "cpp" && File.Exists(file + ".filters"))
        {
            foreach (var element in LoadXml(file + ".filters").Descendants())
            {
                if (element.Name.LocalName == "Filter" && element.Parent?.Attribute("Include") is { } include)
                    filters[Solution.Resolve(directory, include.Value)] = element.Value;
                else if (element.Name.LocalName == "Filter" && element.Attribute("Include") is { } filter)
                    evaluation.Filters.Add(filter.Value.Replace('\\', '/'));
            }
        }
        var included = new HashSet<string>(Solution.Paths) { file, file + ".filters", file + ".user" };
        var root = Path.GetDirectoryName(target)!;
        var central = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in raw.Items)
        {
            string? Metadata(string key) => item.Metadata.GetValueOrDefault(key);
            if (item.Type == "PackageVersion")
            {
                if (Metadata("Version") is { Length: > 0 } version) central[item.Identity] = version;
                continue;
            }
            var full = Metadata("FullPath") ?? Solution.Resolve(root, item.Identity);
            if (item.Identity.Contains(Probe))
            {
                if (!evaluation.Definitions.ContainsKey(item.Type) && DefinitionMetadata.TryGetValue(item.Type, out var names))
                    evaluation.Definitions[item.Type] = names.ToDictionary(n => n, n => Metadata(n) ?? "");
                continue;
            }
            if (ReferenceTypes.Contains(item.Type))
            {
                var isProject = item.Type is "ProjectReference" or "Analyzer";
                var link = isProject ? full : Metadata("HintPath") is { Length: > 0 } hint ? Solution.Resolve(root, hint) : null;
                var implicitly = Metadata("IsImplicitlyDefined")?.Equals("true", StringComparison.OrdinalIgnoreCase) == true;
                evaluation.References.Add(new(item.Type, isProject ? Path.GetFileName(item.Identity.Replace('\\', '/')) : item.Identity,
                    link, Metadata("Version") ?? Metadata("VersionOverride"), link == null || File.Exists(link), implicitly));
                continue;
            }
            included.Add(full);
            if (Metadata("Visible")?.Equals("false", StringComparison.OrdinalIgnoreCase) == true) continue;
            if (language != "shared" && Metadata("DefiningProjectFullPath")?.EndsWith(".projitems", StringComparison.OrdinalIgnoreCase) == true)
                continue;
            var relative = Path.GetRelativePath(root, full);
            var outside = relative.StartsWith("..") || Path.IsPathRooted(relative);
            var logical = filters.TryGetValue(full, out var filter) ? Path.Combine(filter, Path.GetFileName(full))
                : Metadata("Link") is { Length: > 0 } alias ? alias : outside ? Path.GetFileName(full) : relative;
            var metadata = MetadataNames.Where(item.Metadata.ContainsKey)
                .ToDictionary(n => n, n => item.Metadata[n]);
            evaluation.Files.Add(new(full, logical.Replace('\\', '/'), item.Type, Path.Exists(full),
                outside || Metadata("Link") is { Length: > 0 }, metadata));
        }
        for (var i = 0; i < evaluation.References.Count; i++)
            if (evaluation.References[i] is { Kind: "PackageReference", Version: null } reference && central.TryGetValue(reference.Name, out var version))
                evaluation.References[i] = reference with { Version = version };
        foreach (var import in LoadXml(file).Descendants().Where(e => e.Name.LocalName == "Import" &&
            e.Attribute("Label")?.Value == "Shared"))
        {
            var path = Solution.Resolve(directory, import.Attribute("Project")!.Value.Replace("$(MSBuildThisFileDirectory)", ""));
            evaluation.References.Add(new("SharedProject", Path.GetFileNameWithoutExtension(path), path, null, File.Exists(path), false));
        }
        if (light) return evaluation;
        ReadPackages(evaluation, Value("ProjectAssetsFile"));
        if (language == "cpp") ReadVcpkg(evaluation, directory, solution.Directory);
        Check(solution, evaluation, file);
        if (showAll)
        {
            foreach (var path in Disk(root))
                if (!included.Contains(path) && !Path.GetExtension(path).Equals(".user", StringComparison.OrdinalIgnoreCase))
                    evaluation.Extra.Add(Path.GetRelativePath(root, path).Replace('\\', '/'));
        }
        return evaluation;
    }

    // Light evaluations of several projects in one batch (Configuration Manager), in the same order; null for a project
    // that cannot be evaluated.
    public static async Task<Evaluation?[]> ReadLight(Solution solution, string[] projects)
    {
        using var batch = InProc.Batch();
        var results = new Evaluation?[projects.Length];
        for (var i = 0; i < projects.Length; i++)
        {
            try { results[i] = await Read(solution, solution.Project(projects[i]), ignoreFramework: true, light: true); }
            catch (Exception) { }
        }
        return results;
    }

    // Resolved packages (selected target framework) and restore diagnostics from project.assets.json.
    static void ReadPackages(Evaluation evaluation, string assets)
    {
        var packages = evaluation.References.Where(r => r.Kind == "PackageReference").ToList();
        if (assets.Length == 0 || !File.Exists(assets))
        {
            if (packages.Count > 0)
                evaluation.Issues.Add(new("warning", L.T("NuGet packages are not restored. Run Restore."), null));
            return;
        }
        using var document = JsonDocument.Parse(File.ReadAllBytes(assets));
        var root = document.RootElement;
        if (root.TryGetProperty("targets", out var targets))
        {
            JsonElement? selected = null;
            foreach (var target in targets.EnumerateObject())
            {
                if (target.Name.Contains('/')) continue;
                if (selected == null || target.Name.Equals(evaluation.TargetFramework, StringComparison.OrdinalIgnoreCase))
                    selected = target.Value;
            }
            if (selected is { } libraries)
            foreach (var library in libraries.EnumerateObject())
            {
                var parts = library.Name.Split('/');
                var type = library.Value.TryGetProperty("type", out var kind) ? kind.GetString() ?? "" : "";
                var dependencies = library.Value.TryGetProperty("dependencies", out var list)
                    ? list.EnumerateObject().Select(d => d.Name).ToArray() : [];
                evaluation.Packages.Add(new(parts[0], parts.ElementAtOrDefault(1) ?? "", type, dependencies));
            }
        }
        foreach (var package in packages)
            if (!evaluation.Packages.Any(p => p.Name.Equals(package.Name, StringComparison.OrdinalIgnoreCase)))
                evaluation.Issues.Add(new("warning", L.T("The package {0} is not restored.", package.Name), null));
        if (root.TryGetProperty("logs", out var logs))
        foreach (var log in logs.EnumerateArray())
        {
            var level = log.TryGetProperty("level", out var value) ? value.GetString() : "Warning";
            var message = log.TryGetProperty("message", out var text) ? text.GetString() : null;
            var code = log.TryGetProperty("code", out var id) ? id.GetString() : null;
            if (message != null) evaluation.Issues.Add(new(level == "Error" ? "error" : "warning", $"{code}: {message}", null));
        }
    }

    // Nearest vcpkg.json (manifest mode), searched from the project folder up to the solution folder.
    static void ReadVcpkg(Evaluation evaluation, string directory, string solutionDirectory)
    {
        for (var current = directory; current != null; current = Path.GetDirectoryName(current))
        {
            var manifest = Path.Combine(current, "vcpkg.json");
            if (File.Exists(manifest))
            {
                evaluation.Vcpkg = manifest;
                try
                {
                    using var document = JsonDocument.Parse(File.ReadAllBytes(manifest));
                    if (document.RootElement.TryGetProperty("dependencies", out var list))
                        foreach (var entry in list.EnumerateArray())
                            evaluation.VcpkgDependencies.Add(entry.ValueKind == JsonValueKind.String ? entry.GetString()!
                                : entry.GetProperty("name").GetString()!);
                }
                catch (Exception error) when (error is JsonException or KeyNotFoundException)
                {
                    evaluation.Issues.Add(new("error", L.T("vcpkg.json is invalid: {0}", error.Message), manifest));
                }
                return;
            }
            if (Solution.Paths.Equals(Path.TrimEndingDirectorySeparator(current), Path.TrimEndingDirectorySeparator(solutionDirectory)))
                return;
        }
    }

    // Broken references, referenced projects missing from the solution and missing files.
    static void Check(Solution solution, Evaluation evaluation, string file)
    {
        var projects = solution.Model.SolutionProjects.Select(solution.FullPath).ToHashSet(Solution.Paths);
        foreach (var reference in evaluation.References)
        {
            if (!reference.Exists)
                evaluation.Issues.Add(new(reference.Kind == "ProjectReference" ? "error" : "warning",
                    L.T("The reference \"{0}\" ({1}) cannot be found.", reference.Path ?? "", reference.Kind), reference.Path));
            else if (reference.Kind == "ProjectReference" && reference.Path != null && !projects.Contains(reference.Path))
                evaluation.Issues.Add(new("warning", L.T("The referenced project \"{0}\" is not part of the solution.", reference.Path), reference.Path));
        }
        foreach (var item in evaluation.Files.Where(f => !f.Exists && f.Kind != "Folder"))
            evaluation.Issues.Add(new("warning", L.T("The file \"{0}\" cannot be found.", item.Path), item.Path));
    }
}
