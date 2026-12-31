// .NET helper actions of the "cpp" feature area (src/features/cpp.ts). See core/Features.cs.
// The implementations live in core/Features/Cpp/*.cs (one class per window).
class CppFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>
    {
        "cppPropertySheets", "cppEditPropertySheets",
        "cppFilters", "cppEditFilters",
        "cppPch", "cppEditPch", "cppSetupPch",
        "cppModules", "cppEditModules",
        "cppBuildCustomizations", "cppSetBuildCustomizations", "cppCustomBuild", "cppSetCustomBuild",
        "cppToolsInfo", "cppRetargetInfo", "cppRetarget"
    };

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string>
    {
        "cppPropertySheets", "cppFilters", "cppPch", "cppModules", "cppBuildCustomizations", "cppCustomBuild", "cppToolsInfo", "cppRetargetInfo"
    };

    public override IReadOnlySet<string> Global { get; } = new HashSet<string> { "cppToolsInfo" };

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        if (request.Action == "cppToolsInfo") return await CppRetarget.Tools();
        var open = solution ?? throw new InvalidOperationException(request.Action);
        return request.Action switch
        {
            "cppPropertySheets" => CppPropertySheets.Read(open, request),
            "cppEditPropertySheets" => await CppPropertySheets.Edit(open, request),
            "cppFilters" => CppFilters.Read(open, request),
            "cppEditFilters" => await CppFilters.Edit(open, request),
            "cppPch" => await CppPrecompiledHeaders.Read(open, request),
            "cppEditPch" => await CppPrecompiledHeaders.Edit(open, request),
            "cppSetupPch" => await CppPrecompiledHeaders.Setup(open, request),
            "cppModules" => await CppModules.Read(open, request),
            "cppEditModules" => await CppModules.Edit(open, request),
            "cppBuildCustomizations" => await CppBuildCustomizations.Read(open, request),
            "cppSetBuildCustomizations" => await CppBuildCustomizations.Set(open, request),
            "cppCustomBuild" => CppBuildCustomizations.ReadCustomBuild(open, request),
            "cppSetCustomBuild" => await CppBuildCustomizations.SetCustomBuild(open, request),
            "cppRetargetInfo" => CppRetarget.Projects(open, request),
            "cppRetarget" => await CppRetarget.Apply(open, request),
            _ => throw new NotSupportedException(request.Action)
        };
    }
}
