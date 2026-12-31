// C++ modules: the language settings modules need per configuration (C++ Language Standard, Scan Sources for Module
// Dependencies, Build ISO C++23 Standard Library Modules, Enable Experimental C++ Standard Library Modules,
// Translate Includes to Imports), the compilation kind of each source (Compile As), and "New Module Interface Unit".
// Module declarations and imports are parsed in src/core/CppAnalysis.ts.
static class CppModules
{
    public static readonly string[] Settings = ["LanguageStandard", "ScanSourceForModuleDependencies", "BuildStlModules", "EnableModules", "TranslateIncludes"];

    static readonly HashSet<string> CompileAs = ["Default", "CompileAsC", "CompileAsCpp", "CompileAsCppModule", "CompileAsCppModuleInternalPartition", "CompileAsHeaderUnit"];

    public static async Task<object> Read(Solution solution, Request request)
    {
        var (entry, project) = CppProject.Of(solution, request);
        var xml = new ProjectXml(project);
        var configurations = CppProject.Configurations(xml.Root);
        var evaluate = request.Data?["evaluate"]?.GetValue<bool>() ?? true;
        var evaluations = evaluate
            ? await CppProject.Evaluate(solution, entry, project, configurations, ["PlatformToolset", "IntDir"], ["ClCompile", "ClInclude"], probe: true)
            : [];
        var elements = CppProject.Items(xml, t => t is "ClCompile" or "ClInclude").ToList();
        return new
        {
            project,
            directory = Path.GetDirectoryName(project),
            configurations = configurations.Select(pair =>
            {
                var evaluation = evaluations.FirstOrDefault(e => e.Configuration == pair);
                return new
                {
                    name = CppProject.Name(pair),
                    literal = Settings.ToDictionary(s => s, s => CppProject.Definition(xml.Root, "ClCompile", s, pair)),
                    evaluated = evaluation == null ? null : Settings.ToDictionary(s => s, s => evaluation.Compile.GetValueOrDefault(s)),
                    toolset = evaluation?.Properties.GetValueOrDefault("PlatformToolset"),
                    files = elements.Select(i => new
                    {
                        path = i.Path,
                        type = i.Type,
                        compileAs = i.Type == "ClCompile" ? CppProject.Metadata(i.Element, "CompileAs", pair) : null
                    }).Concat(evaluation?.Items.Where(i => !elements.Any(e => e.Type == i.Type && Solution.Paths.Equals(e.Path, CppProject.FullPath(i, project))))
                        .Select(i => new { path = CppProject.FullPath(i, project), type = i.Type, compileAs = (string?)null }) ?? []).ToList(),
                    evaluatedCompileAs = evaluation?.Items.Where(i => i.Type == "ClCompile")
                        .ToDictionary(i => CppProject.FullPath(i, project), i => i.Metadata.GetValueOrDefault("CompileAs"), Solution.Paths)
                };
            }).ToList()
        };
    }

    // operation: settings { configurations, values } | compileAs { file, value, configurations } |
    // newModule { name, file, configurations, standard? } (creates an .ixx interface unit and adds it to the project).
    public static async Task<object> Edit(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var operation = request.Text("operation");
        string? created = null;
        await CppProject.Edit(project, (xml, open, changes) =>
        {
            var all = CppProject.Configurations(xml.Root);
            var selected = CppProject.Selected(request, all);
            switch (operation)
            {
                case "settings":
                    foreach (var (name, node) in request.Data?["values"]?.AsObject() ?? [])
                    {
                        if (!Settings.Contains(name)) throw new NotSupportedException(name);
                        var value = node?.GetValue<string?>();
                        foreach (var pair in selected) xml.SetDefinition("ClCompile", name, value, pair.Condition());
                    }
                    break;
                case "compileAs":
                {
                    var file = Path.GetFullPath(request.Text("file"));
                    var value = request.OptionalText("value");
                    if (value != null && !CompileAs.Contains(value)) throw new InvalidOperationException(L.T("Invalid value: {0}", value));
                    if (!CppProject.Items(xml, t => t == "ClCompile").Any(i => Solution.Paths.Equals(i.Path, file)))
                        throw new InvalidOperationException(L.T("The file \"{0}\" is not a C/C++ source of the project.", file));
                    CppProject.SetItemMetadata(xml, "ClCompile", file, "CompileAs", value, selected, all);
                    break;
                }
                case "newModule":
                {
                    var name = request.Text("name").Trim();
                    if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*(:[A-Za-z_]\w*(\.[A-Za-z_]\w*)*)?$"))
                        throw new InvalidOperationException(L.T("Invalid module name: {0}", name));
                    var file = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(project)!, request.OptionalText("file") ?? name.Replace(':', '-') + ".ixx"));
                    if (File.Exists(file)) throw new IOException(L.T("The destination \"{0}\" already exists.", file));
                    if (!Directory.Exists(Path.GetDirectoryName(file))) changes.CreateDirectory(Path.GetDirectoryName(file)!);
                    changes.Create(file, CppProject.NewText(Template(name)));
                    created = file;
                    xml.Append("ClCompile", "Include", file);
                    // Only .ixx files are interface units by default; other extensions (e.g. .cppm) need Compile As.
                    if (!Path.GetExtension(file).Equals(".ixx", StringComparison.OrdinalIgnoreCase))
                        xml.SetMetadata("ClCompile", file, "CompileAs", "CompileAsCppModule");
                    if (File.Exists(project + ".filters"))
                    {
                        var filters = open();
                        filters.SetFilter("ClCompile", file, filters.HasFilter("Source Files") ? "Source Files" : CppProject.FilterFor(filters, file));
                    }
                    if (request.OptionalText("standard") is { Length: > 0 } standard)
                        foreach (var pair in selected)
                            if (CppProject.Definition(xml.Root, "ClCompile", "LanguageStandard", pair) is not ("stdcpp20" or "stdcpp23" or "stdcpplatest"))
                                xml.SetDefinition("ClCompile", "LanguageStandard", standard, pair.Condition());
                    break;
                }
                default:
                    throw new NotSupportedException(operation);
            }
        });
        return new { success = true, path = created };
    }

    static string Template(string name) => $$"""
        export module {{name}};

        // Declarations exported by the module {{name}}, for example:
        // export int add(int a, int b) { return a + b; }

        """;
}
