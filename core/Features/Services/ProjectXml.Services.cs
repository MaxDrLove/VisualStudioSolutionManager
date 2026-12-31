using System.Text.RegularExpressions;
using System.Xml.Linq;

// Generic item edits of the services feature area: service references (OpenApiReference, Protobuf, WCFMetadata) and
// container items (ContainerPort, ContainerEnvironmentVariable...), written like dotnet openapi / dotnet grpc do.
partial class ProjectXml
{
    public record DeclaredItem(string Type, string Include, Dictionary<string, string> Metadata, string? Condition);

    static readonly Regex MetadataName = new(@"^[A-Za-z_][A-Za-z0-9_\-]*$");
    static readonly HashSet<string> Reserved = new(StringComparer.OrdinalIgnoreCase) { "Include", "Exclude", "Update", "Remove", "Condition", "KeepMetadata", "RemoveMetadata", "KeepDuplicates" };

    static bool SameInclude(string a, string b) =>
        a.Trim().Replace('/', '\\').Equals(b.Trim().Replace('/', '\\'), StringComparison.OrdinalIgnoreCase);

    // SDK of the project (Sdk attribute or <Sdk Name="..."/>), e.g. Microsoft.NET.Sdk.Web.
    public string? Sdk => root.Attribute("Sdk")?.Value ?? root.Elements(ns + "Sdk").FirstOrDefault()?.Attribute("Name")?.Value;

    // Items of the given types declared in this file with an Include, and their metadata (attributes and child elements).
    public List<DeclaredItem> Declared(IEnumerable<string> types)
    {
        var wanted = new HashSet<string>(types, StringComparer.OrdinalIgnoreCase);
        var list = new List<DeclaredItem>();
        foreach (var item in Items(wanted.Contains))
        {
            if (item.Attribute("Include")?.Value is not { } include) continue;
            var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var attribute in item.Attributes().Where(a => !Reserved.Contains(a.Name.LocalName)))
                metadata[attribute.Name.LocalName] = attribute.Value;
            foreach (var element in item.Elements()) metadata[element.Name.LocalName] = element.Value;
            list.Add(new(item.Name.LocalName, include, metadata, item.Attribute("Condition")?.Value ?? item.Parent?.Attribute("Condition")?.Value));
        }
        return list;
    }

    // Adds the unconditional item when missing, then sets its metadata (null removes). Existing metadata keep their form
    // (attribute or child element); new ones are attributes, like dotnet openapi and dotnet grpc.
    public void SetItem(string type, string include, IDictionary<string, string?>? metadata)
    {
        if (!MetadataName.IsMatch(type) || include.Trim().Length == 0)
            throw new ArgumentException(L.T("Invalid item \"{0}\" \"{1}\".", type, include));
        var item = Items(n => n == type).LastOrDefault(e => e.Attribute("Include")?.Value is { } value && SameInclude(value, include) &&
            e.Attribute("Condition") == null && e.Parent?.Attribute("Condition") == null)
            ?? AddChild(ItemGroupFor(type), new XElement(ns + type, new XAttribute("Include", include)));
        foreach (var (name, value) in metadata ?? new Dictionary<string, string?>())
        {
            if (!MetadataName.IsMatch(name) || Reserved.Contains(name))
                throw new ArgumentException(L.T("Invalid metadata name \"{0}\".", name));
            if (item.Attribute(name) is { } attribute)
            {
                if (value == null) attribute.Remove();
                else attribute.Value = value;
                continue;
            }
            var element = item.Elements(ns + name).LastOrDefault(e => e.Attribute("Condition") == null);
            if (element != null)
            {
                if (value == null) Detach(element);
                else element.Value = value;
            }
            else if (value != null) item.Add(new XAttribute(name, value));
        }
    }

    // Removes every item of this type whose Include matches, whatever its condition.
    public bool RemoveItem(string type, string include)
    {
        var removed = false;
        foreach (var item in Items(n => n == type).Where(e => e.Attribute("Include")?.Value is { } value && SameInclude(value, include)).ToList())
        {
            Detach(item);
            removed = true;
        }
        return removed;
    }
}
