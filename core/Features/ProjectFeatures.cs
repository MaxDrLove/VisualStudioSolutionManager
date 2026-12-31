// .NET helper actions of the "projects" feature area (src/features/projects.ts). See core/Features.cs.
// Target Framework Manager, Project SDK Manager (global.json), Project Overview/Capabilities, Item Types editor and
// custom Build Actions, Build Events and the Project Metadata Editor; implemented in core/Features/Projects.
class ProjectFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>
    {
        "projectFrameworks", "projectSetFrameworks", "projectSdks", "projectSetSdks", "projectSaveGlobalJson",
        "projectOverview", "projectItemTypes", "projectAddItemType", "projectRemoveItemType", "projectRestoreItems", "projectBuildEvents",
        "projectSetBuildEvents", "projectMetadata", "projectSetMetadata"
    };

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string>
    {
        "projectFrameworks", "projectSdks", "projectOverview", "projectItemTypes", "projectBuildEvents", "projectMetadata"
    };

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        var open = solution ?? throw new InvalidOperationException(L.T("No solution is open."));
        return request.Action switch
        {
            "projectFrameworks" => await Frameworks.Info(open, request),
            "projectSetFrameworks" => await Frameworks.Set(open, request),
            "projectSdks" => await Sdks.Info(open, request),
            "projectSetSdks" => await Sdks.Set(open, request),
            "projectSaveGlobalJson" => await Sdks.SaveGlobalJson(open, request),
            "projectOverview" => await ItemTypes.Overview(open, request),
            "projectItemTypes" => await ItemTypes.Info(open, request),
            "projectAddItemType" => await ItemTypes.Add(open, request),
            "projectRemoveItemType" => await ItemTypes.Remove(open, request),
            "projectRestoreItems" => await ItemTypes.Restore(open, request),
            "projectBuildEvents" => await BuildEvents.Info(open, request),
            "projectSetBuildEvents" => await BuildEvents.Set(open, request),
            "projectMetadata" => await ItemMetadata.Info(open, request),
            "projectSetMetadata" => await ItemMetadata.Set(open, request),
            _ => throw new NotSupportedException(request.Action)
        };
    }
}
