using System.Runtime.CompilerServices;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

// Endpoints Explorer (src/features/services/endpoints.ts): the HTTP endpoints declared in the C# files of an ASP.NET Core
// project, read from their syntax like Visual Studio's Endpoints Explorer, without building:
// - minimal APIs: Map{Get,Post,Put,Delete,Patch} and MapMethods, with the prefixes of the MapGroup calls they are made on
//   (through local variables, fluent calls and the call sites of extension methods);
// - controllers, found like ASP.NET Core does (public classes named *Controller or marked [Controller]/[ApiController],
//   also through their base classes, except [NonController]): the attribute routes of their public actions ([Route],
//   [HttpGet]..., [AcceptVerbs]) with the [controller], [action] and [area] tokens; conventionally routed actions are
//   not listed. Route strings are literals, concatenations and constants; routes computed at run time are skipped.
static class Endpoints
{
    public sealed record Endpoint(string Method, string Route, string File, int Line, int Column, string Handler, string Kind);

    static readonly Dictionary<string, string> MapVerbs = new()
    {
        ["MapGet"] = "GET", ["MapPost"] = "POST", ["MapPut"] = "PUT", ["MapDelete"] = "DELETE", ["MapPatch"] = "PATCH"
    };
    static readonly Dictionary<string, string> HttpAttributes = new()
    {
        ["HttpGet"] = "GET", ["HttpPost"] = "POST", ["HttpPut"] = "PUT", ["HttpDelete"] = "DELETE", ["HttpPatch"] = "PATCH",
        ["HttpHead"] = "HEAD", ["HttpOptions"] = "OPTIONS"
    };
    const int Depth = 16;

    public static async Task<object> Find(string[] files)
    {
        files = files.Where(f => f.EndsWith(".cs", StringComparison.OrdinalIgnoreCase) && File.Exists(f)).Distinct(Solution.Paths).ToArray();
        if (files.Length == 0) return Array.Empty<Endpoint>();
        await RoslynHost.Ensure(Path.GetDirectoryName(files[0])!);
        return Parse(files);
    }

    // Roslyn types stay out of the signatures above: RoslynHost.Ensure must run before they are loaded.
    [MethodImpl(MethodImplOptions.NoInlining)]
    static List<Endpoint> Parse(string[] files)
    {
        var trees = files.Where(f => new FileInfo(f).Length < 4_000_000)
            .Select(f => CSharpSyntaxTree.ParseText(File.ReadAllText(f), CSharpParseOptions.Default, f)).ToList();
        var scan = new Scan(trees);
        var result = new List<Endpoint>();
        foreach (var tree in trees)
        {
            var root = tree.GetRoot();
            foreach (var invocation in root.DescendantNodes().OfType<InvocationExpressionSyntax>()) scan.Minimal(invocation, result);
            foreach (var type in root.DescendantNodes().OfType<ClassDeclarationSyntax>()) scan.Controller(type, result);
        }
        return result.Distinct().OrderBy(e => e.File, StringComparer.OrdinalIgnoreCase).ThenBy(e => e.Line).ThenBy(e => e.Column).ToList();
    }

    sealed class Scan
    {
        // Classes by name (partial declarations together), string constants by name, and every invocation (call sites of
        // the extension methods that map endpoints on their `this` route builder).
        readonly Dictionary<string, List<ClassDeclarationSyntax>> classes;
        readonly Dictionary<string, string> constants = [];
        readonly List<InvocationExpressionSyntax> invocations;

        public Scan(List<SyntaxTree> trees)
        {
            var nodes = trees.SelectMany(t => t.GetRoot().DescendantNodes()).ToList();
            classes = nodes.OfType<ClassDeclarationSyntax>().GroupBy(c => c.Identifier.ValueText).ToDictionary(g => g.Key, g => g.ToList());
            invocations = nodes.OfType<InvocationExpressionSyntax>().ToList();
            var declarations = nodes.OfType<VariableDeclarationSyntax>()
                .Where(d => d.Parent is FieldDeclarationSyntax { Modifiers: var modifiers } && modifiers.Any(SyntaxKind.ConstKeyword) ||
                    d.Parent is LocalDeclarationStatementSyntax { IsConst: true }).ToList();
            // Constants may use other constants: resolved in a few passes.
            for (var pass = 0; pass < 4; pass++)
                foreach (var variable in declarations.SelectMany(d => d.Variables))
                    if (variable.Initializer != null && Text(variable.Initializer.Value, 0) is { } value)
                        constants[variable.Identifier.ValueText] = value;
        }

        // ---- Minimal APIs ----

