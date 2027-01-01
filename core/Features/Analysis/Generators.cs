using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.CompilerServices;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Diagnostics;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.VisualBasic;

record GeneratedFileEntry(string HintName, string Path, int Length, string Text);
record GeneratorEntry(string Type, string Name, List<GeneratedFileEntry> Files, string? Error, string[] Diagnostics);
record GeneratorAssemblyEntry(string Path, string Name, string? Version, string Origin, string? Package, string? PackageVersion,
    List<GeneratorEntry> Generators, string[] Errors);
record GeneratorsResult(string Project, string Language, string Configuration, string Platform, string TargetFramework,
    List<GeneratorAssemblyEntry> Assemblies, string[] Errors, long Milliseconds);

// Runs the source generators of a project in process, on the compilation MSBuild would pass to the compiler (sources,
// references, parse and compilation options, additional files and analyzer config), like Visual Studio's
// Dependencies > Analyzers > <assembly> > <generator> nodes. Nothing is written to disk.
static class Generators
{
    [MethodImpl(MethodImplOptions.NoInlining)]
    public static object Run(CompileInfo info)
    {
        var watch = Stopwatch.StartNew();
        var parsed = ParsedCompile.Parse(info);
        var arguments = parsed.Arguments;
        var language = parsed.LanguageName;
        var assemblies = new List<GeneratorAssemblyEntry>();
        var owners = new Dictionary<ISourceGenerator, (GeneratorAssemblyEntry Assembly, GeneratorEntry Entry)>();
        var listed = info.Analyzers.Select(a => a.Path).ToHashSet(Solution.Paths);
        var items = info.Analyzers.Concat(arguments.AnalyzerReferences.Select(r => Solution.Resolve(info.Directory, r.FilePath))
            .Where(p => !listed.Contains(p)).Select(p => new AnalyzerItem(p, "File", null, null, false)))
            .DistinctBy(a => a.Path, Solution.Paths);
        foreach (var item in items)
        {
            if (!File.Exists(item.Path)) continue;
            var errors = new List<string>();
            var reference = Catalog.Reference(item.Path);
            void Failed(object? sender, AnalyzerLoadFailureEventArgs e) =>
                errors.Add(e.TypeName is { Length: > 0 } type ? $"{type}: {e.Message}" : e.Message);
            reference.AnalyzerLoadFailed += Failed;
            ImmutableArray<ISourceGenerator> generators;
            try { generators = reference.GetGenerators(language); }
            finally { reference.AnalyzerLoadFailed -= Failed; }
            if (generators.IsEmpty && errors.Count == 0) continue;
            var identity = System.Reflection.AssemblyName.GetAssemblyName(item.Path);
            var assembly = new GeneratorAssemblyEntry(item.Path, identity.Name ?? Path.GetFileNameWithoutExtension(item.Path),
                identity.Version?.ToString(), item.Origin, item.Package, item.Version, [], [.. errors.Distinct()]);
            foreach (var generator in generators)
            {
                var type = generator.GetGeneratorType();
                var entry = new GeneratorEntry(type.FullName ?? type.Name, type.Name, [], null, []);
                assembly.Generators.Add(entry);
                owners[generator] = (assembly, entry);
            }
            assemblies.Add(assembly);
        }
        var problems = new List<string>();
        if (owners.Count > 0)
        {
            var trees = new List<SyntaxTree>();
            foreach (var source in arguments.SourceFiles)
            {
                if (!File.Exists(source.Path)) continue;
                SourceText text;
                using (var stream = File.OpenRead(source.Path)) text = SourceText.From(stream, checksumAlgorithm: SourceHashAlgorithm.Sha256);
                trees.Add(language == LanguageNames.CSharp
                    ? CSharpSyntaxTree.ParseText(text, (CSharpParseOptions)arguments.ParseOptions, source.Path)
                    : VisualBasicSyntaxTree.ParseText(text, (VisualBasicParseOptions)arguments.ParseOptions, source.Path));
            }
            var references = new List<MetadataReference>();
            foreach (var reference in arguments.MetadataReferences)
            {
                var path = Solution.Resolve(info.Directory, reference.Reference);
                if (File.Exists(path)) references.Add(MetadataReference.CreateFromFile(path, reference.Properties));
                else problems.Add(L.T("The file \"{0}\" was not found.", path));
            }
            var name = info.Properties.GetValueOrDefault("AssemblyName") is { Length: > 0 } assemblyName ? assemblyName
                : Path.GetFileNameWithoutExtension(info.Project);
            Compilation compilation = language == LanguageNames.CSharp
                ? CSharpCompilation.Create(name, trees, references, (CSharpCompilationOptions)arguments.CompilationOptions)
                : VisualBasicCompilation.Create(name, trees, references, (VisualBasicCompilationOptions)arguments.CompilationOptions);
            var texts = arguments.AdditionalFiles.Select(f => (AdditionalText)new FileText(f.Path)).ToImmutableArray();
            var provider = new ConfigProvider(ParsedCompile.Set(parsed.Configs()));
            var generators = owners.Keys.ToImmutableArray();
            GeneratorDriver driver = language == LanguageNames.CSharp
                ? CSharpGeneratorDriver.Create(generators, texts, (CSharpParseOptions)arguments.ParseOptions, provider)
                : VisualBasicGeneratorDriver.Create(generators, texts, (VisualBasicParseOptions)arguments.ParseOptions, provider);
            driver = driver.RunGenerators(compilation);
            foreach (var result in driver.GetRunResult().Results)
            {
                if (!owners.TryGetValue(result.Generator, out var owner)) continue;
                var entry = owner.Entry;
                var files = entry.Files;
                foreach (var source in result.GeneratedSources)
                {
                    var text = source.SourceText.ToString();
                    files.Add(new(source.HintName, $"{owner.Assembly.Name}/{entry.Type}/{source.HintName}", text.Length, text));
                }
                var updated = entry with
                {
                    Error = result.Exception?.Message,
                    Diagnostics = result.Diagnostics.Where(d => d.Severity >= DiagnosticSeverity.Warning).Select(d => d.ToString()).ToArray()
                };
                var index = owner.Assembly.Generators.IndexOf(entry);
                if (index >= 0) owner.Assembly.Generators[index] = updated;
            }
        }
        return new GeneratorsResult(info.Project, info.Language, info.Configuration, info.Platform, info.TargetFramework, assemblies,
            [.. problems.Distinct()], watch.ElapsedMilliseconds);
    }

