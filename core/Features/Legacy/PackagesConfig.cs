using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// packages.config projects (NuGet before PackageReference): analysis and migration to PackageReference, following
// Visual Studio's NuGet migrator (NuGet.Client: NuGetProjectUpgradeWindowModel, PackagesConfigToPackageReferenceMigrator):
// - a package is top-level when no other listed package depends on it; a dependency is still installed as top-level
//   when it is a development dependency or has assets that do not flow transitively (build, buildCrossTargeting,
//   contentFiles, analyzers);
// - compatibility issues use NuGet's codes: NU5101 assembly directly under lib, NU5120 install.ps1, NU5121 content
//   folder, NU5122 XDT transform, NU5500 package not found;
// - the project file and packages.config are backed up in <solution>\MigrationBackup\<id>\<project>\ with a report.
// Unlike Visual Studio, packages that are not restored do not block the migration: they stay top-level packages.
static class PackagesConfig
{
    public record Issue(string Code, string Message);
    public record Package(string Id, string Version, string? TargetFramework, bool DevelopmentDependency, string? AllowedVersions,
        bool Found, string? Folder, bool TopLevel, bool InstallAsTopLevel, string[] Dependants, string[] Dependencies, List<Issue> Issues);
    public record Analysis(string Project, string File, string PackagesFolder, string? Framework, bool Supported, string? Reason,
        List<string> Warnings, List<Package> Packages);

    record Entry(string Id, string Version, string? TargetFramework, bool DevelopmentDependency, string? AllowedVersions);
    record Framework(string Family, Version Version);
    record Contents(XDocument? Nuspec, List<string> Files);

    const StringComparison Ignore = StringComparison.OrdinalIgnoreCase;
    const string AspNetProjectType = "349c5851-65df-11da-9384-00065b846f21";
    static readonly string[] Assemblies = [".dll", ".exe", ".winmd"];
    // Package folders whose assets do not flow to the projects that reference the package transitively.
    static readonly string[] Untransitive = ["build/", "buildCrossTargeting/", "contentFiles/", "analyzers/"];

    // packages.<project name>.config takes precedence over packages.config, like NuGet (spaces may be written as underscores).
    public static string? FileOf(string project)
    {
        var directory = Path.GetDirectoryName(project)!;
        var name = Path.GetFileNameWithoutExtension(project);
        foreach (var candidate in new[] { $"packages.{name}.config", $"packages.{name.Replace(' ', '_')}.config", "packages.config" })
        {
            var file = Path.Combine(directory, candidate);
            if (File.Exists(file)) return file;
        }
        return null;
    }