        public void Minimal(InvocationExpressionSyntax invocation, List<Endpoint> result)
        {
            if (invocation.Expression is not MemberAccessExpressionSyntax access) return;
            var name = access.Name.Identifier.ValueText;
            var arguments = invocation.ArgumentList.Arguments;
            string[] methods;
            if (MapVerbs.TryGetValue(name, out var verb)) methods = [verb];
            else if (name == "MapMethods" && Argument(arguments, "httpMethods", 1) is { } list) methods = Strings(list.Expression);
            else return;
            if (methods.Length == 0 || arguments.Count < 2 || Argument(arguments, "pattern", 0) is not { } pattern ||
                Text(pattern.Expression, 0) is not { } template) return;
            var callback = Argument(arguments, "handler", arguments.Count - 1)?.Expression;
            var handler = callback is IdentifierNameSyntax or MemberAccessExpressionSyntax ? callback.ToString() : "";
            var position = access.Name.GetLocation().GetLineSpan().StartLinePosition;
            foreach (var prefix in Prefixes(access.Expression, 0).Distinct())
            foreach (var method in methods)
                result.Add(new(method.ToUpperInvariant(), Route(prefix, template), invocation.SyntaxTree.FilePath, position.Line, position.Character, handler, "minimal"));
        }

        // Route prefixes of the route builder an endpoint is mapped on: the MapGroup calls it comes from.
        IEnumerable<string> Prefixes(ExpressionSyntax expression, int depth)
        {
            if (depth > Depth) return [""];
            switch (expression)
            {
                case InvocationExpressionSyntax { Expression: MemberAccessExpressionSyntax access } call:
                    if (access.Name.Identifier.ValueText != "MapGroup") return Prefixes(access.Expression, depth + 1);
                    if (Argument(call.ArgumentList.Arguments, "prefix", 0) is not { } argument || Text(argument.Expression, 0) is not { } prefix) return [];
                    return Prefixes(access.Expression, depth + 1).Select(p => Route(p, prefix));
                case ParenthesizedExpressionSyntax parenthesized:
                    return Prefixes(parenthesized.Expression, depth + 1);
                case IdentifierNameSyntax identifier:
                    return Variable(identifier, depth);
                default:
                    return [""];
            }
        }

        // A local variable (its initializer) or the `this` parameter of an extension method (its call sites).
        IEnumerable<string> Variable(IdentifierNameSyntax identifier, int depth)
        {
            var name = identifier.Identifier.ValueText;
            for (SyntaxNode? scope = identifier.Parent; scope != null; scope = scope.Parent)
            {
                if (scope is BaseMethodDeclarationSyntax or LocalFunctionStatementSyntax or CompilationUnitSyntax or AnonymousFunctionExpressionSyntax)
                {
                    var declarator = scope.DescendantNodes().OfType<VariableDeclaratorSyntax>()
                        .LastOrDefault(v => v.Identifier.ValueText == name && v.SpanStart < identifier.SpanStart && v.Initializer != null);
                    if (declarator != null) return Prefixes(declarator.Initializer!.Value, depth + 1);
                    if (scope is MethodDeclarationSyntax method && method.ParameterList.Parameters.FirstOrDefault() is { } first &&
                        first.Identifier.ValueText == name && first.Modifiers.Any(SyntaxKind.ThisKeyword))
                    {
                        var sites = invocations.Where(i => i.Expression is MemberAccessExpressionSyntax a && a.Name.Identifier.ValueText == method.Identifier.ValueText &&
                            i.ArgumentList.Arguments.Count == method.ParameterList.Parameters.Count - 1).ToList();
                        return sites.Count == 0 ? [""] : sites.SelectMany(s => Prefixes(((MemberAccessExpressionSyntax)s.Expression).Expression, depth + 1));
                    }
                    if (scope is not AnonymousFunctionExpressionSyntax) break;
                }
            }
            return [""];
        }

        // ---- Controllers ----

