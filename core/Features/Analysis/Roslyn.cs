using System.Diagnostics;
using System.Reflection;
using System.Runtime.Loader;
using Microsoft.CodeAnalysis;

// Roslyn (Microsoft.CodeAnalysis*) is not shipped with the helper: like MSBuild through MSBuildLocator, it is loaded at
// run time from the installed .NET SDK (sdk/<version>/Roslyn/bincore). Ensure must complete before any Roslyn type is
// touched, so callers keep Roslyn types out of their own signatures and call [NoInlining] entry points afterwards.
static class RoslynHost
{
    static readonly SemaphoreSlim gate = new(1, 1);
    static readonly string[] Compiler = ["Microsoft.CodeAnalysis", "Microsoft.CodeAnalysis.CSharp", "Microsoft.CodeAnalysis.VisualBasic"];
    static readonly Version Minimum = new(4, 8);
    // Simple names of the runtime's assemblies (trusted platform assemblies): analyzers share them with the host.
    static readonly HashSet<string> Platform = new(((AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") as string) ?? "")
        .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries).Select(Path.GetFileNameWithoutExtension)
        .OfType<string>(), StringComparer.OrdinalIgnoreCase);

    // Roslyn folder of the SDK in use, and the SDK folder itself.
    public static string? Directory { get; private set; }
    public static string? Sdk { get; private set; }

    public static async Task Ensure(string solutionDirectory)
    {
        if (Directory != null) return;
        await gate.WaitAsync();
        try
        {
            if (Directory != null) return;
            var sdk = await SdkDirectory(solutionDirectory);
            var bincore = Path.Combine(sdk, "Roslyn", "bincore");
            var main = Path.Combine(bincore, "Microsoft.CodeAnalysis.dll");
            if (!File.Exists(main))
                throw new FileNotFoundException(L.T("The C# compiler (Roslyn) was not found in the .NET SDK \"{0}\".", sdk));
            var version = AssemblyName.GetAssemblyName(main).Version ?? new Version();
            if (version < Minimum)
                throw new NotSupportedException(L.T("The compiler of the .NET SDK \"{0}\" is too old (Roslyn {1}); install the .NET 8 SDK or later.", sdk, version));
            AssemblyLoadContext.Default.Resolving += (_, name) => Resolve(bincore, name);
            Sdk = sdk;
            Directory = bincore;
        }
        finally { gate.Release(); }
    }

    // The registered MSBuild exports its SDK folder (MSBuildLocator); otherwise `dotnet --version` resolves it like the CLI.
    static async Task<string> SdkDirectory(string solutionDirectory)
    {
        if (Locator.Ready() && Environment.GetEnvironmentVariable("MSBuildExtensionsPath") is { Length: > 0 } extensions &&
            File.Exists(Path.Combine(extensions, "Roslyn", "bincore", "Microsoft.CodeAnalysis.dll")))
            return Path.TrimEndingDirectorySeparator(extensions);
        var start = new ProcessStartInfo(Environment.ProcessPath!) { WorkingDirectory = solutionDirectory };
        start.ArgumentList.Add("--version");
        var version = (await Evaluation.Run(start, 60)).Trim();
        return Path.Combine(Path.GetDirectoryName(Environment.ProcessPath!)!, "sdk", version);
    }

    static string? CompilerName(string name) =>
        Compiler.FirstOrDefault(c => name.Equals(c, StringComparison.OrdinalIgnoreCase) ||
            name.Equals(c + ".resources", StringComparison.OrdinalIgnoreCase));

    static Assembly? Resolve(string bincore, AssemblyName name)
    {
        if (name.Name == null || CompilerName(name.Name) == null) return null;
        var file = string.IsNullOrEmpty(name.CultureName) ? Path.Combine(bincore, name.Name + ".dll")
            : Path.Combine(bincore, name.CultureName, name.Name + ".dll");
        return File.Exists(file) ? AssemblyLoadContext.Default.LoadFromAssemblyPath(file) : null;
    }

    // Assemblies analyzers must share with the host: the compiler and the runtime.
    public static bool Shared(AssemblyName name) =>
        name.Name != null && (CompilerName(name.Name) != null || string.IsNullOrEmpty(name.CultureName) && Platform.Contains(name.Name));
}

// Loads analyzer and generator assemblies like the compiler: one collectible context per folder, so that the
// assemblies of a folder see each other. Files are loaded from memory (never locked, e.g. analyzers built by the
// solution); a folder whose assemblies changed on disk gets a new context.
sealed class AnalyzerLoader : IAnalyzerAssemblyLoader
{
    public static readonly AnalyzerLoader Instance = new();
    readonly Dictionary<string, FolderContext> contexts = new(Solution.Paths);

    public void AddDependencyLocation(string fullPath) { }

    public Assembly LoadFromPath(string fullPath)
    {
        FolderContext? context;
        lock (contexts)
        {
            var directory = Path.GetDirectoryName(fullPath)!;
            if (!contexts.TryGetValue(directory, out context) || context.Stale)
            {
                context?.Unload();
                contexts[directory] = context = new FolderContext(directory);
            }
        }
        return context.LoadFile(fullPath);
    }

    public static (DateTime, long) Stamp(string file)
    {
        var info = new FileInfo(file);
        return info.Exists ? (info.LastWriteTimeUtc, info.Length) : (DateTime.MinValue, -1);
    }

    sealed class FolderContext(string directory) : AssemblyLoadContext("drlove-analyzers:" + directory, isCollectible: true)
    {
        readonly Dictionary<string, (Assembly Assembly, string File, (DateTime, long) Stamp)> loaded = new(StringComparer.OrdinalIgnoreCase);

        public bool Stale
        {
            get { lock (loaded) return loaded.Values.Any(entry => Stamp(entry.File) != entry.Stamp); }
        }

        public Assembly LoadFile(string file)
        {
            var name = AssemblyName.GetAssemblyName(file);
            var key = name.Name + "|" + name.CultureName;
            lock (loaded)
            {
                if (loaded.TryGetValue(key, out var entry)) return entry.Assembly;
                var stamp = Stamp(file);
                var assembly = LoadFromStream(new MemoryStream(File.ReadAllBytes(file)));
                loaded[key] = (assembly, file, stamp);
                return assembly;
            }
        }

        protected override Assembly? Load(AssemblyName name)
        {
            if (name.Name == null || RoslynHost.Shared(name)) return null;
            var file = string.IsNullOrEmpty(name.CultureName) ? Path.Combine(directory, name.Name + ".dll")
                : Path.Combine(directory, name.CultureName, name.Name + ".dll");
            return File.Exists(file) ? LoadFile(file) : null;
        }
    }
}
