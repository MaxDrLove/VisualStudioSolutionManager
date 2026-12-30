// .NET helper actions of the "analysis" feature area (src/features/analysis.ts). See core/Features.cs.
class AnalysisFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
