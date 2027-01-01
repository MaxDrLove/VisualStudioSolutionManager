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
    // "windows" is a complete desktop application (main window, menu, accelerators, About box, string table and icons in
    // a resource script); "dll" has a precompiled header and a header exporting a function and a class.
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
        var upper = identifier.ToUpperInvariant();
        // The DLL uses a precompiled header (pch.h, created by pch.cpp), like the Visual Studio template.
        var precompiled = kind == "dll";
        var files = kind switch
        {
            "console" => new Dictionary<string, string>
            {
                ["main.cpp"] = "#include <iostream>\r\n\r\nint main()\r\n{\r\n    std::cout << \"Hello World!\\n\";\r\n}\r\n"
            },
            "windows" => WindowsDesktopSources(name, upper),
            "dll" => DllSources(name, identifier, upper),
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
        // Resources of the Windows Desktop Application: the resource script (UTF-16 like Visual Studio's) and the icons.
        var resources = kind == "windows" ? new Dictionary<string, byte[]>
        {
            [$"{name}.rc"] = [.. Encoding.Unicode.Preamble, .. Encoding.Unicode.GetBytes(WindowsDesktopResources(name, upper))],
            [$"{name}.ico"] = Icon(48, 32, 16),
            ["small.ico"] = Icon(16, 32)
        } : new Dictionary<string, byte[]>();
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
            if (precompiled) xml.Append("      <PrecompiledHeader>Use</PrecompiledHeader>\r\n      <PrecompiledHeaderFile>pch.h</PrecompiledHeaderFile>\r\n");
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
        var scripts = resources.Keys.Where(f => f.EndsWith(".rc")).ToList();
        var images = resources.Keys.Where(f => f.EndsWith(".ico")).ToList();
        if (sources.Count > 0)
            xml.Append("  <ItemGroup>\r\n" + string.Concat(sources.Select(s => precompiled && s == "pch.cpp"
                ? $"    <ClCompile Include=\"{s}\">\r\n      <PrecompiledHeader>Create</PrecompiledHeader>\r\n    </ClCompile>\r\n"
                : $"    <ClCompile Include=\"{s}\" />\r\n")) + "  </ItemGroup>\r\n");
        if (headers.Count > 0)
            xml.Append("  <ItemGroup>\r\n" + string.Concat(headers.Select(s => $"    <ClInclude Include=\"{s}\" />\r\n")) + "  </ItemGroup>\r\n");
        if (scripts.Count > 0)
            xml.Append("  <ItemGroup>\r\n" + string.Concat(scripts.Select(s => $"    <ResourceCompile Include=\"{s}\" />\r\n")) + "  </ItemGroup>\r\n");
        if (images.Count > 0)
            xml.Append("  <ItemGroup>\r\n" + string.Concat(images.Select(s => $"    <Image Include=\"{s}\" />\r\n")) + "  </ItemGroup>\r\n");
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
        if (scripts.Count > 0)
            filters.Append("  <ItemGroup>\r\n" + string.Concat(scripts.Select(s =>
                $"    <ResourceCompile Include=\"{s}\">\r\n      <Filter>Resource Files</Filter>\r\n    </ResourceCompile>\r\n")) + "  </ItemGroup>\r\n");
        if (images.Count > 0)
            filters.Append("  <ItemGroup>\r\n" + string.Concat(images.Select(s =>
                $"    <Image Include=\"{s}\">\r\n      <Filter>Resource Files</Filter>\r\n    </Image>\r\n")) + "  </ItemGroup>\r\n");
        filters.Append("</Project>");

        var changes = new Changes();
        var missing = new Stack<string>();
        for (var current = directory; !Directory.Exists(current); current = Path.GetDirectoryName(current)!) missing.Push(current);
        while (missing.TryPop(out var current)) changes.CreateDirectory(current);
        var bom = Encoding.UTF8.Preamble.ToArray();
        changes.Create(file, [.. bom, .. Encoding.UTF8.GetBytes(xml.ToString())]);
        changes.Create(file + ".filters", [.. bom, .. Encoding.UTF8.GetBytes(filters.ToString())]);
        foreach (var (source, content) in files) changes.Create(Path.Combine(directory, source), Encoding.UTF8.GetBytes(content));
        foreach (var (resource, content) in resources) changes.Create(Path.Combine(directory, resource), content);
        await changes.Commit();
        return new { path = file, toolset, platforms };
    }

    // C/C++ identifier derived from the project name (RootNamespace, DLL export macro).
    public static string Identifier(string name)
    {
        var value = new string(name.Select(c => char.IsLetterOrDigit(c) || c == '_' ? c : '_').ToArray());
        return value.Length == 0 || char.IsDigit(value[0]) ? "_" + value : value;
    }

    // A project named like a fixed file of its template ("pch", "framework"...) would overwrite that file.
    static void CheckFileNames(string name, params string[] fixedNames)
    {
        if (fixedNames.Contains(name, StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException(L.T("\"{0}\" is the name of a file of this template: choose another project name.", name));
    }

    // Windows Desktop Application, like the Visual Studio template: a main window with a menu (File > Exit, Help >
    // About), keyboard accelerators, an About box, a string table and icons, in a resource script compiled by rc.exe.
    static Dictionary<string, string> WindowsDesktopSources(string name, string upper)
    {
        CheckFileNames(name, "framework", "targetver", "Resource", "small");
        return new()
        {
            ["framework.h"] = """
                // framework.h: Windows and C runtime headers used by the application.
                #pragma once

                #include "targetver.h"
                #define WIN32_LEAN_AND_MEAN // Exclude rarely used parts of the Windows headers
                #include <windows.h>
                #include <stdlib.h>
                #include <malloc.h>
                #include <memory.h>
                #include <tchar.h>

                """.ReplaceLineEndings("\r\n"),
            ["targetver.h"] = """
                #pragma once

                // SDKDDKVer.h targets the newest Windows version of the Windows SDK. To support an older version of Windows,
                // include WinSDKVer.h and define _WIN32_WINNT to that version before including SDKDDKVer.h.
                #include <SDKDDKVer.h>

                """.ReplaceLineEndings("\r\n"),
            ["Resource.h"] = $$$"""
                //{{NO_DEPENDENCIES}}
                // Microsoft Visual C++ generated include file.
                // Used by {{{name}}}.rc

                #define IDS_APP_TITLE           103
                #define IDR_MAINFRAME           128
                #define IDD_{{{upper}}}_DIALOG  102
                #define IDD_ABOUTBOX            103
                #define IDM_ABOUT               104
                #define IDM_EXIT                105
                #define IDI_{{{upper}}}         107
                #define IDI_SMALL               108
                #define IDC_{{{upper}}}         109
                #define IDC_MYICON              2
                #ifndef IDC_STATIC
                #define IDC_STATIC              -1
                #endif

                // Next default values for new objects
                #ifdef APSTUDIO_INVOKED
                #ifndef APSTUDIO_READONLY_SYMBOLS
                #define _APS_NO_MFC                 130
                #define _APS_NEXT_RESOURCE_VALUE    129
                #define _APS_NEXT_COMMAND_VALUE     32771
                #define _APS_NEXT_CONTROL_VALUE     1000
                #define _APS_NEXT_SYMED_VALUE       110
                #endif
                #endif

                """.ReplaceLineEndings("\r\n"),
            [$"{name}.h"] = "#pragma once\r\n\r\n#include \"Resource.h\"\r\n",
            [$"{name}.cpp"] = $$$"""
                // {{{name}}}.cpp: entry point and main window of the application.

                #include "framework.h"
                #include "{{{name}}}.h"

                constexpr int MaxLoadString = 100;

                HINSTANCE hInst;                    // Current instance
                WCHAR szTitle[MaxLoadString];       // Title bar text
                WCHAR szWindowClass[MaxLoadString]; // Class name of the main window

                ATOM RegisterMainWindowClass(HINSTANCE hInstance);
                BOOL InitInstance(HINSTANCE hInstance, int nCmdShow);
                LRESULT CALLBACK WndProc(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);
                INT_PTR CALLBACK About(HWND hDlg, UINT message, WPARAM wParam, LPARAM lParam);

                int APIENTRY wWinMain(_In_ HINSTANCE hInstance, _In_opt_ HINSTANCE hPrevInstance, _In_ LPWSTR lpCmdLine, _In_ int nCmdShow)
                {
                    UNREFERENCED_PARAMETER(hPrevInstance);
                    UNREFERENCED_PARAMETER(lpCmdLine);

                    LoadStringW(hInstance, IDS_APP_TITLE, szTitle, MaxLoadString);
                    LoadStringW(hInstance, IDC_{{{upper}}}, szWindowClass, MaxLoadString);
                    RegisterMainWindowClass(hInstance);
                    if (!InitInstance(hInstance, nCmdShow))
                        return FALSE;

                    HACCEL hAccelTable = LoadAccelerators(hInstance, MAKEINTRESOURCE(IDC_{{{upper}}}));
                    MSG msg;
                    while (GetMessage(&msg, nullptr, 0, 0))
                    {
                        if (!TranslateAccelerator(msg.hwnd, hAccelTable, &msg))
                        {
                            TranslateMessage(&msg);
                            DispatchMessage(&msg);
                        }
                    }
                    return (int)msg.wParam;
                }

                // Registers the class of the main window: its icons, menu and window procedure.
                ATOM RegisterMainWindowClass(HINSTANCE hInstance)
                {
                    WNDCLASSEXW wcex{};
                    wcex.cbSize = sizeof(WNDCLASSEX);
                    wcex.style = CS_HREDRAW | CS_VREDRAW;
                    wcex.lpfnWndProc = WndProc;
                    wcex.hInstance = hInstance;
                    wcex.hIcon = LoadIcon(hInstance, MAKEINTRESOURCE(IDI_{{{upper}}}));
                    wcex.hCursor = LoadCursor(nullptr, IDC_ARROW);
                    wcex.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
                    wcex.lpszMenuName = MAKEINTRESOURCEW(IDC_{{{upper}}});
                    wcex.lpszClassName = szWindowClass;
                    wcex.hIconSm = LoadIcon(hInstance, MAKEINTRESOURCE(IDI_SMALL));
                    return RegisterClassExW(&wcex);
                }

                // Creates and shows the main window.
                BOOL InitInstance(HINSTANCE hInstance, int nCmdShow)
                {
                    hInst = hInstance;
                    HWND hWnd = CreateWindowW(szWindowClass, szTitle, WS_OVERLAPPEDWINDOW,
                        CW_USEDEFAULT, 0, CW_USEDEFAULT, 0, nullptr, nullptr, hInstance, nullptr);
                    if (!hWnd)
                        return FALSE;
                    ShowWindow(hWnd, nCmdShow);
                    UpdateWindow(hWnd);
                    return TRUE;
                }

                // Messages of the main window: menu commands (WM_COMMAND), painting (WM_PAINT) and closing (WM_DESTROY).
                LRESULT CALLBACK WndProc(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam)
                {
                    switch (message)
                    {
                    case WM_COMMAND:
                        switch (LOWORD(wParam))
                        {
                        case IDM_ABOUT:
                            DialogBox(hInst, MAKEINTRESOURCE(IDD_ABOUTBOX), hWnd, About);
                            break;
                        case IDM_EXIT:
                            DestroyWindow(hWnd);
                            break;
                        default:
                            return DefWindowProc(hWnd, message, wParam, lParam);
                        }
                        break;
                    case WM_PAINT:
                        {
                            PAINTSTRUCT ps;
                            HDC hdc = BeginPaint(hWnd, &ps);
                            RECT rect;
                            GetClientRect(hWnd, &rect);
                            DrawTextW(hdc, L"Hello, Windows desktop!", -1, &rect, DT_SINGLELINE | DT_CENTER | DT_VCENTER);
                            EndPaint(hWnd, &ps);
                        }
                        break;
                    case WM_DESTROY:
                        PostQuitMessage(0);
                        break;
                    default:
                        return DefWindowProc(hWnd, message, wParam, lParam);
                    }
                    return 0;
                }

                // Messages of the About box.
                INT_PTR CALLBACK About(HWND hDlg, UINT message, WPARAM wParam, LPARAM lParam)
                {
                    UNREFERENCED_PARAMETER(lParam);
                    switch (message)
                    {
                    case WM_INITDIALOG:
                        return (INT_PTR)TRUE;
                    case WM_COMMAND:
                        if (LOWORD(wParam) == IDOK || LOWORD(wParam) == IDCANCEL)
                        {
                            EndDialog(hDlg, LOWORD(wParam));
                            return (INT_PTR)TRUE;
                        }
                        break;
                    }
                    return (INT_PTR)FALSE;
                }

                """.ReplaceLineEndings("\r\n")
        };
    }

    // Resource script of the Windows Desktop Application (written in UTF-16 like Visual Studio's resource editor).
    static string WindowsDesktopResources(string name, string upper) => $$$"""
        // Microsoft Visual C++ generated resource script.
        //
        #include "Resource.h"

        #define APSTUDIO_READONLY_SYMBOLS
        /////////////////////////////////////////////////////////////////////////////
        //
        // Generated from the TEXTINCLUDE resource.
        //
        #ifndef APSTUDIO_INVOKED
        #include "targetver.h"
        #endif
        #define APSTUDIO_HIDDEN_SYMBOLS
        #include "windows.h"
        #undef APSTUDIO_HIDDEN_SYMBOLS

        /////////////////////////////////////////////////////////////////////////////
        #undef APSTUDIO_READONLY_SYMBOLS

        #if !defined(AFX_RESOURCE_DLL) || defined(AFX_TARG_ENU)
        LANGUAGE LANG_ENGLISH, SUBLANG_ENGLISH_US

        /////////////////////////////////////////////////////////////////////////////
        //
        // Icon
        //
        // The icon with the lowest ID comes first: Windows uses it as the application icon.

        IDI_{{{upper}}}         ICON         "{{{name}}}.ico"
        IDI_SMALL               ICON         "small.ico"

        /////////////////////////////////////////////////////////////////////////////
        //
        // Menu
        //

        IDC_{{{upper}}} MENU
        BEGIN
            POPUP "&File"
            BEGIN
                MENUITEM "E&xit",                       IDM_EXIT
            END
            POPUP "&Help"
            BEGIN
                MENUITEM "&About ...",                  IDM_ABOUT
            END
        END

        /////////////////////////////////////////////////////////////////////////////
        //
        // Accelerator
        //

        IDC_{{{upper}}} ACCELERATORS
        BEGIN
            "?",            IDM_ABOUT,              ASCII,  ALT
            "/",            IDM_ABOUT,              ASCII,  ALT
        END

        /////////////////////////////////////////////////////////////////////////////
        //
        // Dialog
        //

        IDD_ABOUTBOX DIALOGEX 0, 0, 170, 62
        STYLE DS_SETFONT | DS_MODALFRAME | DS_FIXEDSYS | WS_POPUP | WS_CAPTION | WS_SYSMENU
        CAPTION "About {{{name}}}"
        FONT 8, "MS Shell Dlg"
        BEGIN
            ICON            IDI_{{{upper}}},IDC_STATIC,14,14,21,20
            LTEXT           "{{{name}}}, Version 1.0",IDC_STATIC,42,14,114,8,SS_NOPREFIX
            LTEXT           "Copyright (C) {{{DateTime.Now.Year}}}",IDC_STATIC,42,26,114,8
            DEFPUSHBUTTON   "OK",IDOK,113,41,50,14,WS_GROUP
        END

        #ifdef APSTUDIO_INVOKED
        /////////////////////////////////////////////////////////////////////////////
        //
        // TEXTINCLUDE
        //

        1 TEXTINCLUDE
        BEGIN
            "Resource.h\0"
        END

        2 TEXTINCLUDE
        BEGIN
            "#ifndef APSTUDIO_INVOKED\r\n"
            "#include ""targetver.h""\r\n"
            "#endif\r\n"
            "#define APSTUDIO_HIDDEN_SYMBOLS\r\n"
            "#include ""windows.h""\r\n"
            "#undef APSTUDIO_HIDDEN_SYMBOLS\r\n"
            "\0"
        END

        3 TEXTINCLUDE
        BEGIN
            "\r\n"
            "\0"
        END

        #endif    // APSTUDIO_INVOKED

        /////////////////////////////////////////////////////////////////////////////
        //
        // String Table
        //

        STRINGTABLE
        BEGIN
            IDC_{{{upper}}}     "{{{upper}}}"
            IDS_APP_TITLE       "{{{name}}}"
        END

        #endif
        /////////////////////////////////////////////////////////////////////////////

        """.ReplaceLineEndings("\r\n");

    // Dynamic-Link Library: the files of the Visual Studio template (precompiled header, DllMain) and a header exporting
    // a function and a class, as Visual Studio's "Export Symbols" option does.
    static Dictionary<string, string> DllSources(string name, string identifier, string upper)
    {
        CheckFileNames(name, "framework", "pch", "dllmain");
        return new()
        {
            ["framework.h"] = """
                #pragma once

                #define WIN32_LEAN_AND_MEAN // Exclude rarely used parts of the Windows headers
                #include <windows.h>

                """.ReplaceLineEndings("\r\n"),
            ["pch.h"] = """
                // pch.h: precompiled header. The headers included here are compiled once, by pch.cpp, and reused by every
                // source file, which includes pch.h first: add the headers that rarely change.

                #ifndef PCH_H
                #define PCH_H

                #include "framework.h"

                #endif // PCH_H

                """.ReplaceLineEndings("\r\n"),
            ["pch.cpp"] = """
                // pch.cpp: creates the precompiled header (/Yc).

                #include "pch.h"

                """.ReplaceLineEndings("\r\n"),
            ["dllmain.cpp"] = """
                // dllmain.cpp: entry point of the DLL.
                #include "pch.h"

                BOOL APIENTRY DllMain(HMODULE hModule, DWORD ul_reason_for_call, LPVOID lpReserved)
                {
                    UNREFERENCED_PARAMETER(hModule);
                    UNREFERENCED_PARAMETER(lpReserved);
                    switch (ul_reason_for_call)
                    {
                    case DLL_PROCESS_ATTACH:
                    case DLL_THREAD_ATTACH:
                    case DLL_THREAD_DETACH:
                    case DLL_PROCESS_DETACH:
                        break;
                    }
                    return TRUE;
                }

                """.ReplaceLineEndings("\r\n"),
            [$"{name}.h"] = $$$"""
                #pragma once

                // {{{upper}}}_EXPORTS is defined when the DLL is built (C/C++ > Preprocessor): {{{upper}}}_API exports the
                // declarations below. Projects using the DLL include this header without defining it, which imports them, and
                // link with {{{name}}}.lib.
                #ifdef {{{upper}}}_EXPORTS
                #define {{{upper}}}_API __declspec(dllexport)
                #else
                #define {{{upper}}}_API __declspec(dllimport)
                #endif

                // Function exported with C linkage: its name is not decorated, so C, C++ and .NET (P/Invoke) callers find it as is.
                extern "C" {{{upper}}}_API int {{{identifier}}}_Add(int left, int right);

                // Class exported with its members.
                class {{{upper}}}_API C{{{identifier}}}
                {
                public:
                    C{{{identifier}}}();
                    int Value() const;

                private:
                    int value;
                };

                """.ReplaceLineEndings("\r\n"),
            [$"{name}.cpp"] = $$$"""
                // {{{name}}}.cpp: functions and classes exported by the DLL.
                #include "pch.h"
                #include "{{{name}}}.h"

                int {{{identifier}}}_Add(int left, int right)
                {
                    return left + right;
                }

                C{{{identifier}}}::C{{{identifier}}}() : value(42)
                {
                }

                int C{{{identifier}}}::Value() const
                {
                    return value;
                }

                """.ReplaceLineEndings("\r\n")
        };
    }

    // Application icon: a window (blue title bar, white client area, dark border) drawn at each size as a 32-bit image
    // with alpha, in the .ico format (directory, then a BITMAPINFOHEADER, the bottom-up BGRA pixels and the AND mask).
    static byte[] Icon(params int[] sizes)
    {
        var images = sizes.Select(size =>
        {
            using var image = new MemoryStream();
            using var writer = new BinaryWriter(image);
            writer.Write(40);
            writer.Write(size);
            writer.Write(size * 2);
            writer.Write((short)1);
            writer.Write((short)32);
            for (var i = 0; i < 6; i++) writer.Write(0);
            var margin = Math.Max(1, size / 16);
            var bar = margin + Math.Max(3, size / 5);
            for (var y = size - 1; y >= 0; y--)
                for (var x = 0; x < size; x++)
                {
                    var outside = x < margin || y < margin || x >= size - margin || y >= size - margin;
                    var border = x == margin || y == margin || x == size - margin - 1 || y == size - margin - 1;
                    var (b, g, r) = border ? (0x40, 0x40, 0x40) : y < bar ? (0xD7, 0x78, 0x00) : (0xFF, 0xFF, 0xFF);
                    writer.Write(outside ? new byte[4] : new[] { (byte)b, (byte)g, (byte)r, (byte)0xFF });
                }
            writer.Write(new byte[(size + 31) / 32 * 4 * size]);
            writer.Flush();
            return image.ToArray();
        }).ToList();
        using var stream = new MemoryStream();
        using var icon = new BinaryWriter(stream);
        icon.Write((short)0);
        icon.Write((short)1);
        icon.Write((short)sizes.Length);
        var offset = 6 + 16 * sizes.Length;
        for (var i = 0; i < sizes.Length; i++)
        {
            icon.Write((byte)(sizes[i] % 256));
            icon.Write((byte)(sizes[i] % 256));
            icon.Write((short)0);
            icon.Write((short)1);
            icon.Write((short)32);
            icon.Write(images[i].Length);
            icon.Write(offset);
            offset += images[i].Length;
        }
        foreach (var image in images) icon.Write(image);
        icon.Flush();
        return stream.ToArray();
    }
}
