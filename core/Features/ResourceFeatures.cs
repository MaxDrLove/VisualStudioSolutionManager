// .NET helper actions of the "resources" feature area (src/features/resources.ts). See core/Features.cs.
class ResourceFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
