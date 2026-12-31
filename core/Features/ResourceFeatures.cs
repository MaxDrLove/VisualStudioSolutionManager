using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Xml.Linq;
using Microsoft.VisualStudio.SolutionPersistence.Model;

// .NET helper actions of the "resources" feature area (src/features/resources.ts). See core/Features.cs.
// - resourceItems: item metadata of designer files (Generator, LastGenOutput, DependentUpon, DesignTime, AutoGen...),
//   adding the item when a generated file is not part of the project yet, or forgetting it;
// - assemblyAttributes / assemblyInfoSet: Assembly Information of SDK-style projects (MSBuild properties and
//   AssemblyAttribute items);
// - signingSet: Signing page (SignAssembly, AssemblyOriginatorKeyFile, DelaySign, new .snk or password-protected .pfx);
// - pfxKey: public key of a .pfx key file.
class ResourceFeatures : Feature
{
    public override IReadOnlySet<string> Actions { get; } = new HashSet<string>
    {
        "resourceItems", "assemblyAttributes", "assemblyInfoSet", "signingSet", "pfxKey"
    };

    public override IReadOnlySet<string> Reads { get; } = new HashSet<string> { "assemblyAttributes", "pfxKey" };

    // Metadata returned by the evaluation (Evaluation.MetadataNames), so their result can be checked.
    static readonly HashSet<string> Evaluated = new(StringComparer.OrdinalIgnoreCase) { "Generator", "LastGenOutput", "DependentUpon", "SubType" };
    static readonly HashSet<string> ItemMetadata = new(StringComparer.OrdinalIgnoreCase)
    {
        "Generator", "LastGenOutput", "DependentUpon", "SubType", "DesignTime", "AutoGen", "DesignTimeSharedInput", "CustomToolNamespace"
    };
    static readonly HashSet<string> AssemblyProperties = new(StringComparer.OrdinalIgnoreCase)
    {
        "AssemblyTitle", "Description", "Company", "Product", "Copyright", "Trademark", "AssemblyVersion", "FileVersion",
        "NeutralLanguage", "Version", "GenerateAssemblyInfo"
    };
    static readonly HashSet<string> AssemblyAttributeTypes = new(StringComparer.Ordinal)
    {
        "System.Runtime.InteropServices.GuidAttribute", "System.Runtime.InteropServices.ComVisibleAttribute"
    };
    static string Rejected => L.T("Change rolled back: the MSBuild re-evaluation did not show the expected result.");

    record ItemEdit(string File, string Type, Dictionary<string, string?>? Metadata, bool Ensure, bool Forget);
    record KeyCreation(string File, string? Base64, string? Password);

    public override async Task<object> Handle(Solution? solution, Request request)
    {
        ArgumentNullException.ThrowIfNull(solution);
        return request.Action switch
        {
            "resourceItems" => await Items(solution, request),
            "assemblyAttributes" => AssemblyAttributes(solution, request),
            "assemblyInfoSet" => await AssemblyInfoSet(solution, request),
            "signingSet" => await SigningSet(solution, request),
            "pfxKey" => PfxKey(request.Text("file"), request.OptionalText("password")),
            _ => throw new NotSupportedException(request.Action)
        };
    }

    static (SolutionProjectModel Entry, string Path) ProjectOf(Solution solution, Request request)
    {
        var entry = solution.Project(request.Project);
        var path = solution.FullPath(entry);
        if (Evaluation.LanguageOf(path) is not ("cs" or "vb" or "fs" or "cpp"))
            throw new InvalidOperationException(L.T("This project type is read-only."));
        return (entry, path);
    }

    static bool Has(Evaluation evaluation, string file, string type) =>
        evaluation.Files.Any(f => f.Kind == type && Solution.Paths.Equals(f.Path, file));

