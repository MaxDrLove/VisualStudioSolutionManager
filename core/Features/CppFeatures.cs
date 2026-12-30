// .NET helper actions of the "cpp" feature area (src/features/cpp.ts). See core/Features.cs.
class CppFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>();

    public override Task<object> Handle(Solution? solution, Request request) =>
        throw new NotSupportedException(request.Action);
}
