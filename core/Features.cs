using System.Text.Json;
using System.Text.Json.Nodes;

// Feature areas beyond the core Solution Explorer (core/Features/<Area>Features.cs), matching src/features/<area>.ts.
// A feature declares the actions it handles; Host.Handle routes them before the core actions:
// - Reads: read-only actions, run concurrently with other requests (every other action is serialized);
// - Global: actions that do not open the solution (machine-wide tools, standalone files); they get a null solution.
// Payloads come in Request.Data (any JSON); results are serialized with the web defaults (camelCase).
abstract class Feature
{
    protected static readonly IReadOnlySet<string> None = new HashSet<string>();
    public abstract IReadOnlySet<string> Actions { get; }
    public virtual IReadOnlySet<string> Reads => None;
    public virtual IReadOnlySet<string> Global => None;
    public abstract Task<object> Handle(Solution? solution, Request request);
}

static class Features
{
    public static readonly Feature[] All =
    [
        new SolutionFeatures(), new ProjectFeatures(), new CppFeatures(), new ResourceFeatures(),
        new ServiceFeatures(), new AnalysisFeatures(), new DiagnosticsFeatures(), new LegacyFeatures()
    ];

    public static Feature? For(string action) => All.FirstOrDefault(feature => feature.Actions.Contains(action));

    // Request.Data helpers: required and optional string fields of the payload.
    public static string Text(this Request request, string name) =>
        request.Data?[name]?.GetValue<string>() ?? throw new InvalidDataException($"Missing \"{name}\" in the request.");

    public static string? OptionalText(this Request request, string name) => request.Data?[name]?.GetValue<string>();

    public static T? Field<T>(this Request request, string name) => request.Data?[name] is JsonNode node ? node.Deserialize<T>(Host.Options) : default;
}