    // Sets designer metadata on project items (an empty value removes it). `ensure` adds the item with its metadata when
    // MSBuild does not include the file, e.g. a generated Designer file in a legacy project; `forget` removes the file's
    // explicit Include/Update elements of that type.
    static async Task<object> Items(Solution solution, Request request)
    {
        var (entry, project) = ProjectOf(solution, request);
        var edits = request.Field<List<ItemEdit>>("items") ?? throw new InvalidDataException(L.T("No file was specified."));
        var before = await Evaluation.Read(solution, entry);
        if (before.Engine == "folder") throw new InvalidOperationException(L.T("This project type is read-only."));
        var xml = new ProjectXml(Evaluation.EditTarget(project));
        foreach (var edit in edits)
        {
            if (edit.Metadata?.Keys.FirstOrDefault(name => !ItemMetadata.Contains(name)) is { } unsupported)
                throw new ArgumentException(L.T("This metadata is not supported.") + " " + unsupported);
            if (edit.Forget)
            {
                xml.Forget(full => Solution.Paths.Equals(full, edit.File), type => type == edit.Type);
                continue;
            }
            var values = (edit.Metadata ?? []).Select(pair => (pair.Key, Value: string.IsNullOrEmpty(pair.Value) ? null : pair.Value)).ToList();
            if (!Has(before, edit.File, edit.Type))
            {
                if (!edit.Ensure) throw new InvalidOperationException(L.T("The item is not part of the project."));
                if (!File.Exists(edit.File)) throw new FileNotFoundException(L.T("The file \"{0}\" was not found.", edit.File));
                xml.Append(edit.Type, "Include", edit.File, metadata: values.Where(v => v.Value != null).ToDictionary(v => v.Key, v => v.Value!));
                continue;
            }
            foreach (var (name, value) in values) xml.SetMetadata(edit.Type, edit.File, name, value);
        }
        var changes = new Changes();
        xml.Save(changes);
        await changes.Commit(async () =>
        {
            var after = await Evaluation.Read(solution, entry);
            foreach (var edit in edits.Where(e => !e.Forget))
            {
                var file = after.Files.FirstOrDefault(f => f.Kind == edit.Type && Solution.Paths.Equals(f.Path, edit.File))
                    ?? throw new InvalidOperationException(Rejected);
                foreach (var (name, value) in edit.Metadata ?? [])
                    if (Evaluated.Contains(name) && !(file.Metadata.GetValueOrDefault(name) ?? "").Equals(value ?? "", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException(Rejected);
            }
        });
        return new { success = true };
    }

    // AssemblyAttribute items written in the project file itself (unconditional ones).
    static object AssemblyAttributes(Solution solution, Request request)
    {
        var (_, project) = ProjectOf(solution, request);
        var root = XDocument.Load(Evaluation.EditTarget(project)).Root!;
        return root.Elements().Where(e => e.Name.LocalName == "ItemGroup" && e.Attribute("Condition") == null)
            .Elements().Where(e => e.Name.LocalName == "AssemblyAttribute" && e.Attribute("Condition") == null && e.Attribute("Include") != null)
            .Select(e => new
            {
                include = e.Attribute("Include")!.Value,
                metadata = e.Elements().GroupBy(m => m.Name.LocalName).ToDictionary(g => g.Key, g => g.Last().Value)
            }).ToList();
    }

    // Assembly Information of an SDK-style project: MSBuild properties (empty removes them) and AssemblyAttribute items
    // (Guid, ComVisible) given as metadata dictionaries (null removes the item).
    static async Task<object> AssemblyInfoSet(Solution solution, Request request)
    {
        var (entry, project) = ProjectOf(solution, request);
        var properties = request.Field<Dictionary<string, string?>>("properties") ?? [];
        var attributes = request.Field<Dictionary<string, Dictionary<string, string>?>>("attributes") ?? [];
        if (properties.Keys.FirstOrDefault(name => !AssemblyProperties.Contains(name)) is { } property)
            throw new ArgumentException(L.T("The MSBuild property name is invalid.") + " " + property);
        if (attributes.Keys.FirstOrDefault(name => !AssemblyAttributeTypes.Contains(name)) is { } attribute)
            throw new ArgumentException(L.T("This metadata is not supported.") + " " + attribute);
        var xml = new ProjectXml(Evaluation.EditTarget(project));
        foreach (var (name, value) in properties) xml.SetProperty(name, string.IsNullOrEmpty(value) ? null : value, null);
        foreach (var (include, metadata) in attributes) xml.SetIncludeItem("AssemblyAttribute", include, metadata);
        var changes = new Changes();
        xml.Save(changes);
        var expected = properties.Where(p => !string.IsNullOrEmpty(p.Value) && p.Value.IndexOfAny(['$', '%', '@']) < 0).ToList();
        await changes.Commit(async () =>
        {
            var after = await Evaluation.Read(solution, entry, extra: string.Join(';', properties.Keys));
            if (expected.Any(p => after.Properties.GetValueOrDefault(p.Key) != p.Value)) throw new InvalidOperationException(Rejected);
        });
        return new { success = true };
    }

    // Signing page: SignAssembly, AssemblyOriginatorKeyFile (relative to the project), DelaySign. `create` stages a new key
    // file in the project folder: the .snk bytes computed by the extension, or a password-protected .pfx generated here.
    static async Task<object> SigningSet(Solution solution, Request request)
    {
        var (entry, project) = ProjectOf(solution, request);
        var sign = request.Field<bool>("sign");
        var delay = request.Field<bool>("delaySign");
        var keyFile = request.OptionalText("keyFile");
        var create = request.Field<KeyCreation>("create");
        var directory = Path.GetDirectoryName(project)!;
        var changes = new Changes();
        if (create != null)
        {
            var target = Path.GetFullPath(create.File);
            if (!Solution.Paths.Equals(Path.GetDirectoryName(target), directory))
                throw new ArgumentException(L.T("Enter a simple name without reserved characters."));
            byte[] bytes;
            if (create.Base64 != null) bytes = Convert.FromBase64String(create.Base64);
            else if (!string.IsNullOrEmpty(create.Password)) bytes = NewPfx(Path.GetFileNameWithoutExtension(target), create.Password);
            else throw new ArgumentException(L.T("A password is required."));
            changes.Create(target, bytes);
            keyFile = target;
        }
        string? relative = null;
        if (!string.IsNullOrEmpty(keyFile))
        {
            relative = Path.GetRelativePath(directory, keyFile);
            if (relative.IndexOfAny([';', '%', '$', '@', '*', '?']) >= 0)
                throw new InvalidOperationException(L.T("The path \"{0}\" contains MSBuild special characters and cannot be written literally.", relative));
        }
        var xml = new ProjectXml(Evaluation.EditTarget(project));
        xml.SetProperty("SignAssembly", sign ? "true" : null, null);
        xml.SetProperty("AssemblyOriginatorKeyFile", relative, null);
        xml.SetProperty("DelaySign", delay ? "true" : null, null);
        xml.Save(changes);
        const string names = "SignAssembly;AssemblyOriginatorKeyFile;DelaySign";
        static bool True(Evaluation e, string name) => e.Properties.GetValueOrDefault(name)?.Equals("true", StringComparison.OrdinalIgnoreCase) == true;
        bool Done(Evaluation e) => True(e, "SignAssembly") == sign && True(e, "DelaySign") == delay;
        await changes.Commit(async () =>
        {
            var after = await Evaluation.Read(solution, entry, extra: names);
            if (sign && !True(after, "SignAssembly") || delay && !True(after, "DelaySign") ||
                relative != null && after.Properties.GetValueOrDefault("AssemblyOriginatorKeyFile") != relative)
                throw new InvalidOperationException(Rejected);
        });
        var evaluation = await Evaluation.Read(solution, entry, extra: names);
        // A value still on after removing the property comes from an import (Directory.Build.props): turn it off explicitly.
        if (!Done(evaluation))
        {
            var fix = new ProjectXml(Evaluation.EditTarget(project));
            if (!sign) fix.SetProperty("SignAssembly", "false", null);
            if (!delay) fix.SetProperty("DelaySign", "false", null);
            var again = new Changes();
            fix.Save(again);
            await again.Commit(async () =>
            {
                if (!Done(await Evaluation.Read(solution, entry, extra: names))) throw new InvalidOperationException(Rejected);
            });
        }
        // Like Visual Studio, a key file the project does not include yet (legacy projects) is added as a None item.
        if (keyFile != null && File.Exists(keyFile) && !evaluation.Files.Any(f => Solution.Paths.Equals(f.Path, keyFile)))
        {
            var add = new ProjectXml(Evaluation.EditTarget(project));
            add.Append("None", "Include", keyFile);
            var more = new Changes();
            add.Save(more);
            await more.Commit(async () =>
            {
                if (!(await Evaluation.Read(solution, entry)).Files.Any(f => Solution.Paths.Equals(f.Path, keyFile)))
                    throw new InvalidOperationException(Rejected);
            });
        }
        return new { success = true, keyFile };
    }

    // Self-signed RSA 2048 certificate with its private key, exported as PKCS#12 protected by `password`.
    static byte[] NewPfx(string name, string password)
    {
        using var rsa = RSA.Create(2048);
        var subject = new X500DistinguishedName("CN=" + name.Replace(",", "").Replace("=", "").Replace("\"", ""));
        var request = new CertificateRequest(subject, rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(100));
        return certificate.Export(X509ContentType.Pfx, password);
    }

    // RSA public key (big-endian modulus and exponent, base64) of a .pfx file.
    static object PfxKey(string file, string? password)
    {
        try
        {
            using var certificate = new X509Certificate2(file, password, X509KeyStorageFlags.EphemeralKeySet);
            using var rsa = certificate.GetRSAPublicKey() ?? throw new InvalidDataException(L.T("The key file does not contain an RSA key."));
            var parameters = rsa.ExportParameters(false);
            return new
            {
                modulus = Convert.ToBase64String(parameters.Modulus!),
                exponent = Convert.ToBase64String(parameters.Exponent!),
                subject = certificate.Subject,
                hasPrivateKey = certificate.HasPrivateKey
            };
        }
        catch (CryptographicException error)
        {
            throw new InvalidDataException(L.T("The key file cannot be opened: {0}", error.Message));
        }
    }
}
