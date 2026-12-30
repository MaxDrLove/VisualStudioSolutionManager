<p align="center">
  <img src="media/banner.png" alt="Dr.Love Solution Manager — Visual Studio Solution Explorer for VS Code" width="100%">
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
  <b>Dr.Love Solution Manager</b> brings the Solution Explorer of <b>Microsoft Visual Studio 2026</b> (and 2022 / 2019) to VS Code:<br>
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
| 🗂️ **Real Solution Explorer** | Solution folders, Solution Items, projects with language icons, physical folders, C++ filters, linked and missing files, unloaded projects, file nesting, Show All Files, Scope to This, search. |
| 🧠 **MSBuild, not regex** | Projects are evaluated by MSBuild: imports, conditions, globs, `Remove`, `.props`/`.targets`, shared projects — the tree shows exactly what Visual Studio shows. |
| 🛠️ **Edit the structure safely** | Add, remove, rename and move projects, folders and files; references; drag and drop; cut/copy/paste. Every change is transactional and verified, then rolled back if anything looks wrong. |
| ⚙️ **Configuration Manager** | Debug / Release / custom configurations × x86 / x64 / ARM64 / Any CPU, per-project mappings, Build / Deploy flags, conditional properties. |
| 🪟 **Visual Studio windows** | Project **Property Pages**, a **Properties** window docked under Solution Explorer (F4), **Configuration Manager**, **Solution Property Pages** (startup projects, dependencies, build order), **NuGet Package Manager**, **vcpkg** and **Batch Build** open as real windows — plus a Visual Studio toolbar in the status bar. |
| 🔨 **Build, run, debug** | Build / Rebuild / Clean / Restore / Publish / Test with the .NET CLI or Visual Studio MSBuild (picked with `vswhere`), errors in **Problems**, F5 / Ctrl+F5 on startup projects. |
| 📦 **Packages** | NuGet manager (project and solution: browse, update, consolidate, audit) and vcpkg manifests for C++. |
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

