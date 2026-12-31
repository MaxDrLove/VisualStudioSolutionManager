using System.Text.Json.Nodes;

// Precompiled headers: project-level settings per configuration (C/C++ > Precompiled Headers), per-file overrides,
// "Set Up Precompiled Header" (pch.h/pch.cpp like the Visual Studio templates) and the evaluated data analyzed by
// the PCH diagnostics (src/core/CppAnalysis.ts).
static class CppPrecompiledHeaders
{
    public static readonly string[] Settings = ["PrecompiledHeader", "PrecompiledHeaderFile", "PrecompiledHeaderOutputFile", "ForcedIncludeFiles"];

    // Evaluated item metadata sent to the analysis (the rest of the ~100 ClCompile metadata is not needed).
    static readonly string[] Analyzed = [.. Settings, "AdditionalIncludeDirectories", "CompileAs", "ExcludedFromBuild", "ForcedUsingFiles", "FullPath"];

    // Literal settings (project and files) and, when evaluating, the effective values per configuration.
    public static async Task<object> Read(Solution solution, Request request)
    {
        var (entry, project) = CppProject.Of(solution, request);
        var xml = new ProjectXml(project);
        var configurations = CppProject.Configurations(xml.Root);
        var evaluate = request.Data?["evaluate"]?.GetValue<bool>() ?? true;
        var evaluations = evaluate
            ? await CppProject.Evaluate(solution, entry, project, configurations, ["ProjectDir", "IntDir", "OutDir", "PlatformToolset"], ["ClCompile", "ClInclude"], probe: true)
            : [];
        var elements = CppProject.Items(xml, t => t == "ClCompile").ToLookup(i => i.Path, i => i.Element, Solution.Paths);
        var sources = elements.Select(g => g.Key).ToList();
        var headers = CppProject.Items(xml, t => t == "ClInclude").Select(i => i.Path).Distinct(Solution.Paths).ToList();
        return new
        {
            project,
            directory = Path.GetDirectoryName(project),
            headers,
            configurations = configurations.Select(pair =>
            {
                var evaluation = evaluations.FirstOrDefault(e => e.Configuration == pair);
                return new
                {
                    name = CppProject.Name(pair),
                    literal = Settings.ToDictionary(s => s, s => CppProject.Definition(xml.Root, "ClCompile", s, pair)),
                    evaluated = evaluation == null ? null : Settings.ToDictionary(s => s, s => evaluation.Compile.GetValueOrDefault(s)),
                    properties = evaluation?.Properties,
                    files = sources.Select(file =>
                    {
                        var items = elements[file];
                        var literal = Settings.ToDictionary(s => s, s => items.Select(i => CppProject.Metadata(i, s, pair)).LastOrDefault(v => v != null));
                        var item = evaluation?.Items.FirstOrDefault(i => i.Type == "ClCompile" && Solution.Paths.Equals(CppProject.FullPath(i, project), file));
                        return new
                        {
                            path = file,
                            literal,
                            evaluated = item == null ? null : Analyzed.ToDictionary(s => s, s => item.Metadata.GetValueOrDefault(s))
                        };
                    }).ToList(),
                    // Files coming from wildcards or imports are analyzed too.
                    others = evaluation?.Items.Where(i => i.Type == "ClCompile" && !sources.Contains(CppProject.FullPath(i, project), Solution.Paths))
                        .Select(i => new { path = CppProject.FullPath(i, project), evaluated = Analyzed.ToDictionary(s => s, s => i.Metadata.GetValueOrDefault(s)) }).ToList()
                };
            }).ToList()
        };
    }

    // data: { scope: "project" | "file", file?, configurations, values: { PrecompiledHeader?, PrecompiledHeaderFile?,
    // PrecompiledHeaderOutputFile? } } — a null value removes the setting (inherit); absent names are left unchanged.
    public static async Task<object> Edit(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var values = request.Data?["values"]?.AsObject() ?? throw new InvalidDataException(L.T("Missing \"{0}\" in the request.", "values"));
        var scope = request.Text("scope");
        await CppProject.Edit(project, (xml, _, _) =>
        {
            var all = CppProject.Configurations(xml.Root);
            var selected = CppProject.Selected(request, all);
            var file = scope == "file" ? Path.GetFullPath(request.Text("file")) : null;
            if (file != null && !CppProject.Items(xml, t => t == "ClCompile").Any(i => Solution.Paths.Equals(i.Path, file)))
                throw new InvalidOperationException(L.T("The file \"{0}\" is not a C/C++ source of the project.", file));
            foreach (var (name, node) in values)
            {
                if (!Settings.Contains(name)) throw new NotSupportedException(name);
                var value = Value(name, node);
                if (file != null) CppProject.SetItemMetadata(xml, "ClCompile", file, name, value, selected, all);
                else foreach (var pair in selected) xml.SetDefinition("ClCompile", name, value, pair.Condition());
            }
        });
        return new { success = true };
    }

