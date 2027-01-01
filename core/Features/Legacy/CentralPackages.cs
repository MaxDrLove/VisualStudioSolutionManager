using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// Central Package Management (Directory.Packages.props): analysis and migration of the PackageReference projects of a
// solution, like the Central Package Management step of .NET Upgrade Assistant.
// - every project uses the Directory.Packages.props NuGet finds above it (DirectoryPackagesPropsPath); without one, the
//   file is created in the solution folder;
// - the versions of the PackageReference items written in the project and in the imported files of the solution
//   (Directory.Build.props/targets...) move to PackageVersion items: "highest" gives every project the highest version
//   of each package; "override" keeps the version of each project, with a VersionOverride where it is not the central one;
// - projects that cannot be migrated (computed versions, versions set by files outside the solution...) get
//   ManagePackageVersionsCentrally=false so that enabling Central Package Management does not break their restore;
// - the modified files are backed up in <solution>\MigrationBackup\<id>\ with a report; MSBuild must then see the central
//   versions of every migrated project, else everything is undone.
static class CentralPackages
{
    const StringComparison Ignore = StringComparison.OrdinalIgnoreCase;
    public const string FileName = "Directory.Packages.props";
    const string Enable = "ManagePackageVersionsCentrally";
    static readonly string[] Properties = [Enable, "CentralPackageVersionsFileImported", "DirectoryPackagesPropsPath",
        "ImportDirectoryPackagesProps", "CentralPackageVersionOverrideEnabled", "CentralPackageFloatingVersionsEnabled",
        "DirectoryBuildPropsPath", "DirectoryBuildTargetsPath"];
    // Folders that do not hold the projects of a repository (outputs, dependencies, tools).
    static readonly HashSet<string> Ignored = new(StringComparer.OrdinalIgnoreCase)
        { "bin", "obj", "node_modules", "packages", ".git", ".vs", "artifacts", "TestResults" };

    public record PackageUse(string Id, string Version);
    // Highest/Central: versions of the package after a migration with "highest"/"override" (migrated projects only);
    // Upgraded: "highest" changes the version of the project; Overridden: "override" writes a VersionOverride.
    public record ProjectPackage(string Id, string Version, string? Highest, string? Central, bool Upgraded, bool Overridden);
    // Status: "migrate", "current" (already uses Central Package Management), "none" (no versioned package reference) or
    // "skip" (Reason); OptOut: ManagePackageVersionsCentrally=false is written in a skipped project.
    public record ProjectInfo(string Path, string Name, string Status, string? Reason, string? Props, bool OptOut, List<ProjectPackage> Packages);
    // Highest: version used by every project with "highest"; Central: version of PackageVersion with "override" (the
    // existing central version, else the highest one); Versions: versions referenced by the projects; Raised: "highest"
    // changes the existing PackageVersion item.
    public record CentralPackage(string Id, string Props, string Highest, string Central, string? Existing, List<string> Versions, bool Raised);
    // Outside: projects below the file that are not part of the solution (they use Central Package Management as well).
    public record PropsInfo(string Path, bool Exists, List<string> Outside);
    public record Analysis(List<ProjectInfo> Projects, List<CentralPackage> Packages, List<PropsInfo> Props, List<string> Modified, bool CanOverride);

    // A versioned PackageReference element: its package, evaluated version, version as written, file and Update form.
    record Found(string Id, string Version, string Text, string File, bool Update);

    sealed class Candidate(SolutionProjectModel entry, string file)
    {
        public SolutionProjectModel Entry { get; } = entry;
        public string File { get; } = file;
        public string Name => Path.GetFileNameWithoutExtension(File);
        public string Status = "none";
        public string? Reason;
        public string? Props;
        // Whether ManagePackageVersionsCentrally=false must be written when the project is skipped.
        public bool CanOptOut = true;
        // Whether package references of the project have a version (they break once Central Package Management is enabled).
        public bool Versioned;
        public bool Enabled;
        public bool OverrideEnabled = true;
        // Effective version of each package before the migration (evaluated, or written for other conditions).
        public readonly List<PackageUse> Uses = [];
        // Files of the solution that give a version to its PackageReference items, and their versioned elements.
        public readonly HashSet<string> Sources = new(Solution.Paths);
        public readonly Dictionary<XElement, Found> Versions = [];
        public bool Migrating => Status == "migrate";
        public void Skip(string reason)
        {
            Status = "skip";
            Reason = reason;
        }
    }

