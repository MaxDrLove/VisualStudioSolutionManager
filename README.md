<p align="center">
  <img src="media/banner.png" alt="MS Solution Manager — the Visual Studio Solution Explorer, inside VS Code" width="100%">
</p>

<p align="center">
  <a href="https://github.com/MaxDrLove/VisualStudioSolutionManager/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/MaxDrLove/VisualStudioSolutionManager?label=release&color=8b5cf6"></a>
  <a href="https://github.com/MaxDrLove/VisualStudioSolutionManager/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/MaxDrLove/VisualStudioSolutionManager/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="VS Code 1.85+" src="https://img.shields.io/badge/VS%20Code-1.85%2B-007ACC?logo=visualstudiocode&logoColor=white">
  <img alt="Visual Studio 2019 | 2022 | 2026" src="https://img.shields.io/badge/Visual%20Studio-2019%20%7C%202022%20%7C%202026-5C2D91?logo=visualstudio&logoColor=white">
  <img alt=".NET 8+" src="https://img.shields.io/badge/.NET-8%2B-512BD4?logo=dotnet&logoColor=white">
  <img alt="C# | VB | F# | C++" src="https://img.shields.io/badge/C%23%20%7C%20VB%20%7C%20F%23%20%7C%20C%2B%2B-projects-ec4899">
  <img alt="Languages: EN | FR | DE | IT | JA" src="https://img.shields.io/badge/languages-EN%20%7C%20FR%20%7C%20DE%20%7C%20IT%20%7C%20JA-0ea5e9">
  <img alt="Windows | Linux | macOS" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-64748b">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-22c55e"></a>
</p>

<h3 align="center">Open a Visual Studio solution in VS Code, browse every project, change its structure, build, debug and test it —<br>without converting or damaging a single file.</h3>

<p align="center">
  <b>MS Solution Manager</b> brings the Solution Explorer of <b>Microsoft Visual Studio 2026</b> (and 2022 / 2019) to VS Code:<br>
  <code>.sln</code> · <code>.slnx</code> · <code>.slnf</code> · <code>.csproj</code> · <code>.vbproj</code> · <code>.fsproj</code> · <code>.vcxproj</code> · <code>.shproj</code> · <code>.sqlproj</code> · <code>.esproj</code>, evaluated by the real MSBuild.
</p>

<p align="center">
  <a href="#get-started"><b>Get started</b></a> ·
  <a href="#whats-new"><b>What's new</b></a> ·
  <a href="#visual-studio-parity"><b>Visual Studio parity</b></a> ·
  <a href="#features-in-detail"><b>Features</b></a> ·
  <a href="#troubleshooting"><b>Troubleshooting</b></a> ·
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

<p align="center">
  <img src="media/screenshots/explorer.png" alt="Solution Explorer with C#, F#, VB, C++ and test projects" width="92%">
</p>

## Why MS Solution Manager?

