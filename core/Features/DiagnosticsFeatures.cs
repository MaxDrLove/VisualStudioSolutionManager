using DrLoveDiagnostics;

// .NET helper actions of the "diagnostics" feature area (src/features/diagnostics.ts). See core/Features.cs.
// Project Load Diagnostics, MSBuild Structured Log Viewer, Design-Time Build Inspector and Project Compatibility Checker.
class DiagnosticsFeatures : Feature
{
    static readonly HashSet<string> Log = ["binlogOpen", "binlogChildren", "binlogNode", "binlogSearch"];

    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>(
    [
        "loadDiagnostics", "diagnosticEnvironment", "designTimeEvaluate", "designTimeBuild", "compatibilityFacts", "compatibilityFix",
        .. Log
    ]);

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string>(
    [
        "loadDiagnostics", "diagnosticEnvironment", "designTimeEvaluate", "designTimeBuild", "compatibilityFacts", .. Log
    ]);

    // Binary logs are standalone files: they are read without the solution.
    public override IReadOnlySet<string> Global { get; } = Log;

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        if (Log.Contains(request.Action)) return await Binlog(request);
        if (solution == null) throw new InvalidOperationException(request.Action);
        return request.Action switch
        {
            "loadDiagnostics" => await LoadDiagnostics.Project(solution, request),
            "diagnosticEnvironment" => await LoadDiagnostics.Environment(solution),
            // Qualified: the analysis area's global DesignTime class (compiler command lines) hides the imported one.
            "designTimeEvaluate" => await DrLoveDiagnostics.DesignTime.Evaluate(solution, request),
            "designTimeBuild" => await DrLoveDiagnostics.DesignTime.Build(solution, request),
            "compatibilityFacts" => await Compatibility.Facts(solution, request),
            "compatibilityFix" => await Compatibility.Fix(solution, request),
            _ => throw new NotSupportedException(request.Action)
        };
    }

    static async Task<object> Binlog(Request request)
    {
        var path = Path.GetFullPath(request.Text("file"));
        var model = await BinaryLog.Open(path);
        int Number(string name, int fallback) => request.Data?[name] is { } node && node.GetValueKind() == System.Text.Json.JsonValueKind.Number
            ? node.GetValue<int>() : fallback;
        return request.Action switch
        {
            "binlogOpen" => new { summary = BinaryLog.Summary(model), root = BinaryLog.Children(model, 0, 0, Number("take", 500), null) },
            "binlogChildren" => BinaryLog.Children(model, Number("id", 0), Number("skip", 0), Number("take", 500),
                request.Data?["until"] is { } until && until.GetValueKind() == System.Text.Json.JsonValueKind.Number ? until.GetValue<int>() : null),
            "binlogNode" => BinaryLog.Node(model, Number("id", 0)),
            "binlogSearch" => BinaryLog.Search(model, request.OptionalText("text") ?? "", Number("limit", 500)),
            _ => throw new NotSupportedException(request.Action)
        };
    }
}
