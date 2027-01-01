# Contributing to MS Solution Manager

Thanks for helping! Bug reports, test solutions that break the explorer and pull requests are all welcome.

## Development setup

Requirements: Windows, macOS or Linux with **Node.js 22.13+**, the **.NET SDK 8+** (`dotnet` on the `PATH`) and VS Code.
C++ features need Windows with Visual Studio 2019, 2022 or 2026 (or the Build Tools) and the C++ workload.

```powershell
git clone https://github.com/MaxDrLove/VisualStudioSolutionManager.git
cd VisualStudioSolutionManager
npm ci
npm run compile   # publishes the .NET helper to out/core/host, then compiles the TypeScript
```

Press **F5** in VS Code to start an Extension Development Host.

## Architecture

| Part | Where | Role |
| --- | --- | --- |
| Extension | `src/` (TypeScript) | Tree view, commands, quick pick dialogs, builds, launch and debug integration, status bar toolbar, Folder Projects (`folders.ts`), Test Explorer (`testing.ts`), C/C++ IntelliSense provider (`intellisense.ts`), packages.config migration (`legacy.ts`) |
| Windows | `src/windows/`, `media/webview/` | Graphical windows (webviews): Property Pages, Properties view, Configuration Manager, Solution Property Pages, NuGet / vcpkg, Batch Build, designers (`editors.ts`) |
| Feature areas | `src/features/`, `core/Features/`, `scripts/manifest/` | Solution, projects, cpp, resources, services, analysis and diagnostics tools (see [Feature areas](#feature-areas)) |
| Core client | `src/core/` | Pure modules without `vscode` (unit tested): JSON protocol client for the .NET helper, CLI wrappers (dotnet, NuGet, vcpkg), project type detection, native build systems, VSTest and CTest clients, IntelliSense configurations, file format parsers |
| .NET helper | `core/` (C#, .NET 8) | Persistent process: in-process MSBuild evaluation, Visual Studio/MSBuild discovery, transactional edits of `.sln`/`.slnx`/`.slnf`/project files, build runner |
| Manifest | `scripts/generate-manifest.js` | Generates commands, menus, keybindings, walkthrough and settings in `package.json` |
| Media | `media/`, `scripts/render-media.js` | Logo, activity bar and project icons, banner, screenshots |

Every edit goes through the helper: it writes the minimal XML change (comments, indentation, BOM and line endings are preserved),
re-evaluates the project with MSBuild and restores the original files if the result is not exactly the expected one.

### Adding a window

1. Controller in `src/windows/<Name>.ts`: `Window.open(key, title, explorer, { page, strings, load, actions, free })`.
   `load()` returns the state to render; each action performs one change with the existing functions (`applyEdit`,
   `explorer.configure`, package helpers) and returns a value, or `CLOSE` to close the window. Pass every visible
   text through `l10n.t` in `strings`.
2. Page script in `media/webview/<page>.js` (and an optional `<page>.css`): `ui.page(render)` renders the state with the
   controls of `media/webview/window.js` (property grid, drop-downs, tabs, prompts…) and calls `ui.run(action, args)`.
   Give interactive elements stable ids and use only `--vscode-*` theme colors. Wrap the props of a row or list entry
   that reacts to clicks in `ui.clickable(props, selected)` so that the keyboard reaches it (Tab, Space, Enter).
3. Open it from the command when `useWindows()` is true, keeping the quick pick version as the fallback.
4. Add a module in `test/windows/` that drives the page with `click` / `change` / `press` (keys) and checks the files
   written.

### Feature areas

Advanced features are grouped in seven areas (solution, projects, cpp, resources, services, analysis, diagnostics).
Each area owns one file per layer, so areas evolve independently:

| Layer | File | Contents |
| --- | --- | --- |
| Commands and windows | `src/features/<area>.ts` (+ `src/features/<area>/`) | `registerFeature(context, explorer, name, handler)`: the handler receives a `Target { solution, project?, file?, node? }` built from the tree node or passed by a window, another command or a test. `registerProjectTool` adds a window to the **Tools** group of the Project Property Pages. |
| Designers | `src/windows/editors.ts` | `registerTextEditor` (text formats: the document stays the source of truth, edits go through `replaceDocument`, so undo, dirty state and save work) and `registerReadonlyEditor` (binary formats). |
| Manifest | `scripts/manifest/<area>.js` | Commands, context menu entries, the **Add**, **Project Tools** and **Analyze and Code Cleanup** submenus, designers (`customEditors`), settings and views, merged by `generate-manifest.js`. |
| .NET helper | `core/Features/<Area>Features.cs` | Actions with a free-form `Data` payload; read-only actions run concurrently, global actions do not open the solution. Called with `invoke(solution, { action, data })`. |
| Tests | `test/windows/<area>-<feature>.js`, `test/unit/<area>.test.js` | Host tests (`designer(file, viewType)` opens a designer) and Node unit tests run by `npm test`. |

## Conventions

- Code, comments and documentation are in **English**; UI text is written in English through the localization functions (see [Localization](#localization)), with Visual Studio's terminology (Build, Configuration Manager, Startup Project...).
- Comments explain *why* and the purpose of non-trivial code; do not narrate obvious lines.
- Do not edit `contributes` in `package.json` by hand: change `scripts/generate-manifest.js` and run `npm run manifest`.
- After changing an SVG in `media/`, run `npm run media` to refresh the PNG files.
- After a visible UI change, run `npm run screenshots` (Windows) to refresh `media/screenshots/*.png` used by the README and the walkthrough.
- Never change user files outside a transaction of the .NET helper.

## Tests

```powershell
npm run lint                              # ESLint (eslint.config.mjs), also run by CI
npm test                                  # menus, i18n, network, core, native, legacy, vstest and unit tests (Node test runner)
node --test test/menus.test.js test/i18n.test.js "test/unit/*.test.js"   # the fast subset run by CI on every OS
$env:VSCODE_EXECUTABLE_PATH = "<path to Code.exe>"   # optional: reuse an installed VS Code
npm run test:vscode                       # host suites: main, ui, debug, i18n, windows, folders, intellisense, legacy, testing, git, csharp
npm run test:vscode -- windows            # a single suite ($env:MS_WINDOWS = 'properties' for one window)
```

- `test/core.test.js` builds real temporary solutions with the .NET CLI (SDK 10+ for `dotnet new sln --format`).
- `test/network.test.js` needs Internet access (nuget.org, dotnet new, vcpkg).
- `test/native.test.js` and the `folders` suite build with the installed CMake, Ninja and NMake/make; cases whose tools are missing are skipped.
- The `debug`, `intellisense`, `testing` and `csharp` suites install the C# and C/C++ extensions into `.vscode-test/extensions` when they are missing.
- Each `test/windows/*.js` module must leave the fixture as it found it (restore the project files it changes), because the modules run one after the other in the same workspace.
- Unit tests must pass on Windows, Linux and macOS: build expected paths with `path` (`path.join(path.resolve('/src'), 'Lib')`) rather than writing `C:\\...` literals, unless the function under test takes the platform as a parameter.

GitHub Actions run the tests:

| Workflow | When | What |
| --- | --- | --- |
| `ci.yml` | Every push to `main` and pull request | Windows, Linux and macOS: ESLint (Linux), compile, generated manifest up to date, unit / menu / translation tests; the `.vsix` (Windows) as an artifact |
| `integration.yml` | Nightly and on demand | `core`, `vstest`, `legacy`, `native` and `network` tests on the three systems; each VS Code host suite on Windows (the runner has Visual Studio with the C++ workload) |
| `publish.yml` | A GitHub release is published | See [Releasing](#releasing) |

Please add a focused test for every bug fix, ideally in an existing test file.

## Localization

The UI follows the VS Code display language. English is the source language; French (`fr`), German (`de`),
Italian (`it`) and Japanese (`ja`) are translated.

- **TypeScript:** write user-visible text as `l10n.t('English text with {0}', value)` (import `l10n` from
  `src/core/l10n.ts`). The first argument must be a string literal; use `{0}`, `{1}`... placeholders instead of
  template literals so translators can reorder words. Never compare or parse displayed text in code.
- **C# (.NET helper):** `L.T("English text with {0}", value)` from `core/Localization.cs`, with a plain string literal.
- **Manifest:** texts in `scripts/generate-manifest.js` go through `nls(key, text)`; `npm run manifest` writes
  `package.nls.json`.
- Run `npm run i18n` to refresh `i18n/bundle.l10n.json` and list missing or obsolete translations in
  `i18n/bundle.l10n.<lang>.json` and `package.nls.<lang>.json`, then translate them with the terminology of the
  localized Visual Studio. `test/i18n.test.js` fails while a translation is missing.
- **Adding a language:** create `i18n/bundle.l10n.<lang>.json` and `package.nls.<lang>.json` (same keys as the
  English files, VS Code locale id such as `es` or `zh-cn`) and add the locale to `languages` in `scripts/i18n.js`.

## Packaging

```powershell
npm run package   # creates ms-solution-manager-<version>.vsix
```

## Releasing

1. Change `version` in `scripts/generate-manifest.js`, run `npm run manifest` and move the `[Unreleased]` entries of
   `CHANGELOG.md` under the new version.
2. Publish a GitHub release tagged `v<version>` (marked as a pre-release for a pre-release version). The `publish.yml`
   workflow checks that the tag matches `package.json`, packages the `.vsix`, attaches it to the release and publishes it:
   - to the **Visual Studio Marketplace** when the `VSCE_PAT` repository secret is set: create the publisher named in
     `package.json` (`drlove`) at <https://marketplace.visualstudio.com/manage>, then an Azure DevOps personal access
     token for *All accessible organizations* with the **Marketplace › Manage** scope;
   - to **Open VSX** when the `OVSX_PAT` secret is set: sign in at <https://open-vsx.org>, accept the publisher
     agreement, create an access token, then the namespace once with `npx ovsx create-namespace drlove -p <token>`.
3. **Actions › Publish › Run workflow** packages the `.vsix` without publishing anything, to check a release beforehand.

> [!WARNING]
> "MS", "Microsoft" and "Visual Studio" are Microsoft trademarks. A marketplace may refuse a display name that
> suggests an official Microsoft extension: check its publishing terms before the first publication.