    static string? Value(string name, JsonNode? node)
    {
        var value = node?.GetValue<string?>();
        if (name == "PrecompiledHeader" && value is not (null or "Use" or "Create" or "NotUsing"))
            throw new InvalidOperationException(L.T("Invalid value: {0}", value));
        return value;
    }

    // "Set Up Precompiled Header": creates the header and its source when missing (like the Visual Studio console
    // template), adds them to the project, sets the project to Use the header, the source to Create it, C files to
    // Not Using (a C++ PCH cannot be used by C), and inserts #include "<header>" at the top of `includes`.
    public static async Task<object> Setup(Solution solution, Request request)
    {
        var (_, project) = CppProject.Of(solution, request);
        var directory = Path.GetDirectoryName(project)!;
        var header = Path.GetFullPath(Path.Combine(directory, request.OptionalText("header") ?? "pch.h"));
        var source = Path.GetFullPath(Path.Combine(directory, request.OptionalText("source") ?? Path.ChangeExtension(Path.GetFileName(header), ".cpp")));
        var includes = request.Field<string[]>("includes") ?? [];
        // includesOnly: only inserts the #include (PCH diagnostics fix), with the header name as written in the settings.
        var only = request.Data?["includesOnly"]?.GetValue<bool>() ?? false;
        var name = only ? request.Text("header") : CppProject.RelativeTo(project, header);
        var created = new List<string>();
        await CppProject.Edit(project, (xml, open, changes) =>
        {
            var selected = CppProject.Selected(request, CppProject.Configurations(xml.Root));
            if (only) selected = [];
            else if (!File.Exists(header))
            {
                changes.Create(header, CppProject.NewText(HeaderTemplate(Path.GetFileName(header))));
                created.Add(header);
            }
            if (!only && !File.Exists(source))
            {
                changes.Create(source, CppProject.NewText(SourceTemplate(Path.GetFileName(source), name)));
                created.Add(source);
            }
            var items = CppProject.Items(xml).ToList();
            ProjectXml? filters = File.Exists(project + ".filters") ? open() : null;
            void Add(string type, string file, string folder)
            {
                if (items.Any(i => i.Type == type && Solution.Paths.Equals(i.Path, file))) return;
                xml.Append(type, "Include", file);
                if (filters == null) return;
                var filter = filters.HasFilter(folder) ? folder : CppProject.FilterFor(filters, file);
                filters.SetFilter(type, file, filter);
            }
            if (!only)
            {
                Add("ClInclude", header, "Header Files");
                Add("ClCompile", source, "Source Files");
            }
            foreach (var pair in selected)
            {
                xml.SetDefinition("ClCompile", "PrecompiledHeader", "Use", pair.Condition());
                xml.SetDefinition("ClCompile", "PrecompiledHeaderFile", name, pair.Condition());
                xml.SetMetadata("ClCompile", source, "PrecompiledHeader", "Create", pair.Condition());
                foreach (var c in CppProject.Items(xml, t => t == "ClCompile").Where(i => Path.GetExtension(i.Path).Equals(".c", StringComparison.OrdinalIgnoreCase)))
                    if (CppProject.Metadata(c.Element, "PrecompiledHeader", pair) == null)
                        xml.SetMetadata("ClCompile", c.Path, "PrecompiledHeader", "NotUsing", pair.Condition());
            }
            foreach (var include in includes.Select(Path.GetFullPath).Distinct(Solution.Paths))
            {
                if (!only && (Solution.Paths.Equals(include, source) || Solution.Paths.Equals(include, header)) || !File.Exists(include)) continue;
                var content = File.ReadAllBytes(include);
                changes.Replace(include, content, CppProject.InsertFirstLine(content, $"#include \"{name.Replace('\\', '/')}\""));
            }
        });
        return new { success = true, header, source, created };
    }

    static string HeaderTemplate(string file)
    {
        var guard = new string(Path.GetFileNameWithoutExtension(file).ToUpperInvariant().Select(c => char.IsLetterOrDigit(c) ? c : '_').ToArray()) + "_H";
        return $"""
            // {file}: precompiled header file.
            // The headers included here are compiled once and reused by every source file of the project, which speeds up
            // builds and IntelliSense. They are all recompiled when any of them changes, so only add headers that rarely change.

            #ifndef {guard}
            #define {guard}

            // Add the headers to precompile here.

            #endif // {guard}

            """;
    }

    static string SourceTemplate(string file, string header) => $"""
        // {file}: source file that creates the precompiled header.

        #include "{header.Replace('\\', '/')}"

        // This file is compiled with /Yc: the build needs it when precompiled headers are used.

        """;
}
