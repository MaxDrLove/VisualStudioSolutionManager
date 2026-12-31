using System.Text;

static class Templates
{
    // Default filters of the Visual Studio C++ templates (names stay in English, as Visual Studio writes them).
    static readonly (string Name, string Extensions)[] Filters = [
        ("Source Files", "cpp;c;cc;cxx;c++;cppm;ixx;def;odl;idl;hpj;bat;asm;asmx"),
        ("Header Files", "h;hh;hpp;hxx;h++;hm;inl;inc;ipp;xsd"),
        ("Resource Files", "rc;ico;cur;bmp;dlg;rc2;rct;bin;rgs;gif;jpg;jpeg;jpe;resx;tiff;tif;png;wav;mfcribbon-ms")
    ];

    // Creates a C++ project like the Visual Studio templates (kind: console, windows, dll, static, test or empty) for the
    // requested platforms (default: all installed) and toolset (default: newest), with Debug and Release configurations.
    // "test" is the Native Unit Test Project: a DLL of CppUnitTest tests, with the include and library folders of the
    // Microsoft C++ unit test framework that Visual Studio installs with its C++ workload.
    // The .vcxproj, its .filters file and the starter sources are written in a single transaction.
    public static async Task<object> CreateCppProject(Request request)
    {
        var file = Path.GetFullPath(request.File ?? throw new ArgumentException(L.T("The project path is missing.")));
        var name = Path.GetFileNameWithoutExtension(file);
        if (!file.EndsWith(".vcxproj", StringComparison.OrdinalIgnoreCase) || name.Length == 0 ||
            name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.IndexOfAny([';', '%', '$', '@', '\'', '"']) >= 0)
            throw new ArgumentException(L.T("The C++ project name is invalid."));
        var directory = Path.GetDirectoryName(file)!;
        if (Directory.Exists(directory) && Directory.EnumerateFileSystemEntries(directory).Any())
            throw new IOException(L.T("The project folder \"{0}\" is not empty.", directory));
        var tools = (await Tools.CppToolsets()) as CppTools ?? throw new InvalidOperationException(L.T("The C++ build tools cannot be found."));
        var toolset = request.Value ?? tools.Toolsets.FirstOrDefault()
            ?? throw new InvalidOperationException(L.T("No C++ platform toolset ({0} or later) is installed.", "v143"));
        var platforms = request.Projects is { Length: > 0 } wanted ? wanted : tools.Platforms;
        if (platforms.Length == 0) throw new InvalidOperationException(L.T("No C++ platform is installed."));
        var kind = request.Kind ?? "console";
        var (type, subsystem, defines) = kind switch
        {
            "console" or "empty" => ("Application", "Console", "_CONSOLE"),
            "windows" => ("Application", "Windows", "_WINDOWS"),
            "dll" => ("DynamicLibrary", "Windows", $"_WINDOWS;_USRDLL;{Identifier(name).ToUpperInvariant()}_EXPORTS"),
            "static" => ("StaticLibrary", "", "_LIB"),
            "test" => ("DynamicLibrary", "Windows", ""),
            _ => throw new ArgumentException(L.T("The C++ project type is not recognized."))
        };
        var test = kind == "test";
        var identifier = Identifier(name);
        var files = kind switch
        {
            "console" => new Dictionary<string, string>
            {
                ["main.cpp"] = "#include <iostream>\r\n\r\nint main()\r\n{\r\n    std::cout << \"Hello World!\\n\";\r\n}\r\n"
            },
            "windows" => new()
            {
                ["main.cpp"] = "#include <windows.h>\r\n\r\nint WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int)\r\n{\r\n" +
                    "    MessageBoxW(nullptr, L\"Hello World!\", L\"" + name + "\", MB_OK);\r\n    return 0;\r\n}\r\n"
            },
            "dll" => new()
            {
                ["dllmain.cpp"] = "#include <windows.h>\r\n\r\nBOOL APIENTRY DllMain(HMODULE, DWORD, LPVOID)\r\n{\r\n    return TRUE;\r\n}\r\n"
            },
            "static" => new()
            {
                [$"{name}.h"] = "#pragma once\r\n\r\nint add(int left, int right);\r\n",
                [$"{name}.cpp"] = $"#include \"{name}.h\"\r\n\r\nint add(int left, int right)\r\n{{\r\n    return left + right;\r\n}}\r\n"
            },
            "test" => new()
            {
                [$"{name}.cpp"] = "#include \"CppUnitTest.h\"\r\n\r\nusing namespace Microsoft::VisualStudio::CppUnitTestFramework;\r\n\r\n" +
                    $"namespace {identifier}\r\n{{\r\n    TEST_CLASS({identifier})\r\n    {{\r\n    public:\r\n\r\n" +
                    "        TEST_METHOD(TestMethod1)\r\n        {\r\n        }\r\n    };\r\n}\r\n"
            },
            _ => new Dictionary<string, string>()
        };
        var configurations = new[] { "Debug", "Release" }.SelectMany(c => platforms.Select(p => (Configuration: c, Platform: p))).ToList();
        string Condition((string Configuration, string Platform) c) => $"'$(Configuration)|$(Platform)'=='{c.Configuration}|{c.Platform}'";
        var xml = new StringBuilder();
        xml.Append("<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n");
        xml.Append("<Project DefaultTargets=\"Build\" xmlns=\"http://schemas.microsoft.com/developer/msbuild/2003\">\r\n");
        xml.Append("  <ItemGroup Label=\"ProjectConfigurations\">\r\n");
        foreach (var c in configurations)
            xml.Append($"    <ProjectConfiguration Include=\"{c.Configuration}|{c.Platform}\">\r\n      <Configuration>{c.Configuration}</Configuration>\r\n" +
                $"      <Platform>{c.Platform}</Platform>\r\n    </ProjectConfiguration>\r\n");
        xml.Append("  </ItemGroup>\r\n  <PropertyGroup Label=\"Globals\">\r\n    <VCProjectVersion>17.0</VCProjectVersion>\r\n");
        xml.Append($"    <Keyword>Win32Proj</Keyword>\r\n    <ProjectGuid>{Guid.NewGuid().ToString("B").ToUpperInvariant()}</ProjectGuid>\r\n");
        xml.Append($"    <RootNamespace>{identifier}</RootNamespace>\r\n    <WindowsTargetPlatformVersion>10.0</WindowsTargetPlatformVersion>\r\n");
        if (test) xml.Append("    <ProjectSubType>NativeUnitTestProject</ProjectSubType>\r\n");
        xml.Append("  </PropertyGroup>\r\n  <Import Project=\"$(VCTargetsPath)\\Microsoft.Cpp.Default.props\" />\r\n");
        foreach (var c in configurations)
        {
            var debug = c.Configuration == "Debug";
            xml.Append($"  <PropertyGroup Condition=\"{Condition(c)}\" Label=\"Configuration\">\r\n");
            xml.Append($"    <ConfigurationType>{type}</ConfigurationType>\r\n    <UseDebugLibraries>{(debug ? "true" : "false")}</UseDebugLibraries>\r\n");
            xml.Append($"    <PlatformToolset>{toolset}</PlatformToolset>\r\n");
            if (!debug) xml.Append("    <WholeProgramOptimization>true</WholeProgramOptimization>\r\n");
            xml.Append("    <CharacterSet>Unicode</CharacterSet>\r\n  </PropertyGroup>\r\n");
        }
        xml.Append("  <Import Project=\"$(VCTargetsPath)\\Microsoft.Cpp.props\" />\r\n  <ImportGroup Label=\"ExtensionSettings\">\r\n  </ImportGroup>\r\n");
        xml.Append("  <ImportGroup Label=\"Shared\">\r\n  </ImportGroup>\r\n");
        foreach (var c in configurations)
            xml.Append($"  <ImportGroup Label=\"PropertySheets\" Condition=\"{Condition(c)}\">\r\n" +
                "    <Import Project=\"$(UserRootDir)\\Microsoft.Cpp.$(Platform).user.props\" Condition=\"exists('$(UserRootDir)\\Microsoft.Cpp.$(Platform).user.props')\" Label=\"LocalAppDataPlatform\" />\r\n" +
                "  </ImportGroup>\r\n");
        xml.Append("  <PropertyGroup Label=\"UserMacros\" />\r\n");
        foreach (var c in configurations)
        {
            var debug = c.Configuration == "Debug";
            var win32 = c.Platform == "Win32" ? "WIN32;" : "";
            xml.Append($"  <ItemDefinitionGroup Condition=\"{Condition(c)}\">\r\n    <ClCompile>\r\n      <WarningLevel>Level3</WarningLevel>\r\n");
            if (!debug) xml.Append("      <FunctionLevelLinking>true</FunctionLevelLinking>\r\n      <IntrinsicFunctions>true</IntrinsicFunctions>\r\n");
            xml.Append("      <SDLCheck>true</SDLCheck>\r\n");
            xml.Append($"      <PreprocessorDefinitions>{win32}{(debug ? "_DEBUG" : "NDEBUG")};{(defines.Length > 0 ? defines + ";" : "")}%(PreprocessorDefinitions)</PreprocessorDefinitions>\r\n");
            if (test)
                xml.Append("      <AdditionalIncludeDirectories>$(VCInstallDir)Auxiliary\\VS\\UnitTest\\include;%(AdditionalIncludeDirectories)</AdditionalIncludeDirectories>\r\n" +
                    "      <UseFullPaths>true</UseFullPaths>\r\n");
            xml.Append("      <ConformanceMode>true</ConformanceMode>\r\n      <LanguageStandard>stdcpp20</LanguageStandard>\r\n    </ClCompile>\r\n");
            if (subsystem.Length > 0)
            {
                xml.Append($"    <Link>\r\n      <SubSystem>{subsystem}</SubSystem>\r\n");
                if (test) xml.Append("      <AdditionalLibraryDirectories>$(VCInstallDir)Auxiliary\\VS\\UnitTest\\lib;%(AdditionalLibraryDirectories)</AdditionalLibraryDirectories>\r\n");
                if (!debug) xml.Append("      <EnableCOMDATFolding>true</EnableCOMDATFolding>\r\n      <OptimizeReferences>true</OptimizeReferences>\r\n");
                xml.Append("      <GenerateDebugInformation>true</GenerateDebugInformation>\r\n    </Link>\r\n");
            }
            xml.Append("  </ItemDefinitionGroup>\r\n");
        }
        var sources = files.Keys.Where(f => !f.EndsWith(".h")).ToList();
        var headers = files.Keys.Where(f => f.EndsWith(".h")).ToList();
        if (sources.Count > 0)
            xml.Append("  <ItemGroup>\r\n" + string.Concat(sources.Select(s => $"    <ClCompile Include=\"{s}\" />\r\n")) + "  </ItemGroup>\r\n");
        if (headers.Count > 0)
            xml.Append("  <ItemGroup>\r\n" + string.Concat(headers.Select(s => $"    <ClInclude Include=\"{s}\" />\r\n")) + "  </ItemGroup>\r\n");
        xml.Append("  <Import Project=\"$(VCTargetsPath)\\Microsoft.Cpp.targets\" />\r\n  <ImportGroup Label=\"ExtensionTargets\">\r\n  </ImportGroup>\r\n</Project>");

        var filters = new StringBuilder();
        filters.Append("<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<Project ToolsVersion=\"4.0\" xmlns=\"http://schemas.microsoft.com/developer/msbuild/2003\">\r\n  <ItemGroup>\r\n");
        foreach (var (filter, extensions) in Filters)
            filters.Append($"    <Filter Include=\"{filter}\">\r\n      <UniqueIdentifier>{Guid.NewGuid():B}</UniqueIdentifier>\r\n" +
                $"      <Extensions>{extensions}</Extensions>\r\n    </Filter>\r\n");
        filters.Append("  </ItemGroup>\r\n");
        if (sources.Count > 0)
            filters.Append("  <ItemGroup>\r\n" + string.Concat(sources.Select(s =>
                $"    <ClCompile Include=\"{s}\">\r\n      <Filter>Source Files</Filter>\r\n    </ClCompile>\r\n")) + "  </ItemGroup>\r\n");
        if (headers.Count > 0)
            filters.Append("  <ItemGroup>\r\n" + string.Concat(headers.Select(s =>
                $"    <ClInclude Include=\"{s}\">\r\n      <Filter>Header Files</Filter>\r\n    </ClInclude>\r\n")) + "  </ItemGroup>\r\n");
        filters.Append("</Project>");

        var changes = new Changes();
        var missing = new Stack<string>();
        for (var current = directory; !Directory.Exists(current); current = Path.GetDirectoryName(current)!) missing.Push(current);
        while (missing.TryPop(out var current)) changes.CreateDirectory(current);
        var bom = Encoding.UTF8.Preamble.ToArray();
        changes.Create(file, [.. bom, .. Encoding.UTF8.GetBytes(xml.ToString())]);
        changes.Create(file + ".filters", [.. bom, .. Encoding.UTF8.GetBytes(filters.ToString())]);
        foreach (var (source, content) in files) changes.Create(Path.Combine(directory, source), Encoding.UTF8.GetBytes(content));
        await changes.Commit();
        return new { path = file, toolset, platforms };
    }

    // C/C++ identifier derived from the project name (RootNamespace, DLL export macro).
    public static string Identifier(string name)
    {
        var value = new string(name.Select(c => char.IsLetterOrDigit(c) || c == '_' ? c : '_').ToArray());
        return value.Length == 0 || char.IsDigit(value[0]) ? "_" + value : value;
    }
}