- **Your solutions stay Visual Studio solutions.** Nothing to import or convert: solutions and projects are read and written with the libraries of Visual Studio itself ([`SolutionPersistence`](https://github.com/microsoft/vs-solutionpersistence), MSBuild), so the same files keep working in Visual Studio for the rest of the team.
- **What you see is what MSBuild sees.** Every project is evaluated by MSBuild — imports, conditions, globs, `Directory.Build.props`, shared projects — so the tree is the one Visual Studio shows, not an approximation.
- **Edits you can trust.** Each change is a minimal, transactional edit that is read back and verified (MSBuild evaluation, solution re-read), then rolled back if anything looks wrong; comments, formatting, BOM and line endings are kept.
- **The whole Visual Studio workflow.** Property Pages, Configuration Manager, NuGet, builds, F5, Hot Reload, Test Explorer, Diagnostic Tools, Class View and Object Browser — in windows that follow your VS Code theme.
- **Managed and native.** C#, Visual Basic, F# and C++: `.vcxproj` projects with Visual Studio's build tools on Windows, CMake, Meson, Ninja and Make projects everywhere, locally or remotely (WSL, SSH, Dev Containers, Codespaces).

---

## Contents

- [Get started](#get-started) — [Installation](#installation) · [Quick start](#quick-start)
- [What's new](#whats-new)
- [Highlights](#highlights)
- [Screenshots](#screenshots)
- [Visual Studio parity](#visual-studio-parity)
- [Requirements](#requirements)
- [Features in detail](#features-in-detail)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Settings](#settings)
- [Languages](#languages)
- [How it works](#how-it-works)
- [Safety of edits](#safety-of-edits)
- [Known limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Testing](#testing)
- [Contributing](#contributing) · [License](#license)

## Get started

You need **[VS Code](https://code.visualstudio.com/) 1.85+** and the **[.NET SDK](https://dotnet.microsoft.com/download) 8 or later**. C++ projects also need Visual Studio or its Build Tools with the C++ tools (Windows) — see [Requirements](#requirements) for the optional tools.

### Installation

**From GitHub Releases**

1. Download the `.vsix` file of the [latest release](https://github.com/MaxDrLove/VisualStudioSolutionManager/releases/latest).
2. In VS Code, run **Extensions: Install from VSIX…** from the Command Palette, or from a terminal:
   ```powershell
   code --install-extension ms-solution-manager-<version>.vsix
   ```

> [!NOTE]
> Up to 0.10.0, the releases are named **Dr.Love Solution Manager** (`drlove-solution-manager-<version>.vsix`, extension `drlove.drlove-solution-manager`). MS Solution Manager is the extension `drlove.ms-solution-manager`: uninstall Dr.Love Solution Manager before installing it. The features of [What's new](#whats-new) come with the next release — build from source to use them now.

**From source**

```powershell
git clone https://github.com/MaxDrLove/VisualStudioSolutionManager.git
cd VisualStudioSolutionManager
npm ci
npm run package        # compiles the TypeScript and the .NET helper, then creates ms-solution-manager-<version>.vsix
code --install-extension (Resolve-Path ms-solution-manager-*.vsix)   # bash: code --install-extension ms-solution-manager-*.vsix
```

Building needs Node.js 22.13 or later and the .NET SDK 8 or later (see [Development](#development)).

### Quick start

1. Open a folder that contains a `.sln`, `.slnx` or `.slnf` file — it is detected automatically. No solution at hand? **New Sample Solution…** (welcome view or Command Palette) creates one with C#, Visual Basic, F#, web, desktop, test and C++ projects, ready to build.
2. Click the **Solution Explorer** icon (the heart tree) in the activity bar, or press **Ctrl+Alt+L**.
3. Right-click anything: solutions, folders, projects, dependencies and files all have Visual Studio's context menus. **Alt+Enter** opens the Property Pages, **F4** the Properties window.
4. Choose the configuration in the status bar, press **Ctrl+Shift+B** to build and **F5** to debug the startup project.

New here? Run **MS: Get Started** from the Command Palette for a guided walkthrough.

## What's new

Since 0.10.0 — coming with the next release; the [changelog](CHANGELOG.md) has the details:

- 🏷️ **New name: MS Solution Manager** (formerly Dr.Love Solution Manager). Settings and commands start with `ms.`; settings still set under their `drlove.*` names keep applying, and MS Solution Manager offers to rename them.
- 🗂️ **The Solution Explorer of Visual Studio 2026**: File System view, types and members under code files, All-in-One Search (**Ctrl+Q**), Preview Selected Items, error and Git status badges, Git submenu, Pending Changes / Open Files / Errors Only filters, search in file contents (Match Case, Whole Word, regular expressions), Back / Forward, expanded nodes restored, Recent Solutions with pinning, Save Solution As, Open With…, Developer Command Prompt and PowerShell.
- 🔨 **Faster, finer builds**: fast up-to-date check, project evaluations cached between sessions for large solutions, **Compile** (**Ctrl+F7**), Build Selection and solution folders, Run MSBuild Target, verbosity, parallel builds, stop at the first error, colored output, the **Publish** page and **Pack**.
- ▶️ **Run and debug**: **Hot Reload**, the Launch Profiles window, multi-project launch profiles shared with Visual Studio (`.slnLaunch`), Attach / Reattach to Process, Create Dump File and the Dump Summary, Open in Visual Studio.
- 📈 **Diagnostic Tools** (**Ctrl+Alt+F2**): .NET Counters, CPU Usage, Memory Usage, .NET Async and Database.
- 🧭 **Code**: **Class View** and **Object Browser**, Endpoints Explorer and `.http` files, Dependency Graph, Remove Unused References, Code Cleanup, Sync Namespaces, Run Custom Tool and T4 templates.
- 📦 **Packages and projects**: migration to Central Package Management, NuGet settings (sources, Package Source Mapping, credentials, NuGet Audit), Convert to SDK-Style Project, .NET Aspire orchestration, TypeScript projects (`.esproj`), Web.config transforms (XDT), CMake Presets editor, New CMake Project, New Sample Solution, one Dependencies node per target framework.
- 🧪 **Testing**: C++ tests, code coverage and Live Unit Testing in the Test Explorer.
- 🌐 **Everywhere**: remote windows (WSL, SSH, Dev Containers, Codespaces), full keyboard access in the windows, CI on Windows, Linux and macOS.

## Highlights

| | |
| --- | --- |
| 🗂️ **A real Solution Explorer** | Solution folders and items, projects by language, C++ filters, links, file nesting, Show All Files, the **File System view**, types and members under code files, Scope to This, filters, search and **All-in-One Search** (Ctrl+Q), Git and error badges, unloaded and unavailable projects. |
| 🧠 **MSBuild, not regex** | Projects are evaluated by the real MSBuild — imports, conditions, globs, `Remove`, `.props`/`.targets`, shared projects — so the tree shows exactly what Visual Studio shows. |
| 🛠️ **Safe structure edits** | Add, remove, rename and move projects, folders, files and references, with drag and drop and cut / copy / paste. Every change is transactional, verified, and rolled back if anything looks wrong. |
| ⚙️ **Configuration Manager** | Debug / Release / custom configurations × x86 / x64 / ARM64 / Any CPU, per-project mappings, Build / Deploy flags, conditional properties. |
| 🪟 **Visual Studio windows** | **Property Pages**, **Properties** (F4), **Configuration Manager**, **Solution Property Pages**, **NuGet**, **Publish**, **Launch Profiles**, **Batch Build**… in windows that follow your theme, and Visual Studio's toolbar in the status bar. |
| 🔨 **Build, run, debug** | .NET CLI or Visual Studio MSBuild (found with `vswhere`), fast up-to-date check, **Compile** (Ctrl+F7), errors in **Problems**, F5 / Ctrl+F5 on startup projects, **Hot Reload**, Attach to Process, dump files, and **Open in Visual Studio** for its designers. |
| 📈 **Diagnostic Tools** | For running .NET apps (Ctrl+Alt+F2): live .NET counters, CPU usage by function, memory snapshots compared by type, .NET Async activities and database commands. |
| 🧭 **Code browsing** | **Class View** (Ctrl+Shift+C), **Object Browser** (Ctrl+Alt+J), the **Dependency Graph** of the projects, **Endpoints Explorer** and `.http` files with Send Request. |
| 📦 **Packages** | NuGet for projects and solutions (browse, update, consolidate, audit), **Central Package Management**, `nuget.config` sources, mapping and audit, `packages.config` migration, vcpkg for C++. |
| 📁 **Open Folder projects** | CMake (with a graphical presets editor), Meson, Ninja and Make: configure, build, run and debug with your installed tools; MSVC, GCC and Clang errors in **Problems**. |
| 🧪 **Test Explorer** | MSTest, xUnit, NUnit, Native Unit Test, Google Test, Boost.Test and CTest: run, debug, code coverage and **Live Unit Testing**. |
| 💡 **C/C++ IntelliSense** | Include paths, defines, language standard and compiler of `.vcxproj` and CMake projects, provided to the C/C++ extension. |
| 🎨 **Designers and tools** | ResX, Settings, `.rc`, manifest, EditorConfig, rule set, CMake presets, `.binlog` and dump designers, plus Target Frameworks, Property Manager, C++ Modules, Connected Services, Analyzers, Project Load Diagnostics… — 56 windows and designers in all. |
| 🌍 **Your language** | Follows the VS Code display language: English, Français, Deutsch, Italiano, 日本語 — with the terminology of the localized Visual Studio. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="media/screenshots/properties-cpp.png" alt="C++ Property Pages"><p align="center"><b>Property Pages</b> — Configuration / Platform selectors, pages, property grid and description, OK / Cancel / Apply.</p></td>
    <td width="50%"><img src="media/screenshots/configuration-manager.png" alt="Configuration Manager"><p align="center"><b>Configuration Manager</b> — active configuration and platform, project contexts, <i>&lt;New...&gt;</i> / <i>&lt;Edit...&gt;</i>.</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="media/screenshots/properties.png" alt=".NET Property Pages"><p align="center"><b>.NET Property Pages</b> — values evaluated by MSBuild for any configuration, changes kept until applied.</p></td>
    <td width="50%"><img src="media/screenshots/startup-projects.png" alt="Solution Property Pages"><p align="center"><b>Solution Property Pages</b> — single or multiple startup projects, project dependencies, build order.</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="media/screenshots/nuget.png" alt="NuGet Package Manager"><p align="center"><b>NuGet Package Manager</b> — Browse, Installed, Updates and Consolidate, versions, install / update / uninstall.</p></td>
    <td width="50%"><img src="media/screenshots/batch-build.png" alt="Batch Build"><p align="center"><b>Batch Build</b> — build, rebuild or clean several configurations in one go.</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="media/screenshots/build.png" alt="Build output"><p align="center"><b>Build</b> — Visual Studio-style output, warnings and errors in the editor and in <b>Problems</b>.</p></td>
    <td width="50%"><img src="media/screenshots/problems.png" alt="Problems panel"><p align="center"><b>Problems</b> — MSBuild errors and warnings with navigation to the line.</p></td>
  </tr>
</table>

The **Properties** window (bottom left in the first screenshot) follows the selection like in Visual Studio, and the status bar holds the standard toolbar: solution configuration, ▶ startup project, ▷ start without debugging and **Build** (which becomes **Cancel** while building).

## Visual Studio parity

| Area | Visual Studio Solution Explorer | MS Solution Manager |
| --- | --- | :---: |
| **Solutions** | `.sln` and `.slnx` detection and full reading (solution folders, items, nested projects, configurations) | ✅ |
| | Solution filters (`.slnf`), multiple solutions in one workspace | ✅ |
| | Edit Solution Filter, Load Direct Dependencies / Entire Dependency Tree, Hide Unloaded Projects, Update Solution Filter | ✅ |
| | New Solution Explorer View (up to three more trees), web site projects, unavailable projects (Locate Project File) | ✅ |
| | New solution, migrate `.sln` → `.slnx`, import projects from a folder, sample solution of every technology ready to build | ✅ |
| | Save Solution As (`.sln` ↔ `.slnx`, any folder), Close Solution, Reload Solution, Recent Solutions with pinning | ✅ |
| | Large solutions: project evaluations kept between sessions (reused while the project files, their imports and folders are unchanged), background evaluation that gives way to the projects being opened | ✅ |
| **Projects** | `.csproj`, `.vbproj`, `.fsproj`, `.vcxproj`, `.shproj`/`.projitems`, `.props`/`.targets` through MSBuild evaluation; SQL Server Database Projects (SDK-style `.sqlproj`: `.sql` scripts, built into a `.dacpac`); JavaScript / TypeScript projects (`.esproj`: the Visual Studio JavaScript SDK runs `npm install` and the `build` script of `package.json`) | ✅ |
| | New project (`dotnet new` templates — `sqlproj` once `Microsoft.Build.Sql.Templates` is installed from the template packages —, Visual C++ console / Windows desktop / DLL / static library / native unit test / empty, CMake project with presets, TypeScript project `.esproj` with its test) | ✅ |
| | Add existing, remove, rename, move, unload / reload, set as startup project (single or multiple), multi-project launch profiles (`.slnLaunch`, shared with Visual Studio) | ✅ |
| | Target frameworks (multi-targeting), project SDKs and `global.json`, capabilities, item types and custom build actions, build events, item metadata | ✅ |
| | Convert to SDK-Style Project (classic C# .NET Framework projects, like Visual Studio's Upgrade Assistant): previewed in a diff editor, checked with MSBuild, backed up with a report | ✅ |
| **Tree** | Folders and sub-folders, C++ filters, links, missing files, file nesting, Show All Files, File System view | ✅ |
| | Dependencies / References: projects, packages (with transitive), frameworks, assemblies, COM, analyzers, shared projects, vcpkg, build dependencies; one node per target framework for multi-targeted projects | ✅ |
| | Context menus (156 entries), drag and drop, cut / copy / paste, search, Scope to This with Back / Forward, sync with active document, auto-refresh, expanded nodes restored with the workspace, Preview Selected Items | ✅ |
| | Types and members under code files (C#, C/C++, F#) from the language extension: navigation, Find All References, View Call Hierarchy, Base / Derived Types, rename | ✅ |
| | Open With… (editors, Visual Studio, default and added programs, Set as Default), Open in Terminal, Developer Command Prompt / Developer PowerShell, Reveal in File Explorer, Copy Full / Relative Path | ✅ |
| | Search Within File Contents (Match Case, Match Whole Word, regular expressions), Pending Changes, Open Files and Errors Only filters, error / warning and Git status badges on projects and solutions, Git submenu (Commit or Stash, Undo Changes, Stage, Unstage, Compare with Unmodified, View History, Annotate) | ✅ |
| | All-in-One Search (Ctrl+Q: files, types, members and features), Add New Item (Ctrl+Shift+A), Add Existing Item (Shift+Alt+A) | ✅ |
| **Windows** | Property Pages, Properties window (F4) following the selection, Configuration Manager, Solution Property Pages, NuGet Package Manager, Batch Build as graphical windows; standard toolbar (configurations, Start, Build / Cancel) | ✅ |
| **Files** | New Item (built-in and `dotnet new` item templates), Existing Item, Add As Link, rename, exclude, delete, Include In Project | ✅ |
| | File properties: Build Action, Copy to Output Directory, Custom Tool, `DependentUpon`, Excluded From Build (C++) | ✅ |
| | Run Custom Tool (ResX, Settings, T4 templates and runtime templates, `MSBuild:<Target>`), Transform All T4 Templates, T4 templates transformed on save | ✅ |
| | Renaming a C# file renames the type it declares and its references (Visual Studio's question), **Sync Namespaces** of a C# project or folder — through the C# extension | ✅ |
| **References** | Project, assembly, framework, COM and shared project references (cycles refused), broken reference analysis | ✅ |
| **Configurations** | Debug / Release / custom × x86 / x64 / ARM64 / Any CPU, Configuration Manager, per-project mapping, conditional properties | ✅ |
| | Project properties (Application, Build, Code Analysis, Package, Publish, Signing / General, Debugging, VC++ Directories, C/C++, Linker, Librarian) | ✅ |
| | Project Dependencies, Project Build Order and interactive Dependency Graph (DGML export) | ✅ |
| **C++** | Property Manager (property sheets), filters editor, precompiled headers and PCH diagnostics, C++20 modules, Build Customizations and Custom Build Tool, Retarget Projects (Windows SDK, toolset) | ✅ |
| | IntelliSense from the project configuration (C/C++ extension configuration provider) | ✅ |
| **Open Folder** | CMake (presets, targets from the File API), Meson, Ninja and Make projects: configure, build, rebuild, clean, run and debug targets | ✅ |
| **Build** | Build / Rebuild / Clean / Restore / Publish / Pack / Run Tests, Project Only, Build Selection and solution folders, Compile (Ctrl+F7), Run MSBuild Target, Batch Build, Build with Binary Log, verbosity, parallel builds, stop at the first error, cancel, colored output in the build terminal | ✅ |
| | Fast up-to-date check of SDK-style .NET projects: a build does not start MSBuild when nothing changed, gives it only the projects that are not up to date (and those depending on them), and prints why each one builds | ✅ |
| | Publish page: publish profiles (`.pubxml`), Folder profile settings, publishing to a folder | ✅ |
| | .NET CLI and Visual Studio MSBuild, SDK / toolset / compiler detection, errors with navigation to the line | ✅ |
| **Run & debug** | F5 / Ctrl+F5 on startup projects, `launchSettings.json` profiles and the Launch Profiles window, C++ `LocalDebugger*` properties, JavaScript / TypeScript projects (their `StartupCommand`, `npm start` by default; F5 in a JavaScript Debug Terminal), Attach to Process / Reattach to Process, dump files (Create Dump File, Dump Summary) | ✅ |
| | Start with Hot Reload, Apply Code Changes, Restart / Stop Application for .NET apps (`dotnet watch`, without the debugger) | ✅ |
| | Diagnostic Tools for running .NET apps: .NET Counters with live graphs, CPU Usage by function (Just My Code, Go to Source), Memory Usage snapshots compared by type, .NET Async activities (by operation and on a timeline), Database commands (Entity Framework Core, SqlClient) | ✅ |
| | Other Performance Profiler tools (instrumentation, events, file I/O, GPU) and native code profiling | ❌ **Open in Visual Studio** |
| **Testing** | Test Explorer: .NET tests (any VSTest adapter), C++ tests (Microsoft Native Unit Test, Google Test, Boost.Test) and CTest tests, run and debug, code coverage, continuous runs on changes (Live Unit Testing), outcomes and output | ✅ |
| **Packages** | NuGet (project and solution, consolidate, audit), NuGet settings (`nuget.config` sources, Package Source Mapping, credentials, audit sources, NuGetAudit properties), `packages.config` migration, Central Package Management migration, vcpkg manifests, `dotnet new` template packages | ✅ |
| **Resources** | Resource View and resource script editor (`.rc`), manifest, Settings and ResX designers, Localization Manager, Assembly Information, Signing | ✅ |
| **Services** | Connected Services, WCF service references, OpenAPI clients, environments, user secrets, development certificates, Docker support and container images, .NET Aspire Orchestrator Support | ✅ |
| | Endpoints Explorer (minimal APIs and controllers of ASP.NET Core projects), Generate Request, `.http` files: Send Request, `http-client.env.json` environments, request variables | ✅ |
| **Code analysis** | Analyzers and rule severities, source generators, EditorConfig designer, rule sets (migration to `.globalconfig`), Code Cleanup of a solution or project, Remove Unused References | ✅ |
| **Code browsing** | Class View (**Ctrl+Shift+C**) and Object Browser (**Ctrl+Alt+J**) for C# and Visual Basic projects: namespaces, types and members of the project and of the assemblies it references, base and derived types, documentation comments, search, Go To Definition | ✅ |
| **Diagnostics** | Project load diagnostics, MSBuild structured log viewer, design-time build inspector, project compatibility checker | ✅ |
| **Designers** | Windows Forms / WPF / XAML designers, Edit and Continue | ❌ **Open in Visual Studio** (see [limitations](#known-limitations)) |

## Requirements

| Component | Needed for | Version |
| --- | --- | --- |
| [VS Code](https://code.visualstudio.com/) | Everything (trusted workspace, local or remote) | 1.85 or later |
| [.NET SDK](https://dotnet.microsoft.com/download) (`dotnet` in `PATH`) | Reading solutions, MSBuild evaluation, .NET builds | 8 or later (+ the SDKs and workloads your projects need) |
| Visual Studio 2026 / 2022 / 2019 or Build Tools with C++ tools | C++ projects and their tests, COM references, mixed C++/.NET solutions (Windows); **Open in Visual Studio** needs the IDE | MSBuild 17.8+, toolset v143+ |
| [C#](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) extension | Debugging .NET projects and tests, attaching to .NET processes (offered when missing) | — |
| [C/C++](https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools) extension | Debugging C++ projects, C++ and CTest tests, attaching to native processes (offered when missing), IntelliSense from the project configuration | — |
| Git (VS Code's built-in Git extension) | Git submenu, Git status badges and Pending Changes Filter | — |
| vcpkg (optional) | vcpkg port search: `VCPKG_ROOT`, `vcpkg` in `PATH` or the instance bundled with Visual Studio | — |
| [CMake](https://cmake.org/) (optional) | CMake folder projects and their CTest tests: `ms.cmakePath`, `PATH` or the CMake bundled with Visual Studio | 3.14 or later (3.21+ to show the output of passing and skipped CTest tests) |
| Ninja, GNU Make, Meson (optional) | Folder projects that use them (Ninja is also found in Visual Studio) | — |
| Docker (optional) | Running containers and publishing images to the local daemon; adding Docker files works without it | — |
| `dotnet-svcutil` (optional) | WCF service references (installed as a local tool of the solution from the window) | — |

> [!NOTE]
> In a mixed C++/.NET solution, the Visual Studio MSBuild must also support the .NET SDK selected by `global.json` (for example, .NET SDK 11 requires MSBuild 18.11). MS Solution Manager picks the best installed instance and explains what is missing otherwise.

> [!TIP]
> In a remote window (WSL, SSH, Dev Containers, Codespaces), VS Code installs MS Solution Manager on the remote machine: the .NET SDK and the build tools must be installed there.

## Features in detail

<details open>
<summary><b>Solution Explorer</b></summary>

- Every solution of the workspace is listed in **Solution Explorer**. **Open Solution…** adds another one; **New Solution…** creates a `.slnx` or `.sln`.
- **New Sample Solution…** (**…** menu of the view, welcome view) copies the Showcase sample (`samples/Showcase`) to a new folder for the installed .NET and opens it, ready to build: C# (multi-targeted with conditional items, a link, an excluded folder, non-ASCII names, resources), Visual Basic, F#, a shared project, a console app, a minimal web API with a `.http` file, WinForms, WPF, MSTest tests and C++ (filters, a property sheet, SIMD code, a file excluded from Release), with nested solution folders, solution items, a `.slnf` filter, a build dependency, per-project configuration mappings and Central Package Management. Windows opens the whole `.sln` (Visual Studio MSBuild builds the C++ and desktop projects); Linux and macOS open the filter of the cross-platform projects.
- **Recent Solutions…** (**…** menu of the view) lists the solutions opened lately, in any workspace: the pinned ones first, then the most recent; the buttons of an entry pin or unpin it and remove it from the list, and a solution that no longer exists is offered for removal. **Close Solution** removes a solution from Solution Explorer (nothing is deleted) until it is opened again; **Reload Solution** reads the solution and all its projects again, including the projects that failed to load.
- The tree shows solution folders, Solution Items, projects (icon by language), physical folders, C++ filters, links, missing files and unloaded projects. MSBuild evaluates the projects: imports, conditions, globs, `Remove`, `.props`, `.targets` and shared projects (`.shproj`/`.projitems`) decide what is displayed.
- **Dependencies** (**References** for C++) groups Projects, Packages (with transitive dependencies), Frameworks, Assemblies, COM, Analyzers, Shared Projects, vcpkg Packages and solution Build Dependencies. With Central Package Management, packages show the version of `Directory.Packages.props` (or their `VersionOverride`). Multi-targeted .NET projects list one node per target framework (`net8.0`, `net48`…) with its own groups, like Visual Studio: a package or reference conditioned on a framework appears only under it (the frameworks other than the displayed one are evaluated when their node is expanded), and each framework node has the Dependencies menu.
- Project tooltips name the detected technology (*C# (.NET SDK) · Microsoft.NET.Sdk.Web*, *C++ (MFC)*, *Setup Project*…) and, when a technology needs other tools (setup projects, Xamarin, Linux C++…), explain why and what to use instead.
- File nesting like Visual Studio: `DependentUpon`, `.Designer.cs`, `.xaml.cs`, `.razor.cs`, `.min.js`, `appsettings.*.json`…
- **Show All Files** also shows files of the folder that are not part of the project; **Include In Project** adds them.
- **Switch to File System View** (title of the view, like Visual Studio 2026) shows the folders and files on disk under each solution instead of its structure: the root of its Git repository (when the workspace folder contains it), or the solution's folder. Build output, `.vs` and files outside the projects (README, `agents.md`, schemas…) are included; Git, Subversion and Mercurial data folders are not. The solution's project files keep **Build**, **Rebuild**, **Clean**, **Set as Startup Project** and the other project commands. Folders and files have **Open With**, **Reveal in File Explorer**, **Open in Integrated Terminal** / **Developer PowerShell**, **Copy Full / Relative Path**, **Scope to This**, filters and the Git submenu. **Switch to Solution View** comes back; both views keep their expanded nodes, and the choice is remembered per workspace.
- **Scope to This**, **Search Solution Explorer** (**Ctrl+;**), **Sync with Active Document** and automatic tracking (`ms.trackActiveItem`). In a scoped tree, **Back**, **Forward** and **Back to Full View** (the Back / Forward / Home buttons of Visual Studio) go through the scopes visited.
- Code files list their types and members, like Visual Studio (`ms.showCodeSymbols`): C# files with the C# extension, C and C++ files with the C/C++ extension or clangd, F# files with Ionide. Namespaces are skipped, types expand to their members, and the list follows the edits of the file. Selecting a member opens the file there; its context menu has **Find All References**, **View Call Hierarchy**, **Base Types** / **Derived Types** (types) and **Rename…** (**F2**), through VS Code's References view and the language extension.
- The expanded and collapsed solutions, folders and projects are restored when the workspace is opened again, like Visual Studio's *Restore Solution Explorer project hierarchy state* (`ms.restoreHierarchyState`); **Collapse All** is in the title of the view.
- **Search Within File Contents** (button of the search box, remembered per workspace) lists the lines of the solution files containing the text (UTF-8 and UTF-16); choosing a line opens the file there with the match selected. The **Match Case**, **Match Whole Word** and **Use Regular Expression** buttons (remembered too) refine the search; an invalid expression is reported in the list.
- **All-in-One Search** (**Ctrl+Q**, **Ctrl+Alt+Q** on Linux; **…** menu of the view) searches in one box, like Visual Studio's: the files of the solutions (solutions, solution items, projects and their items), the types and members of the workspace from the language extensions (C#, C/C++…) and the commands of MS Solution Manager. Results are grouped (**Files**, **Types**, **Members**, **Features**), exact and prefix matches first; `f:`, `t:`, `m:` and `>` (or `/`) restrict the search to files, types, members or features. Choosing a file opens it and selects it in Solution Explorer, a type or member opens its file there, a feature runs it.
- **Preview Selected Items** (**…** menu of the view, `ms.previewSelectedItems`): the file selected in Solution Explorer, with the mouse or the arrow keys, opens in the preview tab while the focus stays in the tree.
- **Add New Item…** (**Ctrl+Shift+A**) and **Add Existing Item…** (**Shift+Alt+A**) add to the selected project, folder or solution (as solution items) — for a selected file, its folder; **Ctrl+Shift+A** in the editor adds next to the active document (except on Linux, where VS Code uses it for block comments).
- **Pending Changes Filter** (**Ctrl+[, P**), **Open Files Filter** (**Ctrl+[, O**) and **Errors Only Filter**, from the filter button of the view: the tree keeps the files with Git changes, open in editors, or with errors in the **Problems** panel, with the solutions, projects and folders containing them, and follows the changes until **Clear Filter**.
- Projects and solutions show the number of errors (else warnings) of their files in the **Problems** panel, in the colors of VS Code's Explorer, which decorates the files and folders (`problems.decorations.enabled`).
- Projects and solutions show the Git status of their files (the files of a project are those of its folder, without nested projects): the letter of the most important change — `!` conflict, `M` modified, `D` deleted, `R` renamed, `A` added, `U` untracked — in the colors of VS Code's Git decorations, with the counts in the tooltip (*Pending changes: 1 modified, 2 untracked*). They follow `git.decorations.enabled`; a changed project or solution file keeps Git's own decoration.
- **Git** submenu of files, folders, projects and solutions, through VS Code's Git extension: **Commit or Stash…**, **Undo Changes…**, **Stage**, **Unstage**, **Compare with Unmodified…**, **View History…** and **Annotate (Blame)**.
- Multi-selection, drag and drop (projects to solution folders, files to folders or filters, external files from the VS Code Explorer), **Cut / Copy / Paste** (Ctrl+X/C/V), **F2** to rename, **Delete** to remove or delete.
- **Unload Project** / **Reload Project** are local choices. With a `.slnf` filter, projects outside the filter appear unloaded and can be reloaded.
- Automatic refresh when solutions, projects, `.props`, `.targets`, `.filters`, `vcpkg.json` or `launchSettings.json` change, and when files are created or deleted (except in `bin`, `obj`, `.git`, `.vs`).
</details>

<details open>
<summary><b>Windows and toolbar</b></summary>

The dialogs that Visual Studio shows as windows open as graphical windows that follow the VS Code theme (light, dark, high contrast). Every change goes through the same verified edits as the commands.

| Window | Opens with | What it does |
| --- | --- | --- |
| **Properties** (docked under Solution Explorer) | **F4**, the wrench button of the view, **Properties…** on files | Follows the selection: solution, project, file, folder or reference properties in a categorized / alphabetical grid with a description pane. File properties (Build Action, Copy to Output / Publish Directory, Custom Tool, Depends Upon, Excluded From Build) apply immediately. |
| **Property Pages** | **Alt+Enter** or **Properties…** on a project | Configuration and Platform selectors (*All Configurations* or one configuration), page list, searchable property grid, `<Edit...>` and `<inherit from parent or project defaults>`, description, **Edit Project File**, **Add Property…**, **OK / Cancel / Apply**. Changes stay pending (in bold) until applied. |
| **Solution Property Pages** | **Alt+Enter** on the solution, **Configure Startup Projects…**, **Project Dependencies…**, **Project Build Order…** | Startup Project (single, or multiple with Start / Start without debugging and launch order), Project Dependencies, Build Order and Configuration pages. |
| **Dependency Graph** | **Dependency Graph…** (solution, **…** menu) | Layered graph of the projects, references, build dependencies and packages; selection highlights dependencies and dependents, cycles in red, search, layout direction, zoom, DGML export. |
| **Configuration Manager** | **Configuration Manager…** | Active solution configuration and platform with `<New...>` / `<Edit...>`, and the project contexts grid (configuration, platform, Build, Deploy). |
| **NuGet Package Manager** | **Manage NuGet Packages…** (project or solution) | Browse / Installed / Updates / Consolidate tabs, search with prerelease, version choice, install / update / uninstall in one or several projects, vulnerability audit; the ⚙ button opens the NuGet settings. |
| **NuGet Package Manager Settings** | **NuGet Package Manager Settings…** (solution, **…** menu, ⚙ of the NuGet window) | Package Sources, Package Source Mapping, Audit and Configuration Files tabs (Visual Studio's Options > NuGet Package Manager). |
| **vcpkg** | **Manage vcpkg Packages…** (C++) | Installed ports of the `vcpkg.json` manifest, port search, add / remove, manifest mode switch. |
| **Batch Build** | **Batch Build…** | Check configurations, then Build / Rebuild / Clean; Select All / Deselect All. |

The **status bar** holds Visual Studio's standard toolbar while a solution is open: the solution configuration (click to change it), ▶ the startup project (F5, or *Select Startup Item…*), ▷ Start Without Debugging and **Build**, which turns into a **Cancel** button while a build runs (`ms.statusBar`).

Prefer the keyboard? Set `ms.dialogStyle` to `quickPick` to use the Command Palette versions of these dialogs.
</details>

<details>
<summary><b>Solution structure</b></summary>

- **Add › New Project…**: `dotnet new` templates (C#, F#, VB, every installed template) or the Visual C++ generator with the solution filters and platforms: Console App; **Windows Desktop Application** (main window with a menu, keyboard accelerators, an About box, a string table and icons in a resource script, like Visual Studio's); **Dynamic-Link Library** (precompiled header, `DllMain` and a header exporting a function and a class); Static Library; Native Unit Test Project; Empty Project. **CMake Project** creates a folder project instead (see below).
- **Add › Existing Project…** (multi-select), **Import Projects from Folder…**, **New Solution Folder…**, **Existing Solution Item…**.
- Rename, move (menu or drag and drop) and remove projects and solution folders. Removing a solution folder removes its projects from the solution without touching the disk.
- **Migrate to .slnx…** creates a verified copy of a `.sln` solution (the original is kept). **Save as Solution Filter (.slnf)…** creates a filter and opens it.
- **Save Solution As…** saves a copy of the solution as `.sln` or `.slnx` in any folder — project and solution item paths are rebased on the new folder, and the copy is read back and compared with the original before it is written — then opens it with the settings of the original (active configuration, startup projects). The original file is not changed.
- **Solution filters**: **Load Direct Dependencies** / **Load Entire Dependency Tree** of a project, **Hide Unloaded Projects**, **Update Solution Filter** (the loaded projects become the filter) and **Edit Solution Filter…** (projects by solution folder with check boxes, saved into the open filter or a new `.slnf`).
- **Solution items**: **Add › New Item…** on the solution or a solution folder creates the file and adds it; solution items are renamed with their file, and projects, solution folders and items move between solution folders.
- **Shared projects**: **Add › Shared Project Reference…** checks or clears the `.shproj` / `.vcxitems` projects a project imports.
- **Web sites** (**Add › Existing Web Site…**): their content is the folder on disk, so New Item, Existing Item, New Folder, Rename, Delete, moves and copies work directly on the files.
- **Unavailable projects** show *(unavailable)* or *(load failed)* with the reason; **Locate Project File…** points the solution entry to another file (keeping its solution folder, configurations and dependencies) and **Reload Project** retries.
- **New Solution Explorer View** opens up to three more trees, each scoped to a solution, solution folder, project or folder, with its own Show All Files state; they are reopened with the workspace.
</details>

<details>
<summary><b>Files, folders and references</b></summary>

- **Add › New Item…**: built-in templates (Class, Interface, Enum, Record, Struct, VB/F# Module, C++ Class `.h`+`.cpp`, Header File, Module `.ixx`, `.rc`, `.natvis`, JSON, XML, Markdown…) or `dotnet new` item templates. The namespace follows `RootNamespace` and the folder. `dotnet new` class/interface/enum templates are only offered for restored projects, so the project is restored automatically when needed.
- **Existing Item…**, **Existing Item as Link…**, **New Folder / Filter…**. Files outside the project are copied into the selected folder.
- Rename files and folders (literal references, `DependentUpon`, filters and solution items are updated), **Exclude From Project** (files are kept) and **Delete** (recycle bin, after the references are removed).
- Renaming a C# file that declares a type of the same name (`Engine.cs` → `Turbine.cs`) asks, like Visual Studio, whether to also rename the type and all its references in the project: the C# extension renames them, the changed files are saved, then the file is renamed (**No** renames the file only, **Cancel** nothing). `ms.promptForSymbolicRename` turns the question off.
- **Sync Namespaces** (context menu of a C# project or folder) changes the namespace of each file to the one of its folder — `RootNamespace` followed by the folders, like the IDE0130 rule — after listing the changes: the C# extension's *Change namespace* refactoring updates each file and adds the `using` directives the other files need. Generated files, partial types, linked files and files with several namespaces are left alone, like in Visual Studio.
- Moving or copying files: inside a project, files are moved and references updated; between projects, drag and drop copies (like Visual Studio) and Cut/Paste moves. In C++ projects, moving changes the filter.
- File **Properties…**: Build Action, Copy to Output Directory, Copy to Publish Directory, Custom Tool, `DependentUpon`, Excluded From Build per configuration (C++). Changing the Build Action of a file included by an SDK glob keeps its metadata (`<None Remove>` + `<Content Include>`, like Visual Studio), and the reverse change goes back to the glob.
- References: project (cycles refused), assembly (file or name), shared framework, COM (registered type libraries), removal of any explicit reference.
</details>

<details>
<summary><b>Packages</b></summary>

- **Manage NuGet Packages…** (project): search (append ` -pre` for prerelease versions), version choice, install, change version, uninstall, updates and vulnerability audit, through the `dotnet` CLI.
- **Manage NuGet Packages for Solution…**: install into several projects, bulk updates, consolidation of diverging versions, vulnerabilities and package sources (output **MS — Packages**).
- **NuGet Package Manager Settings…** (solution context menu, **…** menu, ⚙ button of the NuGet window), like Visual Studio's Options > NuGet Package Manager, for the `nuget.config` files that apply to the solution folder (as `dotnet nuget config paths` lists them, closest first):
  - **Package Sources**: the effective sources with NuGet's rules (`<clear />`, a closer definition wins, a source disabled by any file stays disabled); enable / disable, add (to the solution's `nuget.config`, created when missing, or the user file), edit, reorder and remove sources in the file that defines them; credentials (encrypted for the user on Windows by `dotnet nuget`, without rewriting the file) and **Restore with Sign-in** (`dotnet restore --interactive`) for credential providers such as Azure Artifacts'. Machine-wide files are read-only; edits of the user-level file are confirmed.
  - **Package Source Mapping**: package ID patterns (`Contoso.*`, an ID or `*`) mapped to sources in a chosen `nuget.config`.
  - **Audit**: `NuGetAudit`, `NuGetAuditMode`, `NuGetAuditLevel` and suppressed advisories (`NuGetAuditSuppress`) in the solution's `Directory.Build.props` (a new file imports the one of a parent folder; projects with their own `Directory.Build.props` are pointed out), and the `auditSources` of `nuget.config`.
  - Edits change only the lines concerned: comments and formatting are kept.
- **Manage vcpkg Packages…** (C++): `vcpkg.json` manifest of the project or solution, port search with the vcpkg bundled with Visual Studio (2022, 2026, Insiders) or the one in `VCPKG_ROOT`, add with features (`fmt`, `boost-asio[ssl]`), remove, enable manifest mode (`VcpkgEnableManifest`). A missing manifest is created with `vcpkg new --application` (the baseline required by Visual Studio's vcpkg). The first search on a machine downloads the vcpkg registry and can take several minutes.
- **Migrate packages.config to PackageReference…** (References node, `packages.config` file, or **Manage NuGet Packages** of such a project): the top-level and transitive packages and NuGet compatibility issues are listed first; after confirmation the project file is migrated in one transaction, with a backup and a report in the solution's `MigrationBackup` folder, and everything is undone when MSBuild rejects the result.
- **Migrate to Central Package Management…** (solution context menu, or **Manage NuGet Packages for Solution…**): the versions of the `PackageReference` items of the solution's .NET projects move to `Directory.Packages.props` (created next to the solution, or the existing one completed, keeping its encoding and line endings). When projects use different versions of a package, you choose between the highest version everywhere and each project keeping its own (`VersionOverride`). Versions set through properties (`$(JsonVersion)`) and in `Directory.Build.props`/`.targets` are followed; projects that cannot be migrated (conditional or computed versions, floating versions, `packages.config`, files outside the solution) are explained and, when they share the props file, opted out with `ManagePackageVersionsCentrally=false`. The changes are listed before anything is written, the modified files are backed up in `MigrationBackup` with a report, and everything is undone when MSBuild does not resolve the planned versions (NU1008, NU1010).
- **Convert to SDK-Style Project…** (context menu of a classic C# .NET Framework project), like the project conversion of Visual Studio's Upgrade Assistant: `TargetFrameworkVersion` becomes `TargetFramework` (`net48`…); properties, references and items the .NET SDK provides are removed (only when MSBuild evaluates them to the same values), the files the SDK wildcards would add are excluded, and the legacy defaults that differ are written (`Prefer32Bit`, `PlatformTarget`, empty `DefineConstants`, `DisableImplicitConfigurationDefines` when the code depends on a configuration symbol the legacy configurations did not define). The build output stays in `bin\Debug\` (`AppendTargetFrameworkToOutputPath=false`); `AssemblyInfo.cs`, comments, build events and custom targets are kept (Visual Studio's "To modify your build process" comment and empty `BeforeBuild`/`AfterBuild` targets are removed), and WPF projects get `UseWPF`. The converted file opens in a diff editor next to the current one; MSBuild must evaluate it like the legacy project (properties, items and their metadata, references) in every configuration the project declares, or nothing is proposed. After confirmation, the project file is backed up in the solution's `MigrationBackup` folder with a report (excluded from the SDK wildcards when the solution is in the project folder), and the conversion is undone when MSBuild evaluates the written file differently. Projects using `packages.config` are migrated to `PackageReference` first. ASP.NET (Web Application, Web Site, MVC), WCF, Workflow, Office / VSTO, SharePoint, UWP, Xamarin, Silverlight, portable class library and VSIX projects are refused, as their project systems need the legacy format; COM references are kept and need Visual Studio MSBuild, and references found only in the GAC are pointed out.
- **Manage Project Templates…** installs or uninstalls `dotnet new` template packages.
</details>

<details>
<summary><b>Configurations and properties</b></summary>

- **Select Solution Configuration…**: Debug, Release and custom configurations × platforms (x86, x64, ARM64, Any CPU…). The choice is local to the workspace.
- **Configuration Manager…**: active configuration, context of each project (project configuration and platform, Build, Deploy) for the active configuration, new configurations and platforms (copy settings from an existing one, optionally create them in `<Configurations>`/`<Platforms>` of SDK projects), rename and remove.
- Project **Properties…**: Application, Build, Code Analysis, Package, Publish and Signing pages for .NET; General, Debugging, VC++ Directories, vcpkg, C/C++, Linker and Librarian for C++. Each value applies to all configurations or to one project configuration (conditional property `'$(Configuration)|$(Platform)'=='…'`). **Other MSBuild property…** edits any property. Displayed values are evaluated by MSBuild for the selected configuration.
- **Project Dependencies…** (solution build dependencies, cycles refused) and **Project Build Order…**.
- **Dependency Graph…** (solution, like Visual Studio's Code Map of a solution): the projects in layers (the projects that nothing depends on first), their project references (also to projects outside the solution), build dependencies and, on request, NuGet packages; selecting a node highlights its dependencies and dependents, double-click or **Enter** opens the project file, cycles are drawn in red and listed, search, top-to-bottom or left-to-right layout, zoom, and **Export DGML…** for Visual Studio.
- **Displayed Target Framework…** for multi-targeted projects.
</details>

<details>
<summary><b>Build, run and debug</b></summary>

- **Build**, **Rebuild**, **Clean**, **Restore NuGet Packages**, **Publish**, **Run Tests** on the solution or a project; **Build Only This Project** ignores references; **Batch Build…** chains several configurations. **Ctrl+Shift+B** builds the solution.
- **Build**, **Rebuild** and **Clean** on a **solution folder** build the projects it contains (subfolders included); on **several selected projects** they build the selection, like Visual Studio's *Build Selection* (through a temporary solution filter, so project references are still built first).
- **Compile** (**Ctrl+F7**, or the context menu of a C++ source file) compiles one C++ source file of a project without linking, like Visual Studio: the active document from the editor, the selected file from Solution Explorer. The precompiled header is compiled with it when the project uses one.
- **Run MSBuild Target…** (context menu of a project) lists the targets of the project, evaluated by MSBuild without building (common ones first, the last run on top; targets starting with `_` can be typed), and runs one or several of them with optional global properties (`Name=Value;Name2=Value2`, passed with `-property`).
- The MSBuild output verbosity (`ms.buildVerbosity`, *minimal* by default), the maximum number of parallel project builds (`ms.maxParallelBuilds`) and **stop at the first error** (`ms.stopBuildOnFirstError`: the first error cancels the projects still building) follow Visual Studio's *Build and Run* options.
- Colored build output, like the Output window of Visual Studio 2026: with `ms.buildOutput` set to `terminal`, builds, folder project builds and Code Cleanup are shown in the **MS — Build** terminal, where MSBuild prints its colors (errors in red, warnings in yellow), problems that the build tools do not color are colored the same way, and the outcome of each build is green, red or yellow. VS Code's Output panel cannot show colors, so the **MS — Build** output channel keeps receiving the plain text, and the Problems panel is filled the same way.
- **Publish…** (context menu of a .NET project, or **Project Tools**) opens Visual Studio's Publish page: the publish profiles of the project (`Properties\PublishProfiles\*.pubxml`) with **New Profile…** (Visual Studio's Folder template, the web variant for ASP.NET Core), **Rename…**, **Delete** and **Open File**; the settings of a Folder profile (target location with **Browse…**, configuration, platform, target framework, deployment mode, target runtime, single file, ReadyToRun, trimming, deleting existing files), adjusted together like Visual Studio does (a Portable runtime is framework-dependent; the default location follows the configuration, framework and runtime) and checked for the combinations the .NET SDK rejects; and every property of any profile. **Publish** runs the profile through the build pipeline — its configuration and platform, the framework of multi-targeted projects, the PublishUrl folder of web profiles (which `dotnet publish` does not read) — with the output, **Problems** and cancellation of builds, then shows the folder. Existing files of the target folder go to the trash first when the profile asks for it (permanently when `files.enableTrash` is off); a folder holding the project, the solution, the home folder or a whole drive is never emptied. Profiles are edited in place (formatting, comments, BOM and line endings kept).
- **Pack** creates the NuGet package of an SDK-style .NET project (`dotnet pack`, in the configuration of the project for the active solution configuration) and offers to open its folder.
- .NET projects build with `dotnet`; C++ projects, non-SDK projects, projects with COM references and solutions containing them build with Visual Studio MSBuild. The instance is chosen among all installed ones (previews last) from the minimum MSBuild version required by the .NET SDK and the C++ toolsets (`PlatformToolset`) the projects need; when none fits, an explicit `MS0001` error appears in **Problems**. Unloaded and filtered-out projects are excluded from solution builds.
- Log in **Output › MS — Build**; errors and warnings in **Problems** with navigation to the line. Cancel with **Cancel Build** (view title), the notification or **Ctrl+Pause/Break**.
- **Set as Startup Project**, **Configure Startup Projects…** (several projects, each with or without debugging), **Launch Profile…**, **Launch Profiles…** (window, see *Project tools*) and **Open launchSettings.json** (created on demand).
- **Multi-Project Launch Profiles…** (solution context menu, **…** menu of the view) uses Visual Studio's launch profile files: a profile of `<Solution>.slnLaunch` (shared through source control) or `<Solution>.slnLaunch.user` (only for you) becomes the startup projects, with the action and launch profile of each project; **Save Startup Projects as Profile…** writes the current startup projects there (the other profiles and the fields MS Solution Manager does not use are kept), and **Delete Profile…** removes one.
- **F5** builds then debugs the startup projects (`coreclr` for .NET, `cppvsdbg` for C++); **Ctrl+F5** runs them without debugging in a task. `Project` and `Executable` profiles of `launchSettings.json` are supported (arguments, environment variables, working directory, URL and browser launch); for C++, the project `LocalDebugger*` properties.
- **Start with Hot Reload** (**…** menu of the view, or **Debug: Start with Hot Reload** in the context menu of a .NET project) runs the startup projects with `dotnet watch` from the installed .NET SDK, in the project configuration, platform, target framework and `Project` launch profile in use, each in a terminal that also takes the console input of the app. Saved code changes are applied to the running app without restarting it; changes it cannot apply restart it; build errors and changes that do not compile are listed in **Problems** until they are fixed. While it runs, the status bar shows its state, and **Apply Code Changes** (flame button, **Alt+F10**: saves the modified files), **Restart Application** (**Ctrl+Shift+F5**) and **Stop Application** (**Shift+F5**, or the stop button) are available.
- **Diagnostic Tools…** (**…** menu of the view, **Ctrl+Alt+F2**) lists the running .NET processes — the programs of the solution first, the one of a startup project selected — and shows Visual Studio's diagnostic tools for the selected one: **.NET Counters** (CPU, working set, GC heap, allocation rate, garbage collections, exceptions and thread pool threads with live graphs, plus every counter of the chosen providers, such as `Microsoft.AspNetCore.Hosting`), **CPU Usage** (5 to 60 seconds of samples, functions by total and self CPU time, Just My Code, filter, **Go to Source** through the symbols of the C# extension, **Save Trace…** as a `.nettrace` file for Visual Studio and PerfView with its speedscope conversion), **Memory Usage** (GC heap snapshots with the count and size of the objects of each type, compared with the previous snapshot, **Save Snapshot…** as a `.gcdump` file), **.NET Async** (5 to 60 seconds of the asynchronous activities the runtime traces — async methods, `Task.Delay`, `Task.WhenAll`… — by operation with their count, total, average and maximum duration and how many were canceled, faulted or still running, or one by one with their start, duration, outcome, thread and a timeline; filter, **Go to Source** for async methods, **Save Trace…**) and **Database** (the commands run with Entity Framework Core and SqlClient during 5 to 60 seconds, by query with their count, durations and errors, or one by one with their database, server, source and error — a command of Entity Framework Core is listed once, not again for the SqlClient command it runs; filter, **Open Query** in a SQL editor, **Save Trace…**). It runs Microsoft's .NET diagnostic tools (`dotnet-counters`, `dotnet-trace`, `dotnet-gcdump`): the global tools or those on PATH when installed, else installed from the window with the .NET SDK into MS Solution Manager's storage. Collections run in the background, and the results of a process stay shown after it exits.
- **Create Dump File…** (**…** menu of the view, Command Palette), like Visual Studio's *Save Dump As* and Task Manager's *Create dump file*: a minidump, a minidump with heap, a full dump or (.NET) a triage dump of a running process. .NET processes write their own dump through their runtime's diagnostics channel (Windows, Linux, macOS — no tool to install); other processes on Windows are dumped with `MiniDumpWriteDump`. The dump then opens in the **Dump Summary**, the designer of `.dmp`, `.mdmp` and `.hdmp` files (**Open Dump File…**), like Visual Studio's *Minidump File Summary*: dump file, process name, ID, start time and architecture, exception code and information (access violation address, faulting module and offset, the type of a C++ exception when the dump holds its memory), heap information, dump type, OS version and CLR versions; the modules (version, path, base address, PDB) with a filter and the unloaded modules; the threads with their names and the one that raised the exception. Linux core dumps (ELF) show the process, the signal, the threads and the mapped files. **Debug with Native Only** opens the dump in the C/C++ debugger (Windows minidumps; Linux core dumps with gdb), **Open in Visual Studio** in the IDE, **Copy All** copies the summary. The **.NET** tab runs `dotnet-dump` on the dump — **Exception and Stack** (`pe -nested`, `clrstack`), **Managed Threads** (`clrthreads`), **Heap Statistics** (`dumpheap -stat`) — or opens its interactive terminal; the tool is the global one or the one on PATH, else installed on request into MS Solution Manager's storage.
- **Attach to Process…** (**Ctrl+Alt+P**) lists the running processes; the code type (.NET, .NET Framework or native) is detected from the modules they loaded, like Visual Studio's *Automatic* code type, and the C# or C/C++ debugger attaches. **Reattach to Process** (**Shift+Alt+P**) attaches again to a process with the name and code type of the last one, such as the new instance of a restarted program.
- **Open in Visual Studio** (Windows) opens the solution, or the selected files with `devenv /Edit`, in an installed Visual Studio 2026, 2022 or 2019 — for the Windows Forms, WPF and XAML designers and the other tools that VS Code does not have. **Open Solution in Visual Studio** is in the **…** menu of the view.
- **Open Developer Command Prompt** and **Open Developer PowerShell** (Windows, context menu of solutions, solution folders, projects and folders) open a terminal in the folder of the item with the environment of an installed Visual Studio or Build Tools (`VsDevCmd.bat`, `Enter-VsDevShell`): `cl`, `link`, `msbuild`, `nmake`… building for the active solution platform (x86, x64, ARM64; the processor's architecture for Any CPU).
- **Open With…** (context menu of files) opens the file with VS Code's text editor, the **XML (Text) Editor** or **JSON Editor**, any custom editor or notebook of the installed extensions that handles it (Hex Editor, image preview…), **Visual Studio** (Windows), the system's **Default Program**, or a program added with **Add Program…** (kept in the list until removed). The star button of an editor is Visual Studio's **Set as Default** for the file extension (`workbench.editorAssociations`, `files.associations`).
</details>

<details>
<summary><b>Folder projects: CMake, Meson, Ninja and Make</b></summary>

- The **Folder Projects** view lists the CMake, Meson, Ninja and Make projects of the workspace folders, like Visual Studio's Open Folder mode and CMake Targets View. Each project shows its build system and configuration (or CMake preset); targets come from the build system itself (CMake File API, `meson introspect`, `ninja -t targets`, makefile rules) and CMake targets list their source files.
- **New CMake Project…** (**…** menu of the view, Command Palette, or **CMake Project** in **Add › New Project…**) creates Visual Studio's CMake project: a C++20 program and its static library, a test run by CTest, and `CMakePresets.json` with Visual Studio's presets (Ninja with MSVC for x64 and x86 on Windows, Ninja with the default compiler on Linux and macOS), ready to configure, build and test. Like in Visual Studio, it is not added to the solution.
- **Configure**, **Build**, **Rebuild**, **Clean**, **Run Tests**, **Build Target**, **Start Debugging** / **Start Without Debugging** of executable targets, **Select Folder Project Configuration…** (or CMake preset), **Delete Cache and Reconfigure**, **Edit CMake Presets…** and **Open Build File**.
- **Edit CMake Presets…** (CMake projects; creates `CMakePresets.json` with a Ninja configure preset when there is none) or **Open With › CMake Presets Editor** on `CMakePresets.json` / `CMakeUserPresets.json` opens a graphical editor of the presets: a tab per type (Configure, Build, Test, Package, Workflow), **Add…**, **Duplicate**, **Rename…** (the `inherits`, `configurePreset` and workflow steps that use the preset follow) and **Remove**, the fields in a property grid where inherited values show the preset they come from, cache variables (with their type) and environment variables — own ones editable, inherited ones with **Override** — workflow steps, the schema version and the problems CMake would report (missing or cyclic `inherits`, missing configure presets, fields newer than the file's version, invalid workflow steps). The presets of `CMakePresets.json` (for the user file) and of `include` files are shown read-only. Every change is a minimal edit of the document: formatting, comments, `vendor` fields and the fields the editor does not show are kept, and Undo works as in the text editor.
- The tools are found through the `ms.cmakePath`, `ms.ninjaPath`, `ms.makePath` and `ms.mesonPath` settings, `PATH`, the CMake and Ninja bundled with Visual Studio and the standard install folders. MSVC builds outside MSBuild get the Visual Studio developer environment. A missing tool comes with instructions to install it.
- Builds share **Output › MS — Build**, **Problems** (MSBuild, MSVC, GCC and Clang formats) and **Cancel Build** with solution builds.
</details>

<details>
<summary><b>Test Explorer</b></summary>

- The **Testing** view lists the .NET test projects of the solutions (MSTest, xUnit, NUnit… any VSTest adapter), grouped like Visual Studio's Test Explorer (project, namespace, class, test, data rows), their C++ test projects (Microsoft Native Unit Test Framework, Google Test, Boost.Test) and the CTest tests of the CMake folder projects at their `add_test` line.
- **Run** and **Debug** build first, like Visual Studio, then report outcomes, durations, failure messages at their location (with the stack for .NET) and the test output. Debugging attaches the C# debugger to the .NET test host, or starts the CTest program under the C/C++ debugger with the test's environment.
- .NET tests are discovered with the test platform of the .NET SDK, again after each build; CTest tests are listed by `ctest` once the project is configured.
- C++ tests (Windows) are discovered and run with the test platform of Visual Studio and its C++, Google Test and Boost.Test adapters, after the project is built. Debugging attaches `cppvsdbg` to the test host for Native Unit Tests, and starts the test program under it with `--gtest_filter` or `--run_test` for Google Test and Boost.Test. **Add › New Project…** offers a C++ Native Unit Test Project.
- **Run with Coverage** collects the code coverage of .NET tests (Microsoft Code Coverage, brought by `Microsoft.NET.Test.Sdk`, or `coverlet.collector`) and of C++ tests (Microsoft Code Coverage of Visual Studio, native instrumentation): covered lines, branches and methods in the editor and the Test Coverage view.
- **Live Unit Testing**: the eye button of the Testing view (**Start Continuous Run**, on all tests or a test project, class or test) watches the sources, resources and project files of the test projects and of the projects they reference, transitively. After each change it marks their results outdated, builds and runs their selected tests again, without opening the failure peek (`testing.automaticallyOpenPeekViewDuringAutoRun`). Changes made during a run go to the next one; build outputs (`bin`, `obj`, `x64`, `Debug`, `Release`, `out`, `build`, `TestResults`…) are ignored.
- `ms.testExplorer`: `auto` leaves the .NET tests to the C# Dev Kit and the CTest tests to CMake Tools when they are installed (each has its own Test Explorer) and shows the C++ tests; `on` and `off` force it.
</details>

<details>
<summary><b>C/C++ IntelliSense</b></summary>

- MS Solution Manager registers as a configuration provider of the C/C++ extension (its documented API): the include paths, defines, language standard, compiler and Windows SDK of `.vcxproj` projects (MSBuild evaluation for the active solution configuration) and of CMake folder projects (File API compile groups) drive IntelliSense.
- The C/C++ extension asks once per folder whether to use MS Solution Manager. Configurations follow changes of the project files, of the active configuration and CMake configures. `ms.cppIntelliSense` turns the provider off.
</details>

<details>
<summary><b>Tools and diagnostics</b></summary>

- **Detected SDKs and Compilers**: .NET versions, SDKs, runtimes, workloads, `global.json`, MSBuild, Visual Studio instances, C++ toolsets, Windows SDKs and vcpkg.
- **Analyze Broken References**: missing projects, missing references and files, referenced projects that are not in the solution, evaluation problems (**Problems** panel). The warning node of a project opens the same analysis.
</details>

<details>
<summary><b>Project tools</b></summary>

From **Project Tools** in the project context menu and the **Tools** group of the Property Pages:

- **Target Frameworks…**: the target frameworks of SDK-style projects, checked in the list of frameworks the installed SDK supports with their status (targeting pack, workload missing, newer SDK required, out of support), OS-specific frameworks, and warnings about conditions on frameworks that are no longer targeted.
- **Project SDK Manager…**: the MSBuild SDKs of the project, the `global.json` of its folder (version, `rollForward`, `allowPrerelease`, `msbuild-sdks`; create, edit, delete), the installed .NET SDKs and the SDK actually resolved.
- **Build Events…**: pre-build and post-build command lines written like Visual Studio (`PreBuild` / `PostBuild` targets, or the properties of legacy projects); C++ pre-build, pre-link and post-build events per configuration.
- **Launch Profiles…** (.NET SDK-style projects; also in the debug group of the project context menu and in **Launch Profile…**): Visual Studio's launch profiles UI for `Properties\launchSettings.json` — **New** profile (Project, Executable, IIS Express, Docker, .NET SDK container, WSL), **Copy**, **Rename…** and **Delete**; the settings of the selected profile's kind (executable and working directory with **Browse…**, command line arguments, app URL, browser launch and URL, WSL distribution, container options, Hot Reload, native / SQL Server / WebView2 debugging, remote machine), its environment variables, and **Use for Start and Debug**. Edits keep the formatting and comments of the file; IIS Express, Docker and WSL profiles are listed and edited but started by Visual Studio.
- **Item Types…** and **Custom Build Actions…**: every item grouped by type with search and filters, the type of several items changed at once, and custom item types (`AvailableItemName`) that then appear in every Build Action list.
- **Item Metadata…**: the custom metadata of the selected items with where each one is defined; add, edit, rename or remove them on several items at once.
- **Project Overview** and **Project Capabilities…**: the evaluated `ProjectCapability` items, key properties, item counts and resolved SDKs (capabilities also appear in the Properties window).
</details>

<details>
<summary><b>C++ tools</b></summary>

- **Property Manager…**: the property sheets (`.props`) each configuration imports — Add Existing / Add New, Remove, Move Up / Move Down — applied to one or several configurations.
- **Edit Filters…**: the `.vcxproj.filters` tree with each filter's extensions; new, rename, move and delete filters, move files and **Sort files by extension masks**.
- **Precompiled Headers…** (Use / Create / Not Using, header and `.pch` per configuration, per-file overrides, Set Up Precompiled Header) and **Precompiled Header Diagnostics** (in the window and in **Problems**).
- **C++ Modules…**: module interface units, partitions and implementation units with their imports as a dependency view, module settings per configuration, Compile As, and **Add › Module Interface Unit (.ixx)…**.
- **Build Customizations…** (masm, marmasm, CUDA… from `$(VCTargetsPath)\BuildCustomizations`, or Find Existing) and **Custom Build Tool…** on files.
- **Retarget Projects…** (Windows SDK version and platform toolset of the checked projects) and **C++ Toolsets** (Visual Studio and Build Tools instances, MSVC versions, toolsets per platform, Clang).
</details>

<details>
<summary><b>Resources and designers</b></summary>

- `.resx` files open in the **Managed Resources Editor** (strings, images, icons, audio and files, Access Modifier) and `.settings` files in the **Settings Designer** (Name / Type / Scope / Value, connection strings). Saving regenerates `Resources.Designer.cs`/`.vb`, `Settings.Designer.cs`/`.vb` and the `App.config` sections like Visual Studio's custom tools.
- **Run Custom Tool** on the files whose Custom Tool is set (several files at once, or the active editor's file from the Command Palette) and **Transform All T4 Templates** (Command Palette):
  - `ResXFileCodeGenerator` / `PublicResXFileCodeGenerator` and the Settings generators regenerate their Designer class.
  - `TextTemplatingFileGenerator` transforms the T4 template with Visual Studio's `TextTransform.exe`, or the [dotnet-t4](https://www.nuget.org/packages/dotnet-t4) tool elsewhere. The output is named after the `output` directive and nested under the template (`LastGenOutput`, `DependentUpon`). Saving a template transforms it too, in trusted workspaces, like Visual Studio.
  - `TextTemplatingFilePreprocessor` (runtime templates) produces a partial class with dotnet-t4, in the namespace of the folder or `CustomToolNamespace`.
  - `MSBuild:<Target>` (e.g. `MSBuild:Compile`) runs the target on the project.
  - Template errors go to the Problems panel, and the previous output is kept until the template succeeds. Custom tools that only exist in Visual Studio (e.g. `MSDataSetGenerator`) are reported as such.
- **Resource View** (C++ projects) and the **Resource Editor** for `.rc` / `.rc2` files (**Open With Resource Editor**): resources by type and language, String Tables with the IDs of `resource.h`, Version Info, previews of icons, cursors, bitmaps, dialogs, menus and accelerators. UTF-16, UTF-8 and ANSI code page files keep their encoding.
- **Manifest Editor** (**Open With Manifest Editor**, **Add › Application Manifest File…**): execution level, supported OS, DPI awareness, long paths, UTF-8 code page, Common Controls v6, assembly identity.
- **Localization Manager…**: a `.resx` file side by side with its culture files, missing and empty translations highlighted, Add / Remove Culture.
- **Assembly Information…** (MSBuild properties of SDK projects, or `AssemblyInfo.cs` / `.vb`) and **Signing…** (strong name key: new `.snk` or password-protected `.pfx`, browse, delay sign, public key token).
</details>

<details>
<summary><b>Services, environments and containers</b></summary>

- **Connected Services…**: the OpenAPI, gRPC, WCF and service dependency references of a project, with Add, Update / Refresh and Remove.
- **Add › Service Reference…** (WCF / SOAP client generated by `dotnet-svcutil`, which the window can install as a local tool) and **Add › REST API Client…** (OpenAPI specification from a URL or a file, C# or TypeScript client generated at build time by NSwag, like `dotnet openapi`).
- **Environments…**: the environment of each launch profile and the `appsettings.{Environment}.json` files. **Manage User Secrets**: `secrets.json` in a grid with masked values (nothing is logged). **Certificates…**: the ASP.NET Core HTTPS development certificate (check, trust, clean, create, export) and the certificate files of the project.
- **Add › Docker Support…** (Visual Studio's multi-stage `Dockerfile`, `.dockerignore`, container launch profile) and **Add › Container Orchestrator Support…** (`docker-compose.yml` and its override); **Container…** edits the .NET SDK container settings and **Publish Container Image…** publishes to the local daemon, a registry or a tar archive.
- **Add › .NET Aspire Orchestrator Support…** (C# SDK-style executables targeting .NET 8 or later), after confirmation like Visual Studio:
  - When the solution has none, `<Solution>.AppHost` and `<Solution>.ServiceDefaults` are created by the official templates (`dotnet new aspire-apphost` / `aspire-servicedefaults`; the `Aspire.ProjectTemplates` package is installed on request) with the project's framework, and added to its solution folder. The current templates only offer .NET 10 and 11: the service defaults of a .NET 8 or 9 project are lowered to its framework. An existing app host (`Aspire.AppHost.Sdk` or the `Aspire.Hosting.AppHost` package) and service defaults project (`IsAspireSharedProject`) are reused; service defaults targeting a newer framework than the project are refused.
  - The project references the service defaults, and its startup code calls `builder.AddServiceDefaults()` and, for web apps, `app.MapDefaultEndpoints()` (a warning says so when no host builder is found).
  - The app host code registers the project: `builder.AddDotnetProject("<name>", "<path>")` with the current app hosts, which build and start the project from its path without a reference to it, or `builder.AddProject<Projects.<Name>>("<name>")` with a project reference for Aspire 9 to 13 app hosts.
  - The app host becomes the startup project and its code is shown. **Start Without Debugging** runs it with its first launch profile (the template's `https` one; Aspire requires `ASPIRE_ALLOW_UNSECURED_TRANSPORT=true` for its `http` one), which starts the Aspire dashboard and the projects.
- Web.config transforms (XDT):
  - **Add Config Transform** (context menu of `Web.config`) creates `Web.<Configuration>.config` for each configuration of the project that has none, nested under `Web.config`.
  - **Preview Transform** (context menu of a transform file, or the Command Palette) shows `Web.config` and its transformed version side by side. The transform runs with the `TransformXml` task of the installed .NET SDK, the one `dotnet publish` uses. Its warnings (an element that matches nothing) and errors go to the Problems panel.
- **Endpoints Explorer** (view of the Solution Explorer container, collapsed at first; **Endpoints Explorer** in the Command Palette): the endpoints of the ASP.NET Core projects of the current solution, read from their C# code without building, like Visual Studio's static discovery:
  - minimal APIs (`MapGet`, `MapPost`, `MapPut`, `MapDelete`, `MapPatch`, `MapMethods`) with the prefixes of their `MapGroup` calls, through local variables, chained calls and extension methods;
  - attribute-routed controller actions (`[Route]`, `[HttpGet]`…, `[AcceptVerbs]`, the `[controller]`, `[action]` and `[area]` tokens, `[ActionName]`, inherited routes; `[NonController]` and `[NonAction]` are skipped).

  Route strings may be literals, constants or concatenations. Endpoints registered by class libraries or built at run time are not listed, and saving a C# file of the project updates the list. Clicking an endpoint opens its code. **Generate Request** adds the request to `<Project>.http` (created when missing) in Visual Studio's format: `@<Project>_HostAddress` from the first `http` URL of the launch profiles, an `Accept: application/json` header, route parameters as variables, a JSON body for POST / PUT / PATCH.
- `.http` and `.rest` files: a **Send Request** CodeLens above each request sends it and shows the response (status, headers, indented JSON) beside the file. The syntax is Visual Studio's:
  - `###` separators, `#` / `//` comments, `@name=value` variables (which override the environment);
  - the environments of the nearest `http-client.env.json` and its `.user` file, chosen with the **Environment** CodeLens, with values from `$shared`, ASP.NET Core user secrets (`AspnetUserSecrets`) or DPAPI (`Encrypted`, Windows); Azure Key Vault values are not supported;
  - `$guid`, `$randomInt`, `$timestamp`, `$datetime` / `$localDatetime` (`iso8601`, `rfc1123`, custom formats, offsets), `$processEnv` and `$dotenv`;
  - request variables of named requests (`# @name login`, then `{{login.response.body.$.token}}` or `{{login.response.headers.Location}}`), with JSONPath; XPath is not supported.

  The ASP.NET Core development certificate is accepted for `localhost` only, and redirections are returned, not followed. When the REST Client extension is installed, its CodeLenses send the requests instead.
</details>

<details>
<summary><b>Code analysis</b></summary>

- **Manage Analyzers…**: the rule catalog of every analyzer assembly with default and effective severities and their origin; severities are written to a chosen `.editorconfig` or `.globalconfig`. **Add › Analyzer…** adds an analyzer assembly.
- **Source Generators…**: the generators of a project and the files they produce for the active configuration, computed in memory and opened read-only.
- **Remove Unused References…** (context menu of a C# / Visual Basic SDK-style project or its Dependencies node, **Analyze and Code Cleanup** menu), like Visual Studio: the compiler reports the assemblies the code uses (source generators included, every target framework of a multi-targeting project) and each one is attributed to the project references, packages and assemblies that bring it in, directly or through `project.assets.json`. The unused ones are listed with the reason (including those whose used assemblies another reference already brings, as in Visual Studio); those an unused `using` directive still needs and packages adding MSBuild props/targets are listed but not checked, and `TreatAsUsed` references are kept. Never-built referenced projects are built and stale restores redone first; a project that does not compile shows its errors instead. **Remove Selected** removes the checked references (`dotnet remove package` for packages).
- **EditorConfig Designer** for `.editorconfig` and `*.globalconfig` files (Whitespace, Code Style, Naming Style, Analyzers and other keys) and **Add › New EditorConfig**.
- **Run Code Cleanup** (**Analyze and Code Cleanup** menu of solutions and C# / Visual Basic projects): `dotnet format` applies the formatting, code style and analyzer preferences of the `.editorconfig` files to the files on disk (encodings and line endings kept), with the build output, progress and **Cancel Build**; unsaved documents are saved first.
- **Code Analysis Rule Set Editor** for `.ruleset` files, with **Migrate to .globalconfig**.
- **Class View** (view of the Solution Explorer container, collapsed at first; **Ctrl+Shift+C**, **Class View** in the **…** menu of Solution Explorer), like Visual Studio's: the C# and Visual Basic projects of the current solution with their namespaces, types and members, read from the compilation of the active configuration without building. Each type lists its **Base Types** and **Derived Types**, and a hover shows the declaration (with its modifiers, in the project's language) and its documentation comment. **Project References** lists the assemblies the project compiles against (framework, packages, referenced projects) with their public types and members. A click goes to the definition; the context menu has **Go To Definition**, **Browse Definition**, **Find All References** and **Copy Full Name**. Saved, created, deleted and renamed source files update the view; **Refresh** runs a design-time build (changed references).
- **Object Browser** (**Ctrl+Alt+J**, **Object Browser…** in the **…** menu of Solution Explorer and the title bar of Class View, **Browse Definition** in Class View): one window, like Visual Studio's, whose browse scope is a C# or Visual Basic project. The Objects pane lists the project's own assembly (expanded) and its referenced assemblies, then their namespaces and types; the Members pane lists the members of the selected type and the description pane shows the declaration, its documentation (summary, return value), the type it belongs to and links to the base and derived types. **Search** finds types and members in every assembly (exact names first, then names starting with the text, then those containing it). **Go To Definition**, **Find All References** (source symbols), **Copy Full Name** and **Refresh**; saving a source file of the project updates the window.
</details>

<details>
<summary><b>Project system diagnostics</b></summary>

- **Project Load Diagnostics…** (solution or project): load status, evaluation time, SDK resolution and `global.json`, MSBuild instance and toolset, imports with their conditions, evaluation errors, restore state and suggested fixes.
- **Build with Binary Log** and **Open Binary Log…**: the **MSBuild Structured Log Viewer** for `*.binlog` files (build, projects, targets, tasks and messages, search, evaluation details), responsive on large logs.
- **Design-Time Build Inspector…**: properties (evaluated and unevaluated, with their defining file and line), items, item definitions, imports and targets as the IDE's design-time builds see them, and **Run Design-Time Build**.
- **Project Compatibility Checker…** (solution): target frameworks, project references (NuGet nearest-framework rules), packages, SDKs, targeting packs, toolsets, Windows SDKs, MFC/ATL libraries of the C++ toolset (MSB8041/MSB8042) and platforms, with explanations and safe quick fixes.
</details>

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| **F5** / **Ctrl+F5** | Debug / run the startup projects (when defined) |
| **Ctrl+Shift+B** | Build Solution |
| **Ctrl+F7** | Compile the active C/C++ document (editor) or the selected C++ source file (in the view) |
| **Ctrl+Pause/Break** | Cancel Build |
| **Ctrl+Alt+L** | Show Solution Explorer |
| **Ctrl+;** | Search Solution Explorer |
| **Ctrl+Q** | All-in-One Search (Linux: **Ctrl+Alt+Q**, Ctrl+Q quits VS Code there) |
| **Ctrl+Shift+A** / **Shift+Alt+A** | Add New Item (in the view, and in the editor outside Linux) / Add Existing Item (in the view) |
| **Ctrl+[, P** / **Ctrl+[, O** | Pending Changes Filter / Open Files Filter (in the view) |
| **Ctrl+Alt+P** / **Shift+Alt+P** | Attach to Process / Reattach to Process |
| **Alt+F10** / **Ctrl+Shift+F5** / **Shift+F5** | Apply Code Changes / Restart Application / Stop Application while Hot Reload runs (Restart and Stop outside debugging) |
| **Ctrl+Alt+F2** | Diagnostic Tools (Linux: **Ctrl+Shift+Alt+F2**, Ctrl+Alt+F2 switches virtual consoles there) |
| **Ctrl+Shift+C** / **Ctrl+Alt+J** | Class View / Object Browser |
| **Alt+Enter** | Property Pages (project, solution) or Properties window (other items) |
| **F4** | Properties window for the selected item (in the view) |
| **F2**, **Delete**, **Ctrl+X/C/V** | Rename, delete, cut / copy / paste (in the view) |

In the windows (Property Pages, Configuration Manager, NuGet, designers…), the keyboard reaches everything a click does:

| Key | Action |
| --- | --- |
| **Tab** / **Shift+Tab** | Next / previous control, list entry or table row |
| **←** / **→**, **Home** / **End** | Previous / next tab, first / last tab (a tab strip is a single Tab stop) |
| **Space** | Select the focused row or list entry |
| **Enter** | Open the focused row or entry like a double-click, or select it when there is nothing to open |
| **→** / **←** | Expand / collapse the focused node of the C++ filters tree and of the resource tree of `.rc` files |

Screen readers are told the selected entry, the active tab and when a window is busy. High contrast themes outline the selection, and progress bars stop moving when motion is reduced (system setting or `workbench.reduceMotion`).

## Settings

Settings, commands, context keys and the task type start with `ms` (`drlove` up to 0.10.0). Settings still set under their former `drlove.*` names keep applying, and MS Solution Manager offers to rename them (with the C/C++ extension's `C_Cpp.default.configurationProvider`); keybindings that run `drlove.*` commands keep working.

| Setting | Default | Description |
| --- | --- | --- |
| `ms.visualStudioKeybindings` | `true` | Enable the Visual Studio shortcuts (F5, Ctrl+F5, Ctrl+Shift+B, Ctrl+F7, Ctrl+Alt+L, Ctrl+;, Ctrl+Q, Ctrl+Shift+A, Shift+Alt+A). |
| `ms.prefetch` | `true` | Evaluate loaded projects in the background when a solution is opened. |
| `ms.evaluationCache` | `true` | Keep the MSBuild evaluations of the projects between sessions and reuse them while the project files, their imports and their folders are unchanged. **Reload Solution** evaluates the projects of a solution again. |
| `ms.fileNesting` | `true` | Nest dependent files (`DependentUpon`, `.designer`, `.xaml.cs`, `appsettings.*.json`…). |
| `ms.trackActiveItem` | `false` | Automatically select the active document in Solution Explorer. |
| `ms.previewSelectedItems` | `false` | Open the file selected in Solution Explorer in the preview tab, without leaving Solution Explorer (Visual Studio's **Preview Selected Items**). |
| `ms.restoreHierarchyState` | `true` | Restore the expanded and collapsed nodes of Solution Explorer when the workspace is opened again. |
| `ms.saveBeforeBuild` | `true` | Save modified files before building. |
| `ms.fastUpToDateCheck` | `true` | Do not call MSBuild when the projects to build appear to be up to date (Visual Studio's fast up-to-date check): SDK-style .NET projects whose outputs are newer than their inputs are not built again. C++ and non-SDK projects are always built by MSBuild. |
| `ms.buildVerbosity` | `minimal` | MSBuild project build output verbosity: `quiet`, `minimal`, `normal`, `detailed` or `diagnostic`. |
| `ms.maxParallelBuilds` | `0` | Maximum number of parallel project builds (MSBuild `-maxCpuCount`). `0` keeps the default of the build tool: one per processor with `dotnet`, one with Visual Studio MSBuild. |
| `ms.stopBuildOnFirstError` | `false` | Stop building at the first error instead of building the remaining projects. |
| `ms.buildOutput` | `output` | Where builds show their output: `output` (Output panel, MS — Build) or `terminal` (MS — Build terminal, with the colors of MSBuild and of the build tools — the Output panel cannot show colors). The output channel always receives the text. |
| `ms.dialogStyle` | `window` | `window`: Property Pages, Configuration Manager, NuGet, Startup Projects, Batch Build… open as graphical windows. `quickPick`: keyboard-only Command Palette versions. |
| `ms.statusBar` | `true` | Show the solution configuration, startup project, Start and Build buttons in the status bar. |
| `ms.testExplorer` | `auto` | Show the .NET, C++ and CTest tests in the Testing view. `auto`: .NET tests unless the C# Dev Kit is installed, C++ tests (Windows), CTest tests unless CMake Tools is installed; `on`: always; `off`: never. |
| `ms.cppIntelliSense` | `true` | Provide the IntelliSense configuration of `.vcxproj` and CMake projects to the C/C++ extension. |
| `ms.promptForSymbolicRename` | `true` | When a renamed C# file declares a type of the same name, ask whether to rename the type and its references too (C# extension). |
| `ms.showCodeSymbols` | `true` | List the types and members of code files under them in Solution Explorer (C#, C/C++ and F# files, from their language extension). |
| `ms.cmakeGenerator` | *(empty)* | CMake generator of new build folders (empty: the CMake default). Existing build folders keep theirs. |
| `ms.cmakePath`, `ms.ninjaPath`, `ms.makePath`, `ms.mesonPath` | *(empty)* | Paths of the build tools of folder projects (empty: `PATH`, then the CMake and Ninja bundled with Visual Studio and the usual install folders, such as MSYS2 for make). |

The active configuration, target frameworks, startup projects, launch profiles and unloaded projects are stored **per solution in the workspace state**; they never modify the solution files. Only **Save Startup Projects as Profile…** and **Delete Profile…** write, when chosen, Visual Studio's `<Solution>.slnLaunch` or `.slnLaunch.user` file.

## Languages

MS Solution Manager follows the **VS Code display language** automatically — no setting to change. It ships in the languages of the G7 countries, using the official terminology of the localized Visual Studio (*Explorateur de solutions*, *Projektmappen-Explorer*, *Esplora soluzioni*, *ソリューション エクスプローラー*…):

| Language | Locale | Solution Explorer | Build Solution |
| --- | --- | --- | --- |
| English (default) | `en` | Solution Explorer | Build Solution |
| Français | `fr` | Explorateur de solutions | Générer la solution |
| Deutsch | `de` | Projektmappen-Explorer | Projektmappe erstellen |
| Italiano | `it` | Esplora soluzioni | Compila soluzione |
| 日本語 | `ja` | ソリューション エクスプローラー | ソリューションのビルド |

To switch, run **Configure Display Language** from the Command Palette, pick the language (VS Code installs its language pack) and restart.

- **Translated:** commands, context menus, settings, the walkthrough, every dialog and quick pick, tree labels (Dependencies, Packages, Frameworks…), notifications, build summaries, property pages and the error messages of the .NET helper.
- **Not translated:** the output of `dotnet` and MSBuild themselves (they follow the .NET SDK / Visual Studio language, e.g. `DOTNET_CLI_UI_LANGUAGE`), file names created on disk (`Class1.cs`, `Source1.cpp`), MSBuild names and values, and generated project contents.
- Missing a language? See [Localization](CONTRIBUTING.md#localization) — adding one is a matter of two JSON files.

## How it works

```mermaid
flowchart LR
  subgraph code["VS Code extension (TypeScript)"]
    tree["Solution Explorer<br/>TreeDataProvider"]
    ui["Commands and dialogs<br/>commands · managers · builds"]
    windows["Windows and designers (webviews)<br/>Property Pages · Properties<br/>Configuration Manager · NuGet…"]
    features["Feature areas<br/>solution · projects · cpp · resources<br/>services · analysis · diagnostics"]
    native["Folder Projects · Test Explorer<br/>IntelliSense provider"]
    client["SolutionParser.ts<br/>JSON-lines client"]
    tree --> client
    ui --> client
    ui --> windows
    features --> windows
    features --> client
    windows --> client
  end
  subgraph core[".NET helper (out/core/host)"]
    program["Program.cs<br/>request loop"]
    persistence["SolutionPersistence<br/>.sln · .slnx"]
    msbuild["MSBuild evaluation<br/>in-process via MSBuildLocator"]
    editor["Editor.cs · Changes.cs<br/>transactional edits"]
    build["Build.cs<br/>dotnet CLI · VS MSBuild (vswhere)"]
    areas["Features/*<br/>area actions (Roslyn, binary logs…)"]
    program --> persistence & msbuild & editor & build & areas
  end
  tools["Installed tools<br/>cmake · ctest · ninja · make · meson<br/>vstest · C/C++ extension"]
  client <-- "stdin / stdout" --> program
  native --> tools
```

- One .NET helper process runs per solution folder; the extension sends one JSON request per line and receives one JSON reply per line.
- Solutions are read and written with [`Microsoft.VisualStudio.SolutionPersistence`](https://github.com/microsoft/vs-solutionpersistence), the library used by Visual Studio itself.
- Projects are evaluated in-process with the MSBuild of the .NET SDK selected for the solution (`global.json` aware). When that is not possible, evaluation falls back to the MSBuild command line.
- Large solutions: the requests that only need the configurations, platforms, target frameworks and references of the projects (build order, Configuration Manager, the cycle checks of Project Dependencies and Add Reference) evaluate them without their file globs, in batches that share MSBuild's caches (SDK resolution, file system). On a solution of 400 SDK-style projects of 25 files each, the build order takes 12 seconds on the first request and 4 seconds afterwards (25 seconds before), the Configuration Manager reads the 400 projects in 4 seconds, and a full evaluation takes about 35 ms per project (54 ms before), so the background evaluation of `ms.prefetch` takes about 15 seconds.
- Project evaluations are kept in the extension's storage (`ms.evaluationCache`) with the time and size of everything they depend on: the project, its own imports (not those of the .NET SDK, Visual Studio or NuGet packages, covered by the MSBuild version), the `.user` file, the `Directory.Build.props` / `.targets` and `Directory.Packages.props` files of the parent folders (present or not), and the folders searched by globs (a file added, removed or renamed changes the time of its folder). A changed stamp, another MSBuild or another version of the helper evaluates the project again; an evaluation is not kept when one of its files changed less than two seconds before it. On 200 SDK-style projects, the evaluations take about 11 seconds, and about 1.5 seconds from the cache in a new session. The background evaluations run two at a time and pause while the tree or a command waits for one.
- Before a build, the fast up-to-date check (`ms.fastUpToDateCheck`) compares the outputs of the SDK-style .NET projects to build (with the projects they reference) with their inputs, the files copied to the output folder and the reference assemblies of their dependencies; MSBuild then only builds the projects that are not up to date and those depending on them, or nothing, and the build output says why each project builds. A failed or interrupted build, and a file changed after the start of the last build, make the projects build again; C++ and non-SDK projects are always given to MSBuild, which checks them.
- The windows are plain HTML/CSS/JavaScript webviews (no framework, strict Content Security Policy) styled with the VS Code theme variables. The page only renders the state sent by the extension and requests named actions; the extension performs every change with the same verified edits as the commands, then sends the new state.
- Each feature area (`src/features/<area>.ts` and `core/Features/<Area>Features.cs`) registers its commands, windows, designers and helper actions through shared extension points (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- Folder projects, CTest and IntelliSense use the installed tools and their documented interfaces (CMake File API, `ctest --show-only=json-v1`, `ninja -t targets`, `meson introspect`, the C/C++ extension's configuration provider API); .NET tests use the design-mode protocol of the .NET SDK's test platform, and C++ tests the same protocol with the test platform of Visual Studio.

## Safety of edits

> [!IMPORTANT]
> MSBuild can run code during evaluation: only open solutions you trust. Projects outside the workspace ask for permission first, and untrusted workspaces are not supported.

- **Every change is transactional:** minimal XML writes (comments, indentation, BOM and line endings preserved), MSBuild re-evaluation or solution re-read, then a full rollback if the result is not the expected one. Name collisions are refused and unsaved documents block the operation.
- **Remove and Exclude never delete anything.** Only **Delete** sends files to the recycle bin, after their references are removed.
- Renaming does not change source code, namespaces or other solutions, except the type rename of a C# file when you accept it. **Sync Namespaces** changes source code, after listing the files. Computed paths and imports may need a manual touch-up. Keep your work under version control.

## Known limitations

- No Windows Forms, WPF or XAML visual designers, Edit and Continue under the debugger, or IIS Express / Docker launch profiles (F5 starts `Project` and `Executable` profiles; containers run with Docker). **Open in Visual Studio** hands the files over to Visual Studio for these. **Start with Hot Reload** applies code changes without the debugger: the .NET runtime refuses the updates of `dotnet watch` while a debugger is attached ("Assembly updates cannot be applied while a debugger is attached."), so changes under the debugger must be applied by the debugger itself, which Visual Studio and C# Dev Kit do.
- Live Unit Testing reruns the selected tests of the affected test projects after building them, not only the tests that cover the changed lines (Visual Studio's instrumentation), and shows no coverage glyphs: **Run with Coverage** does.
- Hot Reload is `dotnet watch`, without the debugger: it starts SDK-style .NET executables only (not C++ or classic .NET Framework projects). Configurations built with optimizations (Release) cannot apply changes — the .NET 10 SDK and later restart the app for each change, the .NET 8 SDK ignores them — so MS Solution Manager warns about it. F# changes always restart the app. A change saved while `dotnet watch` is still loading the app it has just started may not be applied: **Restart Application** runs the saved code.
- C++ tests need Windows and the test platform of Visual Studio (Visual Studio or Build Tools with the C++ workload). Google Test and Boost.Test tests are debugged by starting the test program once per test, because the Google Test adapter only debugs inside Visual Studio. CTest tests run without code coverage.
- NuGet uses `PackageReference` and the `dotnet` CLI: `packages.config` projects are offered the migration to `PackageReference` instead of being managed in place. Their packages are restored by Visual Studio MSBuild only (NuGet does not restore `packages.config` with `dotnet`): without Visual Studio or Build Tools, an `MS0002` warning says so. C++ projects use vcpkg.
- **Publish…** publishes Folder profiles of SDK-style .NET projects. Profiles of the other kinds (IIS / Web Deploy, Web Deploy package, FTP, Azure, ClickOnce, container registry) are listed and their properties edited, but they are published from Visual Studio; classic .NET Framework projects too. ClickOnce manifest signing is edited in the project file (**Edit Project File**).
- **Diagnostic Tools** diagnose .NET (Core 3.0 and later) processes of the local machine, not .NET Framework, native or remote processes. When the tools are not installed, **Install** gets them from nuget.org (or the NuGet sources configured for the user) with the .NET SDK. CPU Usage samples .NET code: time spent in native code or waiting is one total. Counters refresh about every three seconds; their CPU figure is the runtime's own measure, which Windows counts in clock ticks of 15.6 ms, so a light load reads in steps and can show 0. Taking a memory snapshot runs a full garbage collection, which pauses the app for a moment. **.NET Async** lists the activities started during the collection; like in Visual Studio, an async method that finishes without waiting is not traced by the runtime. **Database** reads the events of Entity Framework Core (any database provider) and SqlClient; commands run directly with other ADO.NET providers (Npgsql, MySqlConnector, Microsoft.Data.Sqlite) are not listed.
- COM references are Windows only; `.vcxproj` builds and `cppvsdbg` debugging are Windows only (folder projects build anywhere their tools run).
- COM references and mixed C++/.NET solutions need a Visual Studio (or Build Tools) instance whose MSBuild accepts the .NET SDK selected by `global.json` and that provides the C++ toolset of the projects (for example, .NET SDK 11 needs MSBuild 18.11; a `v143` project in the same solution then needs an instance that has both).
- **F5** needs the C# extension (`ms-dotnettools.csharp`) for .NET and C/C++ (`ms-vscode.cpptools`) for C++; without them, MS Solution Manager offers to install them or to start without debugging.
- The type rename of Rename File and **Sync Namespaces** are C# only and use the C# extension (`ms-dotnettools.csharp`, or its open-source build for VSCodium): without it, files are renamed without the question and Sync Namespaces says it is needed. They rely on its language server having loaded the project; Sync Namespaces waits for it up to a minute.
- Linux, macOS and remote workspaces are less tested than Windows: the unit tests run on the three systems for every change and the integration tests nightly, but the VS Code host suites run on Windows only.
- The evaluation cache (`ms.evaluationCache`) does not see a change of environment variables, or of files that MSBuild reads through property functions (`$([System.IO.File]::ReadAllText(...))`) without importing them: **Reload Solution** evaluates the projects again.
- Like Visual Studio's, the fast up-to-date check only knows the inputs MSBuild evaluation lists: files that custom targets read without declaring them as `UpToDateCheckInput` items do not make a project build. Declare them, or set `DisableFastUpToDateCheck` to `true` in the project (or `ms.fastUpToDateCheck` to `false`).
- Settings saved by versions before 0.8.0 used another prefix and are not migrated: set the `ms.*` settings again.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Solution Explorer stays empty | Open the folder that contains the `.sln`, `.slnx` or `.slnf` file, or use **Open Solution…**, and trust the workspace: MSBuild runs code during evaluation, so untrusted workspaces are not supported. After **Close Solution**, **Recent Solutions…** opens it again. |
| A project shows *(load failed)* or *(unavailable)* | **Project Load Diagnostics…** (project or solution context menu) shows the SDK resolution, `global.json`, MSBuild instance, imports and evaluation errors with suggested fixes; then **Reload Project**. **Locate Project File…** points a moved project to its new file. |
| A .NET SDK is missing or too old | Install the .NET SDK 8 or later (`dotnet` in `PATH`) and the SDK that the solution's `global.json` asks for. **Detected SDKs and Compilers** lists the SDKs, workloads, MSBuild and Visual Studio instances, C++ toolsets and Windows SDKs found. |
| `MS0001` in **Problems** | No installed Visual Studio or Build Tools has the MSBuild version or the C++ toolset the solution needs: the message says what is missing. |
| `MS0002` in **Problems** | A `packages.config` project was restored with `dotnet`, which cannot restore it: build it with Visual Studio MSBuild, or use **Migrate packages.config to PackageReference…**. |
| **F5** offers to install an extension | Debugging uses the C# extension for .NET and the C/C++ extension for C++; **Ctrl+F5** runs the projects without them. |
| Nothing works in WSL, SSH or a container | MS Solution Manager runs on the remote machine: install the .NET SDK and the build tools there. |
| The tree misses a change made outside VS Code | **Reload Solution** reads the solution and evaluates all its projects again, without the evaluation cache. |
| Large solutions are slow to open | Evaluations are kept between sessions (`ms.evaluationCache`) and done in the background (`ms.prefetch`); builds skip up-to-date SDK-style projects (`ms.fastUpToDateCheck`). |
| Where are the logs? | **Output** panel: **MS — Build** (builds, folder projects, Code Cleanup), **MS — Packages** (NuGet and template packages), **MS — Tests** and **MS — Services**. |

Still stuck? [Open an issue](https://github.com/MaxDrLove/VisualStudioSolutionManager/issues) with the output of **Project Load Diagnostics…** or **MS — Build**.

## Development

Requirements: Node.js 22.13+, .NET SDK 8+ (10+ to run the tests), Windows with Visual Studio C++ tools for the C++ scenarios.

```powershell
npm ci
npm run compile      # dotnet publish core → out/core/host, then tsc
```

Press **F5** in VS Code to start an Extension Development Host.

| Script | Purpose |
| --- | --- |
| `npm run compile` | Build the .NET helper and the TypeScript extension |
| `npm run lint` | ESLint (`eslint.config.mjs`): the TypeScript sources, the window scripts (`media/webview`), the build scripts and the tests |
| `npm test` | Menu, localization, network, core, native build system, legacy, VSTest and unit test suites |
| `npm run test:vscode` | Integration suites in an isolated VS Code (`main`, `ui`, `debug`, `i18n`, `windows`, `folders`, `intellisense`, `legacy`, `testing`, `git`) |
| `npm run manifest` | Regenerate the `contributes` section of `package.json` (and `package.nls.json`) from `scripts/generate-manifest.js` |
| `npm run i18n` | Extract the translatable messages into `i18n/bundle.l10n.json` and check the fr / de / it / ja translations |
| `npm run media` | Render `media/icon.png` and `media/banner.png` from their SVG sources |
| `npm run screenshots` | Rebuild the *Aurora* demo solution and capture `media/screenshots/*.png` (Windows) |
| `npm run package` | Compile and create the `.vsix` |

<details>
<summary><b>Repository layout</b></summary>

```text
src/
  extension.ts            activation, file watcher, editor tracking
  views/SolutionExplorer.ts  tree provider, nodes, icons, workspace state
  views/FolderProjects.ts    Folder Projects view (CMake, Meson, Ninja, Make)
  commands.ts             structure, files, references, clipboard, search
  managers.ts             Configuration Manager, properties, NuGet, vcpkg, templates, tools (quick pick versions)
  builds.ts               build / run / debug, startup projects, launch profiles
  folders.ts              folder project commands: configure, build, run, debug
  testing.ts              Test Explorer (.NET and CTest)
  intellisense.ts         C/C++ extension configuration provider
  legacy.ts               packages.config migration
  statusBar.ts            Visual Studio toolbar in the status bar
  properties.ts           property page definitions (.NET and C++), build actions
  windows/                graphical windows: Window base class, Property Pages, Properties view, Configuration
                          Manager, Solution Property Pages, NuGet / vcpkg, Batch Build, designers (editors.ts)
  features/               feature areas: solution, projects, cpp, resources, services, analysis, diagnostics
  core/                   pure modules without VS Code: JSON-lines client, CLI helpers, project types, build systems,
                          VSTest and CTest clients, IntelliSense, NuGet, templates, launch, build output, file formats
core/                     .NET helper: solution persistence, MSBuild evaluation, transactional editor, builds,
                          Features/ (helper actions of the feature areas)
media/                    icons, banner, screenshots, webview/ (window runtime, styles and page scripts)
scripts/                  manifest generator (manifest/ per feature area), localization, media renderer, screenshot tooling
test/                     core, unit, native, menus, localization, network and VS Code integration suites (windows/ per window)
```
</details>

## Testing

The tests create temporary solutions with the .NET CLI (SDK 10 or later for `dotnet new sln --format`).

- **`npm test`** — real end-to-end scenarios:
  - `test/core.test.js`: reading and writing `.sln`/`.slnx`, MSBuild evaluation, files, folders, build actions, references, Configuration Manager, solution folders and items, dependencies and build order, `.slnx` migration, `.slnf` filters, conditional properties, C++ generation, build and launch (Windows), .NET launch (`launchSettings.json`), Hot Reload with `dotnet watch` (change applied in the same process, compilation error, fix, stop), publish profiles (listing, in-place edits, publishing with a Folder profile's configuration, runtime and single file, web profiles to their PublishUrl), COM references, mixed C++/.NET solutions, the Showcase sample (structure, evaluation, builds of every project, its program and tests), Code Cleanup with `dotnet format`, NuGet settings (effective sources compared with `dotnet nuget list source`, credentials, a disabled source and Package Source Mapping honored by restore from local feeds), .NET Aspire orchestration with an existing app host and service defaults, the evaluation cache (200 projects reused by a new helper, evaluated again after a file added to a project folder, a `Directory.Build.props` created or changed in a parent folder, and Reload Solution), the fast up-to-date check (missing outputs, changed sources and their dependent projects, copied files, restore files, an input changed during the last build, a failed build, `DisableFastUpToDateCheck`, Build Project Only), Class View and Object Browser symbols (C# and Visual Basic declarations, documentation comments, base and derived types, edited and added files, framework assemblies, search ranking), builds, cancellation and helpers.
  - `test/menus.test.js`: every `when` clause of the context menus and shortcuts, evaluated for each node type and state (read-only, missing, link, unloaded…).
  - `test/i18n.test.js`: every message is extractable, each language is complete with the same placeholders, and the .NET helper translates its messages from the bundle it is given.
  - `test/network.test.js` (Internet required): NuGet search and versions, `dotnet new` lists and creation, template package install / uninstall, vcpkg detection, manifest creation and port search, the .NET diagnostic tools (installed, then counters, a CPU trace and heap snapshots of a running program), and .NET Aspire Orchestrator Support from the templates (installed into a private `DOTNET_CLI_HOME`) for a .NET 8 and a .NET 11 web project, then a solution build; a SQL Server Database Project from its template, evaluated and built into a `.dacpac`; a TypeScript project from its template, built through the JavaScript SDK (private npm cache), started like Ctrl+F5 and tested with `npm test`.
  - `test/native.test.js`: real builds of folder projects with the installed tools (each case is skipped when its tools are missing) — CMake with its default generator and its CTest tests, CMake + Ninja in the Visual Studio developer environment, a hand-written `build.ninja`, an NMake makefile, compiler errors in the Problems format, cancellation and tools that cannot be started.
  - `test/legacy.test.js`: `packages.config` analysis and migration to `PackageReference` (packages restored into a temporary folder, never the user's NuGet cache); migration to Central Package Management in both version modes, into a new or existing `Directory.Packages.props`, restored from a local feed, and undone when NuGet would reject the result.
  - `test/vstest.test.js`: .NET test discovery, runs, code coverage, cancellation, the debugging handshake and missing SDK errors through the test platform of the .NET SDK.
  - `test/unit/*.test.js`: the pure modules — project type detection, build systems, IntelliSense configurations, CTest and VSTest parsing, and the logic of each feature area.
- **`npm run test:vscode`** (or `npm run test:vscode -- ui debug`) — isolated VS Code host (profile `.vscode-test/user-<suite>`, AI features off). Set `VSCODE_EXECUTABLE_PATH` to avoid downloading VS Code.
  - `main`: activation, tree, nesting, Show All Files, locate, unload, copy/paste, analysis, tools report, auto-refresh, per-solution settings, C# diagnostics and startup, the fast up-to-date check (no MSBuild for an up-to-date project, a build after a change) and the evaluation cache (reused after a refresh, evaluated again by Reload Solution), Endpoints Explorer (Generate Request, Send Request to a local server), .NET Aspire Orchestrator Support (confirmation, app host registration, startup project), and Hot Reload (build errors in Problems until fixed, Start with Hot Reload, Apply Code Changes, compilation error in Problems, Restart and Stop Application).
  - `ui`: every dialog-driven command with scripted answers (with `ms.dialogStyle` = `quickPick`) — solution structure, Configuration Manager, project and file properties, New Item, drag and drop, New Project, references (project, framework, assembly, COM), NuGet (project and solution), templates, C++ and vcpkg, CMake and TypeScript projects, shortcuts (Add New Item and Add Existing Item from the tree and the editor), search (names and file contents), All-in-One Search (with a workspace symbol provider registered by the test), Preview Selected Items, launch profiles, batch build, publish, pack, tests, build controls (solution folders, Build Selection, Run MSBuild Target, verbosity, parallel builds, stop at the first error), Open in Visual Studio, migration, new solution and sample solution, Save Solution As, Close / Reload / Recent Solutions, Open With, multi-project launch profiles (`.slnLaunch`), search options, Errors Only Filter, problem badges, restored expansion, types and members of code files (with a document symbol provider registered by the test), Scope to This with Back / Forward and the File System view (disk layout, project commands, Scope to This, locate, filters, redraw, Switch Views).
  - `windows`: the graphical windows and designers driven like a user (clicks and edits in the page) — Property Pages, the Properties window, Configuration Manager, Solution Property Pages, NuGet, NuGet settings, vcpkg, Batch Build and every window of the feature areas (`test/windows/<area>-<feature>.js`) — checking the files written and, where it matters, building the result; also Compile (Ctrl+F7), the developer command prompts with the installed MSVC, and Run Custom Tool / Transform All T4 Templates (T4 with TextTransform.exe, runtime templates when dotnet-t4 is installed), Edit CMake Presets and the CMake Presets editor, Add Config Transform / Preview Transform (XDT), Create Dump File and the Dump Summary (a .NET process dumped through its runtime, a native process with MiniDumpWriteDump, the dotnet-dump analyses when the tool is installed), the .NET Async and Database tools of Diagnostic Tools on a running program (async methods completed, faulted and canceled, Entity Framework Core and SqlClient commands each listed once, errors, Go to Source, Open Query, a cancelled collection), Class View (types, base and derived types, documentation, Go To Definition, Project References, a saved edit and a new file) and the Object Browser (members, description, search, links, update after a save, Refresh). `MS_WINDOWS=properties,nuget` runs a subset.
  - `debug`: F5 with the real `coreclr` and `cppvsdbg` debuggers (breakpoint hit, call stack, continue, end of session), then Attach to Process and Reattach to Process on running .NET and native programs. The C# and C/C++ extensions are installed in `.vscode-test/extensions` when needed.
  - `i18n`: VS Code in French (language pack installed in `.vscode-test/extensions-i18n`, `--locale=fr`): translated manifest, tree and .NET helper messages.
  - `folders`: Folder Projects next to a solution — CMake configure, targets, a compile error in Problems, Release build and start, CTest, Clean, an NMake makefile and Cancel Build, missing tool guidance, new build files.
  - `intellisense`: the C/C++ extension using the configurations of MS Solution Manager for a `.vcxproj` and a CMake project, proven by static assertions on the provided defines and include folders.
  - `legacy`: a .NET Framework project with `packages.config` — migration menus, Manage NuGet Packages proposing the migration, the migration itself and restore.
  - `testing`: Test Explorer on an MSTest project, a C++ Native Unit Test project (Windows) and a CMake project with CTest tests — build on Run, discovery, outcomes, failure locations, output, Run / Debug Test at Cursor with breakpoints, exit codes, Run with Coverage (covered lines and methods of the .NET and C++ code), continuous runs (Live Unit Testing: changes outside, in the test project, a new project reference and its code, stop) and `ms.testExplorer` = `off`.
  - `git`: a committed solution with changes — Pending Changes and Open Files filters, the Git status badges of projects and solutions, and the Git submenu (Stage, Unstage, Compare with Unmodified, View History, Annotate, Undo Changes), also on the folders of the File System view.
  - `csharp`: C# refactorings with the real C# extension — Rename File answering Yes (type and references renamed and saved), No and Cancel, a name already taken, a file not named after its type, the question turned off; Sync Namespaces on a folder then on the project (file-scoped and block-scoped namespaces, `using` directives added, matching, generated and partial files untouched), and the library still builds; the types and members of a file listed in Solution Explorer from the C# extension.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 MaxDrLove

<sub>MS Solution Manager is an independent community project, not a Microsoft product. It is not affiliated with, sponsored or endorsed by Microsoft. Microsoft, Visual Studio, Visual Studio Code, .NET, MSBuild and NuGet are trademarks of the Microsoft group of companies.</sub>