    static List<Entry> Entries(string file, List<string> warnings)
    {
        XDocument document;
        try { document = XDocument.Load(file); }
        catch (XmlException error) { throw new InvalidDataException(L.T("{0} is not valid XML: {1}", file, error.Message)); }
        var entries = new List<Entry>();
        foreach (var element in document.Root?.Elements().Where(e => e.Name.LocalName == "package") ?? [])
        {
            var id = element.Attribute("id")?.Value.Trim();
            var version = element.Attribute("version")?.Value.Trim();
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(version))
                throw new InvalidDataException(L.T("{0}: every package needs an id and a version.", file));
            if (entries.Any(e => e.Id.Equals(id, Ignore)))
            {
                warnings.Add(L.T("The package {0} is listed more than once; only its first entry is used.", id));
                continue;
            }
            entries.Add(new(id, version, element.Attribute("targetFramework")?.Value,
                string.Equals(element.Attribute("developmentDependency")?.Value, "true", Ignore), element.Attribute("allowedVersions")?.Value));
        }
        return entries;
    }

    static Version Numbers(int major, int minor, int build = 0, int revision = 0) => new(major, minor, build, revision);

    // Version from "4.7.2" or, in short framework names, one digit per component ("472").
    static Version Digits(string digits)
    {
        var parts = digits.Contains('.') ? digits.Split('.', StringSplitOptions.RemoveEmptyEntries) : digits.Select(c => c.ToString()).ToArray();
        var numbers = parts.Take(4).Select(p => int.TryParse(p, out var n) ? n : 0).Concat([0, 0, 0, 0]).Take(4).ToArray();
        return Numbers(numbers[0], numbers[1], numbers[2], numbers[3]);
    }

    // Short and long framework names of nuspec groups and projects: net472, .NETFramework4.7.2, .NETFramework,Version=v4.7.2,
    // netstandard2.0, .NETStandard2.0, netcoreapp3.1, net8.0... Profiles (net40-client) are ignored; null means any framework.
    static Framework? ParseFramework(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var text = value.Trim();
        if (text.StartsWith("portable", Ignore)) return new("portable", Numbers(0, 0));
        if (text.IndexOf('-') is > 0 and var dash) text = text[..dash];
        text = Regex.Replace(text, @",\s*Version=v?", "", RegexOptions.IgnoreCase);
        var match = Regex.Match(text, @"^(?<name>[A-Za-z.]+?)(?<version>\d[\d.]*)?$");
        if (!match.Success) return new(text.ToLowerInvariant(), Numbers(0, 0));
        var name = match.Groups["name"].Value.ToLowerInvariant().TrimStart('.');
        var version = Digits(match.Groups["version"].Value);
        var family = name switch
        {
            "net" when version.Major >= 5 => "netcoreapp",
            "net" or "netframework" => "netframework",
            _ => name
        };
        return new(family, version);
    }

    static string Moniker(Framework framework) => framework.Family switch
    {
        "netframework" => "net" + string.Concat(new[] { framework.Version.Major, framework.Version.Minor, framework.Version.Build }
            .Take(framework.Version.Build > 0 ? 3 : 2)),
        "netcoreapp" when framework.Version.Major >= 5 => $"net{framework.Version.Major}.{framework.Version.Minor}",
        _ => $"{framework.Family}{framework.Version.Major}.{framework.Version.Minor}"
    };

    // .NET Standard version implemented by a framework, null when none.
    static Version? Standard(Framework framework) => framework.Family switch
    {
        "netframework" when framework.Version >= Numbers(4, 6, 1) => Numbers(2, 0),
        "netframework" when framework.Version >= Numbers(4, 6) => Numbers(1, 3),
        "netframework" when framework.Version >= Numbers(4, 5, 1) => Numbers(1, 2),
        "netframework" when framework.Version >= Numbers(4, 5) => Numbers(1, 1),
        "netcoreapp" when framework.Version >= Numbers(3, 0) => Numbers(2, 1),
        "netcoreapp" when framework.Version >= Numbers(2, 0) => Numbers(2, 0),
        "netcoreapp" => Numbers(1, 6),
        _ => null
    };

    // Framework of the project: TargetFrameworkVersion (non-SDK projects) or TargetFramework, else the framework most
    // packages were installed for.
    static Framework? ProjectFramework(string text, List<Entry> entries)
    {
        var version = Regex.Match(text, @"<TargetFrameworkVersion>\s*v?(?<v>[\d.]+)\s*</TargetFrameworkVersion>");
        if (version.Success)
        {
            var identifier = Regex.Match(text, @"<TargetFrameworkIdentifier>\s*(?<i>[^<\s]+)\s*</TargetFrameworkIdentifier>");
            return ParseFramework((identifier.Success ? identifier.Groups["i"].Value : ".NETFramework") + version.Groups["v"].Value);
        }
        var single = Regex.Match(text, @"<TargetFramework>\s*(?<f>[^<;\s]+)\s*</TargetFramework>");
        if (single.Success) return ParseFramework(single.Groups["f"].Value);
        return entries.Select(e => e.TargetFramework).OfType<string>().Where(f => f.Length > 0).GroupBy(f => f.ToLowerInvariant())
            .OrderByDescending(g => g.Count()).Select(g => ParseFramework(g.Key)).FirstOrDefault();
    }

    static XElement? Child(XElement? parent, string name) => parent?.Elements().FirstOrDefault(e => e.Name.LocalName == name);

    // Dependency groups of a nuspec: (target framework or null for any, dependency ids).
    static List<(string? Framework, string[] Ids)> Groups(XDocument? nuspec)
    {
        var dependencies = Child(Child(nuspec?.Root, "metadata"), "dependencies");
        if (dependencies == null) return [];
        static string[] Ids(XElement parent) => parent.Elements().Where(e => e.Name.LocalName == "dependency")
            .Select(e => e.Attribute("id")?.Value.Trim()).OfType<string>().Where(id => id.Length > 0).ToArray();
        var groups = dependencies.Elements().Where(e => e.Name.LocalName == "group")
            .Select(group => (group.Attribute("targetFramework")?.Value, Ids(group))).ToList();
        var flat = Ids(dependencies);
        if (flat.Length > 0) groups.Add((null, flat));
        return groups;
    }

    // Dependencies for the project's framework: the nearest group of the same family (highest version not above the
    // project's), else the nearest compatible .NET Standard group, else the group without framework.
    static string[] Dependencies(List<(string? Framework, string[] Ids)> groups, Framework? project)
    {
        (int Tier, Version Version, string[] Ids)? best = null;
        foreach (var (name, ids) in groups)
        {
            var framework = ParseFramework(name);
            (int Tier, Version Version)? rank = null;
            if (framework == null) rank = (2, Numbers(0, 0));
            else if (project != null && framework.Family == project.Family && framework.Version <= project.Version) rank = (0, framework.Version);
            else if (project != null && framework.Family == "netstandard" && Standard(project) is { } standard && framework.Version <= standard)
                rank = (1, framework.Version);
            if (rank is not { } found) continue;
            if (best is not { } current || found.Tier < current.Tier || found.Tier == current.Tier && found.Version > current.Version)
                best = (found.Tier, found.Version, ids);
        }
        return best?.Ids ?? [];
    }

    static string NormalizeVersion(string version)
    {
        if (version.IndexOf('+') is >= 0 and var plus) version = version[..plus];
        var dash = version.IndexOf('-');
        var release = dash >= 0 ? version[dash..].ToLowerInvariant() : "";
        var parts = (dash >= 0 ? version[..dash] : version).Split('.').Select(p => int.TryParse(p, out var n) ? n : -1).ToList();
        while (parts.Count < 3) parts.Add(0);
        if (parts.Count == 4 && parts[3] == 0) parts.RemoveAt(3);
        return string.Join('.', parts) + release;
    }

    // Folder of a package in the packages folder: <id>.<version>, the version possibly written in another form (1.0 / 1.0.0).
    static string? PackageFolder(string packagesFolder, string id, string version)
    {
        var direct = Path.Combine(packagesFolder, $"{id}.{version}");
        if (Directory.Exists(direct)) return direct;
        if (!Directory.Exists(packagesFolder)) return null;
        var normalized = NormalizeVersion(version);
        return Directory.EnumerateDirectories(packagesFolder, id + ".*").FirstOrDefault(folder =>
            Path.GetFileName(folder) is var name && name.Length > id.Length + 1 && NormalizeVersion(name[(id.Length + 1)..]) == normalized);
    }

    // Files of a restored package (forward slashes, relative to the package root) and its .nuspec. The packages folder
    // normally holds the .nupkg and its extracted files without the .nuspec, which is then read from the .nupkg.
    static Contents Read(string folder)
    {
        if (Directory.EnumerateFiles(folder, "*.nupkg").FirstOrDefault() is { } nupkg)
        {
            try
            {
                using var zip = ZipFile.OpenRead(nupkg);
                XDocument? nuspec = null;
                var files = new List<string>();
                foreach (var entry in zip.Entries)
                {
                    var name = Uri.UnescapeDataString(entry.FullName.Replace('\\', '/'));
                    if (name.Length == 0 || name.EndsWith('/')) continue;
                    if (!name.Contains('/') && name.EndsWith(".nuspec", Ignore))
                    {
                        using var stream = entry.Open();
                        nuspec = XDocument.Load(stream);
                    }
                    else if (name != "[Content_Types].xml" && !name.StartsWith("_rels/", Ignore) && !name.StartsWith("package/", Ignore))
                        files.Add(name);
                }
                return new(nuspec, files);
            }
            catch (Exception error) when (error is InvalidDataException or XmlException or IOException) { }
        }
        var list = Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories)
            .Select(file => Path.GetRelativePath(folder, file).Replace('\\', '/'))
            .Where(file => file.Contains('/') || !file.EndsWith(".nupkg", Ignore) && !file.EndsWith(".nuspec", Ignore))
            .ToList();
        XDocument? document = null;
        if (Directory.EnumerateFiles(folder, "*.nuspec").FirstOrDefault() is { } spec)
        {
            try { document = XDocument.Load(spec); }
            catch (XmlException) { }
        }
        return new(document, list);
    }

    static List<Issue> Issues(List<string> files)
    {
        var issues = new List<Issue>();
        foreach (var file in files.Where(f => f.StartsWith("lib/", Ignore) && f.IndexOf('/', 4) < 0 && Assemblies.Contains(Path.GetExtension(f).ToLowerInvariant())))
            issues.Add(new("NU5101", L.T("The assembly '{0}' will be ignored when the package is installed after the migration.", "lib\\" + file[4..])));
        if (files.Any(f => f.StartsWith("tools/", Ignore) && f.EndsWith("install.ps1", Ignore)))
            issues.Add(new("NU5120", L.T("install.ps1 script will be ignored when the package is installed after the migration.")));
        if (files.Any(f => f.StartsWith("content/", Ignore)) && !files.Any(f => f.StartsWith("contentFiles/", Ignore)))
            issues.Add(new("NU5121", L.T("'content' assets will not be available when the package is installed after the migration.")));
        foreach (var file in files.Where(f => f.StartsWith("content/", Ignore) && f.EndsWith(".xdt", Ignore)))
            issues.Add(new("NU5122", L.T("XDT transform file '{0}' will not be applied when the package is installed after the migration.", file.Replace('/', '\\'))));
        return issues;
    }

    static string Expand(string value, Solution solution, string projectDirectory)
    {
        var solutionDirectory = Path.TrimEndingDirectorySeparator(solution.Directory) + Path.DirectorySeparatorChar;
        var projectFolder = Path.TrimEndingDirectorySeparator(projectDirectory) + Path.DirectorySeparatorChar;
        return value.Trim().Replace("$(SolutionDir)", solutionDirectory, Ignore).Replace("$(MSBuildThisFileDirectory)", projectFolder, Ignore)
            .Replace("$(MSBuildProjectDirectory)", projectFolder, Ignore).Replace("$(ProjectDir)", projectFolder, Ignore);
    }

    // The solution's packages folder: from the package paths NuGet wrote in the project, else repositoryPath of the
    // nearest NuGet.config above the solution, else <solution>\packages.
    static string PackagesFolder(Solution solution, string project, IEnumerable<string> values, List<Entry> entries)
    {
        var directory = Path.GetDirectoryName(project)!;
        var names = entries.Select(e => $"{e.Id}.{e.Version}").ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var value in values)
        {
            var segments = Expand(value, solution, directory).Replace('/', '\\').Split('\\');
            var index = Array.FindIndex(segments, names.Contains);
            if (index <= 0) continue;
            var prefix = string.Join('\\', segments[..index]);
            if (!prefix.Contains("$(")) return Path.TrimEndingDirectorySeparator(Solution.Resolve(directory, prefix));
        }
        for (var current = solution.Directory; current != null; current = Path.GetDirectoryName(current))
        {
            var config = new[] { "nuget.config", "NuGet.config", "NuGet.Config" }.Select(name => Path.Combine(current, name)).FirstOrDefault(File.Exists);
            if (config == null) continue;
            try
            {
                var add = Child(XDocument.Load(config).Root, "config")?.Elements().FirstOrDefault(e =>
                    e.Name.LocalName == "add" && string.Equals(e.Attribute("key")?.Value, "repositoryPath", Ignore));
                if (add?.Attribute("value")?.Value is { Length: > 0 } path)
                    return Path.TrimEndingDirectorySeparator(Solution.Resolve(current, Environment.ExpandEnvironmentVariables(path)));
            }
            catch (XmlException) { }
        }
        return Path.Combine(solution.Directory, "packages");
    }

    public static Analysis Analyze(Solution solution, string project)
    {
        var file = FileOf(project) ?? throw new InvalidOperationException(L.T("The project \"{0}\" has no packages.config file.", project));
        var warnings = new List<string>();
        var entries = Entries(file, warnings);
        var text = File.ReadAllText(project);
        var reason = Evaluation.LanguageOf(project) switch
        {
            "cs" or "vb" or "fs" => null,
            "cpp" => L.T("NuGet does not support PackageReference in C++ projects: like Visual Studio, MS Solution Manager does not migrate them."),
            _ => L.T("Only C#, Visual Basic and F# projects can be migrated to PackageReference.")
        };
        if (text.Contains(AspNetProjectType, Ignore))
            warnings.Add(L.T("Visual Studio does not offer this migration for ASP.NET projects: check the content files, web.config transforms and scripts of the packages after the migration."));
        var packagesFolder = PackagesFolder(solution, project, new ProjectXml(project).PackagePaths(), entries);
        var framework = ProjectFramework(text, entries);
        var read = entries.Select(entry =>
        {
            var folder = PackageFolder(packagesFolder, entry.Id, entry.Version);
            return (Entry: entry, Folder: folder, Contents: folder == null ? null : Read(folder));
        }).ToList();
        var dependencies = read.ToDictionary(r => r.Entry.Id, r => Dependencies(Groups(r.Contents?.Nuspec), framework), StringComparer.OrdinalIgnoreCase);
        var packages = new List<Package>();
        foreach (var (entry, folder, contents) in read)
        {
            var dependants = read.Where(other => other.Entry != entry && dependencies[other.Entry.Id].Contains(entry.Id, StringComparer.OrdinalIgnoreCase))
                .Select(other => other.Entry.Id).ToArray();
            List<Issue> issues = contents == null
                ? [new Issue("NU5500", L.T("The package was not found in {0}. Restore the packages to analyze it; it is kept as a top-level package.", packagesFolder))]
                : Issues(contents.Files);
            var development = entry.DevelopmentDependency ||
                string.Equals(Child(Child(contents?.Nuspec?.Root, "metadata"), "developmentDependency")?.Value.Trim(), "true", Ignore);
            var topLevel = dependants.Length == 0;
            var promoted = contents == null || development || contents.Files.Any(f => Untransitive.Any(prefix => f.StartsWith(prefix, Ignore)));
            packages.Add(new(entry.Id, entry.Version, entry.TargetFramework, development, entry.AllowedVersions, contents != null, folder,
                topLevel, topLevel || promoted, dependants, dependencies[entry.Id], issues));
        }
        return new(project, file, packagesFolder, framework == null ? null : Moniker(framework), reason == null, reason, warnings, packages);
    }

    static bool InPackage(string value, HashSet<string> folders) =>
        value.Split(['\\', '/', '\'', '"', ';', '(', ')', ' ', '\t', '\r', '\n'], StringSplitOptions.RemoveEmptyEntries).Any(folders.Contains);

    // Migrates the project in one transaction: package references, analyzers, imports and EnsureNuGetPackageBuildImports
    // checks of the listed packages are removed, PackageReference items are added for `topLevel`, the project file and
    // packages.config go to the backup folder with the report. MSBuild must then see the new references, else
    // everything is undone.
    public static async Task<object> Migrate(Solution solution, SolutionProjectModel entry, string[] topLevel)
    {
        var project = solution.FullPath(entry);
        var analysis = Analyze(solution, project);
        if (!analysis.Supported) throw new InvalidOperationException(analysis.Reason);
        var selected = new HashSet<string>(topLevel, StringComparer.OrdinalIgnoreCase);
        foreach (var id in selected)
            if (!analysis.Packages.Any(p => p.Id.Equals(id, Ignore)))
                throw new ArgumentException(L.T("The package {0} is not listed in {1}.", id, Path.GetFileName(analysis.File)));
        var installed = analysis.Packages.Where(p => selected.Contains(p.Id)).ToList();
        var transitive = analysis.Packages.Where(p => !selected.Contains(p.Id)).ToList();
        var folders = analysis.Packages.SelectMany(p => new[] { $"{p.Id}.{p.Version}", p.Folder == null ? null : Path.GetFileName(p.Folder) })
            .OfType<string>().ToHashSet(StringComparer.OrdinalIgnoreCase);
        var xml = new ProjectXml(project);
        var removed = xml.RemovePackagesConfig(value => InPackage(value, folders), analysis.File);
        var added = xml.AddPackageReferences(installed.Select(p => (p.Id, p.Version, p.DevelopmentDependency)));
        var backup = Path.Combine(solution.Directory, "MigrationBackup", Guid.NewGuid().ToString("N")[..8], Path.GetFileNameWithoutExtension(project));
        var report = Path.Combine(backup, "NuGetUpgradeLog.md");
        var changes = new Changes();
        var missing = new Stack<string>();
        for (var directory = backup; directory != null && !Directory.Exists(directory); directory = Path.GetDirectoryName(directory)) missing.Push(directory);
        foreach (var directory in missing) changes.CreateDirectory(directory);
        changes.Copy(project, Path.Combine(backup, Path.GetFileName(project)));
        changes.Move(analysis.File, Path.Combine(backup, Path.GetFileName(analysis.File)));
        xml.Save(changes);
        changes.Create(report, Encoding.UTF8.GetBytes(Report(analysis, backup, installed, transitive, removed, added)));
        await changes.Commit(async () =>
        {
            var evaluation = await Evaluation.Read(solution, entry);
            var unseen = installed.Where(p => !evaluation.References.Any(r => r.Kind == "PackageReference" && r.Name.Equals(p.Id, Ignore)))
                .Select(p => p.Id).ToList();
            if (unseen.Count > 0)
                throw new InvalidOperationException(L.T("MSBuild does not see the new package references ({0}); the migration was undone.", string.Join(", ", unseen)));
        });
        return new { backup, report, installed = installed.Select(p => p.Id), transitive = transitive.Select(p => p.Id), removed, added };
    }

    static string Report(Analysis analysis, string backup, List<Package> installed, List<Package> transitive,
        ProjectXml.PackagesConfigRemoval removed, int added)
    {
        var text = new StringBuilder();
        var name = Path.GetFileNameWithoutExtension(analysis.Project);
        var config = Path.GetFileName(analysis.File);
        void Line(string line = "") => text.Append(line).Append('\n');
        static string Cell(string value) => value.Replace("|", "\\|");
        Line($"# {L.T("NuGet migration report: {0}", name)}");
        Line();
        Line($"- {L.T("Project: {0}", analysis.Project)}");
        Line($"- {L.T("Date: {0}", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"))}");
        if (analysis.Framework != null) Line($"- {L.T("Target framework: {0}", analysis.Framework)}");
        Line($"- {L.T("Backup of {0} and {1}: {2}", Path.GetFileName(analysis.Project), config, backup)}");
        Line();
        Line($"## {L.T("Top-level packages (PackageReference)")}");
        Line();
        Line($"| {L.T("Package")} | {L.T("Version")} | {L.T("Notes")} |");
        Line("|---|---|---|");
        foreach (var package in installed)
        {
            var notes = new List<string>();
            if (package.DevelopmentDependency) notes.Add(L.T("development dependency (PrivateAssets=all)"));
            if (!package.TopLevel) notes.Add(L.T("dependency of {0}", string.Join(", ", package.Dependants)));
            if (!package.Found) notes.Add(L.T("not restored"));
            Line($"| {Cell(package.Id)} | {Cell(package.Version)} | {Cell(string.Join("; ", notes))} |");
        }
        if (installed.Count == 0) Line($"| _{L.T("none")}_ | | |");
        Line();
        Line($"## {L.T("Transitive dependencies")}");
        Line();
        if (transitive.Count == 0) Line($"_{L.T("none")}_");
        else
        {
            Line($"| {L.T("Package")} | {L.T("Version")} | {L.T("Dependency of")} |");
            Line("|---|---|---|");
            foreach (var package in transitive) Line($"| {Cell(package.Id)} | {Cell(package.Version)} | {Cell(string.Join(", ", package.Dependants))} |");
        }
        Line();
        Line($"## {L.T("Package compatibility issues")}");
        Line();
        var notices = analysis.Warnings.Select(warning => $"- {warning}")
            .Concat(analysis.Packages.Where(p => !string.IsNullOrEmpty(p.AllowedVersions)).Select(p => $"- **{p.Id} {p.Version}**: " +
                L.T("allowedVersions \"{0}\" is not supported by PackageReference; the version {1} is referenced.", p.AllowedVersions!, p.Version)))
            .Concat(analysis.Packages.SelectMany(p => p.Issues.Select(issue => $"- **{p.Id} {p.Version}**: {issue.Code} {issue.Message}")))
            .ToList();
        foreach (var notice in notices) Line(notice);
        if (notices.Count == 0) Line($"_{L.T("none")}_");
        Line();
        Line($"## {L.T("Project file changes")}");
        Line();
        Line($"- {L.T("PackageReference items added: {0}", added)}");
        Line($"- {L.T("Assembly references to the packages folder removed: {0}", removed.References)}");
        Line($"- {L.T("Analyzers from the packages folder removed: {0}", removed.Analyzers)}");
        Line($"- {L.T("Imports of package .props and .targets files removed: {0}", removed.Imports)}");
        Line($"- {L.T("EnsureNuGetPackageBuildImports checks removed: {0}", removed.Checks)}");
        Line($"- {L.T("Moved {0} to the backup folder and removed its project item.", config)}");
        Line();
        Line($"## {L.T("Next steps")}");
        Line();
        Line($"- {L.T("Restore the NuGet packages, then build and test the project.")}");
        Line($"- {L.T("Files that packages added to the project (content) were kept; the packages folder {0} is no longer used by this project.", analysis.PackagesFolder)}");
        Line($"- {L.T("To roll back, copy {0} and {1} from the backup folder to {2}, delete its obj folder, then restore the packages.", Path.GetFileName(analysis.Project), config, Path.GetDirectoryName(analysis.Project)!)}");
        return text.ToString();
    }
}
