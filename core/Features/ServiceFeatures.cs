// .NET helper actions of the "services" feature area (src/features/services.ts). See core/Features.cs.
class ServiceFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
