// .NET helper actions of the "diagnostics" feature area (src/features/diagnostics.ts). See core/Features.cs.
class DiagnosticsFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
