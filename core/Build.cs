using System.Diagnostics;

static class Build
{
    static readonly string[] Targets = ["Build", "Rebuild", "Clean", "Restore", "Publish", "Test", "Pack"];

    // Escapes MSBuild separators so the whole value reaches MSBuild as a single property.
    public static void Property(this ProcessStartInfo start, string name, string value)
    {
        var escaped = value.Replace("%", "%25").Replace(";", "%3B").Replace(",", "%2C");
        start.ArgumentList.Add($"-property:{name}={escaped}");
    }

    static string Command(string target) => target switch
    {
        "Clean" => "clean", "Restore" => "restore", "Publish" => "publish", "Test" => "test", "Pack" => "pack", _ => "build"
    };

    // Unloaded projects are excluded with a temporary solution filter, like Visual Studio.
    static List<string> Loaded(Solution solution)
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
        Console.Error.WriteLine($"{file} : error DRLOVE1: {message}");
        return 1;
    }

    static void Warn(string file, string message) => Console.Error.WriteLine($"{file} : warning DRLOVE2: {message}");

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
    // (2 when cancelled). Output is streamed to the console; setup failures are reported as DRLOVE1 diagnostics.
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
            native = await Evaluation.UsesNativeMsBuild(file);
            packagesConfig = PackagesConfig.FileOf(file) != null ? [file] : [];
            var (msbuild, problem) = await Engine(native, [file], Path.GetDirectoryName(file)!);
            if (problem != null) return Fail(file, problem);
            if (native && target == "Test") throw new InvalidOperationException(L.T("Tests are run with dotnet test on .NET SDK projects."));
            var evaluation = await Evaluation.Read(solution, project);
            start = await Evaluation.ProjectCommand(solution, project, Command(target));
            if (msbuild != null) start.FileName = msbuild;
            // A package contains every target framework of a multi-targeted project.
            if (evaluation.TargetFrameworks.Length > 1 && target is not ("Restore" or "Clean" or "Pack"))
                start.Property("TargetFramework", evaluation.TargetFramework);
            if (request.Flag == true) start.Property("BuildProjectReferences", "false");
        }
        else
        {
            var loaded = Loaded(solution);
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
                    temporary = Path.Combine(Path.GetTempPath(), $"drlove-{Guid.NewGuid():N}.slnf");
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
            if (native || target == "Rebuild") start.ArgumentList.Add("-target:" + target);
            start.ArgumentList.Add("-verbosity:minimal");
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
                start.ArgumentList.Add("-consoleLoggerParameters:NoSummary;DisableConsoleColor");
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
