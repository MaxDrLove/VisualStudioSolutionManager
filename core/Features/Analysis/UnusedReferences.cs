using System.Collections.Immutable;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.VisualBasic;

// A reference of the project and what the analysis found. Status: "unused" (no code uses the assemblies it brings to the
// compilation), "used", "kept" (TreatAsUsed metadata) or "unknown" (it brings no assembly: analyzers, MSBuild targets,
// tools, build order only; or the project did not compile). Safe: removing it changes nothing else in the build (no
// MSBuild props/targets come with it). Removable: declared in the project file itself (else DefinedIn tells where).
record UnusedReferenceEntry(string Kind, string Name, string? Version, string Status, string Reason, bool Safe, bool Removable,
    string? DefinedIn, string[] Frameworks, string[] Assemblies);
record UnusedReferencesResult(string Project, string Language, string Configuration, string Platform, string[] TargetFrameworks,
    List<UnusedReferenceEntry> References, string[] Errors, string[] Notes, long Milliseconds);

// Remove Unused References (Visual Studio: project > Remove Unused References...). Like Visual Studio, the compiler tells
// which assemblies the code uses (Compilation.GetUsedAssemblyReferences, on the compilation MSBuild would pass to the
// compiler, source generators included) and every assembly is attributed to the references that bring it in, directly or
// transitively (project.assets.json). References are processed in Visual Studio's order (projects, packages, assemblies):
// a reference is used when it brings a used assembly no earlier reference brought. Multi-targeting projects are analyzed
// for every target framework: a reference is unused only when no framework uses it.
static class UnusedReferences
{
    record Verdict(string Status, string Reason, bool Safe, string[] Assemblies);

    public static async Task<object> Find(Solution solution, string projectFile, bool refresh)
    {
        var watch = Stopwatch.StartNew();
        var entry = solution.Project(projectFile);
        var file = solution.FullPath(entry);
        var language = Evaluation.LanguageOf(file);
        if (language is not ("cs" or "vb") || !Evaluation.IsSdkStyle(file))
            throw new NotSupportedException(L.T("Remove Unused References is available for SDK-style C# and Visual Basic projects."));
        var evaluation = await Evaluation.Read(solution, entry, ignoreFramework: true, light: true);
        string[] frameworks = evaluation.TargetFrameworks.Length > 0 ? evaluation.TargetFrameworks : [evaluation.TargetFramework];
        var errors = new List<string>();
        var notes = new List<string>();
        // Like Visual Studio's automatic restore: references added to the project file since the last restore must be in
        // project.assets.json to be attributed their assemblies.
        var assets = evaluation.Properties.GetValueOrDefault("ProjectAssetsFile");
        if (!string.IsNullOrEmpty(assets) && File.Exists(assets) && File.GetLastWriteTimeUtc(assets) < File.GetLastWriteTimeUtc(file))
        {
            try { await DesignTime.Restore(solution, entry, file); }
            catch (Exception error) { notes.Add(L.T("The project could not be restored: {0}", error.Message)); }
        }
        var declarations = new Dictionary<string, DeclaredReference>(StringComparer.OrdinalIgnoreCase);
        var verdicts = new Dictionary<string, List<(string Framework, Verdict Verdict)>>(StringComparer.OrdinalIgnoreCase);
        CompileInfo? first = null;
        foreach (var framework in frameworks)
        {
            var info = await DesignTime.Read(solution, file, refresh, framework.Length > 0 ? framework : null);
            first ??= info;
            // Referenced projects that were never built: their output is needed to compile, like in Visual Studio.
            if (info.References.Any(r => r.Project != null && !File.Exists(r.Path)))
            {
                try { await BuildReferences(solution, entry, info.TargetFramework); }
                catch (Exception error) { notes.Add(L.T("The referenced projects could not be built: {0}", error.Message)); }
            }
            var (used, problems, missing, imports) = Compile(info);
            foreach (var path in missing) notes.Add(L.T("The file \"{0}\" was not found.", path));
            var failure = problems.Count > 0 ? L.T("The project does not compile for {0}: references cannot be analyzed.", info.TargetFramework) : null;
            errors.AddRange(problems.Select(p => frameworks.Length > 1 ? $"{info.TargetFramework}: {p}" : p));
            var graph = AssetsGraph.Read(info.Properties.GetValueOrDefault("ProjectAssetsFile"), info.TargetFramework,
                info.Properties.GetValueOrDefault("TargetFrameworkMoniker"), info.Directory);
            foreach (var (declared, verdict) in Attribute(info, graph, used, imports, failure))
            {
                var key = declared.Kind + "|" + declared.Name;
                declarations.TryAdd(key, declared);
                if (!verdicts.TryGetValue(key, out var list)) verdicts[key] = list = [];
                list.Add((info.TargetFramework, verdict));
            }
        }
        var project = LoadDeclarations(file);
        var entries = new List<UnusedReferenceEntry>();
        foreach (var (key, list) in verdicts)
        {
            var declared = declarations[key];
            var status = new[] { "used", "kept", "unknown", "unused" }.First(s => s == "unused" || list.Any(v => v.Verdict.Status == s));
            var chosen = list.First(v => v.Verdict.Status == status).Verdict;
            var removable = project.Any(d => d.Kind == declared.Kind && Matches(d, declared, Path.GetDirectoryName(file)!));
            entries.Add(new(declared.Kind, declared.Name, declared.Version, status, chosen.Reason,
                status == "unused" && list.All(v => v.Verdict.Safe), removable, removable ? file : declared.DefinedIn,
                [.. list.Select(v => v.Framework)], [.. list.SelectMany(v => v.Verdict.Assemblies).Distinct(StringComparer.OrdinalIgnoreCase)]));
        }
        return new UnusedReferencesResult(file, language, first?.Configuration ?? "", first?.Platform ?? "", frameworks, entries,
            [.. errors.Distinct()], [.. notes.Distinct()], watch.ElapsedMilliseconds);
    }