    internal sealed class FileText(string path) : AdditionalText
    {
        public override string Path => path;

        public override SourceText? GetText(CancellationToken cancellationToken = default)
        {
            try
            {
                using var stream = File.OpenRead(path);
                return SourceText.From(stream);
            }
            catch (IOException) { return null; }
        }
    }

    sealed class ConfigOptions(ImmutableDictionary<string, string> values) : AnalyzerConfigOptions
    {
        public override bool TryGetValue(string key, [NotNullWhen(true)] out string? value) => values.TryGetValue(key, out value);
        public override IEnumerable<string> Keys => values.Keys;
    }

    // Options of the analyzer config files (.editorconfig, .globalconfig and the build_property values MSBuild generates).
    internal sealed class ConfigProvider(AnalyzerConfigSet set) : AnalyzerConfigOptionsProvider
    {
        readonly ConcurrentDictionary<string, AnalyzerConfigOptions> cache = new(StringComparer.OrdinalIgnoreCase);
        readonly AnalyzerConfigOptions global = new ConfigOptions(set.GlobalConfigOptions.AnalyzerOptions);

        public override AnalyzerConfigOptions GlobalOptions => global;
        public override AnalyzerConfigOptions GetOptions(SyntaxTree tree) => For(tree.FilePath);
        public override AnalyzerConfigOptions GetOptions(AdditionalText textFile) => For(textFile.Path);

        AnalyzerConfigOptions For(string path) =>
            cache.GetOrAdd(path, p => new ConfigOptions(set.GetOptionsForSourcePath(p).AnalyzerOptions));
    }
}
