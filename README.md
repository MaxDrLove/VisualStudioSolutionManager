<p align="center">
  <img src="media/banner.png" alt="MS Solution Manager — Visual Studio Solution Explorer for VS Code" width="100%">
</p>

<p align="center">
  <a href="https://github.com/MaxDrLove/VisualStudioSolutionManager/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/MaxDrLove/VisualStudioSolutionManager?label=release&color=8b5cf6"></a>
  <img alt="VS Code 1.85+" src="https://img.shields.io/badge/VS%20Code-1.85%2B-007ACC?logo=visualstudiocode&logoColor=white">
  <img alt="Visual Studio 2019 | 2022 | 2026" src="https://img.shields.io/badge/Visual%20Studio-2019%20%7C%202022%20%7C%202026-5C2D91?logo=visualstudio&logoColor=white">
  <img alt=".NET 8+" src="https://img.shields.io/badge/.NET-8%2B-512BD4?logo=dotnet&logoColor=white">
  <img alt="C# | VB | F# | C++" src="https://img.shields.io/badge/C%23%20%7C%20VB%20%7C%20F%23%20%7C%20C%2B%2B-projects-ec4899">
  <img alt="Languages: EN | FR | DE | IT | JA" src="https://img.shields.io/badge/languages-EN%20%7C%20FR%20%7C%20DE%20%7C%20IT%20%7C%20JA-0ea5e9">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-22c55e"></a>
</p>

<h3 align="center">Open a Visual Studio solution in VS Code, browse every project, change its structure, build and debug it —<br>without damaging a single file.</h3>

<p align="center">
  <b>MS Solution Manager</b> brings the Solution Explorer of <b>Microsoft Visual Studio 2026</b> (and 2022 / 2019) to VS Code:<br>
  <code>.sln</code> · <code>.slnx</code> · <code>.slnf</code> · <code>.csproj</code> · <code>.vbproj</code> · <code>.fsproj</code> · <code>.vcxproj</code> · <code>.shproj</code>, evaluated by the real MSBuild.
</p>

<p align="center">
  <img src="media/screenshots/explorer.png" alt="Solution Explorer with C#, F#, VB, C++ and test projects" width="92%">
</p>

---

## Contents