    static async Task BuildReferences(Solution solution, Microsoft.VisualStudio.SolutionPersistence.Model.SolutionProjectModel entry,
        string framework)
    {
        var start = await Evaluation.ProjectCommand(solution, entry, "msbuild");
        start.ArgumentList.Add("-target:ResolveProjectReferences");
        start.Property("BuildProjectReferences", "true");
        if (framework.Length > 0) start.Property("TargetFramework", framework);
        await Evaluation.Run(start, 900);
    }

    // Verdicts of the declared references for one target framework, in Visual Studio's processing order. `imports` are the
    // namespaces of the using directives with the assemblies that declare them: an unused reference that alone provides
    // an (unused) imported namespace cannot be removed without the using directive.
    static IEnumerable<(DeclaredReference, Verdict)> Attribute(CompileInfo info, AssetsGraph graph, HashSet<string> used,
        List<(string Name, string[] Providers)> imports, string? failure)
    {
        var remaining = new HashSet<string>(used, Solution.Paths);
        var claimedBy = new Dictionary<string, string>(Solution.Paths);
        var order = new[] { "ProjectReference", "PackageReference", "Reference" };
        foreach (var declared in info.Declared.Where(d => !d.Implicit).OrderBy(d => Array.IndexOf(order, d.Kind)))
        {
            var (assemblies, compileAssets, buildAssets) = Assemblies(info, graph, declared);
            var display = declared.Kind == "ProjectReference" ? Path.GetFileNameWithoutExtension(declared.Name) : declared.Name;
            Verdict verdict;
            if (failure != null) verdict = new("unknown", failure, false, []);
            else if (declared.TreatAsUsed)
            {
                verdict = new("kept", L.T("Kept: the reference is marked TreatAsUsed."), false, []);
                Claim(assemblies, display);
            }
            else if (declared.Kind == "ProjectReference" && !declared.ReferenceOutputAssembly)
                verdict = new("unknown", L.T("It references no assembly (build order only)."), false, []);
            else if (assemblies.Count == 0)
                verdict = declared.Kind == "PackageReference" && compileAssets
                    ? Unused(L.T("The target framework already provides its assemblies."))
                    : new("unknown", L.T("It brings no assembly to the compilation (analyzers, MSBuild targets or tools)."), false, []);
            else if (assemblies.Where(remaining.Contains).Select(Path.GetFileName).OfType<string>().ToArray() is { Length: > 0 } own)
            {
                verdict = new("used", L.T("Used: {0}", string.Join(", ", own.Take(3)) + (own.Length > 3 ? ", ..." : "")), false, own);
                Claim(assemblies, display);
            }
            else if (assemblies.FirstOrDefault(used.Contains) is { } provided)
                verdict = Unused(L.T("Its used assemblies already come with {0}.", claimedBy.GetValueOrDefault(provided) ?? "?"));
            else verdict = Unused(L.T("No code uses its assemblies."));
            yield return (declared, verdict);

            Verdict Unused(string reason)
            {
                var notes = new List<string> { reason };
                var safe = true;
                var mine = assemblies.ToHashSet(Solution.Paths);
                var needed = imports.Where(i => i.Providers.Length > 0 && i.Providers.All(mine.Contains)).Select(i => i.Name)
                    .Distinct(StringComparer.Ordinal).ToArray();
                if (needed.Length > 0)
                {
                    notes.Add(L.T("Remove the unused using directives for {0} too, else the project no longer compiles (Code Cleanup removes them).",
                        string.Join(", ", needed)));
                    safe = false;
                }
                if (buildAssets)
                {
                    notes.Add(L.T("It also adds MSBuild props or targets to the build: check before removing it."));
                    safe = false;
                }
                return new("unused", string.Join(" ", notes), safe, []);
            }
        }

        void Claim(List<string> assemblies, string owner)
        {
            foreach (var path in assemblies)
                if (remaining.Remove(path)) claimedBy[path] = owner;
        }
    }

