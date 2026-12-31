using System.Runtime.CompilerServices;
using System.Text;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;

record RuleSetUse(string Project, string Name, string? Condition, string Value, bool Matches, bool Conditional);
record RuleSetProject(string Project, string Name, string Language, string Evaluated, bool Matches, List<RuleSetUse> Uses);

// Code Analysis rule sets (.ruleset): which projects use one (CodeAnalysisRuleSet) and the migration to a .globalconfig
// file, which replaces rule sets in the .NET SDK.
static class RuleSets
{
    // CodeAnalysisRuleSet values written in the project file itself, resolved with the usual path properties.
    static List<RuleSetUse> Uses(Solution solution, string project, string ruleSet)
    {
        var result = new List<RuleSetUse>();
        XDocument document;
        try { document = XDocument.Load(project); }
        catch (Exception) { return result; }
        var directory = Path.GetDirectoryName(project)!;
        var name = Path.GetFileNameWithoutExtension(project);
        foreach (var element in document.Descendants().Where(e => e.Name.LocalName == "CodeAnalysisRuleSet"))
        {
            var value = element.Value.Trim();
            var expanded = value
                .Replace("$(MSBuildProjectDirectory)", directory, StringComparison.OrdinalIgnoreCase)
                .Replace("$(MSBuildThisFileDirectory)", directory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                .Replace("$(ProjectDir)", directory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                .Replace("$(SolutionDir)", solution.Directory + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
            var matches = expanded.Length > 0 && !expanded.Contains("$(") &&
                Solution.Paths.Equals(Path.GetFullPath(Solution.Resolve(directory, expanded)), Path.GetFullPath(ruleSet));
            var group = element.Parent?.Attribute("Condition")?.Value;
            result.Add(new(project, name, group, value, matches, element.Attribute("Condition") != null));
        }
        return result;
    }

    public static async Task<object> Usage(Solution solution, string ruleSet)
    {
        var result = new List<RuleSetProject>();
        foreach (var entry in solution.Model.SolutionProjects)
        {
            var file = solution.FullPath(entry);
            var language = Evaluation.LanguageOf(file);
            if (language is not ("cs" or "vb") || !File.Exists(file)) continue;
            var evaluated = "";
            try
            {
                var evaluation = await Evaluation.Read(solution, entry, extra: "CodeAnalysisRuleSet");
                evaluated = evaluation.Properties.GetValueOrDefault("CodeAnalysisRuleSet") ?? "";
            }
            catch (Exception) { }
            var full = evaluated.Length == 0 ? null : Path.GetFullPath(Solution.Resolve(Path.GetDirectoryName(file)!, evaluated));
            result.Add(new(file, Path.GetFileNameWithoutExtension(file), language, evaluated,
                full != null && Solution.Paths.Equals(full, Path.GetFullPath(ruleSet)), Uses(solution, file, ruleSet)));
        }
        return result;
    }

    static string Severity(ReportDiagnostic value) => Catalog.Name(value);

    // Text of the .globalconfig equivalent to the effective rule set (includes resolved).
    [MethodImpl(MethodImplOptions.NoInlining)]
    public static string GlobalConfig(string ruleSet, string newLine)
    {
        var effective = RuleSet.LoadEffectiveRuleSetFromFile(ruleSet);
        var text = new StringBuilder();
        text.Append("# Converted from ").Append(Path.GetFileName(ruleSet)).Append(newLine);
        text.Append("is_global = true").Append(newLine);
        if (effective.GeneralDiagnosticOption != ReportDiagnostic.Default)
            text.Append(newLine).Append("dotnet_analyzer_diagnostic.severity = ").Append(Severity(effective.GeneralDiagnosticOption)).Append(newLine);
        var rules = effective.SpecificDiagnosticOptions.OrderBy(r => r.Key, StringComparer.OrdinalIgnoreCase).ToList();
        if (rules.Count > 0) text.Append(newLine);
        foreach (var (id, report) in rules)
            text.Append("dotnet_diagnostic.").Append(id).Append(".severity = ").Append(Severity(report)).Append(newLine);
        return text.ToString();
    }

    // Writes the .globalconfig and makes the projects using the rule set use it instead: CodeAnalysisRuleSet values
    // pointing to the rule set are removed and the file is added as GlobalAnalyzerConfigFiles unless the SDK discovers
    // it (a file named .globalconfig in the project folder or above).
    public static async Task<object> Migrate(Solution solution, string ruleSet, string target, bool overwrite)
    {
        if (!File.Exists(ruleSet)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", ruleSet));
        var source = await File.ReadAllTextAsync(ruleSet);
        var newLine = source.Contains("\r\n") ? "\r\n" : "\n";
        var content = Encoding.UTF8.GetBytes(GlobalConfig(ruleSet, newLine));
        var changes = new Changes();
        if (File.Exists(target))
        {
            if (!overwrite) throw new IOException(L.T("The destination \"{0}\" already exists.", target));
            changes.Replace(target, await File.ReadAllBytesAsync(target), content);
        }
        else changes.Create(target, content);
        var updated = new List<string>();
        var skipped = new List<string>();
        foreach (var project in (List<RuleSetProject>)await Usage(solution, ruleSet))
        {
            var uses = project.Uses.Where(u => u.Matches).ToList();
            if (uses.Count == 0) continue;
            // Uses with their own Condition attribute are left to the user (reported as skipped).
            var unconditional = uses.Where(u => !u.Conditional).ToList();
            if (unconditional.Count < uses.Count) skipped.Add(project.Project);
            if (unconditional.Count == 0) continue;
            var xml = new ProjectXml(project.Project);
            foreach (var use in unconditional) xml.SetProperty("CodeAnalysisRuleSet", null, use.Condition);
            var directory = Path.GetDirectoryName(project.Project)! + Path.DirectorySeparatorChar;
            var discovered = Path.GetFileName(target).Equals(".globalconfig", StringComparison.OrdinalIgnoreCase) &&
                directory.StartsWith(Path.GetDirectoryName(target)! + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
            if (!discovered) xml.Append("GlobalAnalyzerConfigFiles", "Include", target);
            xml.Save(changes);
            updated.Add(project.Project);
        }
        await changes.Commit();
        foreach (var project in updated) DesignTime.Forget(project);
        return new { path = target, projects = updated, skipped = skipped.Distinct().ToArray() };
    }

    // Adds an analyzer assembly to a project (<Analyzer Include="..." />), like "Add Analyzer..." in Visual Studio.
    public static async Task<object> AddAnalyzer(Solution solution, string projectFile, string file)
    {
        if (!File.Exists(file)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", file));
        var entry = solution.Project(projectFile);
        var before = await Evaluation.Read(solution, entry);
        if (before.References.Any(r => r.Kind == "Analyzer" && r.Path != null && Solution.Paths.Equals(r.Path, file)))
            throw new InvalidOperationException(L.T("The project already references \"{0}\".", Path.GetFileName(file)));
        var project = solution.FullPath(entry);
        var changes = new Changes();
        var xml = new ProjectXml(Evaluation.EditTarget(project));
        xml.Append("Analyzer", "Include", file);
        xml.Save(changes);
        await changes.Commit(async () =>
        {
            var after = await Evaluation.Read(solution, entry);
            if (!after.References.Any(r => r.Kind == "Analyzer" && r.Path != null && Solution.Paths.Equals(r.Path, file)))
                throw new InvalidOperationException(L.T("MSBuild did not accept the change; it was rolled back."));
        });
        DesignTime.Forget(project);
        return new { success = true, path = file };
    }
}
