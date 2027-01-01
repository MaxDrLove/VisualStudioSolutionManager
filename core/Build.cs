using System.Diagnostics;

static class Build
{
    // Compile: one C++ source file (ClCompile with SelectedFiles, Visual Studio's Ctrl+F7). Custom: the MSBuild targets
    // and global properties of "Run MSBuild Target...".
    static readonly string[] Targets = ["Build", "Rebuild", "Clean", "Restore", "Publish", "Test", "Pack", "Compile", "Custom"];
    static readonly string[] Verbosities = ["quiet", "minimal", "normal", "detailed", "diagnostic"];
    static readonly System.Text.RegularExpressions.Regex Name = new(@"^[A-Za-z_][A-Za-z0-9_.\-]*$");

    // Escapes MSBuild separators so the whole value reaches MSBuild as a single property.
    public static void Property(this ProcessStartInfo start, string name, string value)
    {
        var escaped = value.Replace("%", "%25").Replace(";", "%3B").Replace(",", "%2C");
        start.ArgumentList.Add($"-property:{name}={escaped}");
    }

    static string Command(string target) => target switch
    {
        "Clean" => "clean", "Restore" => "restore", "Publish" => "publish", "Test" => "test", "Pack" => "pack",
        "Compile" or "Custom" => "msbuild", _ => "build"
    };