        public void Controller(ClassDeclarationSyntax type, List<Endpoint> result)
        {
            var name = type.Identifier.ValueText;
            if (!IsController(type)) return;
            var parts = classes.GetValueOrDefault(name) ?? [type];
            var token = name.EndsWith("Controller", StringComparison.OrdinalIgnoreCase) ? name[..^"Controller".Length] : name;
            var area = Inherited(parts, "Area").Select(a => Positional(a, 0)).FirstOrDefault(a => a != null);
            var prefixes = Inherited(parts, "Route").Select(a => Positional(a, 0) ?? Named(a, "Template")).OfType<string>().ToList();
            if (prefixes.Count == 0) prefixes.Add("");
            foreach (var method in type.Members.OfType<MethodDeclarationSyntax>())
            {
                if (!method.Modifiers.Any(SyntaxKind.PublicKeyword) || method.Modifiers.Any(SyntaxKind.StaticKeyword) ||
                    method.Modifiers.Any(SyntaxKind.AbstractKeyword) || method.TypeParameterList != null || Has(method.AttributeLists, "NonAction")) continue;
                var action = Attributes(method.AttributeLists, "ActionName").Select(a => Positional(a, 0)).FirstOrDefault(a => a != null) ??
                    (method.Identifier.ValueText.EndsWith("Async", StringComparison.Ordinal) ? method.Identifier.ValueText[..^"Async".Length] : method.Identifier.ValueText);
                var routes = Attributes(method.AttributeLists, "Route").Select(a => Positional(a, 0) ?? Named(a, "Template")).OfType<string>().ToList();
                var verbs = new List<(string Method, string? Template)>();
                foreach (var attribute in method.AttributeLists.SelectMany(l => l.Attributes))
                {
                    var simple = Simple(attribute.Name);
                    if (HttpAttributes.TryGetValue(simple, out var verb)) verbs.Add((verb, Positional(attribute, 0) ?? Named(attribute, "Template")));
                    else if (simple == "AcceptVerbs")
                    {
                        var template = Named(attribute, "Route");
                        foreach (var argument in attribute.ArgumentList?.Arguments.Where(a => a.NameEquals == null && a.NameColon == null) ?? [])
                            foreach (var accepted in Strings(argument.Expression)) verbs.Add((accepted.ToUpperInvariant(), template));
                    }
                }
                var templates = verbs.Count == 0 ? routes.Select(r => ("ANY", r)).ToList()
                    : verbs.SelectMany(v => v.Template != null ? [(v.Method, v.Template)] : routes.Count > 0 ? routes.Select(r => (v.Method, r)) : [(v.Method, "")]).ToList();
                if (templates.Count == 0) continue;
                var position = method.Identifier.GetLocation().GetLineSpan().StartLinePosition;
                foreach (var (verb, template) in templates)
                {
                    var absolute = template.StartsWith('/') || template.StartsWith("~/");
                    foreach (var prefix in absolute ? [""] : prefixes)
                    {
                        var route = Route(prefix, template.TrimStart('~'))
                            .Replace("[controller]", token, StringComparison.OrdinalIgnoreCase)
                            .Replace("[action]", action, StringComparison.OrdinalIgnoreCase)
                            .Replace("[area]", area ?? "", StringComparison.OrdinalIgnoreCase);
                        result.Add(new(verb, route, type.SyntaxTree.FilePath, position.Line, position.Character, $"{name}.{method.Identifier.ValueText}", "controller"));
                    }
                }
            }
        }

        bool IsController(ClassDeclarationSyntax type)
        {
            if (!type.Modifiers.Any(SyntaxKind.PublicKeyword) || type.Modifiers.Any(SyntaxKind.AbstractKeyword) ||
                type.Modifiers.Any(SyntaxKind.StaticKeyword) || type.TypeParameterList != null) return false;
            var parts = classes.GetValueOrDefault(type.Identifier.ValueText) ?? [type];
            if (parts.Any(p => Has(p.AttributeLists, "NonController"))) return false;
            return type.Identifier.ValueText.EndsWith("Controller", StringComparison.OrdinalIgnoreCase) ||
                Inherited(parts, "Controller").Any() || Inherited(parts, "ApiController").Any();
        }

        // Attributes of a class or of its base classes declared in the project (route attributes are inherited).
        IEnumerable<AttributeSyntax> Inherited(List<ClassDeclarationSyntax> parts, string name)
        {
            var seen = new HashSet<string>();
            var pending = new Queue<List<ClassDeclarationSyntax>>([parts]);
            while (pending.TryDequeue(out var current))
            {
                var own = current.SelectMany(p => Attributes(p.AttributeLists, name)).ToList();
                if (own.Count > 0) return own;
                foreach (var baseType in current.SelectMany(p => p.BaseList?.Types ?? []))
                {
                    var baseName = Simple(baseType.Type);
                    if (seen.Add(baseName) && classes.TryGetValue(baseName, out var declarations)) pending.Enqueue(declarations);
                }
            }
            return [];
        }

        // ---- Syntax helpers ----

