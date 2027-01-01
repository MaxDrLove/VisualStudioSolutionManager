// Localization shared by the extension and the vscode-free modules of src/core (also loaded by plain Node tests).
// Messages are written in English and are the keys of i18n/bundle.l10n.json; VS Code picks the translated bundle
// (i18n/bundle.l10n.<language>.json) from its display language. Outside VS Code, the English text is returned.
// Run `npm run i18n` after adding or changing a message to refresh the English bundle and check the translations.
import type * as vscodeApi from 'vscode';

export type L10nArg = string | number | boolean | undefined | null;

let loaded: { bundle: Record<string, string>; file?: string } | undefined;

// Loaded lazily: module-level labels are translated while modules load, before activate() runs.
function load(): { bundle: Record<string, string>; file?: string } {
  if (!loaded) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- plain Node tests load this module without the vscode module.
      const api = (require('vscode') as typeof vscodeApi).l10n;
      loaded = { bundle: api.bundle ?? {}, file: api.uri?.fsPath };
    } catch {
      loaded = { bundle: {} };
    }
  }
  return loaded;
}

export const l10n = {
  /** Translates an English message; {0}, {1}... are replaced by the arguments (untranslated). */
  t(message: string, ...args: L10nArg[]): string {
    const template = load().bundle[message] ?? message;
    return template.replace(/\{(\d+)\}/g, (match, index: string) => {
      const value = args[Number(index)];
      return value === undefined || value === null ? match : String(value);
    });
  },
  /** Path of the active translation bundle (undefined in English), handed to the .NET helper. */
  get bundleFile(): string | undefined {
    return load().file;
  }
};