    // Targets of "Run MSBuild Target...", separated by semicolons, each a valid MSBuild name.
    static string CustomTargets(Request request)
    {
        var targets = (request.OptionalText("targets") ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (targets.Length == 0 || targets.Any(t => !Name.IsMatch(t)))
            throw new ArgumentException(L.T("Enter one or more MSBuild target names separated by semicolons."));
        return string.Join(";", targets);
    }

    // The C++ targets select the ClCompile items whose %(Identity) equals SelectedFiles as text, so the file is spelled like
    // its Include: the literal value, the full path when the Include starts with a directory property ($(ProjectDir),
    // $(MSBuildThisFileDirectory) of shared items...), otherwise the relative path Visual Studio writes.
    static string SelectedFile(string project, string source)
    {
        var directory = Path.GetDirectoryName(project)!;
        var full = Path.GetFullPath(source);
        var includes = System.Xml.Linq.XDocument.Load(project).Descendants().Where(e => e.Name.LocalName == "ClCompile")
            .SelectMany(e => (e.Attribute("Include")?.Value ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .ToList();
        var literal = includes.FirstOrDefault(i => !i.Contains("$(") && !i.Contains('*') && Solution.Paths.Equals(Solution.Resolve(directory, i), full));
        if (literal != null) return literal;
        if (includes.Any(i => i.Contains("$(") && Solution.Paths.Equals(i[(i.LastIndexOfAny(['\\', '/', ')']) + 1)..], Path.GetFileName(full))))
            return full;
        var relative = Path.GetRelativePath(directory, full);
        return relative.StartsWith("..") || Path.IsPathRooted(relative) ? full : relative;
    }

    // Unloaded projects are excluded with a temporary solution filter, like Visual Studio.
    internal static List<string> Loaded(Solution solution)
    {
        var unloaded = (solution.Settings?.Unloaded ?? []).ToHashSet(Solution.Paths);
        var loaded = (solution.Settings?.Loaded ?? []).ToHashSet(Solution.Paths);
        return solution.Model.SolutionProjects.Select(solution.FullPath)
            .Where(p => !unloaded.Contains(p) && (solution.Filter == null || solution.Filter.Contains(p) || loaded.Contains(p)))
            .Where(p => Solution.Supported(p) && File.Exists(p) && Evaluation.LanguageOf(p) != "shared")
            .ToList();
    }

    // Canonical MSBuild format so the message lands in the Problems panel.
    static int Fail(string file, string message)
    {
        Console.Error.WriteLine($"{file} : error MS0001: {message}");
        return 1;
    }

    static void Warn(string file, string message) => Console.Error.WriteLine($"{file} : warning MS0002: {message}");

    // Returns the Visual Studio MSBuild able to load the .NET SDK when native builds include SDK projects, or why none can.
    static async Task<(string? MsBuild, string? Problem)> Engine(bool native, IReadOnlyCollection<string> projects, string directory)
    {
        var com = projects.Where(Evaluation.HasComReferences).Select(Path.GetFileName).ToList();
        if (!native && com.Count > 0)
            return (null, L.T("COM references ({0}): dotnet build does not support ResolveComReference (MSB4803). Install Visual Studio or Build Tools to build these projects.",
                string.Join(", ", com)));
        if (!native) return (null, null);
        var cpp = projects.Where(p => Evaluation.LanguageOf(p) == "cpp").ToList();
        if (!projects.Any(p => Evaluation.LanguageOf(p) != "cpp" && Evaluation.IsSdkStyle(p)))
            return (await Evaluation.NativeMsBuildForToolsets(cpp.SelectMany(Evaluation.Toolsets).Distinct(StringComparer.OrdinalIgnoreCase).ToArray()), null);
        var (msbuild, problem) = await Evaluation.NativeMsBuildForSdk(directory,
            cpp.Count == 0 ? null : cpp.SelectMany(Evaluation.Toolsets).Distinct(StringComparer.OrdinalIgnoreCase).ToArray());
        if (problem == null) return (msbuild, null);
        return (null, com.Count > 0 ? L.T("COM references ({0}) are built with Visual Studio MSBuild: {1}", string.Join(", ", com), problem)
            : L.T("C++ or non-SDK projects are built with Visual Studio MSBuild alongside .NET SDK projects: {0}", problem));
    }

    // Builds one project (request.Project) or the loaded projects of the solution and returns the process exit code
    // (2 when cancelled). Output is streamed to the console; setup failures are reported as MS0001 diagnostics.
    public static async Task<int> Execute(Solution solution, Request request)
    {
        if (!Targets.Contains(request.Target)) throw new ArgumentException(L.T("This MSBuild target is not supported."));
        var target = request.Target!;
        // A second line or a closed extension host cancels the entire build tree.
        var cancelled = Task.Run(Console.ReadLine);
        ProcessStartInfo start;
        bool native;
        // Like Visual Studio, Restore and builds also restore the packages of packages.config projects.
        List<string> packagesConfig;
        string? temporary = null;
        if (request.Project != null)
        {
            var project = solution.Project(request.Project);
            var file = solution.FullPath(project);
            if (Evaluation.LanguageOf(file) == "shared")
                throw new InvalidOperationException(L.T("A shared project is built by the projects that import it."));
            if (target == "Compile" && Evaluation.LanguageOf(file) != "cpp")
                throw new InvalidOperationException(L.T("Compile applies to the source files of C++ projects."));
            native = await Evaluation.UsesNativeMsBuild(file);
            packagesConfig = PackagesConfig.FileOf(file) != null ? [file] : [];
            var (msbuild, problem) = await Engine(native, [file], Path.GetDirectoryName(file)!);
            if (problem != null) return Fail(file, problem);
            if (native && target == "Test") throw new InvalidOperationException(L.T("Tests are run with dotnet test on .NET SDK projects."));
            var evaluation = await Evaluation.Read(solution, project);
            // Publish with a profile (Publish window): the .NET SDK imports the profile named by PublishProfile; its
            // configuration and platform replace the solution's, and PublishDir carries the folder of web Folder profiles.
            var profile = target == "Publish" ? request.OptionalText("publishProfile") : null;
            ConfigurationPair? configuration = null;
            if (profile != null)
            {
                var active = solution.ResolveConfiguration(project);
                configuration = new ConfigurationPair(request.OptionalText("configuration") ?? active.ConfigurationName,
                    request.OptionalText("platform") ?? active.Platform);
            }
            start = await Evaluation.ProjectCommand(solution, project, Command(target), configuration);
            if (msbuild != null) start.FileName = msbuild;
            // A package contains every target framework of a multi-targeted project.
            if (evaluation.TargetFrameworks.Length > 1 && target is not ("Restore" or "Clean" or "Pack"))
                start.Property("TargetFramework", (profile != null ? request.OptionalText("framework") : null) ?? evaluation.TargetFramework);
            if (request.Flag == true) start.Property("BuildProjectReferences", "false");
            if (target == "Compile")
            {
                // Like Visual Studio's Compile (Ctrl+F7): the ClCompile target restricted to one file, without linking.
                var source = request.OptionalText("file") ?? throw new ArgumentException(L.T("No file was specified."));
                start.Property("SelectedFiles", SelectedFile(file, source));
            }
            if (target == "Custom")
                foreach (var (name, value) in request.Field<Dictionary<string, string>>("properties") ?? [])
                {
                    if (!Name.IsMatch(name)) throw new ArgumentException(L.T("Invalid MSBuild property name: {0}", name));
                    start.Property(name, value);
                }
            if (profile != null)
            {
                start.Property("PublishProfile", profile);
                if (request.OptionalText("publishDir") is { Length: > 0 } publishDir) start.Property("PublishDir", publishDir);
            }
        }
        else
        {
            if (target is "Compile" or "Custom") throw new InvalidOperationException(L.T("Select a project."));
            var loaded = Loaded(solution);
            // Build Selection: the selected projects (or those of a solution folder) among the loaded ones.
            if (request.Field<string[]>("projects") is { } selection)
            {
                var wanted = selection.Select(Path.GetFullPath).ToHashSet(Solution.Paths);
                loaded = loaded.Where(wanted.Contains).ToList();
                if (loaded.Count == 0) throw new InvalidOperationException(L.T("None of the selected projects is loaded."));
            }
            var all = solution.Model.SolutionProjects.Count(p => Solution.Supported(p.FilePath) && File.Exists(solution.FullPath(p)) &&
                Evaluation.LanguageOf(p.FilePath) != "shared");
            native = false;
            foreach (var project in loaded)
                if (await Evaluation.UsesNativeMsBuild(project)) native = true;
            packagesConfig = loaded.Where(project => PackagesConfig.FileOf(project) != null).ToList();
            if (native && target == "Test") throw new InvalidOperationException(L.T("Running solution tests requires .NET SDK projects only."));
            var file = solution.FilePath;
            if (loaded.Count == 0) throw new InvalidOperationException(L.T("There is no loaded project to build."));
            var (msbuild, problem) = await Engine(native, loaded, solution.Directory);
            if (problem != null) return Fail(file, problem);
            if (loaded.Count != all || solution.FilterPath != null)
            {
                if (solution.FilterPath != null && solution.Filter!.SetEquals(loaded)) file = solution.FilterPath;
                else
                {
                    temporary = Path.Combine(Path.GetTempPath(), $"ms-{Guid.NewGuid():N}.slnf");
                    await File.WriteAllBytesAsync(temporary, Solution.FilterBytes(temporary, solution.FilePath, loaded));
                    file = temporary;
                }
            }
            start = new ProcessStartInfo(native ? msbuild ?? await Evaluation.NativeMsBuild() : Environment.ProcessPath!)
            {
                WorkingDirectory = solution.Directory
            };
            if (!native) start.ArgumentList.Add(Command(target));
            start.ArgumentList.Add(file);
            start.ArgumentList.Add("-nologo");
            start.ArgumentList.Add("-noAutoResponse");
            start.Property("Configuration", solution.Active.ConfigurationName);
            start.Property("Platform", solution.Active.Platform);
        }
        try
        {
            if (native && target is "Build" or "Rebuild" or "Publish" or "Pack") start.ArgumentList.Add("-restore");
            var restoresPackagesConfig = packagesConfig.Count > 0 && target is "Restore" or "Build" or "Rebuild" or "Publish";
            if (restoresPackagesConfig) start.Property("RestorePackagesConfig", "true");
            if (target == "Compile") start.ArgumentList.Add("-target:ClCompile");
            else if (target == "Custom") start.ArgumentList.Add("-target:" + CustomTargets(request));
            else if (native || target == "Rebuild") start.ArgumentList.Add("-target:" + target);
            var verbosity = request.OptionalText("verbosity");
            start.ArgumentList.Add("-verbosity:" + (verbosity != null && Verbosities.Contains(verbosity) ? verbosity : "minimal"));
            // Parallel project builds (Visual Studio's "maximum number of parallel project builds"); 0 keeps the build tool's default.
            if (target != "Test" && request.Field<int?>("maxCpuCount") is int nodes && nodes > 0)
                start.ArgumentList.Add($"-maxCpuCount:{nodes}");
            // "Build with Binary Log" (diagnostics feature area): the whole build is recorded for the structured log viewer.
            if (request.OptionalText("binaryLog") is { Length: > 0 } binaryLog)
            {
                binaryLog = Path.GetFullPath(binaryLog);
                Directory.CreateDirectory(Path.GetDirectoryName(binaryLog)!);
                start.ArgumentList.Add("-bl:" + binaryLog);
            }
            if (target != "Test")
            {
                start.ArgumentList.Add("-nodeReuse:false");
                // The build terminal shows MSBuild's colors: ANSI sequences, even though the output is redirected.
                start.ArgumentList.Add("-consoleLoggerParameters:NoSummary;" + (request.Field<bool>("colors") ? "ForceConsoleColor" : "DisableConsoleColor"));
            }
            start.Property("GenerateFullPaths", "true");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true;
            Evaluation.Isolate(start);
            // Force English dotnet/MSBuild output so diagnostics follow the canonical format parsed by the extension.
            start.Environment["DOTNET_CLI_UI_LANGUAGE"] = "en-US";
            start.Environment["VSLANG"] = "1033";
            start.Environment["DOTNET_NOLOGO"] = "1";
            if (cancelled.IsCompleted) return 2;
            // NuGet restores packages.config with Visual Studio MSBuild only, "not with dotnet.exe", which then reports that
            // there is nothing to restore: without Visual Studio (Linux, macOS), the reason is given instead.
            if (restoresPackagesConfig && !native)
                foreach (var project in packagesConfig)
                    Warn(project, L.T("The packages.config packages are not restored: NuGet restores them with Visual Studio MSBuild only, not with dotnet. Install Visual Studio or Build Tools, or migrate the project to PackageReference."));
            Console.WriteLine($"{start.FileName} {string.Join(" ", start.ArgumentList)}");
            using var process = Process.Start(start) ?? throw new IOException(L.T("Unable to start the build."));
            process.StandardInput.Close();
            var finished = process.WaitForExitAsync();
            if (await Task.WhenAny(finished, cancelled) == cancelled && !process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                await finished;
                return 2;
            }
            await finished;
            return process.ExitCode;
        }
        finally
        {
            if (temporary != null) File.Delete(temporary);
        }
    }
}