    // Assemblies a reference brings to the compilation (with everything it brings in transitively), whether its packages
    // have compile assets at all, and whether they add MSBuild props/targets.
    static (List<string> Assemblies, bool CompileAssets, bool BuildAssets) Assemblies(CompileInfo info, AssetsGraph graph, DeclaredReference declared)
    {
        if (declared.Kind == "Reference")
            return (info.References.Where(r => r.Name != null && r.Name.Equals(declared.Name, StringComparison.OrdinalIgnoreCase))
                .Select(r => r.Path).ToList(), true, false);
        var start = declared.Kind == "PackageReference" ? graph.Find(declared.Name) : graph.FindProject(declared.Name);
        var closure = start == null ? [] : graph.Closure(start);
        var packages = closure.Where(l => l.Type == "package").Select(l => l.Name).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var projects = closure.Where(l => l.Project != null).Select(l => l.Project!).ToHashSet(Solution.Paths);
        if (declared.Kind == "PackageReference") packages.Add(declared.Name);
        else projects.Add(declared.Name);
        var assemblies = info.References.Where(r => r.Package != null && packages.Contains(r.Package) || r.Project != null && projects.Contains(r.Project))
            .Select(r => r.Path).Distinct(Solution.Paths).ToList();
        return (assemblies, closure.Any(l => l.CompileAssets), closure.Any(l => l.Type == "package" && l.BuildAssets));
    }

