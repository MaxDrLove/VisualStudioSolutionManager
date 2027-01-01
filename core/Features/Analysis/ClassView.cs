using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.VisualBasic;

record SymbolLocation(string File, int Line, int Column);
// A type named by another one (base type, interface, derived type), with where to find it: its assembly and its id there.
record TypeLink(string Name, string? Id, string? Assembly, SymbolLocation? Location);
record MemberEntry(string Id, string Name, string Kind, string Access, bool Static, string? Type, string Signature, string? Summary,
    string? Returns, SymbolLocation? Location);
record TypeEntry(string Id, string Name, string Kind, string Access, string Signature, string? Summary, SymbolLocation? Location,
    List<TypeLink> BaseTypes, List<TypeLink> Derived, List<MemberEntry>? Members);
record NamespaceEntry(string Name, List<TypeEntry> Types);
record ClassViewResult(string Project, string Language, string Configuration, string Platform, string TargetFramework, string Assembly,
    List<NamespaceEntry> Namespaces, string[] Errors, long Milliseconds);
record AssemblyEntry(string Id, string Name, string? Version, string Path, bool Source);
record SearchHit(string Kind, string Name, string Container, string Assembly, string AssemblyName, string Type, string? Member);

// XML documentation file of a referenced assembly, read on first use (Roslyn's XmlDocumentationProvider belongs to its
// workspaces, which the SDK does not ship with the compiler).
sealed class DocumentationFile(string path) : DocumentationProvider
{
    readonly string file = path;
    readonly Lazy<Dictionary<string, string>> members = new(() => Read(path));

    static Dictionary<string, string> Read(string path)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        try
        {
            using var stream = Solution.OpenShared(path);
            using var reader = XmlReader.Create(stream, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit });
            while (!reader.EOF)
            {
                if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "member")
                {
                    if (XNode.ReadFrom(reader) is XElement member && member.Attribute("name")?.Value is { Length: > 0 } name)
                        result.TryAdd(name, member.ToString(SaveOptions.DisableFormatting));
                }
                else reader.Read();
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or XmlException) { }
        return result;
    }

    protected override string? GetDocumentationForSymbol(string documentationMemberID, CultureInfo preferredCulture,
        CancellationToken cancellationToken = default) => members.Value.GetValueOrDefault(documentationMemberID);

    public override bool Equals(object? obj) => obj is DocumentationFile other && Solution.Paths.Equals(other.file, file);

    public override int GetHashCode() => Solution.Paths.GetHashCode(file);
}

// Class View and Object Browser of C# and Visual Basic projects, like Visual Studio's: the namespaces, types and members
// declared by a project (with base and derived types, and where they are declared), and those of the assemblies it
// references, with their signatures and XML documentation. Symbols come from the compilation MSBuild would pass to the
// compiler (design-time build of the active configuration), without compiling anything.
static class ClassView
{
    // Compilations of the last projects browsed, until their command line or one of their source files changes.
    static readonly ConcurrentDictionary<string, (CompileInfo Info, string Sources, Compilation Compilation, string[] Problems)> compilations =
        new(StringComparer.OrdinalIgnoreCase);
    // Referenced assemblies, shared by the compilations (Roslyn then shares their symbols and XML documentation).
    static readonly ConcurrentDictionary<string, ((DateTime, long) Stamp, PortableExecutableReference Reference)> metadata = new(Solution.Paths);
    // Id of each referenced assembly of a compilation (its path).
    static readonly ConditionalWeakTable<Compilation, Dictionary<IAssemblySymbol, string>> assemblyIds = new();
    // Search index of each assembly (referenced assemblies are shared by the compilations referencing the same files).
    static readonly ConditionalWeakTable<IAssemblySymbol, List<(string Name, ISymbol Symbol)>> names = new();
    const int CompilationLimit = 8;
    const int MetadataLimit = 4000;
    const int SearchLimit = 200;
    // Id of the project's own assembly in Object Browser requests (referenced assemblies are identified by their path).
    public const string SourceAssembly = "source";

