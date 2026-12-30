// .NET helper actions of the "solution" feature area (src/features/solution.ts). See core/Features.cs.
class SolutionFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