    // The compiler's used assemblies: the paths of Compilation.GetUsedAssemblyReferences, with the compilation errors when
    // there are any (the compiler then considers every reference used), the referenced files that do not exist, and the
    // namespaces and types of the C# using directives with the assemblies that declare them ("<source>": the project).
    // Documentation comments are parsed like in Visual Studio: without them (DocumentationMode.None), the compiler counts
    // every assembly declaring an imported namespace as used.
    [MethodImpl(MethodImplOptions.NoInlining)]
    static (HashSet<string> Used, List<string> Errors, List<string> Missing, List<(string Name, string[] Providers)> Imports) Compile(CompileInfo info)
    {
        var parsed = ParsedCompile.Parse(info);
        var arguments = parsed.Arguments;
        var language = parsed.LanguageName;
        var csharp = language == LanguageNames.CSharp;
        var options = arguments.ParseOptions.WithDocumentationMode(DocumentationMode.Diagnose);
        var trees = new List<SyntaxTree>();
        foreach (var source in arguments.SourceFiles)
        {
            if (!File.Exists(source.Path)) continue;
            SourceText text;
            using (var stream = File.OpenRead(source.Path)) text = SourceText.From(stream, checksumAlgorithm: SourceHashAlgorithm.Sha256);
            trees.Add(csharp
                ? CSharpSyntaxTree.ParseText(text, (CSharpParseOptions)options, source.Path)
                : VisualBasicSyntaxTree.ParseText(text, (VisualBasicParseOptions)options, source.Path));
        }
        var references = new List<MetadataReference>();
        var paths = new HashSet<string>(Solution.Paths);
        var missing = new List<string>();
        foreach (var reference in arguments.MetadataReferences)
        {
            var path = Solution.Resolve(info.Directory, reference.Reference);
            if (!File.Exists(path)) missing.Add(path);
            else if (paths.Add(path)) references.Add(MetadataReference.CreateFromFile(path, reference.Properties));
        }
        var name = info.Properties.GetValueOrDefault("AssemblyName") is { Length: > 0 } assemblyName ? assemblyName
            : Path.GetFileNameWithoutExtension(info.Project);
        Compilation compilation = csharp
            ? CSharpCompilation.Create(name, trees, references, (CSharpCompilationOptions)arguments.CompilationOptions)
            : VisualBasicCompilation.Create(name, trees, references, (VisualBasicCompilationOptions)arguments.CompilationOptions);
        // Source generators run like in the compiler: code using generated members must bind.
        var generators = arguments.AnalyzerReferences.Select(r => Solution.Resolve(info.Directory, r.FilePath)).Where(File.Exists)
            .Distinct(Solution.Paths).SelectMany(p => Catalog.Reference(p).GetGenerators(language)).ToImmutableArray();
        if (!generators.IsEmpty)
        {
            var texts = arguments.AdditionalFiles.Select(f => (AdditionalText)new Generators.FileText(f.Path)).ToImmutableArray();
            var provider = new Generators.ConfigProvider(ParsedCompile.Set(parsed.Configs()));
            GeneratorDriver driver = csharp
                ? CSharpGeneratorDriver.Create(generators, texts, (CSharpParseOptions)options, provider)
                : VisualBasicGeneratorDriver.Create(generators, texts, (VisualBasicParseOptions)options, provider);
            driver.RunGeneratorsAndUpdateCompilation(compilation, out compilation, out _);
        }
        var used = compilation.GetUsedAssemblyReferences().OfType<PortableExecutableReference>().Select(r => r.FilePath)
            .OfType<string>().ToHashSet(Solution.Paths);
        var errors = new List<string>();
        if (references.Count > 0 && used.Count >= references.Count)
            errors.AddRange(compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error && !d.IsWarningAsError)
                .Take(10).Select(d => d.ToString()));
        var imports = new List<(string Name, string[] Providers)>();
        // Visual Basic only warns about imports that cannot be resolved.
        if (csharp && errors.Count == 0)
            foreach (var tree in compilation.SyntaxTrees)
            {
                var directives = tree.GetRoot().DescendantNodes(n => n is CompilationUnitSyntax or BaseNamespaceDeclarationSyntax)
                    .OfType<UsingDirectiveSyntax>().Where(u => u.Name != null).ToList();
                if (directives.Count == 0) continue;
                var model = compilation.GetSemanticModel(tree);
                foreach (var directive in directives)
                {
                    IEnumerable<IAssemblySymbol?> owners = model.GetSymbolInfo(directive.Name!).Symbol switch
                    {
                        INamespaceSymbol space => space.ConstituentNamespaces.Select(c => c.ContainingAssembly),
                        ITypeSymbol type => [type.ContainingAssembly],
                        _ => []
                    };
                    var providers = owners.Where(a => a != null)
                        .Select(a => compilation.GetMetadataReference(a!) is PortableExecutableReference { FilePath: { } file } ? file : "<source>")
                        .Distinct(Solution.Paths).ToArray();
                    if (providers.Length > 0) imports.Add((directive.Name!.ToString(), providers));
                }
            }
        return (used, errors, missing, imports);
    }
    record Declaration(string Kind, string Include);

    // PackageReference, ProjectReference and Reference items written in the project file itself (Include attributes).
    static List<Declaration> LoadDeclarations(string file)
    {
        var result = new List<Declaration>();
        try
        {
            foreach (var element in XDocument.Load(file).Descendants())
                if (element.Name.LocalName is "PackageReference" or "ProjectReference" or "Reference" &&
                    element.Attribute("Include")?.Value is { Length: > 0 } include)
                    foreach (var part in include.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                        result.Add(new(element.Name.LocalName, part));
        }
        catch (Exception error) when (error is IOException or System.Xml.XmlException) { }
        return result;
    }

    static bool Matches(Declaration declaration, DeclaredReference reference, string directory) => reference.Kind switch
    {
        "ProjectReference" => Solution.Paths.Equals(Solution.Resolve(directory, declaration.Include), reference.Name),
        "Reference" => declaration.Include.Split(',')[0].Trim().Equals(reference.Name, StringComparison.OrdinalIgnoreCase),
        _ => declaration.Include.Equals(reference.Name, StringComparison.OrdinalIgnoreCase)
    };
}

