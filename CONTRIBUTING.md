# Contributing to Dr.Love Solution Manager

Thanks for helping! Bug reports, test solutions that break the explorer and pull requests are all welcome.

## Development setup

Requirements: Windows, macOS or Linux with **Node.js 20+**, the **.NET SDK 8+** (`dotnet` on the `PATH`) and VS Code.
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
| Extension | `src/` (TypeScript) | Tree view, commands, quick pick dialogs, builds, launch and debug integration, status bar toolbar |
| Windows | `src/windows/`, `media/webview/` | Graphical windows (webviews): Property Pages, Properties view, Configuration Manager, Solution Property Pages, NuGet / vcpkg, Batch Build |
| Core client | `src/core/` | JSON protocol client for the .NET helper, CLI wrappers (dotnet, NuGet, vcpkg), parsers |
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
   Give interactive elements stable ids and use only `--vscode-*` theme colors.
3. Open it from the command when `useWindows()` is true, keeping the quick pick version as the fallback.
4. Add a module in `test/windows/` that drives the page with `click` / `change` and checks the files written.

## Conventions

- Code, comments and documentation are in **English**; UI text is written in English through the localization functions (see [Localization](#localization)), with Visual Studio's terminology (Build, Configuration Manager, Startup Project...).
- Comments explain *why* and the purpose of non-trivial code; do not narrate obvious lines.
- Do not edit `contributes` in `package.json` by hand: change `scripts/generate-manifest.js` and run `npm run manifest`.
- After changing an SVG in `media/`, run `npm run media` to refresh the PNG files.
- After a visible UI change, run `npm run screenshots` (Windows) to refresh `media/screenshots/*.png` used by the README and the walkthrough.
- Never change user files outside a transaction of the .NET helper.

## Tests

```powershell
npm test                                  # core, menus and network tests (Node test runner, about 2 minutes)
$env:VSCODE_EXECUTABLE_PATH = "<path to Code.exe>"   # optional: reuse an installed VS Code
npm run test:vscode                       # host suites: main, ui, debug, l10n and windows
npm run test:vscode -- windows            # a single suite ($env:DRLOVE_WINDOWS = 'properties' for one window)
```

- `test/core.test.js` builds real temporary solutions with the .NET CLI (SDK 10+ for `dotnet new sln --format`).
- `test/network.test.js` needs Internet access (nuget.org, dotnet new, vcpkg).
- The `debug` suite installs the C# and C/C++ extensions into `.vscode-test/extensions` when they are missing.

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
- Run `npm run l10n` to refresh `l10n/bundle.l10n.json` and list missing or obsolete translations in
  `l10n/bundle.l10n.<lang>.json` and `package.nls.<lang>.json`, then translate them with the terminology of the
  localized Visual Studio. `test/l10n.test.js` fails while a translation is missing.
- **Adding a language:** create `l10n/bundle.l10n.<lang>.json` and `package.nls.<lang>.json` (same keys as the
  English files, VS Code locale id such as `es` or `zh-cn`) and add the locale to `languages` in `scripts/l10n.js`.

## Packaging

```powershell
npm run package   # creates drlove-solution-manager-<version>.vsix
```
