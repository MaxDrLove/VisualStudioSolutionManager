# Changelog

All notable changes to MS Solution Manager (named Dr.Love Solution Manager up to 0.10.0) are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.11.0] — 2027-01-01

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
- **Hot Reload** for .NET apps with `dotnet watch` (.NET SDK 8 or later): **Start with Hot Reload** (startup projects,
  or **Debug: Start with Hot Reload** in the context menu of a project) in a terminal, saved changes applied to the
  running app, rude edits restarting it, build errors in **Problems**, the state in the status bar, **Apply Code
  Changes** (Alt+F10), **Restart Application** (Ctrl+Shift+F5) and **Stop Application** (Shift+F5).
- **Publish...** window (.NET project context menu, Visual Studio's Publish page): publish profiles
  (`Properties\PublishProfiles\*.pubxml`) with New Profile (Visual Studio's Folder templates), Rename, Delete and Open
  File; Folder profile settings (target location, configuration, platform, target framework, deployment mode, target
  runtime, single file, ReadyToRun, trimming, delete existing files) adjusted together like Visual Studio and checked
  for the combinations the .NET SDK rejects; every property of any profile; **Publish** of Folder profiles of SDK-style
  projects through the build pipeline, with the profile's configuration and platform and the PublishUrl of web profiles.
- **Diagnostic Tools...** window (Ctrl+Alt+F2, menu of the view) for running .NET apps, like Visual Studio's Diagnostic
  Tools: the .NET processes (the programs of the solution first), **.NET Counters** with live graphs, **CPU Usage** by
  function (Just My Code, filter, Go to Source, Save Trace) and **Memory Usage** snapshots of the GC heap compared by
  type (Save Snapshot), with Microsoft's `dotnet-counters`, `dotnet-trace` and `dotnet-gcdump`, installed from the
  window when missing.
- C# refactorings through the C# extension: renaming a `.cs` file that declares a type of the same name asks, like
  Visual Studio, whether to also rename the type and its references (setting `ms.promptForSymbolicRename`), and
  **Sync Namespaces** (C# project or folder) changes the namespaces to match the folders, adding the `using`
  directives the other files need, and leaves generated files and partial types alone.
- **Code coverage** in the Test Explorer (**Run with Coverage**): .NET tests with Microsoft Code Coverage or coverlet,
  C++ tests with the Microsoft Code Coverage of Visual Studio; covered lines, branches and methods.
- **C++ tests** in the Test Explorer (Windows): Microsoft Native Unit Test Framework (CppUnitTest), Google Test and
  Boost.Test projects, discovered and run with the test platform of Visual Studio and its adapters, debugged with
  `cppvsdbg`; new **C++ Native Unit Test Project** in New Project.
- Remote development: the extension declares `extensionKind: workspace`, so in WSL, SSH, Dev Containers and Codespaces
  windows it runs on the remote machine, next to the SDKs and build tools.
- GitHub Actions: CI on Windows, Linux and macOS (ESLint, compile, generated manifest, unit, menu and translation tests),
  nightly integration tests with each VS Code host suite, and publication of releases to the Visual Studio Marketplace
  and Open VSX.
- Keyboard access in the windows: the list entries and table rows that react to clicks are reached with Tab, selected
  with Space and opened with Enter (their double-click action); the arrow keys, Home and End move along the tabs (one
  Tab stop per tab strip); Right and Left expand and collapse the C++ filters tree and the resource tree of `.rc` files.
  Screen readers are told the selected entry and when a window is busy, high contrast themes outline the selection, and
  progress bars stop moving when motion is reduced (system setting or `workbench.reduceMotion`).
- Build controls like Visual Studio: **Build**, **Rebuild** and **Clean** on a solution folder (its projects, subfolders
  included) and on several selected projects (Build Selection); **Compile** (Ctrl+F7, context menu of a C++ source file)
  compiles one C++ file without linking; **Run MSBuild Target...** (project context menu) lists the project's targets
  and runs them with optional global properties; settings `ms.buildVerbosity` (MSBuild output verbosity),
  `ms.maxParallelBuilds` (maximum number of parallel project builds) and `ms.stopBuildOnFirstError` (the first error
  cancels the projects still building).
- Colored build output (setting `ms.buildOutput`: `terminal`), like the Output window of Visual Studio 2026: builds,
  folder project builds and Code Cleanup show in the **MS — Build** terminal with MSBuild's colors (`ForceConsoleColor`),
  uncolored errors and warnings in red and yellow, and the outcome in green, red or yellow; the Output panel, which
  cannot show colors, still receives the text. Color sequences in build output no longer hide problems from the
  Problems panel.
- Solution commands: **Save Solution As...** (a `.sln` or `.slnx` copy in any folder, paths rebased, opened with the
  settings of the original), **Close Solution**, **Reload Solution** (projects that failed to load included) and
  **Recent Solutions...** (pinned solutions first, pin, unpin and remove buttons, missing solutions offered for removal).
- **Open Developer Command Prompt** and **Open Developer PowerShell** (Windows) in the folder of a solution, solution
  folder, project or folder, with the tools of the active solution platform; **Open With...** on files (text, XML and
  JSON editors, custom editors and notebooks of the installed extensions, Visual Studio, the default program, added
  programs, Set as Default); **Reveal in File Explorer** on references to files; **Open in Integrated Terminal** on
  unloaded projects.
- **Multi-Project Launch Profiles...** (solution context menu): Visual Studio's `<Solution>.slnLaunch` (shared) and
  `.slnLaunch.user` profiles applied as the startup projects (action and launch profile of each project), the current
  startup projects saved as a profile (other profiles and unknown fields kept), and profiles deleted.
- Solution Explorer: **Errors Only Filter** (files with errors in the Problems panel); error and warning badges on
  projects and solutions; **Match Case**, **Match Whole Word** and **Use Regular Expression** for Search Within File
  Contents; expanded and collapsed nodes restored when the workspace is opened again (setting
  `ms.restoreHierarchyState`); **Back** and **Forward** through the scopes of Scope to This.
- Types and members under code files, like Visual Studio (setting `ms.showCodeSymbols`): C#, C/C++ and F# files list
  the types and members given by their language extension, follow the edits, open at the selected member, and offer
  **Find All References**, **View Call Hierarchy**, **Base Types**, **Derived Types** and **Rename...** (F2).
- **Migrate to Central Package Management...** (solution context menu, Manage NuGet Packages for Solution): package
  versions moved to `Directory.Packages.props` (new or existing), with the highest version everywhere or each
  project's own version (`VersionOverride`); versions from properties and `Directory.Build.props`/`.targets` followed;
  projects that cannot be migrated explained and opted out; changes previewed, files backed up in `MigrationBackup`
  with a report, and everything undone when MSBuild does not resolve the planned versions.
- **Convert to SDK-Style Project...** (classic C# .NET Framework projects), like Visual Studio's Upgrade Assistant: the
  converted project file is previewed in a diff editor and proposed only when MSBuild evaluates it like the legacy one
  in every configuration of the project (properties, items with their metadata, references); SDK defaults removed,
  legacy defaults that differ written, output kept in `bin\Debug\`; the project file backed up in `MigrationBackup`
  with a report, and the conversion undone when the written file evaluates differently. `packages.config` projects are
  migrated first; ASP.NET, WCF, Workflow, Office, SharePoint, UWP, Xamarin, Silverlight, portable and VSIX projects are
  refused.
- Dependencies show the central package versions of projects using Central Package Management.
- **All-in-One Search...** (Ctrl+Q, Ctrl+Alt+Q on Linux, menu of the view), like Visual Studio's: the files of the
  solutions, the types and members of the workspace (from the language extensions) and the commands of MS Solution
  Manager in one search box, grouped by kind, best matches first, with the `f:`, `t:`, `m:` and `>` filters.
- **Preview Selected Items** (menu of the view, setting `ms.previewSelectedItems`): the file selected in Solution
  Explorer opens in the preview tab while the focus stays in the tree.
- **Add New Item...** (Ctrl+Shift+A) and **Add Existing Item...** (Shift+Alt+A), like Visual Studio: to the selected
  project, folder or solution, or, with Ctrl+Shift+A in the editor, next to the active document.
- Git status badges on projects and solutions: the letter of the most important change of their files (conflict,
  modified, deleted, renamed, added, untracked) in the colors of VS Code's Git decorations, with the counts in the
  tooltip.
- **Diagnostic Tools...** on Linux: Ctrl+Shift+Alt+F2 (Linux uses Ctrl+Alt+F2 to switch virtual consoles).
- **New CMake Project...** (Folder Projects, Command Palette, **CMake Project** in New Project): Visual Studio's CMake
  project template, a C++20 program, its static library and a CTest test with `CMakePresets.json` (Ninja with MSVC for
  x64 and x86 on Windows, Ninja on Linux and macOS), ready to configure, build and test.
- **New Sample Solution...** (menu of the view, welcome view, Command Palette): a copy of the Showcase sample
  (`samples/Showcase`) for the installed .NET, ready to build, that exercises the edge cases of each technology: nested
  solution folders and items, a `.slnf` filter, a solution build dependency, per-project configuration mappings,
  `Directory.Build.props`, Central Package Management, a multi-targeted C# library with conditional items, a link, an
  excluded folder, non-ASCII names and a resource file, Visual Basic, F# (compile order), a shared project, a console
  app, a minimal web API with a `.http` file, WinForms, WPF, MSTest tests, and C++ projects with filters, a property
  sheet, SIMD code for x86, x64 and ARM64 and a file excluded from Release. Windows opens the whole `.sln`; Linux and
  macOS open the filter of the cross-platform projects.
- **Run Code Cleanup** (**Analyze and Code Cleanup** menu of solutions and C# / Visual Basic projects, Command
  Palette): `dotnet format` applies the `.editorconfig` formatting, code style and analyzer preferences to the files,
  keeping their encodings and line endings, with the build output, progress and Cancel Build.
- **NuGet Package Manager Settings…** (solution context menu, **…** menu, ⚙ button of the NuGet Package Manager
  window), like Visual Studio's Options > NuGet Package Manager: the effective package sources of the `nuget.config`
  files of the solution folder, user and machine (NuGet's rules for `<clear />`, redefinitions and disabled sources,
  checked against `dotnet nuget list source`) to enable, add, edit, reorder and remove, credentials and
  **Restore with Sign-in** for credential providers; Package Source Mapping patterns; NuGet Audit properties
  (`NuGetAudit`, `NuGetAuditMode`, `NuGetAuditLevel`, `NuGetAuditSuppress`) in `Directory.Build.props` and audit
  sources. Edits keep the comments and formatting of the files; machine-wide files are read-only.
- **Live Unit Testing**: the Run profile of the Testing view supports continuous runs (eye button). A change of the
  sources, resources or project files of a test project, or of a project it references (transitively), marks its
  results outdated, builds it and runs its selected tests again, without opening the failure peek; build outputs are
  ignored and changes during a run go to the next one.
- **File System view** (**Switch to File System View** / **Switch to Solution View** in the title of Solution
  Explorer), like Visual Studio 2026: the folders and files on disk under each solution (its Git repository root, or
  its folder), build output, `.vs` and files outside the projects included; the solution's project files keep the
  project commands (Build, Rebuild, Clean, Set as Startup Project…); folders and files have Open With, Reveal in File
  Explorer, terminals, Copy Full / Relative Path, Scope to This, filters and Git; each view keeps its expanded nodes.
- **Run Custom Tool** (context menu of the files whose Custom Tool is set, several files at once) and **Transform All
  T4 Templates**: ResX and Settings Designer classes; T4 templates (`TextTemplatingFileGenerator`) with Visual Studio's
  `TextTransform.exe` or dotnet-t4, the output named after the `output` directive and nested under the template;
  runtime templates (`TextTemplatingFilePreprocessor`) with dotnet-t4; `MSBuild:<Target>` generators run their target.
  Saving a T4 template transforms it (trusted workspaces). Template errors go to the Problems panel and keep the
  previous output.
- **Web.config transforms (XDT)**: **Add Config Transform** on `Web.config` creates `Web.<Configuration>.config` for
  the project's configurations, nested under it; **Preview Transform** shows the transformed `Web.config` next to the
  original, using the .NET SDK's `TransformXml` task, with warnings and errors in the Problems panel.
- **Endpoints Explorer** (view of the Solution Explorer container): the minimal API endpoints (with their `MapGroup`
  prefixes, also through extension methods) and attribute-routed controller actions of the ASP.NET Core projects, read
  from the C# syntax without building and updated when a file is saved. **Generate Request** appends the request to
  `<Project>.http` in Visual Studio's format, with the host address of the launch profile.
- `.http` / `.rest` files: **Send Request** CodeLens with the response beside the file, Visual Studio's syntax (variables,
  `http-client.env.json` environments with `$shared`, the `.user` file, user secrets and DPAPI values, dynamic variables
  with date formats and offsets, request variables of named requests with JSONPath). Not shown when REST Client is
  installed.
- **Add › .NET Aspire Orchestrator Support…** (C# SDK-style executables targeting .NET 8 or later): like Visual Studio,
  creates the app host and service defaults projects from the official templates when the solution has none
  (installing `Aspire.ProjectTemplates` on request; service defaults lowered to the project's .NET 8 or 9), reuses
  existing ones, makes the project reference the service defaults, adds `AddServiceDefaults()` and
  `MapDefaultEndpoints()` to its startup code, registers it in the app host (`AddDotnetProject` with its path for the
  current app hosts, without a project reference; `AddProject<Projects.X>` with one for Aspire 9 to 13) and makes the
  app host the startup project.
- **New Project › TypeScript Project** (`.esproj`, like Visual Studio's standalone TypeScript project): a Node.js program,
  its module and its test (`npm test` with Node's test runner), built by the Visual Studio JavaScript SDK (`npm install`,
  then `tsc` into `dist/`). JavaScript / TypeScript projects start with their `StartupCommand` (`npm start` when unset)
  in the project folder, and F5 runs it in a JavaScript Debug Terminal of VS Code's JavaScript debugger instead of
  requiring the C# extension.
- **Launch Profiles…** window (Visual Studio's launch profiles UI; project context menu, Project Tools, and **Launch
  Profile…**): the profiles of `launchSettings.json` with New (Project, Executable, IIS Express, Docker, .NET SDK
  container, WSL), Copy, Rename and Delete, the settings of each profile kind and its environment variables, and the
  profile used by Start and Debug (renaming the profile keeps the choice). Edits keep the file's formatting and comments.
- **Create Dump File…** and the **Dump Summary** (Visual Studio's *Save Dump As* and *Minidump File Summary*): dumps of
  running processes — .NET processes through their runtime's diagnostics channel on every OS (mini, heap, triage, full),
  native processes on Windows with `MiniDumpWriteDump` — and a designer for `.dmp` / `.mdmp` / `.hdmp` files and Linux
  core dumps: process, system, exception (access violation details, faulting module, C++ exception type), modules with
  PDB information, threads; **Debug with Native Only** (C/C++ debugger), **Open in Visual Studio**, **Copy All**, and the
  `dotnet-dump` analyses of .NET dumps (exception and stack, managed threads, heap statistics, interactive terminal).
- **Remove Unused References…** (C# / Visual Basic SDK-style projects: project and Dependencies node menus, **Analyze
  and Code Cleanup**): like Visual Studio, the compiler's used assemblies (source generators run, every target framework)
  are attributed to the project references, packages (with their transitive dependencies from `project.assets.json`)
  and assemblies that bring them in. Unused references are listed with the reason and removed on **Remove Selected**;
  those an unused `using` directive still needs, packages adding MSBuild props/targets and references defined outside
  the project file are not checked, `TreatAsUsed` references are kept, and compile errors are shown instead of a result.
- **Dependency Graph…** (solution context menu and **…** menu, like Visual Studio's Code Map of a solution): the
  projects in layers with their project references (also outside the solution), build dependencies stored in the
  solution and, on request, NuGet packages. Selecting a node highlights its dependencies and dependents, double-click or
  **Enter** opens the project file, dependency cycles are drawn in red and listed, plus search, top-to-bottom or
  left-to-right layout, zoom and **Export DGML…** (opened by Visual Studio, project files as references).
- **Dependencies per target framework**: multi-targeted .NET projects list one node per target framework under
  Dependencies (`net8.0`, `net48`…) with its own Projects, Packages, Frameworks, Assemblies and Analyzers groups, like
  Visual Studio, instead of only the displayed framework's references. Frameworks other than the displayed one are
  evaluated when their node is expanded; each framework node has the Dependencies context menu.
- **CMake Presets editor** (**Edit CMake Presets…** on a CMake folder project, or **Open With** on `CMakePresets.json`
  and `CMakeUserPresets.json`): Configure, Build, Test, Package and Workflow presets with **Add…**, **Duplicate**,
  **Rename…** (inherits, configure presets and workflow steps follow) and **Remove**; fields in a property grid that
  shows inherited values with the preset they come from; cache and environment variables with **Override** of inherited
  ones; workflow steps; schema version; and the problems CMake would report. The presets of `CMakePresets.json` and of
  `include` files are shown read-only. Edits keep the document's formatting, comments and `vendor` fields.
- **Fast up-to-date check** (`ms.fastUpToDateCheck`, on by default), like Visual Studio's "Don't call MSBuild if a
  project appears to be up to date": before a build, the SDK-style .NET projects it builds and the projects they
  reference are compared with their outputs (project file and its imports, `project.assets.json`, compiled items,
  resources, analyzers, `.editorconfig` files, files copied to the output folder, reference assemblies of the
  referenced projects). A build where everything is up to date does not start MSBuild (`========== 3 up-to-date,
  nothing to build (0.3 s) ==========`); a solution build gives MSBuild only the projects that are not up to date and those
  depending on them. The output says why each project builds. A failed or cancelled build, or a file changed after the
  start of the last build, builds the project again; C++ and non-SDK projects, projects setting
  `DisableFastUpToDateCheck` and builds with a binary log are left to MSBuild.
- **Evaluation cache for large solutions** (`ms.evaluationCache`, on by default): the MSBuild evaluations of the projects
  are kept in the extension's storage and reused, in the same session and the next ones, while the project, its own
  imports, its `.user` file, the `Directory.Build.props` / `.targets` and `Directory.Packages.props` files of its parent
  folders and the folders searched by its globs are unchanged, with the same MSBuild. 200 SDK-style projects load in
  about 1.5 seconds in a new session instead of 11. **Reload Solution** evaluates the projects of the solution again.
  The background evaluation of a solution's projects (`ms.prefetch`) now runs two projects at a time and pauses while the
  tree or a command waits for an evaluation, so expanding a project of a large solution no longer waits for the others.
- **Class View** (Ctrl+Shift+C, view of the Solution Explorer container) and **Object Browser** (Ctrl+Alt+J), like
  Visual Studio's, for C# and Visual Basic projects: namespaces, types and members read from the compilation of the
  active configuration without building, with their declarations in the project's language, documentation comments,
  **Base Types** and **Derived Types**; **Project References** (framework, package and project assemblies) with their
  public types and members; **Go To Definition**, **Browse Definition**, **Find All References** and **Copy Full Name**.
  The Object Browser window has the Objects, Members and description panes, links to base and derived types, and a
  **Search** of types and members in every assembly (exact names first). Saved, created, deleted and renamed source
  files update both without a design-time build: the design-time compilations of the analysis tools (Manage Analyzers,
  Source Generators, Remove Unused References) now follow the source files added to or removed from a project.
- **.NET Async** and **Database** tools in **Diagnostic Tools**, like those of Visual Studio's Performance Profiler,
  traced with `dotnet-trace` for 5 to 60 seconds. .NET Async: the asynchronous activities of the process (async methods,
  `Task.Delay`, `Task.WhenAll`…) by operation — count, total, average and maximum duration, canceled, faulted and still
  running — or one by one with their start, duration, outcome, thread and timeline, with **Go to Source** for async
  methods. Database: the commands run with Entity Framework Core and SqlClient (`Microsoft.Data.SqlClient`,
  `System.Data.SqlClient`) by query or one by one, with their duration, database, server and error; a command of Entity
  Framework Core is listed once, not again for the SqlClient command it runs; **Open Query** shows its text in a SQL
  editor. Both have a filter, a cancellable collection that keeps the previous results and **Save Trace…**
  (`.nettrace`). The traces are read by MS Solution Manager itself (EventPipe `.nettrace` format), without another tool.

### Changed
- New Project: the C++ **Windows Desktop Application** is now complete like Visual Studio's (main window, menu, keyboard
  accelerators, About box, string table and icons in a UTF-16 resource script, `framework.h`, `targetver.h`,
  `Resource.h`), and the **Dynamic-Link Library** has a precompiled header and a header exporting a function and a
  class. A project named like a file of its template (`pch`, `Resource`...) is refused instead of overwriting it.
- **New name: MS Solution Manager** (formerly Dr.Love Solution Manager): extension name, Command Palette category
  (`MS: Build Solution`...), output channels (`MS — Build`, `MS — Packages`, `MS — Tests`, `MS — Services`), Problems
  and task source (`MS`), status bar items, Test Explorer, C/C++ configuration provider, walkthrough, messages in the five
  languages, README banner and screenshots.
- Identifiers start with `ms` instead of `drlove`: extension `drlove.ms-solution-manager` (publisher `drlove`; uninstall
  `drlove.drlove-solution-manager` 0.10.0 before installing it), `ms.*` settings, commands, context keys, views and
  designers, the `ms` task type, the `MS_*` environment variables and the `MS0001` / `MS0002` / `MSC0001`–`MSC0012`
  diagnostic codes (formerly `DRLOVE1` / `DRLOVE2` / `DLC0001`–`DLC0012`). Settings still set under their former
  `drlove.*` names keep applying, are marked as renamed in the settings files, and MS Solution Manager offers once per
  workspace to rename them (and the C/C++ extension's `C_Cpp.default.configurationProvider`); keybindings that run
  `drlove.*` commands keep working, and the state saved in the workspace (Search Within File Contents, Solution
  Explorer views, last attached process, Visual Studio instance, Hide Unloaded Projects) is kept.
- Development needs Node.js 22.13 or later: `npm test` passes glob patterns to `node --test`, and `npm run lint` runs
  ESLint 10 on the TypeScript sources, the window scripts, the build scripts and the tests.
- Translation tooling named i18n: `npm run i18n` (formerly `npm run l10n`), the `i18n` folder of the message bundles,
  `scripts/i18n.js`, `test/i18n.test.js`, the `i18n` host suite and the `MS_I18N` variable of the .NET helper. The
  `l10n` field of `package.json`, the `bundle.l10n.*.json` file names and the `vscode.l10n` API keep the names VS Code
  requires.
- Faster on large solutions: the build order, the Configuration Manager and the cycle checks of Project Dependencies
  and Add Reference evaluate the projects without their file globs, in batches that share MSBuild's caches (SDK
  resolution, file system), and the Configuration Manager reads all the projects in one request. Every evaluation also
  skips the elements whose condition is false instead of expanding their globs. With 400 SDK-style projects of 25
  files, the build order takes 12 seconds on the first request and 4 seconds afterwards instead of 25, and a full
  evaluation 35 ms per project instead of 54.
- README: a new banner (Solution Explorer with the Property Pages, the main features at a glance) and new **Why MS
  Solution Manager?**, **Get started**, **What's new** and **Troubleshooting** sections.

### Fixed
- Folder Projects: CMake presets inherit the condition of the presets they inherit from, like CMake: Visual Studio's
  `x64-debug` (inheriting the Windows-only `windows-base`) is no longer offered on Linux and macOS.
- A project file changed outside the extension (Git, another editor, a script) while the .NET helper was evaluating it
  could keep its previous content in Solution Explorer and the feature windows (for example, Add Dependencies missed a
  project reference just added): the file was stamped after the evaluation had read it. Files written during an
  evaluation, or changed while the helper kept their previous content, are now read again by the next one.
- After an edit of a project (New Filter or Add New Item… in a C++ project, Add › Shared Project Reference…, moving or
  deleting a file), Solution Explorer could show "The process cannot access the file '…' because it is being used by
  another process." or "The project file could not be loaded. Could not find file '…'." instead of the project contents
  (the project then showed "load failed" until the next refresh): the evaluation read the file while the edit was
  replacing it. Such reads, including MSBuild's own reading of the project, now wait for the file, like edits already
  did, and no longer prevent an editor from saving it meanwhile.
- vcpkg port searches failed on a new machine after two minutes with only "Fetching registry information from
  https://github.com/microsoft/vcpkg (HEAD)...": in a manifest, the first search downloads the vcpkg registry, which
  takes about five minutes. Searches now wait up to 30 minutes and say that the first one can be long; the search
  notification of **Add port...** can be cancelled, and a new search in the vcpkg window stops the previous one. A
  command line tool stopped at its time limit now says so after its output.
- Restoring or building a `packages.config` project with the `dotnet` CLI (Linux, macOS, or Windows without Visual
  Studio) reported success although no package was restored: NuGet restores `packages.config` with Visual Studio
  MSBuild only. An `MS0002` warning in the Problems panel now explains it and suggests the migration to
  `PackageReference`.
- An edit could fail with "Unable to remove the file to be replaced." when another process held the project file at
  the moment it was replaced (seen on Windows Server 2025 with Retarget Projects). The replacement is now retried like
  the other momentary sharing conflicts, and the file content is checked again before each attempt so that a change
  made in the meantime is never overwritten.
- **Recent Solutions › Remove from List** on the current solution could be undone a moment later: the next refresh of
  Solution Explorer recorded the current solution again. A refresh now records it only when the current solution
  changed, so the removal lasts until the solution is opened or selected again.
- A solution pinned in **Recent Solutions** and opened right away could lose its pin, and the list (like the programs
  added with **Open With › Add Program…**) could briefly show its previous content after a change: after two changes
  less than 200 ms apart, VS Code's global state returns the first one again for about 200 ms. The list read back is
  now the one written last while VS Code returns a replaced one.
- Saving a solution (or a project file) from an editor, Git or a script could fail with "EBUSY: resource busy or locked"
  while Solution Explorer was loading projects: the .NET helper read the solution file for each request without letting
  other programs write it meanwhile. It now reads solutions, solution filters and the project files it checks while
  allowing writes, and reads them again after the change.
- **Debug Test** (Test Explorer) could run a short .NET test without stopping at its breakpoints on a busy machine: the
  test host was told that the debugger was attached once the debugger had received the breakpoints, before it was
  attached to the .NET runtime. The test host now waits until the debugger reports the modules of its process.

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
