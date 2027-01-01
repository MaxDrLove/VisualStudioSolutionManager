using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

// .NET helper actions of the "services" feature area (src/features/services.ts). See core/Features.cs.
// - serviceItems: service and container items declared in a project (OpenApiReference, Protobuf, ContainerPort...) and its SDK;
// - serviceApply: one transaction of project properties, items, files (create, replace, copy, delete) and properties of
//   other MSBuild files (publish profiles), undone on failure;
// - certificateInfo: subject, validity and names of a certificate file (.pfx, .p12, .cer, .crt, .pem);
// - publishProfiles: the publish profiles (*.pubxml) of a folder with their unconditional properties;
// - endpoints: the HTTP endpoints declared in data.files, the C# files of an ASP.NET Core project (Endpoints Explorer).
class ServiceFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string> { "serviceItems", "serviceApply", "certificateInfo", "publishProfiles", "endpoints" };
    public override IReadOnlySet<string> Reads { get; } = new HashSet<string> { "serviceItems", "certificateInfo", "publishProfiles", "endpoints" };
    public override IReadOnlySet<string> Global { get; } = new HashSet<string> { "certificateInfo", "publishProfiles", "endpoints" };

    public override async Task<object> Handle(Solution? solution, Request request) => request.Action switch
    {
        "serviceItems" => Items(solution!, request),
        "serviceApply" => await Apply(solution!, request),
        "certificateInfo" => Certificate(request),
        "publishProfiles" => PublishProfiles(request),
        "endpoints" => await Endpoints.Find(request.Field<string[]>("files") ?? []),
        _ => throw new NotSupportedException(request.Action)
    };

    static string ProjectFile(Solution solution, Request request) => solution.FullPath(solution.Project(request.Project));

    static object Items(Solution solution, Request request)
    {
        var xml = new ProjectXml(Evaluation.EditTarget(ProjectFile(solution, request)));
        return new { sdk = xml.Sdk, items = xml.Declared(request.Field<string[]>("types") ?? []) };
    }

    record ItemEdit(string Type, string Include, Dictionary<string, string?>? Metadata, bool Remove);
    record FileEdit(string Path, string? Text, string? From);
    record FilePropertiesEdit(string Path, Dictionary<string, string?> Properties);

    static readonly Regex PropertyName = new(@"^[A-Za-z_][A-Za-z0-9_\-]*$");

    // Files written or deleted by a transaction must be in the solution or project folder.
    static string Inside(Solution solution, string project, string file)
    {
        var full = Path.GetFullPath(file);
        bool Under(string directory) => full.StartsWith(Path.TrimEndingDirectorySeparator(directory) + Path.DirectorySeparatorChar,
            OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
        if (!Under(solution.Directory) && !Under(Path.GetDirectoryName(project)!))
            throw new UnauthorizedAccessException(L.T("\"{0}\" is outside the solution folder.", full));
        return full;
    }

    // Stages the missing parent folders of `file`, outermost first, so that a rollback removes them again.
    static void Folders(Changes changes, string file, HashSet<string> created)
    {
        var missing = new Stack<string>();
        for (var directory = Path.GetDirectoryName(file); directory != null && !Directory.Exists(directory); directory = Path.GetDirectoryName(directory))
            missing.Push(directory);
        foreach (var directory in missing)
            if (created.Add(directory)) changes.CreateDirectory(directory);
    }

    static async Task<object> Apply(Solution solution, Request request)
    {
        var file = ProjectFile(solution, request);
        var target = Evaluation.EditTarget(file);
        var properties = request.Field<Dictionary<string, string?>>("properties") ?? [];
        var items = request.Field<ItemEdit[]>("items") ?? [];
        var files = request.Field<FileEdit[]>("files") ?? [];
        var deletes = request.Field<string[]>("deletes") ?? [];
        var fileProperties = request.Field<FilePropertiesEdit[]>("fileProperties") ?? [];
        var changes = new Changes();
        if (properties.Count > 0 || items.Length > 0)
        {
            var xml = new ProjectXml(target);
            foreach (var (name, value) in properties)
            {
                if (!PropertyName.IsMatch(name)) throw new ArgumentException(L.T("Invalid property name \"{0}\".", name));
                xml.SetProperty(name, value, null);
            }
            foreach (var item in items)
            {
                if (item.Remove) xml.RemoveItem(item.Type, item.Include);
                else xml.SetItem(item.Type, item.Include, item.Metadata);
            }
            xml.Save(changes);
        }
        var created = new HashSet<string>(Solution.Paths);
        foreach (var edit in files)
        {
            var path = Inside(solution, file, edit.Path);
            if (Solution.Paths.Equals(path, target) || Solution.Paths.Equals(path, file))
                throw new InvalidOperationException(L.T("The project file cannot be replaced."));
            byte[] content;
            if (edit.From != null) content = File.ReadAllBytes(edit.From);
            else
            {
                content = Encoding.UTF8.GetBytes(edit.Text ?? throw new ArgumentException(L.T("Missing content for \"{0}\".", path)));
                // An existing UTF-8 BOM is kept.
                if (File.Exists(path) && File.ReadAllBytes(path).AsSpan().StartsWith(Encoding.UTF8.Preamble) && !edit.Text.StartsWith('\uFEFF'))
                    content = [.. Encoding.UTF8.Preamble, .. content];
            }
            if (File.Exists(path)) changes.Replace(path, File.ReadAllBytes(path), content);
            else
            {
                Folders(changes, path, created);
                changes.Create(path, content);
            }
        }
        // Properties of other MSBuild files (publish profiles), edited in place like the project's.
        foreach (var edit in fileProperties)
        {
            var path = Inside(solution, file, edit.Path);
            if (Solution.Paths.Equals(path, target) || Solution.Paths.Equals(path, file))
                throw new InvalidOperationException(L.T("The project file cannot be replaced."));
            if (!File.Exists(path)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", path));
            var xml = new ProjectXml(path);
            foreach (var (name, value) in edit.Properties)
            {
                if (!PropertyName.IsMatch(name)) throw new ArgumentException(L.T("Invalid property name \"{0}\".", name));
                xml.SetProperty(name, value, null);
            }
            xml.Save(changes);
        }
        // Deleted files and folders are moved aside so that a failure can put them back, then removed after the commit.
        var trash = new List<string>();
        foreach (var entry in deletes)
        {
            var path = Path.TrimEndingDirectorySeparator(Inside(solution, file, entry));
            if (Solution.Paths.Equals(path, target) || Solution.Paths.Equals(path, file) || Solution.Paths.Equals(path, Path.GetDirectoryName(file)))
                throw new InvalidOperationException(L.T("The project itself cannot be deleted here."));
            if (!Path.Exists(path)) continue;
            var aside = Path.Combine(Path.GetDirectoryName(path)!, $".{Path.GetFileName(path)}.{Guid.NewGuid():N}.deleted");
            changes.Move(path, aside);
            trash.Add(aside);
        }
        await changes.Commit();
        foreach (var path in trash)
        {
            try
            {
                if (Directory.Exists(path)) Directory.Delete(path, true);
                else File.Delete(path);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        return new { success = true };
    }

    // Publish profiles of a folder (<AppDesignerFolder>\PublishProfiles): unconditional properties of their unconditional
    // property groups, the last value of each like MSBuild. A file that cannot be read is listed with the reason.
    static object PublishProfiles(Request request)
    {
        var folder = Path.GetFullPath(request.Text("folder"));
        if (!Directory.Exists(folder)) return Array.Empty<object>();
        return Directory.EnumerateFiles(folder, "*.pubxml")
            .Where(path => path.EndsWith(".pubxml", StringComparison.OrdinalIgnoreCase))
            .Order(StringComparer.OrdinalIgnoreCase)
            .Select(path =>
            {
                var name = Path.GetFileNameWithoutExtension(path);
                var user = File.Exists(path + ".user");
                var properties = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                try
                {
                    var root = XDocument.Load(path).Root!;
                    foreach (var group in root.Elements(root.Name.Namespace + "PropertyGroup").Where(g => g.Attribute("Condition") == null))
                    foreach (var element in group.Elements().Where(e => e.Attribute("Condition") == null))
                        properties[element.Name.LocalName] = element.Value;
                    return (object)new { name, file = path, properties, user };
                }
                catch (Exception error) when (error is XmlException or IOException or UnauthorizedAccessException)
                {
                    return new { name, file = path, properties, user, error = error.Message };
                }
            }).ToList();
    }

    static object Certificate(Request request)
    {
        var file = request.Text("file");
        var password = request.OptionalText("password");
        if (!File.Exists(file)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", file));
        X509Certificate2 certificate;
        try
        {
            var text = Path.GetExtension(file).ToLowerInvariant() is ".pem" or ".crt" or ".cer" ? File.ReadAllText(file) : "";
            certificate = text.Contains("-----BEGIN CERTIFICATE-----")
                ? X509Certificate2.CreateFromPem(text)
                : new X509Certificate2(file, password, OperatingSystem.IsMacOS() ? X509KeyStorageFlags.DefaultKeySet : X509KeyStorageFlags.EphemeralKeySet);
        }
        catch (CryptographicException error)
        {
            throw new InvalidDataException(L.T("The certificate \"{0}\" cannot be read: {1}", file, error.Message));
        }
        using (certificate)
        {
            var names = new List<string>();
            foreach (var extension in certificate.Extensions)
                if (extension.Oid?.Value == "2.5.29.17")
                    names.AddRange(new X509SubjectAlternativeNameExtension(extension.RawData).EnumerateDnsNames());
            return new
            {
                subject = certificate.Subject,
                issuer = certificate.Issuer,
                thumbprint = certificate.Thumbprint,
                notBefore = certificate.NotBefore.ToUniversalTime().ToString("o"),
                notAfter = certificate.NotAfter.ToUniversalTime().ToString("o"),
                hasPrivateKey = certificate.HasPrivateKey,
                dnsNames = names,
                // ASP.NET Core HTTPS development certificate extension.
                development = certificate.Extensions.Any(e => e.Oid?.Value == "1.3.6.1.4.1.311.84.1.1")
            };
        }
    }
}