| Area | Visual Studio Solution Explorer | Dr.Love |
| --- | --- | :---: |
| **Solutions** | `.sln` and `.slnx` detection and full reading (solution folders, items, nested projects, configurations) | ✅ |
| | Solution filters (`.slnf`), multiple solutions in one workspace | ✅ |
| | New solution, migrate `.sln` → `.slnx`, import projects from a folder | ✅ |
| **Projects** | `.csproj`, `.vbproj`, `.fsproj`, `.vcxproj`, `.shproj`/`.projitems`, `.props`/`.targets` through MSBuild evaluation | ✅ |
| | New project (`dotnet new` templates, Visual C++ console / desktop / DLL / static library / empty) | ✅ |
| | Add existing, remove, rename, move, unload / reload, set as startup project (single or multiple) | ✅ |
| **Tree** | Folders and sub-folders, C++ filters, links, missing files, file nesting, Show All Files | ✅ |
| | Dependencies / References: projects, packages (with transitive), frameworks, assemblies, COM, analyzers, shared projects, vcpkg, build dependencies | ✅ |
| | Context menus (67 entries), drag and drop, cut / copy / paste, search, Scope to This, sync with active document, auto-refresh | ✅ |
| **Windows** | Property Pages, Properties window (F4) following the selection, Configuration Manager, Solution Property Pages, NuGet Package Manager, Batch Build as graphical windows; standard toolbar (configurations, Start, Build / Cancel) | ✅ |
| **Files** | New Item (built-in and `dotnet new` item templates), Existing Item, Add As Link, rename, exclude, delete, Include In Project | ✅ |
| | File properties: Build Action, Copy to Output Directory, Custom Tool, `DependentUpon`, Excluded From Build (C++) | ✅ |
| **References** | Project, assembly, framework and COM references (cycles refused), broken reference analysis | ✅ |
| **Configurations** | Debug / Release / custom × x86 / x64 / ARM64 / Any CPU, Configuration Manager, per-project mapping, conditional properties | ✅ |
| | Project properties (Application, Build, Code Analysis, Package, Publish, Signing / General, Debugging, VC++ Directories, C/C++, Linker, Librarian) | ✅ |
| | Project Dependencies and Project Build Order | ✅ |
| **Build** | Build / Rebuild / Clean / Restore / Publish / Run Tests, Project Only, Batch Build, cancel | ✅ |
| | .NET CLI and Visual Studio MSBuild, SDK / toolset / compiler detection, errors with navigation to the line | ✅ |
| **Run & debug** | F5 / Ctrl+F5 on startup projects, `launchSettings.json` profiles, C++ `LocalDebugger*` properties | ✅ |
| **Packages** | NuGet (project and solution, consolidate, audit), vcpkg manifests, `dotnet new` template packages | ✅ |
| **Designers** | Windows Forms / WPF / resource designers, Edit and Continue, Live Unit Testing | ❌ (see [limitations](#known-limitations)) |

## Requirements

| Component | Needed for | Version |
| --- | --- | --- |
| [VS Code](https://code.visualstudio.com/) | Everything (trusted, local workspace) | 1.85 or later |
| [.NET SDK](https://dotnet.microsoft.com/download) (`dotnet` in `PATH`) | Reading solutions, MSBuild evaluation, .NET builds | 8 or later (+ the SDKs and workloads your projects need) |
| Visual Studio 2026 / 2022 / 2019 or Build Tools with C++ tools | C++ projects, COM references, mixed C++/.NET solutions (Windows) | MSBuild 17.8+, toolset v143+ |
| [C#](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) extension | Debugging .NET projects (offered when missing) | — |
| [C/C++](https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools) extension | Debugging C++ projects (offered when missing) | — |
| vcpkg (optional) | vcpkg port search: `VCPKG_ROOT`, `vcpkg` in `PATH` or the instance bundled with Visual Studio | — |

> [!NOTE]
> In a mixed C++/.NET solution, the Visual Studio MSBuild must also support the .NET SDK selected by `global.json` (for example, .NET SDK 11 requires MSBuild 18.11). Dr.Love picks the best installed instance and explains what is missing otherwise.

## Installation

**From GitHub Releases (recommended)**

1. Download `drlove-solution-manager-<version>.vsix` from the [latest release](https://github.com/MaxDrLove/VisualStudioSolutionManager/releases/latest).
2. Install it:
   ```powershell
   code --install-extension drlove-solution-manager-0.8.0.vsix
   ```
   or use **Extensions › … › Install from VSIX…** in VS Code.

**From source**

```powershell
git clone https://github.com/MaxDrLove/VisualStudioSolutionManager.git
cd VisualStudioSolutionManager
npm ci
npm run package        # compiles the TypeScript and the .NET core, then creates the .vsix
code --install-extension drlove-solution-manager-0.8.0.vsix
```

## Quick start

1. Open a folder that contains a `.sln`, `.slnx` or `.slnf` file — it is detected automatically.
2. Click the **Solution Explorer** icon (the heart tree) in the activity bar, or press **Ctrl+Alt+L**.
3. Right-click anything: solutions, folders, projects, dependencies and files all have Visual Studio-like context menus.
4. Pick the configuration with **Select Solution Configuration…** (view title menu or solution context menu), press **Ctrl+Shift+B** to build and **F5** to debug the startup project.

New here? Run **Dr.Love: Get Started** from the Command Palette for a guided walkthrough.

## Features in detail

<details open>
<summary><b>Solution Explorer</b></summary>

- Every solution of the workspace is listed in **Solution Explorer**. **Open Solution…** adds another one; **New Solution…** creates a `.slnx` or `.sln`.
- The tree shows solution folders, Solution Items, projects (icon by language), physical folders, C++ filters, links, missing files and unloaded projects. MSBuild evaluates the projects: imports, conditions, globs, `Remove`, `.props`, `.targets` and shared projects (`.shproj`/`.projitems`) decide what is displayed.
- **Dependencies** (**References** for C++) groups Projects, Packages (with transitive dependencies), Frameworks, Assemblies, COM, Analyzers, Shared Projects, vcpkg Packages and solution Build Dependencies.
- File nesting like Visual Studio: `DependentUpon`, `.Designer.cs`, `.xaml.cs`, `.razor.cs`, `.min.js`, `appsettings.*.json`…
- **Show All Files** also shows files of the folder that are not part of the project; **Include In Project** adds them.
- **Scope to This**, **Search Solution Explorer** (**Ctrl+;**), **Sync with Active Document** and automatic tracking (`drlove.trackActiveItem`).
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
- **Manage NuGet Packages for Solution…**: install into several projects, bulk updates, consolidation of diverging versions, vulnerabilities and package sources (output **Dr.Love — Packages**).
- **Manage vcpkg Packages…** (C++): `vcpkg.json` manifest of the project or solution, port search with the vcpkg bundled with Visual Studio (2022, 2026, Insiders) or the one in `VCPKG_ROOT`, add with features (`fmt`, `boost-asio[ssl]`), remove, enable manifest mode (`VcpkgEnableManifest`). A missing manifest is created with `vcpkg new --application` (the baseline required by Visual Studio's vcpkg).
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
- .NET projects build with `dotnet`; C++ projects, non-SDK projects, projects with COM references and solutions containing them build with Visual Studio MSBuild. The instance is chosen among all installed ones (previews last) from the minimum MSBuild version required by the .NET SDK and the C++ toolsets (`PlatformToolset`) the projects need; when none fits, an explicit `DRLOVE1` error appears in **Problems**. Unloaded and filtered-out projects are excluded from solution builds.
- Log in **Output › Dr.Love — Build**; errors and warnings in **Problems** with navigation to the line. Cancel with **Cancel Build** (view title), the notification or **Ctrl+Pause/Break**.
- **Set as Startup Project**, **Configure Startup Projects…** (several projects, each with or without debugging), **Launch Profile…** and **Open launchSettings.json** (created on demand).
- **F5** builds then debugs the startup projects (`coreclr` for .NET, `cppvsdbg` for C++); **Ctrl+F5** runs them without debugging in a task. `Project` and `Executable` profiles of `launchSettings.json` are supported (arguments, environment variables, working directory, URL and browser launch); for C++, the project `LocalDebugger*` properties.
</details>

<details>
<summary><b>Tools and diagnostics</b></summary>

- **Detected SDKs and Compilers**: .NET versions, SDKs, runtimes, workloads, `global.json`, MSBuild, Visual Studio instances, C++ toolsets, Windows SDKs and vcpkg.
- **Analyze Broken References**: missing projects, missing references and files, referenced projects that are not in the solution, evaluation problems (**Problems** panel). The warning node of a project opens the same analysis.
</details>

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| **F5** / **Ctrl+F5** | Debug / run the startup projects (when defined) |
| **Ctrl+Shift+B** | Build Solution |
| **Ctrl+Pause/Break** | Cancel Build |
| **Ctrl+Alt+L** | Show Solution Explorer |
| **Ctrl+;** | Search Solution Explorer |
| **Alt+Enter** | Property Pages (project, solution) or Properties window (other items) |
| **F4** | Properties window for the selected item (in the view) |
| **F2**, **Delete**, **Ctrl+X/C/V** | Rename, delete, cut / copy / paste (in the view) |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `drlove.visualStudioKeybindings` | `true` | Enable the Visual Studio shortcuts (F5, Ctrl+F5, Ctrl+Shift+B, Ctrl+Alt+L, Ctrl+;). |
| `drlove.prefetch` | `true` | Evaluate loaded projects in the background when a solution is opened. |
| `drlove.fileNesting` | `true` | Nest dependent files (`DependentUpon`, `.designer`, `.xaml.cs`, `appsettings.*.json`…). |
| `drlove.trackActiveItem` | `false` | Automatically select the active document in Solution Explorer. |
| `drlove.saveBeforeBuild` | `true` | Save modified files before building. |
| `drlove.dialogStyle` | `window` | `window`: Property Pages, Configuration Manager, NuGet, Startup Projects, Batch Build… open as graphical windows. `quickPick`: keyboard-only Command Palette versions. |
| `drlove.statusBar` | `true` | Show the solution configuration, startup project, Start and Build buttons in the status bar. |

The active configuration, target frameworks, startup projects, launch profiles and unloaded projects are stored **per solution in the workspace state**; they never modify the solution files.

## Languages

Dr.Love follows the **VS Code display language** automatically — no setting to change. It ships in the languages of the G7 countries, using the official terminology of the localized Visual Studio (*Explorateur de solutions*, *Projektmappen-Explorer*, *Esplora soluzioni*, *ソリューション エクスプローラー*…):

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
    windows["Windows (webviews)<br/>Property Pages · Properties<br/>Configuration Manager · NuGet…"]
    client["SolutionParser.ts<br/>JSON-lines client"]
    tree --> client
    ui --> client
    ui --> windows
    windows --> client
  end
  subgraph core[".NET helper (out/core/host)"]
    program["Program.cs<br/>request loop"]
    persistence["SolutionPersistence<br/>.sln · .slnx"]
    msbuild["MSBuild evaluation<br/>in-process via MSBuildLocator"]
    editor["Editor.cs · Changes.cs<br/>transactional edits"]
    build["Build.cs<br/>dotnet CLI · VS MSBuild (vswhere)"]
    program --> persistence & msbuild & editor & build
  end
  client <-- "stdin / stdout" --> program
```

- One .NET helper process runs per solution folder; the extension sends one JSON request per line and receives one JSON reply per line.
- Solutions are read and written with [`Microsoft.VisualStudio.SolutionPersistence`](https://github.com/microsoft/vs-solutionpersistence), the library used by Visual Studio itself.
- Projects are evaluated in-process with the MSBuild of the .NET SDK selected for the solution (`global.json` aware). When that is not possible, evaluation falls back to the MSBuild command line.
- The windows are plain HTML/CSS/JavaScript webviews (no framework, strict Content Security Policy) styled with the VS Code theme variables. The page only renders the state sent by the extension and requests named actions; the extension performs every change with the same verified edits as the commands, then sends the new state.

## Safety of edits

> [!IMPORTANT]
> MSBuild can run code during evaluation: only open solutions you trust. Projects outside the workspace ask for permission first, and untrusted workspaces are not supported.

- **Every change is transactional:** minimal XML writes (comments, indentation, BOM and line endings preserved), MSBuild re-evaluation or solution re-read, then a full rollback if the result is not the expected one. Name collisions are refused and unsaved documents block the operation.
- **Remove and Exclude never delete anything.** Only **Delete** sends files to the recycle bin, after their references are removed.
- Renaming does not change source code, namespaces or other solutions. Computed paths and imports may need a manual touch-up. Keep your work under version control.

## Known limitations

- No visual designers (Windows Forms, WPF, resources), Edit and Continue, Live Unit Testing or IIS Express / Docker profiles.
- NuGet uses `PackageReference` and the `dotnet` CLI (no `packages.config`); C++ projects use vcpkg.
- Adding a reference to a shared project and specialized property pages (`.pubxml` publishing, manifest signing) are done in the project file (**Edit Project File**).
- COM references are Windows only; C++ builds and `cppvsdbg` debugging are Windows only.
- COM references and mixed C++/.NET solutions need a Visual Studio (or Build Tools) instance whose MSBuild accepts the .NET SDK selected by `global.json` and that provides the C++ toolset of the projects (for example, .NET SDK 11 needs MSBuild 18.11; a `v143` project in the same solution then needs an instance that has both).
- **F5** needs the C# extension (`ms-dotnettools.csharp`) for .NET and C/C++ (`ms-vscode.cpptools`) for C++; without them, Dr.Love offers to install them or to start without debugging.
- Settings saved by versions before 0.8.0 used another prefix and are not migrated: set the `drlove.*` settings again.

## Development

Requirements: Node.js 20+, .NET SDK 8+ (10+ to run the tests), Windows with Visual Studio C++ tools for the C++ scenarios.

```powershell
npm ci
npm run compile      # dotnet publish core → out/core/host, then tsc
```

Press **F5** in VS Code to start an Extension Development Host.

| Script | Purpose |
| --- | --- |
| `npm run compile` | Build the .NET helper and the TypeScript extension |
| `npm test` | Core, menu and network test suites |
| `npm run test:vscode` | Integration suites in an isolated VS Code (`main`, `ui`, `debug`, `l10n`, `windows`) |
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
  commands.ts             structure, files, references, clipboard, search
  managers.ts             Configuration Manager, properties, NuGet, vcpkg, templates, tools (quick pick versions)
  builds.ts               build / run / debug, startup projects, launch profiles
  statusBar.ts            Visual Studio toolbar in the status bar
  properties.ts           property page definitions (.NET and C++), build actions
  windows/                graphical windows: Window base class, Property Pages, Properties view, Configuration
                          Manager, Solution Property Pages, NuGet / vcpkg, Batch Build
  core/                   JSON-lines client and CLI helpers (NuGet, templates, launch, build output)
core/                     .NET helper: solution persistence, MSBuild evaluation, transactional editor, builds
media/                    icons, banner, screenshots, webview/ (window runtime, styles and page scripts)
scripts/                  manifest generator, media renderer, screenshot tooling
test/                     core, menus, network and VS Code integration suites
```
</details>

## Testing

The tests create temporary solutions with the .NET CLI (SDK 10 or later for `dotnet new sln --format`).

- **`npm test`** — real end-to-end scenarios:
  - `test/core.test.js`: reading and writing `.sln`/`.slnx`, MSBuild evaluation, files, folders, build actions, references, Configuration Manager, solution folders and items, dependencies and build order, `.slnx` migration, `.slnf` filters, conditional properties, C++ generation, build and launch (Windows), .NET launch (`launchSettings.json`), COM references, mixed C++/.NET solutions, builds, cancellation and helpers.
  - `test/menus.test.js`: every `when` clause of the context menus and shortcuts, evaluated for each node type and state (read-only, missing, link, unloaded…).
  - `test/l10n.test.js`: every message is extractable, each language is complete with the same placeholders, and the .NET helper translates its messages from the bundle it is given.
  - `test/network.test.js` (Internet required): NuGet search and versions, `dotnet new` lists and creation, template package install / uninstall, vcpkg detection, manifest creation and port search.
- **`npm run test:vscode`** (or `npm run test:vscode -- ui debug`) — isolated VS Code host (profile `.vscode-test/user-<suite>`, AI features off). Set `VSCODE_EXECUTABLE_PATH` to avoid downloading VS Code.
  - `main`: activation, tree, nesting, Show All Files, locate, unload, copy/paste, analysis, tools report, auto-refresh, per-solution settings, C# diagnostics and startup.
  - `ui`: every dialog-driven command with scripted answers (with `drlove.dialogStyle` = `quickPick`) — solution structure, Configuration Manager, project and file properties, New Item, drag and drop, New Project, references (project, framework, assembly, COM), NuGet (project and solution), templates, C++ and vcpkg, shortcuts, search, launch profiles, batch build, publish, tests, migration and new solution.
  - `windows`: the graphical windows driven like a user (clicks and edits in the page) — Property Pages (pending changes, Apply / OK / Cancel, configurations, custom properties), the Properties window (selection tracking, immediate file property edits), Configuration Manager, Solution Property Pages, NuGet, vcpkg and Batch Build — checking the files written. `DRLOVE_WINDOWS=properties,nuget` runs a subset.
  - `debug`: F5 with the real `coreclr` and `cppvsdbg` debuggers (breakpoint hit, call stack, continue, end of session). The C# and C/C++ extensions are installed in `.vscode-test/extensions` when needed.
  - `l10n`: VS Code in French (language pack installed in `.vscode-test/extensions-l10n`, `--locale=fr`): translated manifest, tree and .NET helper messages.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Dr.Love (MaxDrLove)

<sub>Dr.Love Solution Manager is an independent project. It is not affiliated with, sponsored or endorsed by Microsoft. Microsoft, Visual Studio, Visual Studio Code, .NET, MSBuild and NuGet are trademarks of the Microsoft group of companies.</sub>
