// Identifiers of Dr.Love Solution Manager (0.10.0 and earlier) started with "drlove"; MS Solution Manager uses "ms".
// Settings still set under their former names keep applying until they are renamed (offered once per workspace, with
// the C/C++ extension's configuration provider), keybindings that run former command ids keep working, and the
// workspace state saved under former keys is moved to the new ones.
import * as vscode from 'vscode';
import { l10n } from './core/l10n';

export const FORMER_PREFIX = 'drlove';
export const FORMER_EXTENSION_ID = 'drlove.drlove-solution-manager';

type Level = 'workspaceFolderValue' | 'workspaceValue' | 'globalValue';
// From the most specific settings file to the least specific one.
const levels: Level[] = ['workspaceFolderValue', 'workspaceValue', 'globalValue'];

/** Value of the setting ms.<name>, or of drlove.<name> where only the former name is set at the most specific level. */
export function setting<T>(name: string, fallback: T, scope?: vscode.ConfigurationScope | null): T {
  const configuration = vscode.workspace.getConfiguration('ms', scope);
  const current = configuration.inspect<T>(name);
  const former = vscode.workspace.getConfiguration(FORMER_PREFIX, scope).inspect<T>(name);
  for (const level of levels) {
    const value = current?.[level] ?? former?.[level];
    if (value !== undefined) return value;
  }
  return configuration.get<T>(name, fallback);
}

/** Whether a configuration change affects the setting ms.<name> (every ms setting without a name), under either name. */
export function affects(event: vscode.ConfigurationChangeEvent, name?: string): boolean {
  return ['ms', FORMER_PREFIX].some(prefix => event.affectsConfiguration(name ? `${prefix}.${name}` : prefix));
}

/** Names (without prefix) of the settings declared by the extension. */
function settingNames(context: vscode.ExtensionContext): string[] {
  const manifest = context.extension.packageJSON as { contributes?: { configuration?: { properties?: Record<string, unknown> } } };
  return Object.keys(manifest.contributes?.configuration?.properties ?? {}).filter(key => key.startsWith('ms.')).map(key => key.slice(3));
}

// Settings files that can hold a value: user, workspace, and each folder of a multi-root workspace.
function targets(): [vscode.ConfigurationScope | undefined, vscode.ConfigurationTarget, Level][] {
  const result: [vscode.ConfigurationScope | undefined, vscode.ConfigurationTarget, Level][] = [[undefined, vscode.ConfigurationTarget.Global, 'globalValue']];
  if (vscode.workspace.workspaceFolders?.length) result.push([undefined, vscode.ConfigurationTarget.Workspace, 'workspaceValue']);
  if (vscode.workspace.workspaceFile)
    for (const folder of vscode.workspace.workspaceFolders ?? []) result.push([folder.uri, vscode.ConfigurationTarget.WorkspaceFolder, 'workspaceFolderValue']);
  return result;
}

/** Settings still set under their former drlove.* names, as "drlove.<name>" entries. */
export function formerSettings(context: vscode.ExtensionContext): string[] {
  const found = new Set<string>();
  for (const [scope, , level] of targets())
    for (const name of settingNames(context))
      if (vscode.workspace.getConfiguration(FORMER_PREFIX, scope).inspect(name)?.[level] !== undefined) found.add(`${FORMER_PREFIX}.${name}`);
  return [...found];
}

/**
 * Moves the values of the drlove.* settings to ms.* in the same settings files (an ms.* value already set there is
 * kept), and points the C/C++ extension's configuration provider of the former extension id to this extension.
 * Returns the number of settings changed.
 */
export async function renameSettings(context: vscode.ExtensionContext): Promise<number> {
  let renamed = 0;
  for (const [scope, target, level] of targets()) {
    for (const name of settingNames(context)) {
      const value = vscode.workspace.getConfiguration(FORMER_PREFIX, scope).inspect(name)?.[level];
      if (value === undefined) continue;
      const configuration = vscode.workspace.getConfiguration('ms', scope);
      if (configuration.inspect(name)?.[level] === undefined) await configuration.update(name, value, target);
      await vscode.workspace.getConfiguration(FORMER_PREFIX, scope).update(name, undefined, target);
      renamed++;
    }
    try {
      const cpp = vscode.workspace.getConfiguration('C_Cpp.default', scope);
      if (cpp.inspect('configurationProvider')?.[level] === FORMER_EXTENSION_ID) {
        await cpp.update('configurationProvider', context.extension.id, target);
        renamed++;
      }
    } catch {
      // The C/C++ extension is not installed: its settings cannot be written.
    }
  }
  return renamed;
}

/** Offers once per workspace to rename the settings still set under their former names. */
export function offerSettingsRename(context: vscode.ExtensionContext): void {
  const offered = 'ms.settingsRenameOffered';
  if (context.workspaceState.get<boolean>(offered)) return;
  const former = formerSettings(context);
  if (!former.length) return;
  void context.workspaceState.update(offered, true);
  const rename = l10n.t('Rename Settings');
  void vscode.window.showInformationMessage(
    l10n.t('MS Solution Manager settings now start with "ms." instead of "drlove.". These settings still apply under their former names: {0}.', former.join(', ')),
    rename).then(async choice => {
    if (choice !== rename) return;
    const count = await renameSettings(context);
    void vscode.window.showInformationMessage(l10n.t('{0} settings renamed.', count));
  });
}

/** Registers drlove.<id> for each contributed ms.<id> command, for the keybindings and tasks written for earlier versions. */
export function registerFormerCommands(context: vscode.ExtensionContext): void {
  const manifest = context.extension.packageJSON as { contributes?: { commands?: { command: string }[] } };
  for (const { command } of manifest.contributes?.commands ?? []) {
    if (!command.startsWith('ms.')) continue;
    try {
      context.subscriptions.push(vscode.commands.registerCommand(`${FORMER_PREFIX}.${command.slice(3)}`,
        (...args: unknown[]) => vscode.commands.executeCommand(command, ...args)));
    } catch {
      // Dr.Love Solution Manager is installed too and owns the former id.
    }
  }
}

/** Moves the workspace state saved under drlove.* keys to ms.* (a value already saved under the new key is kept). */
export function moveFormerState(state: vscode.Memento): void {
  for (const key of state.keys()) {
    if (!key.startsWith(`${FORMER_PREFIX}.`)) continue;
    const renamed = `ms.${key.slice(FORMER_PREFIX.length + 1)}`;
    if (state.get(renamed) === undefined) void state.update(renamed, state.get(key));
    void state.update(key, undefined);
  }
}