    // Names of types (String, Dictionary<TKey, TValue>.KeyCollection) and of their containers (System.String).
    static readonly SymbolDisplayFormat TypeName = new(
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypes,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    static readonly SymbolDisplayFormat FullTypeName = new(
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypesAndNamespaces,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    // Types of members and base types, with the language keywords (string, IEquatable<int>).
    static readonly SymbolDisplayFormat ValueType = new(
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypes,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    static readonly SymbolDisplayFormat LinkName = new(
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypesAndNamespaces,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    static readonly SymbolDisplayFormat DeclaredName = new(
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters | SymbolDisplayGenericsOptions.IncludeVariance,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    static readonly SymbolDisplayFormat MemberName = new(
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        memberOptions: SymbolDisplayMemberOptions.IncludeParameters,
        parameterOptions: SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeParamsRefOut,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    static readonly SymbolDisplayFormat Signature = new(
        globalNamespaceStyle: SymbolDisplayGlobalNamespaceStyle.Omitted,
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypes,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters | SymbolDisplayGenericsOptions.IncludeTypeConstraints |
            SymbolDisplayGenericsOptions.IncludeVariance,
        memberOptions: SymbolDisplayMemberOptions.IncludeAccessibility | SymbolDisplayMemberOptions.IncludeModifiers |
            SymbolDisplayMemberOptions.IncludeType | SymbolDisplayMemberOptions.IncludeParameters | SymbolDisplayMemberOptions.IncludeRef |
            SymbolDisplayMemberOptions.IncludeConstantValue,
        kindOptions: SymbolDisplayKindOptions.IncludeMemberKeyword | SymbolDisplayKindOptions.IncludeTypeKeyword,
        delegateStyle: SymbolDisplayDelegateStyle.NameAndSignature,
        propertyStyle: SymbolDisplayPropertyStyle.ShowReadWriteDescriptor,
        parameterOptions: SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeName |
            SymbolDisplayParameterOptions.IncludeDefaultValue | SymbolDisplayParameterOptions.IncludeParamsRefOut |
            SymbolDisplayParameterOptions.IncludeExtensionThis | SymbolDisplayParameterOptions.IncludeOptionalBrackets,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers |
            SymbolDisplayMiscellaneousOptions.IncludeNullableReferenceTypeModifier);

    // Class View of a project: its namespaces and types with their members, base types and the types of the project that
    // derive from them.
    public static ClassViewResult Symbols(CompileInfo info)
    {
        var watch = Stopwatch.StartNew();
        var (compilation, problems) = Compile(info);
        var assembly = compilation.Assembly;
        var types = Types(assembly.GlobalNamespace).Where(t => !t.IsImplicitlyDeclared && t.Locations.Any(l => l.IsInSource)).ToList();
        var derived = Derived(types, assembly);
        var namespaces = types.GroupBy(NamespaceOf).OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase)
            .Select(g => new NamespaceEntry(g.Key, g.OrderBy(t => t.ToDisplayString(TypeName), StringComparer.OrdinalIgnoreCase)
                .Select(t => Type(compilation, t, true, derived, members: true)).ToList()))
            .ToList();
        return new ClassViewResult(info.Project, info.Language, info.Configuration, info.Platform, info.TargetFramework, assembly.Name,
            namespaces, problems, watch.ElapsedMilliseconds);
    }

    // Object Browser requests on the compilation of a project: "assemblies" (the project's assembly and the assemblies it
    // references), "types" (namespaces and types of one assembly), "members" (one type with its members) and "search"
    // (types and members whose name contains `text`, in every assembly).
    public static object Browse(CompileInfo info, string mode, string? assembly, string? type, string? text)
    {
        var (compilation, problems) = Compile(info);
        switch (mode)
        {
            case "assemblies":
            {
                var list = new List<AssemblyEntry> { new(SourceAssembly, compilation.AssemblyName ?? "", null, info.Project, true) };
                foreach (var (symbol, path) in Ids(compilation))
                    list.Add(new(path, symbol.Identity.Name, symbol.Identity.Version.ToString(), path, false));
                return new
                {
                    assemblies = list.Take(1).Concat(list.Skip(1).OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase)).ToList(),
                    errors = problems
                };
            }
            case "types":
            {
                var symbol = Assembly(compilation, assembly);
                var source = assembly == SourceAssembly;
                var types = Types(symbol.GlobalNamespace).Where(t => !t.IsImplicitlyDeclared && (source || Visible(t))).ToList();
                var derived = source ? Derived(types, symbol) : new(SymbolEqualityComparer.Default);
                return new
                {
                    namespaces = types.GroupBy(NamespaceOf).OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase)
                        .Select(g => new NamespaceEntry(g.Key, g.OrderBy(t => t.ToDisplayString(TypeName), StringComparer.OrdinalIgnoreCase)
                            .Select(t => Type(compilation, t, source, derived, members: false)).ToList()))
                        .ToList()
                };
            }
            case "members":
            {
                var symbol = Assembly(compilation, assembly);
                var source = assembly == SourceAssembly;
                var found = Types(symbol.GlobalNamespace).FirstOrDefault(t => t.GetDocumentationCommentId() == type)
                    ?? throw new InvalidOperationException(L.T("The type {0} was not found in {1}.", type ?? "", symbol.Name));
                var derived = source ? Derived(Types(symbol.GlobalNamespace).ToList(), symbol) : new(SymbolEqualityComparer.Default);
                return Type(compilation, found, source, derived, members: true);
            }
            case "search":
                return Search(compilation, (text ?? "").Trim());
            default:
                throw new NotSupportedException(mode);
        }
    }

    // Types and members whose name contains the text, in the project's assembly and every assembly it references: exact
    // names first, then names starting with the text, then the others (like Visual Studio's search), so that an exact name
    // is found wherever it is declared.
    static object Search(Compilation compilation, string query)
    {
        if (query.Length == 0) return new { hits = Array.Empty<SearchHit>(), more = false };
        var ranks = new[] { new List<SearchHit>(), new List<SearchHit>(), new List<SearchHit>() };
        var more = false;
        var scopes = new List<(string Id, IAssemblySymbol Symbol, bool Source)> { (SourceAssembly, compilation.Assembly, true) };
        scopes.AddRange(Ids(compilation).Select(pair => (pair.Value, pair.Key, false)));
        foreach (var (id, symbol, source) in scopes)
        foreach (var (name, found) in Names(symbol, source))
        {
            var index = name.IndexOf(query, StringComparison.OrdinalIgnoreCase);
            if (index < 0) continue;
            var rank = index > 0 ? 2 : name.Length == query.Length ? 0 : 1;
            if (ranks[rank].Count >= SearchLimit)
            {
                more = true;
                continue;
            }
            ranks[rank].Add(found is INamedTypeSymbol type
                ? new("type", type.ToDisplayString(TypeName), NamespaceOf(type), id, symbol.Name, type.GetDocumentationCommentId() ?? "", null)
                : new(MemberKind(found), found.ToDisplayString(MemberName), found.ContainingType.ToDisplayString(FullTypeName), id, symbol.Name,
                    found.ContainingType.GetDocumentationCommentId() ?? "", found.GetDocumentationCommentId()));
        }
        var hits = ranks.SelectMany(r => r.OrderBy(h => h.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(h => h.Container, StringComparer.OrdinalIgnoreCase)).Take(SearchLimit).ToList();
        return new { hits, more = more || ranks.Sum(r => r.Count) > SearchLimit };
    }

    // Names of the types and members of an assembly (constructors excepted), listed on its first search.
    static List<(string Name, ISymbol Symbol)> Names(IAssemblySymbol assembly, bool source) => names.GetValue(assembly, _ =>
    {
        var list = new List<(string, ISymbol)>();
        foreach (var type in Types(assembly.GlobalNamespace).Where(t => !t.IsImplicitlyDeclared && (source || Visible(t))))
        {
            list.Add((type.Name, type));
            foreach (var member in Members(type, source))
                if (member is not IMethodSymbol { MethodKind: MethodKind.Constructor or MethodKind.StaticConstructor or MethodKind.Destructor })
                    list.Add((member.Name, member));
        }
        return list;
    });

    // Referenced assemblies of a compilation and their ids (paths), modules excluded.
    static Dictionary<IAssemblySymbol, string> Ids(Compilation compilation) => assemblyIds.GetValue(compilation, c =>
    {
        var result = new Dictionary<IAssemblySymbol, string>(SymbolEqualityComparer.Default);
        foreach (var reference in c.References.OfType<PortableExecutableReference>())
            if (c.GetAssemblyOrModuleSymbol(reference) is IAssemblySymbol symbol && reference.FilePath is { } path)
                result.TryAdd(symbol, path);
        return result;
    });

    static (Compilation, string[]) Compile(CompileInfo info)
    {
        var parsed = ParsedCompile.Parse(info);
        var arguments = parsed.Arguments;
        var sources = arguments.SourceFiles.Select(s => s.Path).Distinct(Solution.Paths).ToList();
        var stamp = string.Join("|", sources.Select(s => $"{s}:{AnalyzerLoader.Stamp(s)}"));
        var key = $"{info.Project}|{info.Configuration}|{info.Platform}|{info.TargetFramework}";
        if (compilations.TryGetValue(key, out var cached) && ReferenceEquals(cached.Info, info) && cached.Sources == stamp)
            return (cached.Compilation, cached.Problems);
        var problems = new List<string>();
        var trees = new List<SyntaxTree>();
        // Without /doc the compiler skips documentation comments: Class View shows their summaries.
        var parseOptions = arguments.ParseOptions.WithDocumentationMode(DocumentationMode.Parse);
        foreach (var source in sources)
        {
            if (!File.Exists(source)) continue;
            SourceText text;
            using (var stream = Solution.OpenShared(source)) text = SourceText.From(stream);
            trees.Add(parsed.LanguageName == LanguageNames.CSharp
                ? CSharpSyntaxTree.ParseText(text, (CSharpParseOptions)parseOptions, source)
                : VisualBasicSyntaxTree.ParseText(text, (VisualBasicParseOptions)parseOptions, source));
        }
        var references = new List<MetadataReference>();
        foreach (var reference in arguments.MetadataReferences)
        {
            var path = Solution.Resolve(info.Directory, reference.Reference);
            if (!File.Exists(path))
            {
                problems.Add(L.T("The file \"{0}\" was not found.", path));
                continue;
            }
            references.Add(Metadata(path, reference.Properties));
        }
        var name = info.Properties.GetValueOrDefault("AssemblyName") is { Length: > 0 } assemblyName ? assemblyName
            : Path.GetFileNameWithoutExtension(info.Project);
        Compilation compilation = parsed.LanguageName == LanguageNames.CSharp
            ? CSharpCompilation.Create(name, trees, references, (CSharpCompilationOptions)arguments.CompilationOptions)
            : VisualBasicCompilation.Create(name, trees, references, (VisualBasicCompilationOptions)arguments.CompilationOptions);
        if (compilations.Count >= CompilationLimit) compilations.Clear();
        var result = problems.Distinct().ToArray();
        compilations[key] = (info, stamp, compilation, result);
        return (compilation, result);
    }

    // A referenced assembly, loaded once per version of the file, with the XML documentation next to it (reference packs,
    // NuGet packages) for the summaries.
    static PortableExecutableReference Metadata(string path, MetadataReferenceProperties properties)
    {
        var stamp = AnalyzerLoader.Stamp(path);
        if (!metadata.TryGetValue(path, out var cached) || cached.Stamp != stamp)
        {
            if (metadata.Count >= MetadataLimit) metadata.Clear();
            var documentation = Path.ChangeExtension(path, ".xml");
            metadata[path] = cached = (stamp, MetadataReference.CreateFromFile(path, MetadataReferenceProperties.Assembly,
                File.Exists(documentation) ? new DocumentationFile(documentation) : null));
        }
        return cached.Reference.Properties.Equals(properties) ? cached.Reference : cached.Reference.WithProperties(properties);
    }

    static IAssemblySymbol Assembly(Compilation compilation, string? id)
    {
        if (id is null or SourceAssembly) return compilation.Assembly;
        foreach (var (symbol, path) in Ids(compilation))
            if (Solution.Paths.Equals(path, id)) return symbol;
        throw new InvalidOperationException(L.T("The assembly {0} is no longer referenced by the project.", id));
    }

    // Types of a namespace and its namespaces, nested types included.
    static IEnumerable<INamedTypeSymbol> Types(INamespaceSymbol root)
    {
        var pending = new Stack<INamespaceOrTypeSymbol>([root]);
        while (pending.TryPop(out var current))
        {
            if (current is INamespaceSymbol ns)
            {
                foreach (var member in ns.GetNamespaceMembers()) pending.Push(member);
                foreach (var type in ns.GetTypeMembers()) pending.Push(type);
            }
            else if (current is INamedTypeSymbol type)
            {
                yield return type;
                foreach (var nested in type.GetTypeMembers()) pending.Push(nested);
            }
        }
    }

    static string NamespaceOf(INamedTypeSymbol type) =>
        type.ContainingNamespace is { IsGlobalNamespace: false } ns ? ns.ToDisplayString() : "";

    // Visible outside their assembly: public or protected, and their containing types too.
    static bool Visible(ISymbol symbol)
    {
        for (var current = symbol; current is not null and not INamespaceSymbol; current = current.ContainingSymbol)
            if (current.DeclaredAccessibility is not (Accessibility.Public or Accessibility.Protected or Accessibility.ProtectedOrInternal))
                return false;
        return true;
    }

    static IEnumerable<INamedTypeSymbol> Parents(INamedTypeSymbol type) =>
        (type.BaseType is { SpecialType: not (SpecialType.System_Object or SpecialType.System_ValueType or SpecialType.System_Enum or
            SpecialType.System_MulticastDelegate) } baseType ? [baseType] : Array.Empty<INamedTypeSymbol>()).Concat(type.Interfaces);

    // Types of `assembly` that derive from or implement each type of the list.
    static Dictionary<INamedTypeSymbol, List<INamedTypeSymbol>> Derived(List<INamedTypeSymbol> types, IAssemblySymbol assembly)
    {
        var result = new Dictionary<INamedTypeSymbol, List<INamedTypeSymbol>>(SymbolEqualityComparer.Default);
        foreach (var type in types)
        foreach (var parent in Parents(type))
        {
            var definition = parent.OriginalDefinition;
            if (!SymbolEqualityComparer.Default.Equals(definition.ContainingAssembly, assembly)) continue;
            if (!result.TryGetValue(definition, out var list)) result[definition] = list = [];
            list.Add(type);
        }
        return result;
    }

    static TypeEntry Type(Compilation compilation, INamedTypeSymbol type, bool source,
        Dictionary<INamedTypeSymbol, List<INamedTypeSymbol>> derived, bool members)
    {
        var (summary, _) = Documentation(type);
        return new TypeEntry(type.GetDocumentationCommentId() ?? type.ToDisplayString(FullTypeName), type.ToDisplayString(TypeName), TypeKind(type),
            Access(type.DeclaredAccessibility), Declaration(type), summary, Location(type),
            Parents(type).Select(p => Link(compilation, p)).ToList(),
            (derived.GetValueOrDefault(type) ?? []).OrderBy(t => t.ToDisplayString(TypeName), StringComparer.OrdinalIgnoreCase)
                .Select(t => Link(compilation, t)).ToList(),
            members ? Members(type, source).OrderBy(MemberOrder).ThenBy(m => m.Name, StringComparer.OrdinalIgnoreCase)
                .ThenBy(m => m.ToDisplayString(MemberName), StringComparer.Ordinal).Select(Member).ToList() : null);
    }

    static TypeLink Link(Compilation compilation, INamedTypeSymbol type)
    {
        var definition = type.OriginalDefinition;
        var assembly = SymbolEqualityComparer.Default.Equals(definition.ContainingAssembly, compilation.Assembly) ? SourceAssembly
            : definition.ContainingAssembly is { } containing ? Ids(compilation).GetValueOrDefault(containing) : null;
        return new TypeLink(type.ToDisplayString(LinkName), definition.GetDocumentationCommentId(), assembly, Location(definition));
    }

    static IEnumerable<ISymbol> Members(INamedTypeSymbol type, bool source) =>
        type.GetMembers().Where(m => !m.IsImplicitlyDeclared && m is not INamedTypeSymbol && (source || Visible(m)) && m switch
        {
            IMethodSymbol method => method.MethodKind is MethodKind.Ordinary or MethodKind.Constructor or MethodKind.StaticConstructor or
                MethodKind.UserDefinedOperator or MethodKind.Conversion or MethodKind.Destructor,
            IPropertySymbol or IFieldSymbol or IEventSymbol => true,
            _ => false
        });

    // Visual Studio's "Sort by Object Type": constructors, methods, properties, fields, events.
    static int MemberOrder(ISymbol member) => MemberKind(member) switch
    {
        "constructor" or "destructor" => 0,
        "method" or "operator" => 1,
        "property" or "indexer" => 2,
        "field" or "constant" or "enumMember" => 3,
        _ => 4
    };

    static MemberEntry Member(ISymbol member)
    {
        var (summary, returns) = Documentation(member);
        var type = member switch
        {
            IMethodSymbol { MethodKind: not (MethodKind.Constructor or MethodKind.StaticConstructor or MethodKind.Destructor) } method =>
                method.ReturnType.ToDisplayString(ValueType),
            IPropertySymbol property => property.Type.ToDisplayString(ValueType),
            IFieldSymbol { ContainingType.TypeKind: not Microsoft.CodeAnalysis.TypeKind.Enum } field => field.Type.ToDisplayString(ValueType),
            IEventSymbol e => e.Type.ToDisplayString(ValueType),
            _ => null
        };
        return new MemberEntry(member.GetDocumentationCommentId() ?? member.Name, member.ToDisplayString(MemberName), MemberKind(member),
            Access(member.DeclaredAccessibility), member.IsStatic, type, member.ToDisplayString(Signature), summary, returns, Location(member));
    }

    static string MemberKind(ISymbol member) => member switch
    {
        IMethodSymbol { MethodKind: MethodKind.Constructor or MethodKind.StaticConstructor } => "constructor",
        IMethodSymbol { MethodKind: MethodKind.Destructor } => "destructor",
        IMethodSymbol { MethodKind: MethodKind.UserDefinedOperator or MethodKind.Conversion } => "operator",
        IMethodSymbol => "method",
        IPropertySymbol { IsIndexer: true } => "indexer",
        IPropertySymbol => "property",
        IFieldSymbol { ContainingType.TypeKind: Microsoft.CodeAnalysis.TypeKind.Enum } => "enumMember",
        IFieldSymbol { IsConst: true } => "constant",
        IFieldSymbol => "field",
        IEventSymbol => "event",
        _ => "member"
    };

    static string TypeKind(INamedTypeSymbol type) => type.TypeKind switch
    {
        Microsoft.CodeAnalysis.TypeKind.Interface => "interface",
        Microsoft.CodeAnalysis.TypeKind.Enum => "enum",
        Microsoft.CodeAnalysis.TypeKind.Delegate => "delegate",
        Microsoft.CodeAnalysis.TypeKind.Module => "module",
        Microsoft.CodeAnalysis.TypeKind.Struct => type.IsRecord ? "recordStruct" : "struct",
        _ => type.IsRecord ? "record" : "class"
    };

    // Declaration of a type in its language, like Visual Studio's description pane ("public sealed class String :
    // IComparable, ..."): the symbol display of the compiler names types without their modifiers.
    static string Declaration(INamedTypeSymbol type)
    {
        var name = type.ToDisplayString(DeclaredName);
        var kind = type.TypeKind;
        var parents = Parents(type).Select(p => p.ToDisplayString(ValueType)).ToList();
        if (type.Language == LanguageNames.VisualBasic)
        {
            var words = new List<string> { type.DeclaredAccessibility switch
            {
                Accessibility.Public => "Public", Accessibility.Internal => "Friend", Accessibility.Protected => "Protected",
                Accessibility.ProtectedOrInternal => "Protected Friend", Accessibility.ProtectedAndInternal => "Private Protected", _ => "Private"
            } };
            if (kind == Microsoft.CodeAnalysis.TypeKind.Class && type.IsAbstract) words.Add("MustInherit");
            else if (kind == Microsoft.CodeAnalysis.TypeKind.Class && type.IsSealed) words.Add("NotInheritable");
            if (kind == Microsoft.CodeAnalysis.TypeKind.Delegate) return $"{words[0]} {type.ToDisplayString(Signature)}";
            words.Add(kind switch
            {
                Microsoft.CodeAnalysis.TypeKind.Interface => "Interface", Microsoft.CodeAnalysis.TypeKind.Enum => "Enum",
                Microsoft.CodeAnalysis.TypeKind.Module => "Module", Microsoft.CodeAnalysis.TypeKind.Struct => "Structure", _ => "Class"
            });
            var declaration = $"{string.Join(" ", words)} {name}";
            var inherits = type.BaseType is { } baseType && parents.Count > 0 && SymbolEqualityComparer.Default.Equals(Parents(type).First(), baseType)
                ? parents[0] : null;
            var implements = parents.Skip(inherits == null ? 0 : 1).ToList();
            if (inherits != null) declaration += $" Inherits {inherits}";
            if (implements.Count > 0) declaration += $" {(kind == Microsoft.CodeAnalysis.TypeKind.Interface ? "Inherits" : "Implements")} {string.Join(", ", implements)}";
            return declaration;
        }
        var modifiers = new List<string> { type.DeclaredAccessibility switch
        {
            Accessibility.Public => "public", Accessibility.Internal => "internal", Accessibility.Protected => "protected",
            Accessibility.ProtectedOrInternal => "protected internal", Accessibility.ProtectedAndInternal => "private protected", _ => "private"
        } };
        if (kind == Microsoft.CodeAnalysis.TypeKind.Class)
        {
            if (type.IsStatic) modifiers.Add("static");
            else if (type.IsAbstract) modifiers.Add("abstract");
            else if (type.IsSealed) modifiers.Add("sealed");
        }
        else if (kind == Microsoft.CodeAnalysis.TypeKind.Struct)
        {
            if (type.IsReadOnly) modifiers.Add("readonly");
            if (type.IsRefLikeType) modifiers.Add("ref");
        }
        if (kind == Microsoft.CodeAnalysis.TypeKind.Delegate)
            return $"{string.Join(" ", modifiers)} {type.ToDisplayString(Signature)}";
        modifiers.Add(kind switch
        {
            Microsoft.CodeAnalysis.TypeKind.Interface => "interface", Microsoft.CodeAnalysis.TypeKind.Enum => "enum",
            Microsoft.CodeAnalysis.TypeKind.Struct => type.IsRecord ? "record struct" : "struct", _ => type.IsRecord ? "record" : "class"
        });
        if (kind == Microsoft.CodeAnalysis.TypeKind.Enum && type.EnumUnderlyingType is { SpecialType: not SpecialType.System_Int32 } underlying)
            parents.Add(underlying.ToDisplayString(ValueType));
        return $"{string.Join(" ", modifiers)} {name}{(parents.Count > 0 ? " : " + string.Join(", ", parents) : "")}";
    }

    static string Access(Accessibility accessibility) => accessibility switch
    {
        Accessibility.Public => "public",
        Accessibility.Protected => "protected",
        Accessibility.Internal => "internal",
        Accessibility.ProtectedOrInternal => "protectedInternal",
        Accessibility.ProtectedAndInternal => "privateProtected",
        Accessibility.Private => "private",
        _ => ""
    };

    static SymbolLocation? Location(ISymbol symbol)
    {
        var location = symbol.Locations.FirstOrDefault(l => l.IsInSource);
        if (location?.SourceTree?.FilePath is not { Length: > 0 } file) return null;
        var position = location.GetLineSpan().StartLinePosition;
        return new SymbolLocation(file, position.Line, position.Character);
    }

    // Summary and return value of the XML documentation (source comments, or the XML file of a referenced assembly).
    static (string? Summary, string? Returns) Documentation(ISymbol symbol)
    {
        string xml;
        try { xml = symbol.GetDocumentationCommentXml() ?? ""; }
        catch (Exception) { return (null, null); }
        if (xml.Length == 0) return (null, null);
        XElement root;
        try { root = XElement.Parse(xml.TrimStart().StartsWith("<member", StringComparison.Ordinal) ? xml : $"<member>{xml}</member>"); }
        catch (System.Xml.XmlException) { return (null, null); }
        return (Text(root.Element("summary")), Text(root.Element("returns")));
    }

    // Plain text of a documentation element: <see cref="T:System.String"/> gives "String", <paramref name="x"/> "x".
    static string? Text(XElement? element)
    {
        if (element == null) return null;
        var text = new StringBuilder();
        foreach (var node in element.Nodes())
        {
            if (node is XText plain) text.Append(plain.Value);
            else if (node is XElement child)
            {
                if (child.Attribute("cref")?.Value is { Length: > 0 } cref)
                {
                    var name = cref.Length > 2 && cref[1] == ':' ? cref[2..] : cref;
                    var end = name.IndexOf('(');
                    if (end >= 0) name = name[..end];
                    name = name[(name.LastIndexOf('.') + 1)..];
                    text.Append(name.Split('`')[0]);
                }
                else if (child.Attribute("langword")?.Value is { Length: > 0 } word) text.Append(word);
                else if (child.Attribute("name")?.Value is { Length: > 0 } parameter && child.Name.LocalName is "paramref" or "typeparamref")
                    text.Append(parameter);
                else text.Append(Text(child));
            }
        }
        var result = string.Join(" ", text.ToString().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return result.Length > 0 ? result : null;
    }
}
