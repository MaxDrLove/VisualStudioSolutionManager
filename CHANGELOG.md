# Changelog

All notable changes to MS Solution Manager (named Dr.Love Solution Manager up to 0.10.0) are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Pack** (.NET project context menu): `dotnet pack` of SDK-style projects in the configuration of the active solution
  configuration; the created package is announced with **Open Containing Folder**.
- **Open in Visual Studio** (Windows): the solution, or the selected files with `devenv /Edit`, in an installed Visual
  Studio 2026, 2022 or 2019, for its designers; **Open Solution in Visual Studio** in the menu of the view.
- **Git** submenu of Solution Explorer items through VS Code's Git extension: Commit or Stash..., Undo Changes...,
  Stage, Unstage, Compare with Unmodified..., View History... and Annotate (Blame).
- **Pending Changes Filter** (Ctrl+[, P), **Open Files Filter** (Ctrl+[, O) and **Clear Filter** in Solution Explorer.
- **Search Within File Contents** in Search Solution Explorer: the lines of the solution files containing the text.
- **Attach to Process...** (Ctrl+Alt+P) and **Reattach to Process** (Shift+Alt+P): the .NET, .NET Framework or native
  code type is detected from the loaded modules, then the C# or C/C++ debugger attaches.
- **Code coverage** in the Test Explorer (**Run with Coverage**): .NET tests with Microsoft Code Coverage or coverlet,
  C++ tests with the Microsoft Code Coverage of Visual Studio; covered lines, branches and methods.
- **C++ tests** in the Test Explorer (Windows): Microsoft Native Unit Test Framework (CppUnitTest), Google Test and
  Boost.Test projects, discovered and run with the test platform of Visual Studio and its adapters, debugged with
  `cppvsdbg`; new **C++ Native Unit Test Project** in New Project.
- Remote development: the extension declares `extensionKind: workspace`, so in WSL, SSH, Dev Containers and Codespaces
  windows it runs on the remote machine, next to the SDKs and build tools.
- GitHub Actions: CI on Windows, Linux and macOS (compile, generated manifest, unit, menu and translation tests),
  nightly integration tests with each VS Code host suite, and publication of releases to the Visual Studio Marketplace
  and Open VSX.

### Changed
- **New name: MS Solution Manager** (formerly Dr.Love Solution Manager): extension name, Command Palette category
  (`MS: Build Solution`...), output channels (`MS — Build`, `MS — Packages`, `MS — Tests`, `MS — Services`), Problems
  and task source (`MS`), status bar items, Test Explorer, C/C++ configuration provider, walkthrough, messages in the five
  languages, README banner and screenshots.
- Identifiers are unchanged so that updates install over 0.10.0 and nothing has to be reconfigured: extension
  `drlove.drlove-solution-manager`, `drlove.*` settings, commands and context keys, the `drlove` task type, the
  `DRLOVE_*` environment variables and the `DRLOVE1` / `DLC*` diagnostic codes.
- Development needs Node.js 22 or later: `npm test` passes glob patterns to `node --test`.

### Fixed
- A project file changed outside the extension (Git, another editor, a script) while the .NET helper was evaluating it
  could keep its previous content in Solution Explorer and the feature windows (for example, Add Dependencies missed a
  project reference just added): the file was stamped after the evaluation had read it. Files written during an
  evaluation are now read again by the next one.
- After an edit of a C++ project (New Filter, Add New Item…), Solution Explorer could show "The process cannot access
  the file '….vcxproj.filters' because it is being used by another process." instead of the project contents: the
  evaluation read the file while the edit was replacing it. Such reads now wait for the file, like edits already did.
- vcpkg port searches failed on a new machine after two minutes with only "Fetching registry information from
  https://github.com/microsoft/vcpkg (HEAD)...": in a manifest, the first search downloads the vcpkg registry, which
  takes about five minutes. Searches now wait up to 30 minutes and say that the first one can be long; the search
  notification of **Add port...** can be cancelled, and a new search in the vcpkg window stops the previous one. A
  command line tool stopped at its time limit now says so after its output.
- Restoring or building a `packages.config` project with the `dotnet` CLI (Linux, macOS, or Windows without Visual
  Studio) reported success although no package was restored: NuGet restores `packages.config` with Visual Studio
  MSBuild only. A `DRLOVE2` warning in the Problems panel now explains it and suggests the migration to
  `PackageReference`.
- An edit could fail with "Unable to remove the file to be replaced." when another process held the project file at
  the moment it was replaced (seen on Windows Server 2025 with Retarget Projects). The replacement is now retried like
  the other momentary sharing conflicts, and the file content is checked again before each attempt so that a change
  made in the meantime is never overwritten.

## [0.10.0] — 2026-12-31

### Added
- **Project type detection**: every project file and build system folder is classified (technology, language, build
  system and level of support): .NET SDK and .NET Framework projects with their flavors, C++ (MFC, ATL, C++/CLI,
  Makefile, Linux, Android), shared projects, web sites, JavaScript, SQL, WiX, packaging, Docker Compose, Service
  Fabric, setup and pre-2010 C++ projects, CMake, Meson, Ninja and Make. Project tooltips in Solution Explorer show the
  technology and, when support is partial or missing, why and what to use instead.
- **Folder Projects** view (Visual Studio's Open Folder mode and CMake Targets View): CMake (presets, targets from the
  File API), Meson, Ninja and Make (GNU make, NMake) projects of the workspace with Configure, Build, Rebuild, Clean,
  Run Tests, Build Target, Start / Debug of executable targets, configuration selection and Delete Cache and
  Reconfigure. Tools are found in `PATH`, Visual Studio and the standard folders (`drlove.cmakePath`,
  `drlove.ninjaPath`, `drlove.makePath`, `drlove.mesonPath`, `drlove.cmakeGenerator`); MSVC builds get the developer
  environment; GCC and Clang errors reach **Problems** like MSBuild and MSVC ones.
- **C/C++ IntelliSense**: Dr.Love is a configuration provider of the C/C++ extension for `.vcxproj` projects (active
  solution configuration) and CMake projects (`drlove.cppIntelliSense`).
- **Test Explorer** in the Testing view: .NET tests (MSTest, xUnit, NUnit… through the test platform of the .NET SDK)
  and CTest tests, with build before Run / Debug, outcomes, failure locations, output and debugging
  (`drlove.testExplorer`; `auto` leaves them to the C# Dev Kit and CMake Tools when installed).
- **Migrate packages.config to PackageReference…** for .NET Framework projects, with a backup, a report and rollback.
- **Solution**: Edit Solution Filter, Load Direct Dependencies / Entire Dependency Tree, Hide Unloaded Projects, Update
  Solution Filter; New Item in solution folders and moves between solution folders; Shared Project Reference; web
  site projects (Existing Web Site); Locate Project File for unavailable projects; New Solution Explorer View.
- **Project tools**: Target Frameworks, Project SDK Manager (`global.json`), Build Events, Item Types and Custom Build
  Actions, Item Metadata, Project Overview and Project Capabilities.
- **C++ tools**: Property Manager, filters editor, Precompiled Headers and PCH Diagnostics, C++ Modules (and new module
  interface units), Build Customizations and Custom Build Tool, Retarget Projects and C++ Toolsets.
- **Resources**: Managed Resources Editor (`.resx`), Settings Designer, Resource View and Resource Editor (`.rc`),
  Manifest Editor and Application Manifest File, Localization Manager, Assembly Information and Signing.
- **Services**: Connected Services, WCF service references (`dotnet-svcutil`), OpenAPI clients, Environments, Manage
  User Secrets, development certificates, Docker and Container Orchestrator Support, container settings and Publish
  Container Image.
- **Code analysis**: Analyzers manager, Source Generators explorer, EditorConfig Designer and New EditorConfig, Code
  Analysis Rule Set Editor and Migrate to .globalconfig.
- **Diagnostics**: Project Load Diagnostics, Build with Binary Log and the MSBuild Structured Log Viewer (`.binlog`),
  Design-Time Build Inspector and Project Compatibility Checker (including the MFC/ATL libraries a C++ project needs
  but its toolset lacks, reported before the build fails with MSB8041/MSB8042).
- Tests: unit suites of the pure modules (`test/unit`), real native builds (`test/native.test.js`), packages.config
  migration (`test/legacy.test.js`) and VSTest (`test/vstest.test.js`); host suites `folders`, `intellisense`,
  `legacy` and `testing`; one `windows` module per feature window.

### Changed
- **Manage NuGet Packages** on a `packages.config` project proposes the migration to `PackageReference` first.

### Fixed
- Keyboard shortcuts (F2, Delete, Alt+Enter…) pressed right after a Solution Explorer refresh reported "Use the
  Dr.Love Solutions context menu.": the tree selection is empty until the refreshed nodes are fetched again, so the
  commands now use the item selected last, unless it was deleted from disk.
- A project reloaded after fixing its file could show "(load failed)" again when an evaluation of the invalid file,
  started before the reload (Properties window, Test Explorer, prefetch), completed afterwards; such evaluations are
  now ignored.

## [0.9.0] — 2026-12-31

### Added
- **Graphical windows, like Visual Studio** (`drlove.dialogStyle`, default `window`; `quickPick` keeps the Command
  Palette versions):
  - **Property Pages** of projects: Configuration / Platform selectors, page list, searchable property grid with
    `<Edit...>` and `<inherit from parent or project defaults>`, description pane, Edit Project File, Add Property, and
    OK / Cancel / Apply with pending changes kept per configuration.
  - **Properties** window docked under Solution Explorer (F4): follows the selection, categorized or alphabetical,
    editable file properties applied immediately, Property Pages button.
  - **Solution Property Pages**: Startup Project (single or multiple, action and launch order), Project Dependencies,
    Build Order and Configuration pages.
  - **Configuration Manager** with `<New...>` / `<Edit...>` and the project contexts grid; **Batch Build**;
    **NuGet Package Manager** (Browse, Installed, Updates, Consolidate) for a project or the solution; **vcpkg**.
- **Visual Studio toolbar in the status bar**: solution configuration, startup project (Start Debugging), Start
  Without Debugging and Build / Cancel Build (`drlove.statusBar`).
- Commands **Property Pages** and **Properties Window**; Alt+Enter opens the property pages of projects and solutions;
  a Properties button in the Solution Explorer title bar.
- Host test suite `windows` driving every window through its page.
- **Localization in the G7 languages**: English, French, German, Italian and Japanese. Dr.Love follows the VS Code
  display language automatically, with the official terminology of the localized Visual Studio. Commands, menus,
  settings, the walkthrough, dialogs, graphical windows, tree labels, notifications, build summaries, property pages and the messages of
  the .NET helper are translated.
- `npm run l10n` extracts every translatable message (`l10n.t` in TypeScript, `L.T` in C#) into
  `l10n/bundle.l10n.json` and checks the translations; `package.nls.json` is generated with the manifest.
- Tests: `test/l10n.test.js` (completeness, placeholders, translated .NET helper messages) and the `l10n` host suite
  (VS Code in French with its language pack).

### Changed
- Default names of new items no longer depend on the template label (`Class1.cs`, `Source1.cpp` in every language).
- Download counts and tree sorting use the VS Code display language.

## [0.8.0] — 2026-12-30

### Changed
- New identity: **Dr.Love Solution Manager** for Visual Studio 2026, 2022 and 2019 solutions.
- The whole user interface, messages, source code comments and documentation are now in English, using Visual Studio's terminology.
- Commands, settings, context keys and task type use the `drlove` prefix (`drlove.buildSolution`, `drlove.fileNesting`...).
  Settings saved under the former prefix are not migrated.
- Solution Explorer has its own activity bar container, with a new logo and Visual Studio style project icons (C#, VB, F#, C++, shared projects).
- MSBuild errors raised by the extension use the code `DRLOVE1`.
- Pasted copies are named `Name - Copy.ext`, like the English Visual Studio.

### Added
- **Get Started** walkthrough and the `Dr.Love: Get Started` command.
- `npm run manifest` (menus and commands generator), `npm run media` (icon and banner rendering), `npm run screenshots` (demo solution and window captures, Windows) and `npm run package` (VSIX).
- Host test suite `debug`: real F5 sessions with the `coreclr` and `cppvsdbg` debuggers (breakpoint, call stack, continue, exit).
- Host test suite `ui`: every dialog-driven command with scripted answers; `test/menus.test.js` checks every `when` clause; `test/network.test.js` covers NuGet, `dotnet new` and vcpkg against the real services.

### Fixed
- Changing the build action of a file included by an SDK glob (e.g. `None` → `Content`) was rejected when the file already had metadata; the metadata is now kept, like Visual Studio does, and the reverse change returns to the glob.
- `dotnet new` item templates (class, interface, enum) were missing for projects that had never been restored; the project is now restored first.
- Migrating a `.sln` with a custom configuration to `.slnx` was rejected because `.slnx` sorts configurations; the check now ignores the order and names the first real difference.
- Project references are displayed with the project name (`Utils`) instead of the file name (`Utils.csproj`).
- Context menus: no **Delete** on folders of read-only projects, no **Reload**/**Open** on missing projects, **Open File**/**Copy Full Path** only on references that have a file, no cut/copy on links and virtual folders.
- Copying files inside a C++ project copies them into the project folder and the target filter.
- NuGet search merges all package sources and keeps the newest version; `dotnet new list` works with the .NET 11 SDK.
- vcpkg: port search works with recent vcpkg versions; a manifest with a baseline is created when missing (required by the vcpkg bundled with Visual Studio); Visual Studio 2026 and Insiders installations are detected.
- Projects with COM references and mixed C++/.NET solutions are built with a Visual Studio MSBuild instance compatible with the .NET SDK and the C++ toolsets, or fail with an explicit `DRLOVE1` message.
- Launch profiles honor `RunWorkingDirectory`.

## [0.2.0] – [0.7.0]

Initial development of the Solution Explorer replacement:
- .NET helper process with in-process MSBuild evaluation (imports, conditions, globs, `.props`/`.targets`, shared projects) and transactional, format-preserving edits of `.sln`, `.slnx`, `.slnf`, SDK and legacy projects and `.vcxproj`/`.filters`.
- Solution tree with solution folders and items, dependencies, nested files, Show All Files, Scope to This, search, multi-selection, drag and drop and clipboard.
- Solution and project management: new/existing projects (`dotnet new` and Visual C++ generator), references (project, assembly, framework, COM), rename, move, remove, unload/reload, solution filters and `.slnx` migration.
- Configuration Manager, per-configuration project properties for .NET and C++, project dependencies and build order.
- Builds with `dotnet` or Visual Studio MSBuild, Problems panel integration, cancellation, batch builds, startup projects, launch profiles and debugging.
- NuGet (project and solution), vcpkg and template managers, SDK/compiler detection and broken reference analysis.

## [0.1.0]

- First skeleton: solution detection and a simplified tree.
