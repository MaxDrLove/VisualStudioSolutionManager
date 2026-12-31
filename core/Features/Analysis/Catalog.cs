using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Globalization;
using System.Runtime.CompilerServices;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Diagnostics;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.VisualBasic;

record RuleEntry(string Id, string Title, string Category, string DefaultSeverity, bool EnabledByDefault, string? HelpLink,
    string Description, string Message, bool Configurable, string Effective, string Source, string? SourceFile, bool Promoted);
record AnalyzerAssemblyEntry(string Path, string Name, string? Version, string Origin, string? Package, string? PackageVersion,
    bool Explicit, int Analyzers, int Generators, string[] Errors, List<RuleEntry> Rules);
record ConfigEntry(string Path, bool Global, int Level, bool Generated);
record CatalogResult(string Project, string Language, string Configuration, string Platform, string TargetFramework,
    List<AnalyzerAssemblyEntry> Assemblies, List<ConfigEntry> Configs, string? RuleSet, string GeneralOption,
    string[] NoWarn, string[] WarningsAsErrors, string[] WarningsNotAsErrors);

// Rule descriptors of one analyzer assembly for one language (cached by file stamp).
sealed record AssemblyRules(string Name, string? Version, int Analyzers, int Generators, string[] Errors,
    ImmutableArray<DiagnosticDescriptor> Descriptors);

// An analyzer config file (.editorconfig or global config) parsed by Roslyn, with the global flag and level that
// Roslyn keeps internal: global when named .globalconfig or declaring is_global; global_level, otherwise 100 for
// .globalconfig files and 0 for the others.
sealed record ConfigFile(string Path, AnalyzerConfig Config, bool Global, int Level)
{
    public static ConfigFile Read(string path)
    {
        var text = File.ReadAllText(path);
        var named = System.IO.Path.GetFileName(path).Equals(".globalconfig", StringComparison.OrdinalIgnoreCase);
        bool global = named;
        int? level = null;
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.Trim();
            if (line.StartsWith('[')) break;
            if (line.Length == 0 || line[0] is '#' or ';') continue;
            var parts = line.Split('=', 2, StringSplitOptions.TrimEntries);
            if (parts.Length != 2) continue;
            if (parts[0].Equals("is_global", StringComparison.OrdinalIgnoreCase)) global |= parts[1].Equals("true", StringComparison.OrdinalIgnoreCase);
            else if (parts[0].Equals("global_level", StringComparison.OrdinalIgnoreCase) && int.TryParse(parts[1], out var value)) level = value;
        }
        return new(path, AnalyzerConfig.Parse(SourceText.From(text), path), global, level ?? (named ? 100 : 0));
    }
}

// Compiler command line parsed by Roslyn, with the analyzer config files of the project.
sealed class ParsedCompile
{
    public required CompileInfo Info { get; init; }
    public required CommandLineArguments Arguments { get; init; }
    public string LanguageName => Info.Language == "cs" ? LanguageNames.CSharp : LanguageNames.VisualBasic;

    public static ParsedCompile Parse(CompileInfo info)
    {
        var split = info.Arguments.SelectMany(a => CommandLineParser.SplitCommandLineIntoArguments(a, removeHashComments: false)).ToList();
        CommandLineArguments arguments = info.Language == "cs"
            ? CSharpCommandLineParser.Default.Parse(split, info.Directory, null, null)
            : VisualBasicCommandLineParser.Default.Parse(split, info.Directory, null, null);
        return new ParsedCompile { Info = info, Arguments = arguments };
    }

