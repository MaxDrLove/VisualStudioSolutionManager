# Changelog

All notable changes to Dr.Love Solution Manager are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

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
