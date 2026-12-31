using System.Xml.Linq;

// Project file edits of the packages.config migration (core/Features/Legacy/PackagesConfig.cs): what NuGet wrote for
// packages.config packages is removed, then PackageReference items are added the way Visual Studio writes them.
partial class ProjectXml
{
    public record PackagesConfigRemoval(int References, int Analyzers, int Imports, int Checks, int Items);

    const string DevelopmentAssets = "runtime; build; native; contentfiles; analyzers; buildtransitive";

    // Values in which NuGet writes package paths: reference hint paths, imported .props/.targets files and analyzers.
    public IEnumerable<string> PackagePaths() =>
        root.Descendants(ns + "HintPath").Select(e => e.Value)
            .Concat(root.Descendants(ns + "Import").Select(e => e.Attribute("Project")?.Value).OfType<string>())
            .Concat(Items(n => n == "Analyzer").Select(e => e.Attribute("Include")?.Value).OfType<string>());

    // Removes the assembly references, analyzers, imports and EnsureNuGetPackageBuildImports checks that point into a
    // package folder (`inPackage`), and the project items of the packages.config file. Other items, including content
    // files that packages copied into the project, are kept.
    public PackagesConfigRemoval RemovePackagesConfig(Func<string, bool> inPackage, string configFile)
    {
        int references = 0, analyzers = 0, imports = 0, checks = 0, items = 0;
        foreach (var item in Items(n => n == "Reference").ToList())
        {
            var hint = item.Element(ns + "HintPath")?.Value ?? item.Attribute("HintPath")?.Value;
            if (hint == null || !inPackage(hint)) continue;
            Detach(item);
            references++;
        }
        foreach (var item in Items(n => n == "Analyzer").ToList())
        {
            if (item.Attribute("Include")?.Value is not { } include || !inPackage(include)) continue;
            Detach(item);
            analyzers++;
        }
        foreach (var import in root.Descendants(ns + "Import").ToList())
        {
            if (import.Attribute("Project")?.Value is not { } value || !inPackage(value)) continue;
            var group = import.Parent;
            Detach(import);
            imports++;
            if (group != null && group != root && group.Name.LocalName == "ImportGroup" && !group.Elements().Any() && group.Attribute("Label") == null)
                Detach(group);
        }
        foreach (var target in root.Elements(ns + "Target").Where(t => t.Attribute("Name")?.Value == "EnsureNuGetPackageBuildImports").ToList())
        {
            foreach (var error in target.Elements(ns + "Error").ToList())
            {
                if (!inPackage($"{error.Attribute("Condition")?.Value} {error.Attribute("Text")?.Value}")) continue;
                Detach(error);
                checks++;
            }
            if (!target.Elements(ns + "Error").Any()) Detach(target);
        }
        foreach (var item in Items(n => n is "None" or "Content").ToList())
        {
            if (item.Attribute("Include")?.Value is not { } include || Literal(include) is not { } full || !Solution.Paths.Equals(full, configFile)) continue;
            Detach(item);
            items++;
        }
        return new(references, analyzers, imports, checks, items);
    }

    // Adds PackageReference items with a Version element, like Visual Studio in non-SDK projects, in the last group of
    // package references or a new group after the last item group. Development dependencies get PrivateAssets and
    // IncludeAssets. Packages that are already referenced are left as they are. Returns the number of items added.
    public int AddPackageReferences(IEnumerable<(string Id, string Version, bool Development)> packages)
    {
        XElement? group = null;
        var added = 0;
        foreach (var (id, version, development) in packages)
        {
            if (Items(n => n == "PackageReference").Any(e => string.Equals(e.Attribute("Include")?.Value.Trim(), id, StringComparison.OrdinalIgnoreCase)))
                continue;
            group ??= root.Elements(ns + "ItemGroup").LastOrDefault(g => g.Attribute("Condition") == null && g.Attribute("Label") == null &&
                    g.Elements().Any() && g.Elements().All(e => e.Name.LocalName == "PackageReference"))
                ?? Group("ItemGroup", after: root.Elements(ns + "ItemGroup").LastOrDefault(g => g.Attribute("Condition") == null));
            var item = AddChild(group, new XElement(ns + "PackageReference", new XAttribute("Include", id)));
            AddChild(item, new XElement(ns + "Version", version));
            if (development)
            {
                AddChild(item, new XElement(ns + "PrivateAssets", "all"));
                AddChild(item, new XElement(ns + "IncludeAssets", DevelopmentAssets));
            }
            added++;
        }
        return added;
    }
}
