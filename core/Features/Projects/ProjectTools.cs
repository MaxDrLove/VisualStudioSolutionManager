using System.Diagnostics;
using System.Xml;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// Helpers shared by the windows of the "projects" feature area.
static class ProjectTools
{
    // The helper runs on the dotnet host (dotnet SolutionManager.dll): its folder is the .NET installation (sdk, packs...).
    public static string DotnetRoot()
    {
        var host = Environment.ProcessPath;
        if (host != null && Path.GetFileNameWithoutExtension(host).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            return Path.GetDirectoryName(host)!;
        return Environment.GetEnvironmentVariable("DOTNET_ROOT") is { Length: > 0 } root ? root
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "dotnet");
    }

    // Runs the dotnet CLI in a folder, so that the global.json of that folder applies.
    public static Task<string> Dotnet(string directory, params string[] arguments)
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!) { WorkingDirectory = directory };
        foreach (var argument in arguments) start.ArgumentList.Add(argument);
        return Evaluation.Run(start, 60);
    }

    public sealed record InstalledSdk(string Version, string Path);

    // `dotnet --list-sdks`: "11.0.101 [C:\Program Files\dotnet\sdk]".
    public static async Task<List<InstalledSdk>> ListSdks(string directory)
    {
        var list = new List<InstalledSdk>();
        foreach (var line in (await Dotnet(directory, "--list-sdks")).Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var space = line.IndexOf(' ');
            if (space <= 0) continue;
            var folder = line[(space + 1)..].Trim().TrimStart('[').TrimEnd(']');
            list.Add(new(line[..space], Path.Combine(folder, line[..space])));
        }
        return list;
    }

    // The SDK `dotnet` resolves in a folder (global.json applied), or the resolution error.
    public static async Task<(string? Version, string? Error)> ResolvedSdk(string directory)
    {
        try { return ((await Dotnet(directory, "--version")).Trim(), null); }
        catch (Exception error) { return (null, error.Message); }
    }

    // Project file loaded read-only with line numbers, for the declarations shown in the windows.
    public static XDocument Load(string file) => XDocument.Load(file, LoadOptions.SetLineInfo | LoadOptions.PreserveWhitespace);

    public static int Line(XObject node) => node is IXmlLineInfo info && info.HasLineInfo() ? info.LineNumber : 0;

    // Condition of an element and of its enclosing group, combined (null when unconditional).
    public static string? Condition(XElement element)
    {
        var own = element.Attribute("Condition")?.Value;
        var group = element.Parent is { } parent && parent != element.Document?.Root ? parent.Attribute("Condition")?.Value : null;
        return own != null && group != null ? $"{group} and {own}" : own ?? group;
    }

    // The file of the solution's folder tree (Directory.Build.props, imported .props/.targets...) that defines an item, when
    // it is not the project file itself; items of SDKs (default globs) report null. Edits still go to the project file
    // (Update/Remove items), so this is informational.
    public static string? DefinedElsewhere(Solution solution, string target, string? defining)
    {
        if (defining is not { Length: > 0 } || Solution.Paths.Equals(defining, target)) return null;
        var relative = Path.GetRelativePath(solution.Directory, defining);
        return relative.StartsWith("..") || Path.IsPathRooted(relative) ? null : defining;
    }

    public static SolutionProjectModel Project(Solution solution, Request request) =>
        solution.Project(request.Project ?? throw new ArgumentException(L.T("No project was specified.")));

    // Project files the windows can edit: MSBuild projects other than shared projects (their items live in .projitems).
    public static string EditableProject(Solution solution, SolutionProjectModel project)
    {
        var file = solution.FullPath(project);
        if (!File.Exists(file) || !Solution.Supported(file))
            throw new InvalidDataException(L.T("The project \"{0}\" is not supported or cannot be found.", file));
        return file;
    }

    // The nearest global.json above a folder, like the dotnet host looks it up.
    public static string? FindGlobalJson(string directory)
    {
        for (var current = new DirectoryInfo(directory); current != null; current = current.Parent)
        {
            var candidate = Path.Combine(current.FullName, "global.json");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    // Indentation unit of a project file: the indentation of its first top-level element ("  " by default).
    // Indentation step of the file: the nesting of an existing group (child indent minus parent indent), else the indent
    // of the first top-level element, else two spaces.
    public static string Unit(ProjectXml xml)
    {
        foreach (var parent in xml.Root.Elements())
        {
            var outer = ProjectXml.Indent(parent);
            if (parent.Elements().FirstOrDefault() is { } child && ProjectXml.Indent(child) is { } inner &&
                inner.Length > outer.Length && inner.StartsWith(outer, StringComparison.Ordinal))
                return inner[outer.Length..];
        }
        return xml.Root.Elements().FirstOrDefault() is { } first && ProjectXml.Indent(first) is { Length: > 0 } indent ? indent : "  ";
    }

    // Indentation of top-level elements.
    static string TopLevel(ProjectXml xml) =>
        xml.Root.Elements().FirstOrDefault() is { } first && first.PreviousNode is XText ? ProjectXml.Indent(first) : Unit(xml);

    // Appends a top-level element at the end of the project, indented like the others (after a blank line if asked).
    public static XElement Append(ProjectXml xml, XElement element, bool blankLine = false)
    {
        var root = xml.Root;
        var prefix = (blankLine ? "\n\n" : "\n") + TopLevel(xml);
        if (root.LastNode is XText space && string.IsNullOrWhiteSpace(space.Value)) space.AddBeforeSelf(prefix, element);
        else root.Add(prefix, element, "\n");
        return element;
    }

    // Adds a child on its own line, one indentation unit of the file deeper than its parent.
    public static XElement AddChild(ProjectXml xml, XElement parent, XElement child)
    {
        var indent = ProjectXml.Indent(parent);
        if (parent.LastNode is XText last && string.IsNullOrWhiteSpace(last.Value))
            last.AddBeforeSelf("\n" + indent + Unit(xml), child);
        else
            parent.Add("\n" + indent + Unit(xml), child, "\n" + indent);
        return child;
    }

    // Literal MSBuild value: no property, item or metadata reference to evaluate.
    public static bool IsLiteral(string value) => value.IndexOfAny(['$', '@', '%']) < 0;
}