    // Raw values of the warning switches, to tell where a rule's severity comes from.
    public string[] Switch(params string[] names) =>
        Info.Arguments.SelectMany(a => CommandLineParser.SplitCommandLineIntoArguments(a, false))
            .Select(a => a.Split(':', 2)).Where(p => p.Length == 2 && names.Contains(p[0].TrimStart('/', '-'), StringComparer.OrdinalIgnoreCase))
            .SelectMany(p => p[1].Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

    public List<ConfigFile> Configs()
    {
        var result = new List<ConfigFile>();
        foreach (var path in Arguments.AnalyzerConfigPaths)
            if (File.Exists(path)) result.Add(ConfigFile.Read(path));
        return result;
    }

    public static AnalyzerConfigSet Set(IEnumerable<ConfigFile> configs) =>
        AnalyzerConfigSet.Create(configs.Select(c => c.Config).ToImmutableArray(), out _);

    // Representative source file for directory-based settings: the first source file of the project folder.
    public string SamplePath()
    {
        var extension = Info.Language == "cs" ? ".cs" : ".vb";
        var obj = Path.Combine(Info.Directory, "obj") + Path.DirectorySeparatorChar;
        return Arguments.SourceFiles.Select(f => f.Path).FirstOrDefault(p =>
            p.StartsWith(Info.Directory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
            !p.StartsWith(obj, StringComparison.OrdinalIgnoreCase)) ?? Path.Combine(Info.Directory, "Class1" + extension);
    }
}

static class Catalog
{
    static readonly ConcurrentDictionary<string, ((DateTime, long) Stamp, AssemblyRules Rules)> rules = new(StringComparer.OrdinalIgnoreCase);
    static readonly ConcurrentDictionary<string, ((DateTime, long) Stamp, AnalyzerFileReference Reference)> references = new(StringComparer.OrdinalIgnoreCase);

    public static AnalyzerFileReference Reference(string path)
    {
        var stamp = AnalyzerLoader.Stamp(path);
        if (references.TryGetValue(path, out var cached) && cached.Stamp == stamp) return cached.Reference;
        var reference = new AnalyzerFileReference(path, AnalyzerLoader.Instance);
        references[path] = (stamp, reference);
        return reference;
    }

    public static AssemblyRules Load(string path, string language)
    {
        var stamp = AnalyzerLoader.Stamp(path);
        var key = language + "|" + path;
        if (rules.TryGetValue(key, out var cached) && cached.Stamp == stamp) return cached.Rules;
        var errors = new List<string>();
        var reference = Reference(path);
        void Failed(object? sender, AnalyzerLoadFailureEventArgs e) =>
            errors.Add(e.TypeName is { Length: > 0 } type ? $"{type}: {e.Message}" : e.Message);
        reference.AnalyzerLoadFailed += Failed;
        ImmutableArray<DiagnosticAnalyzer> analyzers;
        ImmutableArray<ISourceGenerator> generators;
        try
        {
            analyzers = reference.GetAnalyzers(language);
            generators = reference.GetGenerators(language);
        }
        finally { reference.AnalyzerLoadFailed -= Failed; }
        var descriptors = ImmutableArray.CreateBuilder<DiagnosticDescriptor>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var analyzer in analyzers)
        {
            try
            {
                foreach (var descriptor in analyzer.SupportedDiagnostics)
                    if (seen.Add(descriptor.Id)) descriptors.Add(descriptor);
            }
            catch (Exception error) { errors.Add($"{analyzer.GetType().FullName}: {error.Message}"); }
        }
        string? version = null;
        string name = Path.GetFileNameWithoutExtension(path);
        try
        {
            var identity = System.Reflection.AssemblyName.GetAssemblyName(path);
            name = identity.Name ?? name;
            version = identity.Version?.ToString();
        }
        catch (Exception) { }
        var result = new AssemblyRules(name, version, analyzers.Length, generators.Length, [.. errors.Distinct()],
            descriptors.OrderBy(d => d.Id, StringComparer.OrdinalIgnoreCase).ToImmutableArray());
        rules[key] = (stamp, result);
        return result;
    }

    static string Text(LocalizableString? value)
    {
        try { return value?.ToString(CultureInfo.CurrentUICulture) ?? ""; }
        catch (Exception) { return ""; }
    }

    public static string Name(ReportDiagnostic value) => value switch
    {
        ReportDiagnostic.Error => "error", ReportDiagnostic.Warn => "warning", ReportDiagnostic.Info => "suggestion",
        ReportDiagnostic.Hidden => "silent", ReportDiagnostic.Suppress => "none", _ => "default"
    };

    public static string Name(DiagnosticSeverity value) => value switch
    {
        DiagnosticSeverity.Error => "error", DiagnosticSeverity.Warning => "warning", DiagnosticSeverity.Info => "suggestion",
        _ => "silent"
    };

    static ReportDiagnostic? Parse(string? value) => value?.Trim().ToLowerInvariant() switch
    {
        "error" => ReportDiagnostic.Error, "warning" => ReportDiagnostic.Warn, "suggestion" => ReportDiagnostic.Info,
        "silent" or "refactoring" => ReportDiagnostic.Hidden, "none" => ReportDiagnostic.Suppress, "default" => ReportDiagnostic.Default,
        _ => null
    };

    static ReportDiagnostic From(DiagnosticSeverity value) => value switch
    {
        DiagnosticSeverity.Error => ReportDiagnostic.Error, DiagnosticSeverity.Warning => ReportDiagnostic.Warn,
        DiagnosticSeverity.Info => ReportDiagnostic.Info, _ => ReportDiagnostic.Hidden
    };

    // Settings of one config file that apply to `path` (editorconfig sections, or the global section).
    sealed record ConfigValues(ConfigFile Config, int Depth,
        ImmutableDictionary<string, ReportDiagnostic> Severities, ImmutableDictionary<string, string> Options);

    static List<ConfigValues> Values(List<ConfigFile> configs, string path)
    {
        var result = new List<ConfigValues>();
        foreach (var config in configs)
        {
            var set = ParsedCompile.Set([config]);
            var options = config.Global ? set.GlobalConfigOptions : set.GetOptionsForSourcePath(path);
            var depth = Path.GetDirectoryName(config.Path)?.Length ?? 0;
            result.Add(new(config, depth, options.TreeOptions, options.AnalyzerOptions));
        }
        return result;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static object Read(CompileInfo info)
    {
        var parsed = ParsedCompile.Parse(info);
        var language = parsed.LanguageName;
        var options = parsed.Arguments.CompilationOptions;
        var specific = options.SpecificDiagnosticOptions;
        var general = options.GeneralDiagnosticOption;
        var configs = parsed.Configs();
        var path = parsed.SamplePath();
        var set = ParsedCompile.Set(configs);
        var local = set.GetOptionsForSourcePath(path);
        var global = set.GlobalConfigOptions;
        var values = Values(configs, path);
        var noWarn = parsed.Switch("nowarn");
        var asErrors = parsed.Switch("warnaserror+", "warnaserror");
        var notAsErrors = parsed.Switch("warnaserror-");
        var ruleSet = parsed.Arguments.RuleSetPath;
        var obj = Path.Combine(info.Directory, "obj") + Path.DirectorySeparatorChar;
        bool Under(string file, string property) =>
            info.Properties.GetValueOrDefault(property) is { Length: > 0 } root && file.StartsWith(root, StringComparison.OrdinalIgnoreCase);
        // Configs written by the build or shipped by the SDK and packages (not meant to be edited).
        bool Generated(string file) => file.StartsWith(obj, StringComparison.OrdinalIgnoreCase) ||
            RoslynHost.Sdk != null && file.StartsWith(RoslynHost.Sdk, StringComparison.OrdinalIgnoreCase) ||
            Under(file, "NetCoreRoot") || Under(file, "NuGetPackageRoot");

        // File defining `key`: the closest .editorconfig, otherwise the global config with the highest level.
        string? Origin(Func<ConfigValues, bool> defines) =>
            values.Where(v => !v.Config.Global && defines(v)).OrderByDescending(v => v.Depth).Select(v => v.Config.Path).FirstOrDefault()
            ?? values.Where(v => v.Config.Global && defines(v)).OrderByDescending(v => v.Config.Level).Select(v => v.Config.Path).FirstOrDefault();

        RuleEntry Entry(DiagnosticDescriptor descriptor)
        {
            var id = descriptor.Id;
            var tags = descriptor.CustomTags.ToArray();
            var configurable = !tags.Contains(WellKnownDiagnosticTags.NotConfigurable);
            var compiler = tags.Contains(WellKnownDiagnosticTags.Compiler);
            ReportDiagnostic report = ReportDiagnostic.Default;
            string source = "default";
            string? file = null;
            var fromConfig = false;
            var specified = false;
            if (configurable && specific.TryGetValue(id, out report))
            {
                specified = true;
                source = noWarn.Contains(id, StringComparer.OrdinalIgnoreCase) ? "noWarn"
                    : asErrors.Contains(id, StringComparer.OrdinalIgnoreCase) ? "warningsAsErrors"
                    : notAsErrors.Contains(id, StringComparer.OrdinalIgnoreCase) ? "warningsNotAsErrors"
                    : ruleSet != null ? "ruleSet" : "commandLine";
                if (source == "ruleSet") file = ruleSet;
                // "/warnaserror-:id" keeps the rule's own severity.
                if (report == ReportDiagnostic.Default) report = From(descriptor.DefaultSeverity);
            }
            else if (configurable && (local.TreeOptions.TryGetValue(id, out report) || global.TreeOptions.TryGetValue(id, out report)))
            {
                specified = fromConfig = true;
                source = "config";
                file = Origin(v => v.Severities.ContainsKey(id));
            }
            else if (configurable && !compiler && descriptor.IsEnabledByDefault)
            {
                var categoryKey = $"dotnet_analyzer_diagnostic.category-{descriptor.Category}.severity";
                const string allKey = "dotnet_analyzer_diagnostic.severity";
                foreach (var (key, kind) in new[] { (categoryKey, "category"), (allKey, "bulk") })
                {
                    var text = local.AnalyzerOptions.TryGetValue(key, out var a) ? a : global.AnalyzerOptions.TryGetValue(key, out var g) ? g : null;
                    if (Parse(text) is not { } bulk) continue;
                    report = bulk;
                    specified = fromConfig = true;
                    source = kind;
                    file = Origin(v => v.Options.ContainsKey(key));
                    break;
                }
            }
            if (!specified) report = descriptor.IsEnabledByDefault ? ReportDiagnostic.Default : ReportDiagnostic.Suppress;
            var promoted = false;
            if (report == ReportDiagnostic.Default)
            {
                report = From(descriptor.DefaultSeverity);
                if (!specified && general == ReportDiagnostic.Error && report == ReportDiagnostic.Warn) { report = ReportDiagnostic.Error; promoted = true; }
                else if (!specified && general == ReportDiagnostic.Suppress && report is ReportDiagnostic.Warn or ReportDiagnostic.Info) report = ReportDiagnostic.Suppress;
            }
            else if (fromConfig && report == ReportDiagnostic.Warn && general == ReportDiagnostic.Error)
            {
                report = ReportDiagnostic.Error;
                promoted = true;
            }
            return new RuleEntry(id, Text(descriptor.Title), descriptor.Category, Name(descriptor.DefaultSeverity), descriptor.IsEnabledByDefault,
                string.IsNullOrEmpty(descriptor.HelpLinkUri) ? null : descriptor.HelpLinkUri, Text(descriptor.Description),
                Text(descriptor.MessageFormat), configurable, Name(report), source, file, promoted);
        }

        var assemblies = new List<AnalyzerAssemblyEntry>();
        var listed = info.Analyzers.Select(a => a.Path).ToHashSet(Solution.Paths);
        var items = info.Analyzers.Concat(parsed.Arguments.AnalyzerReferences.Select(r => Solution.Resolve(info.Directory, r.FilePath))
            .Where(p => !listed.Contains(p)).Select(p => new AnalyzerItem(p, "File", null, null, false)))
            .DistinctBy(a => a.Path, Solution.Paths);
        foreach (var item in items)
        {
            if (!File.Exists(item.Path))
            {
                assemblies.Add(new(item.Path, Path.GetFileNameWithoutExtension(item.Path), null, item.Origin, item.Package, item.Version,
                    item.Explicit, 0, 0, [L.T("The file \"{0}\" was not found.", item.Path)], []));
                continue;
            }
            var loaded = Load(item.Path, language);
            assemblies.Add(new(item.Path, loaded.Name, loaded.Version, item.Origin, item.Package, item.Version, item.Explicit,
                loaded.Analyzers, loaded.Generators, loaded.Errors, loaded.Descriptors.Select(Entry).ToList()));
        }
        var configEntries = configs.Select(c => new ConfigEntry(c.Path, c.Global, c.Level, Generated(c.Path))).ToList();
        return new CatalogResult(info.Project, info.Language, info.Configuration, info.Platform, info.TargetFramework, assemblies,
            configEntries, ruleSet, Name(general), noWarn, asErrors, notAsErrors);
    }
}