    sealed class Group(string props, ProjectXml? xml)
    {
        public string Props { get; } = props;
        public ProjectXml? Xml { get; } = xml;
        public bool Exists => File.Exists(Props);
        public readonly List<Candidate> Members = [];
        // Unconditional PackageVersion items of the existing file, and packages with conditional ones.
        public readonly Dictionary<string, (XElement Element, string Version)> Existing = new(StringComparer.OrdinalIgnoreCase);
        public readonly HashSet<string> Conditional = new(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<string, List<string>> Versions = new(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<string, string> Highest = new(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<string, string> Central = new(StringComparer.OrdinalIgnoreCase);
    }

    sealed class Plan
    {
        public readonly List<Candidate> Projects = [];
        public readonly Dictionary<string, ProjectXml?> Documents = new(Solution.Paths);
        public Dictionary<string, Group> Groups = new(Solution.Paths);

        // Project files are opened once, so that every project sharing an import edits the same elements.
        public ProjectXml? Document(string file)
        {
            if (Documents.TryGetValue(file, out var cached)) return cached;
            try { return Documents[file] = new ProjectXml(file); }
            catch (Exception error) when (error is IOException or InvalidDataException or XmlException or UnauthorizedAccessException)
            {
                return Documents[file] = null;
            }
        }

        public IEnumerable<Candidate> OptOuts => Projects.Where(p => p.Status == "skip" && p.CanOptOut && p.Versioned && p.Props != null &&
            Groups.ContainsKey(p.Props));
    }

    // ===== NuGet versions =====

    static readonly Regex Plain = new(@"^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$");

    // Numeric parts and pre-release labels of a plain version (1.2, 1.2.3.4, 1.2.3-beta.2+build); null for ranges,
    // floating versions and properties.
    static (long[] Numbers, string[] Labels)? Parse(string version)
    {
        var match = Plain.Match(version.Trim());
        if (!match.Success) return null;
        var numbers = Enumerable.Range(1, 4).Select(i => match.Groups[i].Success
            ? long.Parse(match.Groups[i].Value, CultureInfo.InvariantCulture) : 0).ToArray();
        return (numbers, match.Groups[5].Success ? match.Groups[5].Value.Split('.') : []);
    }

    // NuGet's order: numeric parts (1.0 = 1.0.0.0), then a release after its pre-releases, pre-release identifiers
    // compared one by one (numeric ones numerically, before alphanumeric ones). Other versions compare as text.
    public static int Compare(string a, string b)
    {
        if (Parse(a) is not { } x || Parse(b) is not { } y) return string.Compare(a.Trim(), b.Trim(), Ignore);
        for (var i = 0; i < 4; i++)
            if (x.Numbers[i] != y.Numbers[i]) return x.Numbers[i].CompareTo(y.Numbers[i]);
        if (x.Labels.Length == 0 || y.Labels.Length == 0) return y.Labels.Length.CompareTo(x.Labels.Length);
        for (var i = 0; i < Math.Min(x.Labels.Length, y.Labels.Length); i++)
        {
            var (left, right) = (x.Labels[i], y.Labels[i]);
            var leftNumber = long.TryParse(left, NumberStyles.None, CultureInfo.InvariantCulture, out var l);
            var rightNumber = long.TryParse(right, NumberStyles.None, CultureInfo.InvariantCulture, out var r);
            var result = leftNumber && rightNumber ? l.CompareTo(r) : leftNumber ? -1 : rightNumber ? 1 : string.Compare(left, right, Ignore);
            if (result != 0) return result;
        }
        return x.Labels.Length.CompareTo(y.Labels.Length);
    }

    static bool Same(string a, string b) => Compare(a, b) == 0;

    static bool Computed(string value) => value.Contains("$(") || value.Contains("@(") || value.Contains("%(");

    // ===== Project files =====

    static string Meta(RawItem item, string name) => item.Metadata.GetValueOrDefault(name)?.Trim() ?? "";

    static XAttribute? AttributeOf(XElement element, string name) =>
        element.Attributes().FirstOrDefault(a => a.Name.LocalName.Equals(name, Ignore));

    static List<XElement> ChildrenOf(XElement element, string name) =>
        element.Elements().Where(e => e.Name.LocalName.Equals(name, Ignore)).ToList();

    static bool Conditional(XElement element) => element.AncestorsAndSelf().Any(e =>
        e.Attribute("Condition") != null || e.Name.LocalName is "When" or "Otherwise");

    // Static items of `type` (items created by targets are not package references of the project).
    static IEnumerable<XElement> Items(XElement root, string type) => root.Descendants()
        .Where(e => e.Name.LocalName == type && e.Parent?.Name.LocalName == "ItemGroup" && !e.Ancestors().Any(a => a.Name.LocalName == "Target"));

    // Version written on an item (attribute or element), with whether it depends on a condition of its own.
    static string? VersionOf(XElement item, out bool conditional)
    {
        conditional = false;
        if (AttributeOf(item, "Version") is { } attribute) return attribute.Value.Trim();
        var children = ChildrenOf(item, "Version");
        if (children.Count == 0) return null;
        conditional = children.Count > 1 || children.Any(c => c.Attribute("Condition") != null);
        return children[^1].Value.Trim();
    }

    static bool Under(string path, string directory) =>
        path.StartsWith(Path.TrimEndingDirectorySeparator(directory) + Path.DirectorySeparatorChar,
            Solution.Paths == StringComparer.Ordinal ? StringComparison.Ordinal : Ignore);

    // Files of the repository the migration may edit: below the solution folder or the Directory.Packages.props folder,
    // outside build outputs.
    static bool Editable(string file, string solutionDirectory, string props) =>
        File.Exists(file) && (Under(file, solutionDirectory) || Under(file, Path.GetDirectoryName(props)!)) &&
        !Path.GetDirectoryName(file)!.Split(Path.DirectorySeparatorChar).Any(Ignored.Contains);

    // Directory.Packages.props NuGet uses for a project that cannot be evaluated (GetDirectoryNameOfFileAbove).
    static string? PropsAbove(string project, string solutionDirectory)
    {
        for (var directory = Path.GetDirectoryName(project); directory != null; directory = Path.GetDirectoryName(directory))
            if (File.Exists(Path.Combine(directory, FileName))) return Path.Combine(directory, FileName);
        return Under(project, solutionDirectory) ? Path.Combine(solutionDirectory, FileName) : null;
    }

    // ===== Analysis =====

    static async Task<Plan> Build(Solution solution)
    {
        var plan = new Plan();
        foreach (var entry in solution.Model.SolutionProjects)
        {
            var file = solution.FullPath(entry);
            if (!Solution.Supported(file) || Evaluation.LanguageOf(file) is "cpp" or "shared") continue;
            var project = new Candidate(entry, file);
            plan.Projects.Add(project);
            await Inspect(solution, plan, project);
        }
        Settle(solution, plan);
        return plan;
    }

    static async Task Inspect(Solution solution, Plan plan, Candidate project)
    {
        var file = project.File;
        if (!File.Exists(file))
        {
            project.CanOptOut = false;
            project.Skip(L.T("The project file cannot be found."));
            return;
        }
        if (PackagesConfig.FileOf(file) != null)
        {
            project.CanOptOut = false;
            project.Skip(L.T("The project uses packages.config: migrate it to PackageReference first."));
            return;
        }
        var own = plan.Document(file);
        Inspection evaluation;
        try
        {
            evaluation = await Inspection.Run(solution, project.Entry, Properties, ["PackageReference"], wellKnown: false);
        }
        catch (Exception error)
        {
            project.Props = PropsAbove(file, solution.Directory);
            project.Versioned = own != null && Items(own.Root, "PackageReference").Any(e => VersionOf(e, out _) != null);
            project.Skip(L.T("The project cannot be evaluated: {0}", error.Message));
            return;
        }
        bool True(string name) => evaluation.Property(name).Equals("true", Ignore);
        project.Enabled = True(Enable) && True("CentralPackageVersionsFileImported");
        project.OverrideEnabled = !evaluation.Property("CentralPackageVersionOverrideEnabled").Equals("false", Ignore);
        var props = evaluation.Property("DirectoryPackagesPropsPath");
        project.Props = props.Length > 0 ? Path.GetFullPath(props, Path.GetDirectoryName(file)!)
            : Under(file, solution.Directory) ? Path.Combine(solution.Directory, FileName) : null;

        var versioned = evaluation.Of("PackageReference")
            .Where(item => !Meta(item, "IsImplicitlyDefined").Equals("true", Ignore) && Meta(item, "Version").Length > 0).ToList();
        foreach (var item in versioned)
            if (!project.Uses.Any(use => use.Id.Equals(item.Identity, Ignore) && Same(use.Version, Meta(item, "Version"))))
                project.Uses.Add(new(item.Identity, Meta(item, "Version")));

        // Files giving versions: the project, the Directory.Build files and the files defining its versioned items.
        string? problem = null;
        project.Sources.Add(file);
        foreach (var name in new[] { "DirectoryBuildPropsPath", "DirectoryBuildTargetsPath" })
            if (evaluation.Property(name) is { Length: > 0 } path && File.Exists(path)) project.Sources.Add(Path.GetFullPath(path));
        foreach (var item in versioned)
        {
            var defining = Meta(item, "DefiningProjectFullPath");
            if (defining.Length == 0 || project.Sources.Contains(defining)) continue;
            if (project.Props != null && Editable(defining, solution.Directory, project.Props)) project.Sources.Add(defining);
            else problem ??= L.T("The version of {0} is set in {1}, which is not migrated.", item.Identity, defining);
        }
        var floating = True("CentralPackageFloatingVersionsEnabled");
        foreach (var source in project.Sources)
        {
            if (plan.Document(source) is not { } xml)
            {
                problem ??= L.T("{0} cannot be edited: only UTF-8 XML project files can be modified.", source);
                continue;
            }
            foreach (var element in Items(xml.Root, "PackageReference"))
            {
                var text = VersionOf(element, out var conditional);
                var update = AttributeOf(element, "Include") == null;
                var id = (AttributeOf(element, "Include") ?? AttributeOf(element, "Update"))?.Value.Trim();
                if (text == null || string.IsNullOrEmpty(id)) continue;
                string? version = text;
                if (conditional)
                    problem ??= L.T("The version of {0} in {1} depends on conditions: migrate it manually.", id, source);
                else if (id.IndexOfAny([';', '*', '?']) >= 0 || Computed(id))
                    problem ??= L.T("The PackageReference item \"{0}\" in {1} names several or computed packages.", id, source);
                else if (Computed(text))
                {
                    var values = versioned.Where(item => item.Identity.Equals(id, Ignore) && Solution.Paths.Equals(Meta(item, "DefiningProjectFullPath"), source))
                        .Select(item => Meta(item, "Version")).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                    version = values.Count == 1 ? values[0] : null;
                    if (version == null) problem ??= L.T("The version \"{0}\" of {1} in {2} is computed: write the version itself first.", text, id, source);
                }
                else if (text.Contains('*') && !floating)
                    problem ??= L.T("{0} uses the floating version {1}, which Central Package Management does not allow (CentralPackageFloatingVersionsEnabled).", id, text);
                if (version != null) project.Versions[element] = new(id, version, text, source, update);
            }
        }
        // Versions written for other conditions (target frameworks, configurations) are used by the project as well.
        foreach (var found in project.Versions.Values)
            if (!found.Update && Solution.Paths.Equals(found.File, file) && !project.Uses.Any(use => use.Id.Equals(found.Id, Ignore)))
                project.Uses.Add(new(found.Id, found.Version));
        project.Versioned = versioned.Count > 0 || project.Versions.Count > 0;

        if (own != null && own.Root.Descendants().Any(e => e.Name.LocalName == Enable &&
            e.Parent?.Name.LocalName == "PropertyGroup" && e.Value.Trim().Equals("false", Ignore)))
        {
            project.CanOptOut = false;
            project.Skip(L.T("Central Package Management is disabled in the project (ManagePackageVersionsCentrally)."));
        }
        else if (evaluation.Property("ImportDirectoryPackagesProps").Equals("false", Ignore))
        {
            project.CanOptOut = false;
            project.Skip(L.T("The project does not import Directory.Packages.props (ImportDirectoryPackagesProps)."));
        }
        else if (project.Props == null)
        {
            project.CanOptOut = false;
            project.Skip(L.T("The project is outside the solution folder: no Directory.Packages.props applies to it."));
        }
        else if (problem != null) project.Skip(problem);
        else if (project.Versions.Count == 0 && versioned.Count > 0)
            project.Skip(L.T("The versions of the package references cannot be found in the project files."));
        else if (project.Versions.Count > 0) project.Status = "migrate";
        else project.Status = project.Enabled ? "current" : "none";
    }

    // Removes from the migration the projects that would break another project, until the plan is stable.
    static void Settle(Solution solution, Plan plan)
    {
        for (var changed = true; changed;)
        {
            changed = false;
            void Block(Candidate project, string reason)
            {
                project.Skip(reason);
                changed = true;
            }
            // A shared file cannot lose the versions it gives to a project that is not migrated.
            foreach (var project in plan.Projects.Where(p => p.Migrating).ToList())
            {
                var shared = project.Versions.Values.Select(found => found.File).Where(source => !Solution.Paths.Equals(source, project.File))
                    .Distinct(Solution.Paths)
                    .Select(source => (Source: source, Other: plan.Projects.FirstOrDefault(other => !other.Migrating &&
                        other.Versions.Values.Any(found => Solution.Paths.Equals(found.File, source)))))
                    .FirstOrDefault(entry => entry.Other != null);
                if (shared.Other != null)
                    Block(project, L.T("{0} also gives package versions to {1}, which is not migrated.", shared.Source, shared.Other.Name));
            }
            if (changed) continue;

            plan.Groups = new(Solution.Paths);
            foreach (var project in plan.Projects.Where(p => p.Migrating))
            {
                if (!plan.Groups.TryGetValue(project.Props!, out var group))
                    plan.Groups[project.Props!] = group = Load(plan, project.Props!);
                group.Members.Add(project);
            }
            foreach (var group in plan.Groups.Values)
            {
                if (group.Exists && group.Xml == null)
                {
                    foreach (var member in group.Members)
                        Block(member, L.T("{0} cannot be edited: only UTF-8 XML project files can be modified.", group.Props));
                    continue;
                }
                foreach (var member in group.Members)
                foreach (var use in member.Uses.Concat(member.Versions.Values.Select(found => new PackageUse(found.Id, found.Version))))
                {
                    var versions = group.Versions.TryGetValue(use.Id, out var list) ? list : group.Versions[use.Id] = [];
                    if (!versions.Any(version => Same(version, use.Version))) versions.Add(use.Version);
                }
                foreach (var (id, versions) in group.Versions)
                {
                    var users = group.Members.Where(m => m.Migrating && m.Uses.Any(use => use.Id.Equals(id, Ignore)) ||
                        m.Versions.Values.Any(found => found.Id.Equals(id, Ignore))).ToList();
                    var all = group.Existing.TryGetValue(id, out var existing) && !versions.Any(v => Same(v, existing.Version))
                        ? [.. versions, existing.Version] : versions;
                    if (group.Conditional.Contains(id))
                        foreach (var user in users.Where(u => u.Migrating))
                            Block(user, L.T("{0} has conditional PackageVersion items in {1}: migrate it manually.", id, group.Props));
                    else if (all.Count > 1 && all.Any(version => Parse(version) == null))
                        foreach (var user in users.Where(u => u.Migrating))
                            Block(user, L.T("{0} is referenced with versions that cannot be compared ({1}): use the same version everywhere first.",
                                id, string.Join(", ", all)));
                    else
                    {
                        group.Highest[id] = all.Aggregate((best, next) => Compare(next, best) > 0 ? next : best);
                        group.Central[id] = group.Existing.TryGetValue(id, out existing) ? existing.Version : group.Highest[id];
                    }
                }
            }
            if (changed) continue;
            // Enabling Central Package Management must not break the skipped projects: they are opted out, which needs
            // their project file.
            foreach (var project in plan.OptOuts.ToList())
                if (plan.Document(project.File) == null)
                    foreach (var member in plan.Groups[project.Props!].Members)
                        Block(member, L.T("{0} cannot be opted out of Central Package Management: its project file cannot be edited.", project.Name));
        }
    }

    static Group Load(Plan plan, string props)
    {
        var group = new Group(props, File.Exists(props) ? plan.Document(props) : null);
        if (group.Xml == null) return group;
        foreach (var element in Items(group.Xml.Root, "PackageVersion"))
        {
            var id = AttributeOf(element, "Include")?.Value.Trim() ?? AttributeOf(element, "Update")?.Value.Trim();
            var version = VersionOf(element, out var conditional);
            if (string.IsNullOrEmpty(id) || version == null) continue;
            if (conditional || Conditional(element) || AttributeOf(element, "Include") == null || Computed(version)) group.Conditional.Add(id);
            else group.Existing[id] = (element, version);
        }
        return group;
    }

    static List<string> Outside(Solution solution, string props)
    {
        var known = solution.Model.SolutionProjects.Select(solution.FullPath).ToHashSet(Solution.Paths);
        var found = new List<string>();
        var pending = new Queue<(string Directory, int Depth)>([(Path.GetDirectoryName(props)!, 0)]);
        while (pending.Count > 0 && found.Count < 20)
        {
            var (directory, depth) = pending.Dequeue();
            try
            {
                foreach (var file in Directory.EnumerateFiles(directory, "*.*proj"))
                    if (!known.Contains(file) && Evaluation.LanguageOf(file) is "cs" or "vb" or "fs" &&
                        Solution.Paths.Equals(PropsAbove(file, Path.GetDirectoryName(props)!), props))
                        found.Add(file);
                if (depth < 6)
                    foreach (var child in Directory.EnumerateDirectories(directory))
                        if (!Ignored.Contains(Path.GetFileName(child)) && !new DirectoryInfo(child).Attributes.HasFlag(FileAttributes.ReparsePoint))
                            pending.Enqueue((child, depth + 1));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        return found;
    }

    static List<string> Modified(Plan plan)
    {
        var files = new List<string>();
        foreach (var group in plan.Groups.Values) files.Add(group.Props);
        foreach (var project in plan.Projects.Where(p => p.Migrating))
            files.AddRange(project.Versions.Values.Select(found => found.File));
        files.AddRange(plan.OptOuts.Select(p => p.File));
        return files.Distinct(Solution.Paths).ToList();
    }

    public static async Task<Analysis> Analyze(Solution solution)
    {
        var plan = await Build(solution);
        var optOuts = plan.OptOuts.ToHashSet();
        ProjectPackage Package(Candidate project, PackageUse use)
        {
            if (!project.Migrating || !plan.Groups[project.Props!].Highest.TryGetValue(use.Id, out var highest))
                return new(use.Id, use.Version, null, null, false, false);
            var central = plan.Groups[project.Props!].Central[use.Id];
            return new(use.Id, use.Version, highest, central, !Same(use.Version, highest), !Same(use.Version, central));
        }
        var projects = plan.Projects.Select(p => new ProjectInfo(p.File, p.Name, p.Status, p.Reason, p.Props, optOuts.Contains(p),
            p.Uses.Where(use => use.Id.Length > 0).Select(use => Package(p, use)).ToList())).ToList();
        var packages = plan.Groups.Values.SelectMany(group => group.Highest.Keys.Order(StringComparer.OrdinalIgnoreCase).Select(id =>
        {
            var existing = group.Existing.TryGetValue(id, out var item) ? item.Version : null;
            return new CentralPackage(id, group.Props, group.Highest[id], group.Central[id], existing, group.Versions[id],
                existing != null && !Same(existing, group.Highest[id]));
        })).ToList();
        var props = plan.Groups.Values.Select(group => new PropsInfo(group.Props, group.Exists, Outside(solution, group.Props))).ToList();
        return new(projects, packages, props, Modified(plan), plan.Projects.Where(p => p.Migrating).All(p => p.OverrideEnabled));
    }

    // ===== Migration =====

    // Removes the version of a package reference, or turns it into a VersionOverride, keeping the attribute or element form.
    static void Rewrite(XElement item, string? overrideVersion)
    {
        if (AttributeOf(item, "Version") is { } attribute)
        {
            if (overrideVersion == null) attribute.Remove();
            else item.ReplaceAttributes(item.Attributes().Select(a => a == attribute ? new XAttribute("VersionOverride", overrideVersion) : a).ToList());
        }
        else if (ChildrenOf(item, "Version") is [var element])
        {
            if (overrideVersion == null)
            {
                ProjectXml.Detach(element);
                // <PackageReference Include="X"></PackageReference> becomes <PackageReference Include="X" />.
                if (item.Nodes().All(node => node is XText text && string.IsNullOrWhiteSpace(text.Value))) item.RemoveNodes();
            }
            else element.ReplaceWith(new XElement(element.Name.Namespace + "VersionOverride", overrideVersion));
        }
        // An Update item that only set the version has nothing left to do.
        if (AttributeOf(item, "Include") == null && !item.Elements().Any() &&
            item.Attributes().All(a => a.Name.LocalName is "Update" or "Condition"))
            ProjectXml.Detach(item);
    }

    // Sets the version of a PackageVersion item of the file, adding the item (in alphabetical order) when missing.
    static void SetPackageVersion(Group group, string id, string version)
    {
        var xml = group.Xml!;
        if (group.Existing.TryGetValue(id, out var existing))
        {
            if (Same(existing.Version, version)) return;
            if (AttributeOf(existing.Element, "Version") is { } attribute) attribute.Value = version;
            else ChildrenOf(existing.Element, "Version")[^1].Value = version;
            return;
        }
        var item = new XElement(xml.Namespace + "PackageVersion", new XAttribute("Include", id), new XAttribute("Version", version));
        var groups = xml.Root.Elements(xml.Namespace + "ItemGroup")
            .Where(g => g.Attribute("Condition") == null && g.Elements(xml.Namespace + "PackageVersion").Any()).ToList();
        var target = groups.LastOrDefault() ?? xml.Group("ItemGroup");
        var next = target.Elements(xml.Namespace + "PackageVersion")
            .FirstOrDefault(e => string.Compare(AttributeOf(e, "Include")?.Value, id, Ignore) > 0);
        if (next == null) ProjectXml.AddChild(target, item);
        else next.AddBeforeSelf(item, "\n" + ProjectXml.Indent(next));
        group.Existing[id] = (item, version);
    }

    static string NewProps(IEnumerable<(string Id, string Version)> packages)
    {
        var newline = OperatingSystem.IsWindows() ? "\r\n" : "\n";
        var text = new StringBuilder();
        text.Append("<Project>").Append(newline)
            .Append("  <PropertyGroup>").Append(newline)
            .Append("    <").Append(Enable).Append(">true</").Append(Enable).Append('>').Append(newline)
            .Append("  </PropertyGroup>").Append(newline)
            .Append("  <ItemGroup>").Append(newline);
        foreach (var (id, version) in packages.OrderBy(p => p.Id, StringComparer.OrdinalIgnoreCase))
            text.Append("    ").Append(new XElement("PackageVersion", new XAttribute("Include", id), new XAttribute("Version", version))).Append(newline);
        text.Append("  </ItemGroup>").Append(newline).Append("</Project>").Append(newline);
        return text.ToString();
    }

    static string BackupName(Solution solution, string file)
    {
        var relative = Path.GetRelativePath(solution.Directory, file);
        return relative.StartsWith("..") || Path.IsPathRooted(relative)
            ? Path.Combine("external", file.Replace(":", "").TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))
            : relative;
    }

    public static async Task<object> Migrate(Solution solution, string mode)
    {
        if (mode is not ("highest" or "override")) throw new ArgumentException(L.T("Unknown migration mode \"{0}\".", mode));
        var plan = await Build(solution);
        var migrating = plan.Projects.Where(p => p.Migrating).ToList();
        if (migrating.Count == 0) throw new InvalidOperationException(L.T("No project of the solution can be migrated to Central Package Management."));
        var keep = mode == "override";
        if (keep && !migrating.All(p => p.OverrideEnabled))
            throw new InvalidOperationException(L.T("VersionOverride is disabled (CentralPackageVersionOverrideEnabled): keep the highest versions instead."));

        // Expected version of every package of every migrated project, checked once the files are written.
        var expected = migrating.ToDictionary(p => p, p => p.Uses.ToDictionary(use => use.Id, use => keep ? use.Version
            : plan.Groups[p.Props!].Highest[use.Id], StringComparer.OrdinalIgnoreCase));
        var edited = new HashSet<string>(Solution.Paths);
        var created = new List<(string File, string Text)>();
        foreach (var group in plan.Groups.Values)
        {
            if (group.Xml == null)
            {
                created.Add((group.Props, NewProps(group.Highest.Keys.Select(id => (id, keep ? group.Central[id] : group.Highest[id])))));
                continue;
            }
            if (!group.Xml.Root.Descendants().Any(e => e.Name.LocalName == Enable && e.Parent?.Name.LocalName == "PropertyGroup" &&
                    !Conditional(e) && e.Value.Trim().Equals("true", Ignore)))
                group.Xml.SetProperty(Enable, "true", null);
            foreach (var id in group.Highest.Keys) SetPackageVersion(group, id, keep ? group.Central[id] : group.Highest[id]);
            edited.Add(group.Props);
        }
        // Each element is rewritten once, for all the projects sharing it.
        var elements = new Dictionary<XElement, (Found Found, List<Candidate> Users)>();
        foreach (var project in migrating)
        foreach (var (element, found) in project.Versions)
        {
            if (!elements.TryGetValue(element, out var entry)) elements[element] = entry = (found, []);
            entry.Users.Add(project);
        }
        foreach (var (element, (found, users)) in elements)
        {
            string? overrideVersion = null;
            if (keep)
            {
                var differs = users.Any(user => !Same(plan.Groups[user.Props!].Central[found.Id], found.Version));
                // An Update item applies after the Include items: it keeps its version when one of them is overridden.
                var overridden = found.Update && elements.Any(other => !other.Value.Found.Update && other.Value.Found.Id.Equals(found.Id, Ignore) &&
                    other.Value.Users.Intersect(users).Any() && other.Value.Users.Any(u => !Same(plan.Groups[u.Props!].Central[found.Id], other.Value.Found.Version)));
                if (differs || overridden) overrideVersion = found.Text;
            }
            Rewrite(element, overrideVersion);
            edited.Add(found.File);
        }
        var optOuts = plan.OptOuts.ToList();
        foreach (var project in optOuts)
        {
            plan.Document(project.File)!.SetProperty(Enable, "false", null);
            edited.Add(project.File);
        }

        var backup = Path.Combine(solution.Directory, "MigrationBackup", Guid.NewGuid().ToString("N")[..8]);
        var report = Path.Combine(backup, "CentralPackageManagement.md");
        var changes = new Changes();
        var directories = new SortedSet<string>(Solution.Paths);
        foreach (var file in edited.Select(file => Path.GetDirectoryName(Path.Combine(backup, BackupName(solution, file)))!).Append(backup))
            for (var directory = file; directory != null && !Directory.Exists(directory); directory = Path.GetDirectoryName(directory))
                directories.Add(directory);
        foreach (var directory in directories) changes.CreateDirectory(directory);
        foreach (var file in edited) changes.Copy(file, Path.Combine(backup, BackupName(solution, file)));
        foreach (var file in edited) plan.Document(file)!.Save(changes);
        foreach (var (file, text) in created) changes.Create(file, Encoding.UTF8.GetBytes(text));
        changes.Create(report, Encoding.UTF8.GetBytes(Report(solution, plan, mode, backup, edited, created.Select(c => c.File).ToList(), optOuts)));
        await changes.Commit(async () =>
        {
            foreach (var project in migrating) await Validate(solution, project, expected[project]);
            foreach (var project in optOuts)
            {
                var evaluation = await Inspection.Run(solution, project.Entry, [Enable], [], wellKnown: false);
                if (evaluation.Property(Enable).Equals("true", Ignore))
                    throw new InvalidOperationException(L.T("{0} still uses Central Package Management after being opted out; the migration was undone.", project.Name));
            }
        });
        return new
        {
            backup, report, migrated = migrating.Select(p => p.File), optedOut = optOuts.Select(p => p.File),
            created = created.Select(c => c.File), modified = edited
        };
    }

    // MSBuild must see Central Package Management in the project, without versions on its package references, and
    // resolve every package to the planned version.
    static async Task Validate(Solution solution, Candidate project, Dictionary<string, string> expected)
    {
        var evaluation = await Inspection.Run(solution, project.Entry, [Enable, "CentralPackageVersionsFileImported"],
            ["PackageReference", "PackageVersion"], wellKnown: false);
        if (!evaluation.Property(Enable).Equals("true", Ignore) || !evaluation.Property("CentralPackageVersionsFileImported").Equals("true", Ignore))
            throw new InvalidOperationException(L.T("MSBuild does not see Central Package Management in {0}; the migration was undone.", project.Name));
        var central = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in evaluation.Of("PackageVersion")) central[item.Identity] = Meta(item, "Version");
        foreach (var item in evaluation.Of("PackageReference").Where(item => !Meta(item, "IsImplicitlyDefined").Equals("true", Ignore)))
        {
            if (Meta(item, "Version").Length > 0)
                throw new InvalidOperationException(L.T("{0}: the package reference {1} still has a version (NU1008); the migration was undone.", project.Name, item.Identity));
            var version = Meta(item, "VersionOverride") is { Length: > 0 } overridden ? overridden : central.GetValueOrDefault(item.Identity);
            if (version == null)
                throw new InvalidOperationException(L.T("{0}: no PackageVersion for {1} (NU1010); the migration was undone.", project.Name, item.Identity));
            if (expected.TryGetValue(item.Identity, out var planned) && !Same(planned, version))
                throw new InvalidOperationException(L.T("{0}: {1} resolves to {2} instead of {3}; the migration was undone.", project.Name, item.Identity, version, planned));
        }
    }

    static string Report(Solution solution, Plan plan, string mode, string backup, IEnumerable<string> edited, List<string> created,
        List<Candidate> optOuts)
    {
        var text = new StringBuilder();
        void Line(string line = "") => text.Append(line).Append('\n');
        static string Cell(string value) => value.Replace("|", "\\|");
        string Relative(string file) => Path.GetRelativePath(solution.Directory, file);
        var keep = mode == "override";
        Line($"# {L.T("Central Package Management migration: {0}", Path.GetFileName(solution.FilePath))}");
        Line();
        Line($"- {L.T("Date: {0}", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture))}");
        Line($"- {(keep ? L.T("Versions: each project keeps its version (VersionOverride where it differs from the central version)")
            : L.T("Versions: every project uses the highest version of each package"))}");
        Line($"- {L.T("Backup of the modified files: {0}", backup)}");
        foreach (var file in created) Line($"- {L.T("Created: {0}", Relative(file))}");
        foreach (var file in edited) Line($"- {L.T("Modified: {0}", Relative(file))}");
        Line();
        Line($"## {L.T("Central package versions")}");
        Line();
        Line($"| {L.T("Package")} | {L.T("Version")} | {L.T("File")} | {L.T("Versions found")} |");
        Line("|---|---|---|---|");
        foreach (var group in plan.Groups.Values)
        foreach (var id in group.Highest.Keys.Order(StringComparer.OrdinalIgnoreCase))
            Line($"| {Cell(id)} | {Cell(keep ? group.Central[id] : group.Highest[id])} | {Cell(Relative(group.Props))} | {Cell(string.Join(", ", group.Versions[id]))} |");
        Line();
        Line($"## {L.T("Migrated projects")}");
        Line();
        Line($"| {L.T("Project")} | {L.T("Package")} | {L.T("Before")} | {L.T("After")} |");
        Line("|---|---|---|---|");
        foreach (var project in plan.Projects.Where(p => p.Migrating))
        foreach (var use in project.Uses.OrderBy(u => u.Id, StringComparer.OrdinalIgnoreCase))
        {
            var group = plan.Groups[project.Props!];
            var after = keep ? use.Version : group.Highest[use.Id];
            var note = keep && !Same(use.Version, group.Central[use.Id]) ? " (VersionOverride)" : "";
            Line($"| {Cell(project.Name)} | {Cell(use.Id)} | {Cell(use.Version)} | {Cell(after + note)} |");
        }
        var skipped = plan.Projects.Where(p => p.Status == "skip").ToList();
        if (skipped.Count > 0)
        {
            Line();
            Line($"## {L.T("Projects not migrated")}");
            Line();
            foreach (var project in skipped)
                Line($"- **{project.Name}**: {project.Reason}" + (optOuts.Contains(project)
                    ? " " + L.T("ManagePackageVersionsCentrally=false was added to keep its package versions.") : ""));
        }
        Line();
        Line($"## {L.T("Next steps")}");
        Line();
        Line($"- {L.T("Restore the packages and build the solution.")}");
        Line($"- {L.T("Manage the package versions in Directory.Packages.props from now on (NuGet updates the PackageVersion items).")}");
        return text.ToString();
    }
}
