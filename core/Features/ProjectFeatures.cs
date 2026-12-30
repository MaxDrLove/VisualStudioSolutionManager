// .NET helper actions of the "projects" feature area (src/features/projects.ts). See core/Features.cs.
class ProjectFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