// Dependency graph of one target framework of project.assets.json: packages and projects by name, with their dependencies,
// whether they have compile assets and MSBuild props/targets ("_._" placeholders excluded), and the project file of projects.
sealed class AssetsGraph
{
    public sealed record Library(string Name, string Type, string[] Dependencies, bool CompileAssets, bool BuildAssets, string? Project);

    readonly Dictionary<string, Library> libraries = new(StringComparer.OrdinalIgnoreCase);

    public static AssetsGraph Read(string? file, string framework, string? moniker, string projectDirectory)
    {
        var graph = new AssetsGraph();
        if (string.IsNullOrEmpty(file) || !File.Exists(file)) return graph;
        using var document = JsonDocument.Parse(File.ReadAllBytes(file));
        var root = document.RootElement;
        if (!root.TryGetProperty("targets", out var targets) || targets.ValueKind != JsonValueKind.Object) return graph;
        // Version 3 names targets by framework moniker (.NETCoreApp,Version=v8.0), version 4 by TargetFramework (net8.0).
        var target = targets.EnumerateObject().FirstOrDefault(t => !t.Name.Contains('/') &&
            (t.Name.Equals(framework, StringComparison.OrdinalIgnoreCase) || moniker != null && t.Name.Equals(moniker, StringComparison.OrdinalIgnoreCase)));
        if (target.Value.ValueKind != JsonValueKind.Object) return graph;
        root.TryGetProperty("libraries", out var definitions);
        foreach (var library in target.Value.EnumerateObject())
        {
            var value = library.Value;
            var name = library.Name.Split('/')[0];
            var type = value.TryGetProperty("type", out var kind) ? kind.GetString() ?? "" : "";
            string[] dependencies = value.TryGetProperty("dependencies", out var list) && list.ValueKind == JsonValueKind.Object
                ? [.. list.EnumerateObject().Select(d => d.Name)] : [];
            bool Real(string group) => value.TryGetProperty(group, out var assets) && assets.ValueKind == JsonValueKind.Object &&
                assets.EnumerateObject().Any(a => Path.GetFileName(a.Name) != "_._");
            string? project = null;
            if (type == "project" && definitions.ValueKind == JsonValueKind.Object && definitions.TryGetProperty(library.Name, out var definition) &&
                (definition.TryGetProperty("msbuildProject", out var relative) || definition.TryGetProperty("path", out relative)) &&
                relative.GetString() is { Length: > 0 } path)
                project = Path.GetFullPath(Path.Combine(projectDirectory, path.Replace('/', Path.DirectorySeparatorChar)));
            graph.libraries[name] = new(name, type, dependencies, Real("compile"), Real("build") || Real("buildMultiTargeting"), project);
        }
        return graph;
    }

    public Library? Find(string name) => libraries.GetValueOrDefault(name);

    public Library? FindProject(string path) =>
        libraries.Values.FirstOrDefault(l => l.Project != null && Solution.Paths.Equals(l.Project, path));

    // The library and everything it brings in transitively.
    public List<Library> Closure(Library start)
    {
        var result = new List<Library>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var pending = new Stack<Library>([start]);
        while (pending.TryPop(out var library))
        {
            if (!seen.Add(library.Name)) continue;
            result.Add(library);
            foreach (var dependency in library.Dependencies)
                if (libraries.TryGetValue(dependency, out var next)) pending.Push(next);
        }
        return result;
    }
}