        static string Simple(TypeSyntax name)
        {
            var text = name switch
            {
                QualifiedNameSyntax qualified => qualified.Right.Identifier.ValueText,
                AliasQualifiedNameSyntax alias => alias.Name.Identifier.ValueText,
                SimpleNameSyntax simple => simple.Identifier.ValueText,
                _ => name.ToString()
            };
            return text.EndsWith("Attribute", StringComparison.Ordinal) && text.Length > "Attribute".Length ? text[..^"Attribute".Length] : text;
        }

        static IEnumerable<AttributeSyntax> Attributes(SyntaxList<AttributeListSyntax> lists, string name) =>
            lists.Where(l => l.Target == null).SelectMany(l => l.Attributes).Where(a => Simple(a.Name) == name);

        static bool Has(SyntaxList<AttributeListSyntax> lists, string name) => Attributes(lists, name).Any();

        string? Positional(AttributeSyntax attribute, int index)
        {
            var positional = attribute.ArgumentList?.Arguments.Where(a => a.NameEquals == null && a.NameColon == null).ToList() ?? [];
            return index < positional.Count ? Text(positional[index].Expression, 0) : null;
        }

        string? Named(AttributeSyntax attribute, string name)
        {
            var argument = attribute.ArgumentList?.Arguments.FirstOrDefault(a =>
                string.Equals(a.NameEquals?.Name.Identifier.ValueText ?? a.NameColon?.Name.Identifier.ValueText, name, StringComparison.OrdinalIgnoreCase));
            return argument == null ? null : Text(argument.Expression, 0);
        }

        static ArgumentSyntax? Argument(SeparatedSyntaxList<ArgumentSyntax> arguments, string name, int index) =>
            arguments.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == name) ??
            (index >= 0 && index < arguments.Count && arguments[index].NameColon == null ? arguments[index] : null);

        // Constant string value of an expression: literals, concatenations, nameof, interpolations without holes, constants.
        string? Text(ExpressionSyntax expression, int depth)
        {
            if (depth > Depth) return null;
            switch (expression)
            {
                case LiteralExpressionSyntax literal when literal.IsKind(SyntaxKind.StringLiteralExpression):
                    return literal.Token.ValueText;
                case BinaryExpressionSyntax binary when binary.IsKind(SyntaxKind.AddExpression):
                    return Text(binary.Left, depth + 1) is { } left && Text(binary.Right, depth + 1) is { } right ? left + right : null;
                case ParenthesizedExpressionSyntax parenthesized:
                    return Text(parenthesized.Expression, depth + 1);
                case InterpolatedStringExpressionSyntax interpolated:
                    var parts = new List<string>();
                    foreach (var content in interpolated.Contents)
                        if (content is InterpolatedStringTextSyntax text) parts.Add(text.TextToken.ValueText);
                        else if (content is InterpolationSyntax hole && Text(hole.Expression, depth + 1) is { } value) parts.Add(value);
                        else return null;
                    return string.Concat(parts);
                case InvocationExpressionSyntax { Expression: IdentifierNameSyntax { Identifier.ValueText: "nameof" } } nameOf
                    when nameOf.ArgumentList.Arguments.Count == 1:
                    return nameOf.ArgumentList.Arguments[0].Expression switch
                    {
                        MemberAccessExpressionSyntax member => member.Name.Identifier.ValueText,
                        IdentifierNameSyntax identifier => identifier.Identifier.ValueText,
                        _ => null
                    };
                case IdentifierNameSyntax identifier:
                    return constants.GetValueOrDefault(identifier.Identifier.ValueText);
                case MemberAccessExpressionSyntax member:
                    return constants.GetValueOrDefault(member.Name.Identifier.ValueText);
                default:
                    return null;
            }
        }

        // String values of an array or collection expression (MapMethods, AcceptVerbs), or of a single string.
        string[] Strings(ExpressionSyntax expression) => expression switch
        {
            ArrayCreationExpressionSyntax { Initializer: { } initializer } => initializer.Expressions.Select(e => Text(e, 0)).OfType<string>().ToArray(),
            ImplicitArrayCreationExpressionSyntax array => array.Initializer.Expressions.Select(e => Text(e, 0)).OfType<string>().ToArray(),
            CollectionExpressionSyntax collection => collection.Elements.OfType<ExpressionElementSyntax>().Select(e => Text(e.Expression, 0)).OfType<string>().ToArray(),
            _ => Text(expression, 0) is { } single ? [single] : []
        };
    }

    // Joins route segments with single slashes: "/api/" + "{id}" gives "/api/{id}"; an empty route is "/".
    public static string Route(string prefix, string template)
    {
        var segments = (prefix + "/" + template).Split('/', StringSplitOptions.RemoveEmptyEntries);
        return "/" + string.Join('/', segments);
    }
}