- [Highlights](#highlights)
- [Screenshots](#screenshots)
- [Visual Studio parity](#visual-studio-parity)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Features in detail](#features-in-detail)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Settings](#settings)
- [Languages](#languages)
- [How it works](#how-it-works)
- [Safety of edits](#safety-of-edits)
- [Known limitations](#known-limitations)
- [Development](#development)
- [Testing](#testing)
- [Contributing](#contributing) · [License](#license)

## Highlights

| | |
| --- | --- |
| 🗂️ **Real Solution Explorer** | Solution folders, Solution Items, projects with language icons, physical folders, C++ filters, linked and missing files, unloaded and unavailable projects, web sites, file nesting, Show All Files, Scope to This, extra Solution Explorer views, solution filters, search in names and file contents, Pending Changes and Open Files filters, Git submenu. |
| 🧠 **MSBuild, not regex** | Projects are evaluated by MSBuild: imports, conditions, globs, `Remove`, `.props`/`.targets`, shared projects — the tree shows exactly what Visual Studio shows. |
| 🛠️ **Edit the structure safely** | Add, remove, rename and move projects, folders and files; references; drag and drop; cut/copy/paste. Every change is transactional and verified, then rolled back if anything looks wrong. |
| ⚙️ **Configuration Manager** | Debug / Release / custom configurations × x86 / x64 / ARM64 / Any CPU, per-project mappings, Build / Deploy flags, conditional properties. |
| 🪟 **Visual Studio windows** | Project **Property Pages**, a **Properties** window docked under Solution Explorer (F4), **Configuration Manager**, **Solution Property Pages** (startup projects, dependencies, build order), **NuGet Package Manager**, **vcpkg** and **Batch Build** open as real windows — plus a Visual Studio toolbar in the status bar. |
| 🔨 **Build, run, debug** | Build / Rebuild / Clean / Restore / Publish / Pack / Test with the .NET CLI or Visual Studio MSBuild (picked with `vswhere`), errors in **Problems**, F5 / Ctrl+F5 on startup projects, Attach to Process, and **Open in Visual Studio** for its designers. |
| 📦 **Packages** | NuGet manager (project and solution: browse, update, consolidate, audit), `packages.config` migration to `PackageReference`, and vcpkg manifests for C++. |
| 📁 **Open Folder projects** | CMake (with presets), Meson, Ninja and Make projects in **Folder Projects**: configure, build targets, run and debug with the installed tools; MSVC, GCC and Clang errors in **Problems**. |
| 🧪 **Test Explorer** | .NET tests (MSTest, xUnit, NUnit…), C++ tests (Microsoft Native Unit Test, Google Test, Boost.Test) and CTest tests in the Testing view: run, debug, code coverage, outcomes, failure locations and output. |
| 💡 **C/C++ IntelliSense** | Include paths, defines, language standard and compiler of `.vcxproj` and CMake projects, provided to the C/C++ extension. |
| 🎨 **Designers and tools** | ResX, Settings, resource script (`.rc`), manifest, EditorConfig, rule set and `.binlog` designers; Target Frameworks, Property Manager, C++ Modules, Connected Services, Analyzers, Project Load Diagnostics and 27 other tool windows. |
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
| | New solution, migrate `.sln` → `.slnx`, import projects from a folder | ✅ |
| **Projects** | `.csproj`, `.vbproj`, `.fsproj`, `.vcxproj`, `.shproj`/`.projitems`, `.props`/`.targets` through MSBuild evaluation | ✅ |
| | New project (`dotnet new` templates, Visual C++ console / desktop / DLL / static library / empty) | ✅ |
| | Add existing, remove, rename, move, unload / reload, set as startup project (single or multiple) | ✅ |
| | Target frameworks (multi-targeting), project SDKs and `global.json`, capabilities, item types and custom build actions, build events, item metadata | ✅ |
| **Tree** | Folders and sub-folders, C++ filters, links, missing files, file nesting, Show All Files | ✅ |
| | Dependencies / References: projects, packages (with transitive), frameworks, assemblies, COM, analyzers, shared projects, vcpkg, build dependencies | ✅ |
| | Context menus (119 entries), drag and drop, cut / copy / paste, search, Scope to This, sync with active document, auto-refresh | ✅ |
| | Search Within File Contents, Pending Changes Filter and Open Files Filter, Git submenu (Commit or Stash, Undo Changes, Stage, Unstage, Compare with Unmodified, View History, Annotate) | ✅ |
| **Windows** | Property Pages, Properties window (F4) following the selection, Configuration Manager, Solution Property Pages, NuGet Package Manager, Batch Build as graphical windows; standard toolbar (configurations, Start, Build / Cancel) | ✅ |
| **Files** | New Item (built-in and `dotnet new` item templates), Existing Item, Add As Link, rename, exclude, delete, Include In Project | ✅ |
| | File properties: Build Action, Copy to Output Directory, Custom Tool, `DependentUpon`, Excluded From Build (C++) | ✅ |
| **References** | Project, assembly, framework, COM and shared project references (cycles refused), broken reference analysis | ✅ |
| **Configurations** | Debug / Release / custom × x86 / x64 / ARM64 / Any CPU, Configuration Manager, per-project mapping, conditional properties | ✅ |
| | Project properties (Application, Build, Code Analysis, Package, Publish, Signing / General, Debugging, VC++ Directories, C/C++, Linker, Librarian) | ✅ |
| | Project Dependencies and Project Build Order | ✅ |
| **C++** | Property Manager (property sheets), filters editor, precompiled headers and PCH diagnostics, C++20 modules, Build Customizations and Custom Build Tool, Retarget Projects (Windows SDK, toolset) | ✅ |
| | IntelliSense from the project configuration (C/C++ extension configuration provider) | ✅ |
| **Open Folder** | CMake (presets, targets from the File API), Meson, Ninja and Make projects: configure, build, rebuild, clean, run and debug targets | ✅ |
| **Build** | Build / Rebuild / Clean / Restore / Publish / Pack / Run Tests, Project Only, Batch Build, Build with Binary Log, cancel | ✅ |
| | .NET CLI and Visual Studio MSBuild, SDK / toolset / compiler detection, errors with navigation to the line | ✅ |
| **Run & debug** | F5 / Ctrl+F5 on startup projects, `launchSettings.json` profiles, C++ `LocalDebugger*` properties, Attach to Process / Reattach to Process | ✅ |
| **Testing** | Test Explorer: .NET tests (any VSTest adapter), C++ tests (Microsoft Native Unit Test, Google Test, Boost.Test) and CTest tests, run and debug, code coverage, outcomes and output | ✅ |
| **Packages** | NuGet (project and solution, consolidate, audit), `packages.config` migration, vcpkg manifests, `dotnet new` template packages | ✅ |
| **Resources** | Resource View and resource script editor (`.rc`), manifest, Settings and ResX designers, Localization Manager, Assembly Information, Signing | ✅ |
| **Services** | Connected Services, WCF service references, OpenAPI clients, environments, user secrets, development certificates, Docker support and container images | ✅ |
| **Code analysis** | Analyzers and rule severities, source generators, EditorConfig designer, rule sets (migration to `.globalconfig`) | ✅ |
| **Diagnostics** | Project load diagnostics, MSBuild structured log viewer, design-time build inspector, project compatibility checker | ✅ |
| **Designers** | Windows Forms / WPF / XAML designers, Edit and Continue, Live Unit Testing | ❌ **Open in Visual Studio** (see [limitations](#known-limitations)) |

## Requirements

| Component | Needed for | Version |
| --- | --- | --- |
| [VS Code](https://code.visualstudio.com/) | Everything (trusted workspace, local or remote) | 1.85 or later |
| [.NET SDK](https://dotnet.microsoft.com/download) (`dotnet` in `PATH`) | Reading solutions, MSBuild evaluation, .NET builds | 8 or later (+ the SDKs and workloads your projects need) |
| Visual Studio 2026 / 2022 / 2019 or Build Tools with C++ tools | C++ projects and their tests, COM references, mixed C++/.NET solutions (Windows); **Open in Visual Studio** needs the IDE | MSBuild 17.8+, toolset v143+ |
| [C#](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) extension | Debugging .NET projects and tests, attaching to .NET processes (offered when missing) | — |
| [C/C++](https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools) extension | Debugging C++ projects, C++ and CTest tests, attaching to native processes (offered when missing), IntelliSense from the project configuration | — |
| Git (VS Code's built-in Git extension) | Git submenu and Pending Changes Filter | — |
| vcpkg (optional) | vcpkg port search: `VCPKG_ROOT`, `vcpkg` in `PATH` or the instance bundled with Visual Studio | — |
| [CMake](https://cmake.org/) (optional) | CMake folder projects and their CTest tests: `drlove.cmakePath`, `PATH` or the CMake bundled with Visual Studio | 3.14 or later (3.21+ to show the output of passing and skipped CTest tests) |
| Ninja, GNU Make, Meson (optional) | Folder projects that use them (Ninja is also found in Visual Studio) | — |
| Docker (optional) | Running containers and publishing images to the local daemon; adding Docker files works without it | — |
| `dotnet-svcutil` (optional) | WCF service references (installed as a local tool of the solution from the window) | — |

> [!NOTE]
> In a mixed C++/.NET solution, the Visual Studio MSBuild must also support the .NET SDK selected by `global.json` (for example, .NET SDK 11 requires MSBuild 18.11). MS Solution Manager picks the best installed instance and explains what is missing otherwise.

> [!TIP]
> In a remote window (WSL, SSH, Dev Containers, Codespaces), VS Code installs MS Solution Manager on the remote machine: the .NET SDK and the build tools must be installed there.

## Installation

**From GitHub Releases (recommended)**

1. Download `drlove-solution-manager-<version>.vsix` from the [latest release](https://github.com/MaxDrLove/VisualStudioSolutionManager/releases/latest) (the file keeps the extension identifier `drlove.drlove-solution-manager`, so it installs over earlier versions).
2. Install it:
   ```powershell
   code --install-extension drlove-solution-manager-0.10.0.vsix
   ```
   or use **Extensions › … › Install from VSIX…** in VS Code.

**From source**

```powershell
git clone https://github.com/MaxDrLove/VisualStudioSolutionManager.git
cd VisualStudioSolutionManager
npm ci
npm run package        # compiles the TypeScript and the .NET core, then creates the .vsix
code --install-extension drlove-solution-manager-0.10.0.vsix
```

## Quick start

1. Open a folder that contains a `.sln`, `.slnx` or `.slnf` file — it is detected automatically.
2. Click the **Solution Explorer** icon (the heart tree) in the activity bar, or press **Ctrl+Alt+L**.
3. Right-click anything: solutions, folders, projects, dependencies and files all have Visual Studio-like context menus.
4. Pick the configuration with **Select Solution Configuration…** (view title menu or solution context menu), press **Ctrl+Shift+B** to build and **F5** to debug the startup project.

New here? Run **MS: Get Started** from the Command Palette for a guided walkthrough.

## Features in detail

<details open>
<summary><b>Solution Explorer</b></summary>

- Every solution of the workspace is listed in **Solution Explorer**. **Open Solution…** adds another one; **New Solution…** creates a `.slnx` or `.sln`.
- The tree shows solution folders, Solution Items, projects (icon by language), physical folders, C++ filters, links, missing files and unloaded projects. MSBuild evaluates the projects: imports, conditions, globs, `Remove`, `.props`, `.targets` and shared projects (`.shproj`/`.projitems`) decide what is displayed.
- **Dependencies** (**References** for C++) groups Projects, Packages (with transitive dependencies), Frameworks, Assemblies, COM, Analyzers, Shared Projects, vcpkg Packages and solution Build Dependencies.
- Project tooltips name the detected technology (*C# (.NET SDK) · Microsoft.NET.Sdk.Web*, *C++ (MFC)*, *Setup Project*…) and, when a technology needs other tools (setup projects, Xamarin, Linux C++…), explain why and what to use instead.
- File nesting like Visual Studio: `DependentUpon`, `.Designer.cs`, `.xaml.cs`, `.razor.cs`, `.min.js`, `appsettings.*.json`…
- **Show All Files** also shows files of the folder that are not part of the project; **Include In Project** adds them.
- **Scope to This**, **Search Solution Explorer** (**Ctrl+;**), **Sync with Active Document** and automatic tracking (`drlove.trackActiveItem`).
- **Search Within File Contents** (button of the search box, remembered per workspace) lists the lines of the solution files containing the text (case-insensitive, UTF-8 and UTF-16); choosing a line opens the file there.
- **Pending Changes Filter** (**Ctrl+[, P**) and **Open Files Filter** (**Ctrl+[, O**), from the filter button of the view: the tree keeps the files with Git changes, or open in editors, with the solutions, projects and folders containing them, and follows the changes until **Clear Filter**.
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
| **Configuration Manager** | **Configuration Manager…** | Active solution configuration and platform with `<New...>` / `<Edit...>`, and the project contexts grid (configuration, platform, Build, Deploy). |
| **NuGet Package Manager** | **Manage NuGet Packages…** (project or solution) | Browse / Installed / Updates / Consolidate tabs, search with prerelease, version choice, install / update / uninstall in one or several projects, vulnerability audit. |
| **vcpkg** | **Manage vcpkg Packages…** (C++) | Installed ports of the `vcpkg.json` manifest, port search, add / remove, manifest mode switch. |
| **Batch Build** | **Batch Build…** | Check configurations, then Build / Rebuild / Clean; Select All / Deselect All. |

The **status bar** holds Visual Studio's standard toolbar while a solution is open: the solution configuration (click to change it), ▶ the startup project (F5, or *Select Startup Item…*), ▷ Start Without Debugging and **Build**, which turns into a **Cancel** button while a build runs (`drlove.statusBar`).

Prefer the keyboard? Set `drlove.dialogStyle` to `quickPick` to use the Command Palette versions of these dialogs.
</details>

<details>
<summary><b>Solution structure</b></summary>

- **Add › New Project…**: `dotnet new` templates (C#, F#, VB, every installed template) or the Visual C++ generator (Console App, Windows Desktop Application, Dynamic-Link Library, Static Library, Empty Project) with the solution filters and platforms.
- **Add › Existing Project…** (multi-select), **Import Projects from Folder…**, **New Solution Folder…**, **Existing Solution Item…**.
- Rename, move (menu or drag and drop) and remove projects and solution folders. Removing a solution folder removes its projects from the solution without touching the disk.
- **Migrate to .slnx…** creates a verified copy of a `.sln` solution (the original is kept). **Save as Solution Filter (.slnf)…** creates a filter and opens it.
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
- Moving or copying files: inside a project, files are moved and references updated; between projects, drag and drop copies (like Visual Studio) and Cut/Paste moves. In C++ projects, moving changes the filter.
- File **Properties…**: Build Action, Copy to Output Directory, Copy to Publish Directory, Custom Tool, `DependentUpon`, Excluded From Build per configuration (C++). Changing the Build Action of a file included by an SDK glob keeps its metadata (`<None Remove>` + `<Content Include>`, like Visual Studio), and the reverse change goes back to the glob.
- References: project (cycles refused), assembly (file or name), shared framework, COM (registered type libraries), removal of any explicit reference.
</details>

<details>
<summary><b>Packages</b></summary>

- **Manage NuGet Packages…** (project): search (append ` -pre` for prerelease versions), version choice, install, change version, uninstall, updates and vulnerability audit, through the `dotnet` CLI.
- **Manage NuGet Packages for Solution…**: install into several projects, bulk updates, consolidation of diverging versions, vulnerabilities and package sources (output **MS — Packages**).
- **Manage vcpkg Packages…** (C++): `vcpkg.json` manifest of the project or solution, port search with the vcpkg bundled with Visual Studio (2022, 2026, Insiders) or the one in `VCPKG_ROOT`, add with features (`fmt`, `boost-asio[ssl]`), remove, enable manifest mode (`VcpkgEnableManifest`). A missing manifest is created with `vcpkg new --application` (the baseline required by Visual Studio's vcpkg). The first search on a machine downloads the vcpkg registry and can take several minutes.
- **Migrate packages.config to PackageReference…** (References node, `packages.config` file, or **Manage NuGet Packages** of such a project): the top-level and transitive packages and NuGet compatibility issues are listed first; after confirmation the project file is migrated in one transaction, with a backup and a report in the solution's `MigrationBackup` folder, and everything is undone when MSBuild rejects the result.
- **Manage Project Templates…** installs or uninstalls `dotnet new` template packages.
</details>

<details>
<summary><b>Configurations and properties</b></summary>

- **Select Solution Configuration…**: Debug, Release and custom configurations × platforms (x86, x64, ARM64, Any CPU…). The choice is local to the workspace.
- **Configuration Manager…**: active configuration, context of each project (project configuration and platform, Build, Deploy) for the active configuration, new configurations and platforms (copy settings from an existing one, optionally create them in `<Configurations>`/`<Platforms>` of SDK projects), rename and remove.
- Project **Properties…**: Application, Build, Code Analysis, Package, Publish and Signing pages for .NET; General, Debugging, VC++ Directories, vcpkg, C/C++, Linker and Librarian for C++. Each value applies to all configurations or to one project configuration (conditional property `'$(Configuration)|$(Platform)'=='…'`). **Other MSBuild property…** edits any property. Displayed values are evaluated by MSBuild for the selected configuration.
- **Project Dependencies…** (solution build dependencies, cycles refused) and **Project Build Order…**.
- **Displayed Target Framework…** for multi-targeted projects.
</details>

<details>
<summary><b>Build, run and debug</b></summary>

- **Build**, **Rebuild**, **Clean**, **Restore NuGet Packages**, **Publish**, **Run Tests** on the solution or a project; **Build Only This Project** ignores references; **Batch Build…** chains several configurations. **Ctrl+Shift+B** builds the solution.
- **Pack** creates the NuGet package of an SDK-style .NET project (`dotnet pack`, in the configuration of the project for the active solution configuration) and offers to open its folder.
- .NET projects build with `dotnet`; C++ projects, non-SDK projects, projects with COM references and solutions containing them build with Visual Studio MSBuild. The instance is chosen among all installed ones (previews last) from the minimum MSBuild version required by the .NET SDK and the C++ toolsets (`PlatformToolset`) the projects need; when none fits, an explicit `DRLOVE1` error appears in **Problems**. Unloaded and filtered-out projects are excluded from solution builds.
- Log in **Output › MS — Build**; errors and warnings in **Problems** with navigation to the line. Cancel with **Cancel Build** (view title), the notification or **Ctrl+Pause/Break**.
- **Set as Startup Project**, **Configure Startup Projects…** (several projects, each with or without debugging), **Launch Profile…** and **Open launchSettings.json** (created on demand).
- **F5** builds then debugs the startup projects (`coreclr` for .NET, `cppvsdbg` for C++); **Ctrl+F5** runs them without debugging in a task. `Project` and `Executable` profiles of `launchSettings.json` are supported (arguments, environment variables, working directory, URL and browser launch); for C++, the project `LocalDebugger*` properties.
- **Attach to Process…** (**Ctrl+Alt+P**) lists the running processes; the code type (.NET, .NET Framework or native) is detected from the modules they loaded, like Visual Studio's *Automatic* code type, and the C# or C/C++ debugger attaches. **Reattach to Process** (**Shift+Alt+P**) attaches again to a process with the name and code type of the last one, such as the new instance of a restarted program.
- **Open in Visual Studio** (Windows) opens the solution, or the selected files with `devenv /Edit`, in an installed Visual Studio 2026, 2022 or 2019 — for the Windows Forms, WPF and XAML designers and the other tools that VS Code does not have. **Open Solution in Visual Studio** is in the **…** menu of the view.
</details>

<details>
<summary><b>Folder projects: CMake, Meson, Ninja and Make</b></summary>

- The **Folder Projects** view lists the CMake, Meson, Ninja and Make projects of the workspace folders, like Visual Studio's Open Folder mode and CMake Targets View. Each project shows its build system and configuration (or CMake preset); targets come from the build system itself (CMake File API, `meson introspect`, `ninja -t targets`, makefile rules) and CMake targets list their source files.
- **Configure**, **Build**, **Rebuild**, **Clean**, **Run Tests**, **Build Target**, **Start Debugging** / **Start Without Debugging** of executable targets, **Select Folder Project Configuration…** (or CMake preset), **Delete Cache and Reconfigure** and **Open Build File**.
- The tools are found through the `drlove.cmakePath`, `drlove.ninjaPath`, `drlove.makePath` and `drlove.mesonPath` settings, `PATH`, the CMake and Ninja bundled with Visual Studio and the standard install folders. MSVC builds outside MSBuild get the Visual Studio developer environment. A missing tool comes with instructions to install it.
- Builds share **Output › MS — Build**, **Problems** (MSBuild, MSVC, GCC and Clang formats) and **Cancel Build** with solution builds.
</details>

<details>
<summary><b>Test Explorer</b></summary>

- The **Testing** view lists the .NET test projects of the solutions (MSTest, xUnit, NUnit… any VSTest adapter), grouped like Visual Studio's Test Explorer (project, namespace, class, test, data rows), their C++ test projects (Microsoft Native Unit Test Framework, Google Test, Boost.Test) and the CTest tests of the CMake folder projects at their `add_test` line.
- **Run** and **Debug** build first, like Visual Studio, then report outcomes, durations, failure messages at their location (with the stack for .NET) and the test output. Debugging attaches the C# debugger to the .NET test host, or starts the CTest program under the C/C++ debugger with the test's environment.
- .NET tests are discovered with the test platform of the .NET SDK, again after each build; CTest tests are listed by `ctest` once the project is configured.
- C++ tests (Windows) are discovered and run with the test platform of Visual Studio and its C++, Google Test and Boost.Test adapters, after the project is built. Debugging attaches `cppvsdbg` to the test host for Native Unit Tests, and starts the test program under it with `--gtest_filter` or `--run_test` for Google Test and Boost.Test. **Add › New Project…** offers a C++ Native Unit Test Project.
- **Run with Coverage** collects the code coverage of .NET tests (Microsoft Code Coverage, brought by `Microsoft.NET.Test.Sdk`, or `coverlet.collector`) and of C++ tests (Microsoft Code Coverage of Visual Studio, native instrumentation): covered lines, branches and methods in the editor and the Test Coverage view.
- `drlove.testExplorer`: `auto` leaves the .NET tests to the C# Dev Kit and the CTest tests to CMake Tools when they are installed (each has its own Test Explorer) and shows the C++ tests; `on` and `off` force it.
</details>

<details>
<summary><b>C/C++ IntelliSense</b></summary>

- MS Solution Manager registers as a configuration provider of the C/C++ extension (its documented API): the include paths, defines, language standard, compiler and Windows SDK of `.vcxproj` projects (MSBuild evaluation for the active solution configuration) and of CMake folder projects (File API compile groups) drive IntelliSense.
- The C/C++ extension asks once per folder whether to use MS Solution Manager. Configurations follow changes of the project files, of the active configuration and CMake configures. `drlove.cppIntelliSense` turns the provider off.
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
</details>

<details>
<summary><b>Code analysis</b></summary>

- **Manage Analyzers…**: the rule catalog of every analyzer assembly with default and effective severities and their origin; severities are written to a chosen `.editorconfig` or `.globalconfig`. **Add › Analyzer…** adds an analyzer assembly.
- **Source Generators…**: the generators of a project and the files they produce for the active configuration, computed in memory and opened read-only.
- **EditorConfig Designer** for `.editorconfig` and `*.globalconfig` files (Whitespace, Code Style, Naming Style, Analyzers and other keys) and **Add › New EditorConfig**.
- **Code Analysis Rule Set Editor** for `.ruleset` files, with **Migrate to .globalconfig**.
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
| **Ctrl+Pause/Break** | Cancel Build |
| **Ctrl+Alt+L** | Show Solution Explorer |
| **Ctrl+;** | Search Solution Explorer |
| **Ctrl+[, P** / **Ctrl+[, O** | Pending Changes Filter / Open Files Filter (in the view) |
| **Ctrl+Alt+P** / **Shift+Alt+P** | Attach to Process / Reattach to Process |
| **Alt+Enter** | Property Pages (project, solution) or Properties window (other items) |
| **F4** | Properties window for the selected item (in the view) |
| **F2**, **Delete**, **Ctrl+X/C/V** | Rename, delete, cut / copy / paste (in the view) |

## Settings

Settings, command identifiers, context keys and the `drlove` task type keep the `drlove` prefix of earlier versions, so existing settings, keybindings and `tasks.json` files keep working after the rename to MS Solution Manager.

| Setting | Default | Description |
| --- | --- | --- |
| `drlove.visualStudioKeybindings` | `true` | Enable the Visual Studio shortcuts (F5, Ctrl+F5, Ctrl+Shift+B, Ctrl+Alt+L, Ctrl+;). |
| `drlove.prefetch` | `true` | Evaluate loaded projects in the background when a solution is opened. |
| `drlove.fileNesting` | `true` | Nest dependent files (`DependentUpon`, `.designer`, `.xaml.cs`, `appsettings.*.json`…). |
| `drlove.trackActiveItem` | `false` | Automatically select the active document in Solution Explorer. |
| `drlove.saveBeforeBuild` | `true` | Save modified files before building. |
| `drlove.dialogStyle` | `window` | `window`: Property Pages, Configuration Manager, NuGet, Startup Projects, Batch Build… open as graphical windows. `quickPick`: keyboard-only Command Palette versions. |
| `drlove.statusBar` | `true` | Show the solution configuration, startup project, Start and Build buttons in the status bar. |
| `drlove.testExplorer` | `auto` | Show the .NET, C++ and CTest tests in the Testing view. `auto`: .NET tests unless the C# Dev Kit is installed, C++ tests (Windows), CTest tests unless CMake Tools is installed; `on`: always; `off`: never. |
| `drlove.cppIntelliSense` | `true` | Provide the IntelliSense configuration of `.vcxproj` and CMake projects to the C/C++ extension. |
| `drlove.cmakeGenerator` | *(empty)* | CMake generator of new build folders (empty: the CMake default). Existing build folders keep theirs. |
| `drlove.cmakePath`, `drlove.ninjaPath`, `drlove.makePath`, `drlove.mesonPath` | *(empty)* | Paths of the build tools of folder projects (empty: `PATH`, then the CMake and Ninja bundled with Visual Studio and the usual install folders, such as MSYS2 for make). |

The active configuration, target frameworks, startup projects, launch profiles and unloaded projects are stored **per solution in the workspace state**; they never modify the solution files.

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
- The windows are plain HTML/CSS/JavaScript webviews (no framework, strict Content Security Policy) styled with the VS Code theme variables. The page only renders the state sent by the extension and requests named actions; the extension performs every change with the same verified edits as the commands, then sends the new state.
- Each feature area (`src/features/<area>.ts` and `core/Features/<Area>Features.cs`) registers its commands, windows, designers and helper actions through shared extension points (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- Folder projects, CTest and IntelliSense use the installed tools and their documented interfaces (CMake File API, `ctest --show-only=json-v1`, `ninja -t targets`, `meson introspect`, the C/C++ extension's configuration provider API); .NET tests use the design-mode protocol of the .NET SDK's test platform, and C++ tests the same protocol with the test platform of Visual Studio.

## Safety of edits

> [!IMPORTANT]
> MSBuild can run code during evaluation: only open solutions you trust. Projects outside the workspace ask for permission first, and untrusted workspaces are not supported.

- **Every change is transactional:** minimal XML writes (comments, indentation, BOM and line endings preserved), MSBuild re-evaluation or solution re-read, then a full rollback if the result is not the expected one. Name collisions are refused and unsaved documents block the operation.
- **Remove and Exclude never delete anything.** Only **Delete** sends files to the recycle bin, after their references are removed.
- Renaming does not change source code, namespaces or other solutions. Computed paths and imports may need a manual touch-up. Keep your work under version control.

## Known limitations

- No Windows Forms, WPF or XAML visual designers, Edit and Continue, Live Unit Testing, or IIS Express / Docker launch profiles (F5 starts `Project` and `Executable` profiles; containers run with Docker). **Open in Visual Studio** hands the files over to Visual Studio for these.
- C++ tests need Windows and the test platform of Visual Studio (Visual Studio or Build Tools with the C++ workload). Google Test and Boost.Test tests are debugged by starting the test program once per test, because the Google Test adapter only debugs inside Visual Studio. CTest tests run without code coverage.
- NuGet uses `PackageReference` and the `dotnet` CLI: `packages.config` projects are offered the migration to `PackageReference` instead of being managed in place. Their packages are restored by Visual Studio MSBuild only (NuGet does not restore `packages.config` with `dotnet`): without Visual Studio or Build Tools, a `DRLOVE2` warning says so. C++ projects use vcpkg.
- Publishing profiles (`.pubxml`) and ClickOnce manifest signing are edited in the project file (**Edit Project File**).
- COM references are Windows only; `.vcxproj` builds and `cppvsdbg` debugging are Windows only (folder projects build anywhere their tools run).
- COM references and mixed C++/.NET solutions need a Visual Studio (or Build Tools) instance whose MSBuild accepts the .NET SDK selected by `global.json` and that provides the C++ toolset of the projects (for example, .NET SDK 11 needs MSBuild 18.11; a `v143` project in the same solution then needs an instance that has both).
- **F5** needs the C# extension (`ms-dotnettools.csharp`) for .NET and C/C++ (`ms-vscode.cpptools`) for C++; without them, MS Solution Manager offers to install them or to start without debugging.
- Linux, macOS and remote workspaces are less tested than Windows: the unit tests run on the three systems for every change and the integration tests nightly, but the VS Code host suites run on Windows only.
- Settings saved by versions before 0.8.0 used another prefix and are not migrated: set the `drlove.*` settings again.

## Development

Requirements: Node.js 22+, .NET SDK 8+ (10+ to run the tests), Windows with Visual Studio C++ tools for the C++ scenarios.

```powershell
npm ci
npm run compile      # dotnet publish core → out/core/host, then tsc
```

Press **F5** in VS Code to start an Extension Development Host.

| Script | Purpose |
| --- | --- |
| `npm run compile` | Build the .NET helper and the TypeScript extension |
| `npm test` | Menu, localization, network, core, native build system, legacy, VSTest and unit test suites |
| `npm run test:vscode` | Integration suites in an isolated VS Code (`main`, `ui`, `debug`, `l10n`, `windows`, `folders`, `intellisense`, `legacy`, `testing`, `git`) |
| `npm run manifest` | Regenerate the `contributes` section of `package.json` (and `package.nls.json`) from `scripts/generate-manifest.js` |
| `npm run l10n` | Extract the translatable messages into `l10n/bundle.l10n.json` and check the fr / de / it / ja translations |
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
  - `test/core.test.js`: reading and writing `.sln`/`.slnx`, MSBuild evaluation, files, folders, build actions, references, Configuration Manager, solution folders and items, dependencies and build order, `.slnx` migration, `.slnf` filters, conditional properties, C++ generation, build and launch (Windows), .NET launch (`launchSettings.json`), COM references, mixed C++/.NET solutions, builds, cancellation and helpers.
  - `test/menus.test.js`: every `when` clause of the context menus and shortcuts, evaluated for each node type and state (read-only, missing, link, unloaded…).
  - `test/l10n.test.js`: every message is extractable, each language is complete with the same placeholders, and the .NET helper translates its messages from the bundle it is given.
  - `test/network.test.js` (Internet required): NuGet search and versions, `dotnet new` lists and creation, template package install / uninstall, vcpkg detection, manifest creation and port search.
  - `test/native.test.js`: real builds of folder projects with the installed tools (each case is skipped when its tools are missing) — CMake with its default generator and its CTest tests, CMake + Ninja in the Visual Studio developer environment, a hand-written `build.ninja`, an NMake makefile, compiler errors in the Problems format, cancellation and tools that cannot be started.
  - `test/legacy.test.js`: `packages.config` analysis and migration to `PackageReference` (packages restored into a temporary folder, never the user's NuGet cache).
  - `test/vstest.test.js`: .NET test discovery, runs, code coverage, cancellation, the debugging handshake and missing SDK errors through the test platform of the .NET SDK.
  - `test/unit/*.test.js`: the pure modules — project type detection, build systems, IntelliSense configurations, CTest and VSTest parsing, and the logic of each feature area.
- **`npm run test:vscode`** (or `npm run test:vscode -- ui debug`) — isolated VS Code host (profile `.vscode-test/user-<suite>`, AI features off). Set `VSCODE_EXECUTABLE_PATH` to avoid downloading VS Code.
  - `main`: activation, tree, nesting, Show All Files, locate, unload, copy/paste, analysis, tools report, auto-refresh, per-solution settings, C# diagnostics and startup.
  - `ui`: every dialog-driven command with scripted answers (with `drlove.dialogStyle` = `quickPick`) — solution structure, Configuration Manager, project and file properties, New Item, drag and drop, New Project, references (project, framework, assembly, COM), NuGet (project and solution), templates, C++ and vcpkg, shortcuts, search (names and file contents), launch profiles, batch build, publish, pack, tests, Open in Visual Studio, migration and new solution.
  - `windows`: the graphical windows and designers driven like a user (clicks and edits in the page) — Property Pages, the Properties window, Configuration Manager, Solution Property Pages, NuGet, vcpkg, Batch Build and every window of the feature areas (`test/windows/<area>-<feature>.js`) — checking the files written and, where it matters, building the result. `DRLOVE_WINDOWS=properties,nuget` runs a subset.
  - `debug`: F5 with the real `coreclr` and `cppvsdbg` debuggers (breakpoint hit, call stack, continue, end of session), then Attach to Process and Reattach to Process on running .NET and native programs. The C# and C/C++ extensions are installed in `.vscode-test/extensions` when needed.
  - `l10n`: VS Code in French (language pack installed in `.vscode-test/extensions-l10n`, `--locale=fr`): translated manifest, tree and .NET helper messages.
  - `folders`: Folder Projects next to a solution — CMake configure, targets, a compile error in Problems, Release build and start, CTest, Clean, an NMake makefile and Cancel Build, missing tool guidance, new build files.
  - `intellisense`: the C/C++ extension using the configurations of MS Solution Manager for a `.vcxproj` and a CMake project, proven by static assertions on the provided defines and include folders.
  - `legacy`: a .NET Framework project with `packages.config` — migration menus, Manage NuGet Packages proposing the migration, the migration itself and restore.
  - `testing`: Test Explorer on an MSTest project, a C++ Native Unit Test project (Windows) and a CMake project with CTest tests — build on Run, discovery, outcomes, failure locations, output, Run / Debug Test at Cursor with breakpoints, exit codes, Run with Coverage (covered lines and methods of the .NET and C++ code) and `drlove.testExplorer` = `off`.
  - `git`: a committed solution with changes — Pending Changes and Open Files filters, and the Git submenu (Stage, Unstage, Compare with Unmodified, View History, Annotate, Undo Changes).

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 MaxDrLove

<sub>MS Solution Manager is an independent community project, not a Microsoft product. It is not affiliated with, sponsored or endorsed by Microsoft. Microsoft, Visual Studio, Visual Studio Code, .NET, MSBuild and NuGet are trademarks of the Microsoft group of companies.</sub>
