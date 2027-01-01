// Launch Profiles window (Visual Studio: "Open debug launch profiles UI" of the Debug page): the profiles of
// Properties\launchSettings.json with New (Project, Executable, IIS Express, Docker, .NET SDK container, WSL), Copy,
// Rename and Delete, the settings of the selected profile by kind (core/Launch.ts profileFields) and its environment
// variables, and the profile used by Start / Debug in MS Solution Manager. Edits keep the formatting and comments of
// the file (core/JsonEdit.ts).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseJson, renameJsonKey, setJsonValue } from '../../core/JsonEdit';
import { l10n } from '../../core/l10n';
import { defaultLaunchSettings, fieldsOf, launchSettingsPath, newProfile, profileFields, profileKinds, supportedProfile, uniqueProfileName } from '../../core/Launch';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { applyChange, isWeb, openFile, serviceItems } from '../services/common';
import { ProjectContext, windowKey } from './common';

type Profile = Record<string, unknown> & { commandName?: string; environmentVariables?: Record<string, unknown> };

const kindLabels = (): Record<string, string> => ({
  Project: l10n.t('Project'), Executable: l10n.t('Executable'), IISExpress: 'IIS Express', Docker: 'Docker',
  SdkContainer: l10n.t('.NET SDK Container'), WSL2: 'WSL'
});

const fieldLabels = (): Record<string, string> => ({
  executablePath: l10n.t('Executable'), commandLineArgs: l10n.t('Command line arguments'), workingDirectory: l10n.t('Working directory'),
  applicationUrl: l10n.t('App URL'), launchBrowser: l10n.t('Launch browser'), launchUrl: l10n.t('URL'), distributionName: l10n.t('WSL distribution'),
  publishAllPorts: l10n.t('Publish all ports'), useSSL: l10n.t('Use SSL'), DockerfileRunArguments: l10n.t('Container run arguments'),
  containerRunArguments: l10n.t('Container run arguments'), dotnetRunMessages: l10n.t('Show dotnet run messages'), hotReloadEnabled: l10n.t('Enable Hot Reload'),
  nativeDebugging: l10n.t('Enable native code debugging'), sqlDebugging: l10n.t('Enable SQL Server debugging'),
  jsWebView2Debugging: l10n.t('Enable WebView2 debugging'), remoteDebugEnabled: l10n.t('Use remote machine'), remoteDebugMachine: l10n.t('Remote machine name')
});

const validVariable = (name: string) => /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(name);

export async function openLaunchProfiles(explorer: SolutionExplorer, context: ProjectContext): Promise<Window> {
  const { solution, project } = context;
  const file = launchSettingsPath(project);
  const read = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const profiles = () => (parseJson(read()) as { profiles?: Record<string, Profile> } | undefined)?.profiles ?? {};
  const names = () => Object.keys(profiles());
  const profileNamed = (name: string) => {
    const entry = profiles()[name];
    if (!entry) throw new Error(l10n.t('The launch profile "{0}" no longer exists.', name));
    return entry;
  };
  const write = (text: string) => applyChange(explorer, solution, project, { files: [{ path: file, text }] }, l10n.t('Updating launch profiles...'));
  const web = async () => isWeb((await serviceItems(solution, project, [])).sdk, await explorer.evaluation(solution, project).catch(() => undefined));
  const active = () => explorer.settings(solution).profiles?.[project];
  const setActive = (name: string | undefined) => {
    const settings = explorer.settings(solution);
    const list = { ...settings.profiles };
    if (name) list[project] = name;
    else delete list[project];
    return explorer.configure(solution, { ...settings, profiles: list });
  };
  const checkName = (value: unknown, except?: string) => {
    const name = String(value ?? '').trim();
    if (!name) throw new Error(l10n.t('The profile name cannot be empty.'));
    if (names().some(n => n !== except && n.toLowerCase() === name.toLowerCase())) throw new Error(l10n.t('A launch profile named "{0}" already exists.', name));
    return name;
  };
  const labels = fieldLabels();
  const kinds = kindLabels();

  return Window.open(windowKey('launchProfiles', context), l10n.t('Launch Profiles — {0}', context.name), explorer, {
    page: 'launchProfiles',
    strings: {
      title: l10n.t('Launch Profiles'), file: l10n.t('Launch settings: {0}', '{0}'), noLaunch: l10n.t('This project has no launchSettings.json.'),
      createLaunch: l10n.t('Create launchSettings.json'), newProfile: l10n.t('New profile...'), copy: l10n.t('Copy'), rename: l10n.t('Rename...'),
      delete: l10n.t('Delete'), confirmDelete: l10n.t('Delete {0}?', '{0}'), profileName: l10n.t('Profile name'), emptyName: l10n.t('The profile name cannot be empty.'),
      kind: l10n.t('Launch: {0}', '{0}'),
      variables: l10n.t('Environment variables'), name: l10n.t('Name'), value: l10n.t('Value'), addVariable: l10n.t('Add Variable'), remove: l10n.t('Remove'),
      noVariables: l10n.t('No environment variables.'), invalidVariable: l10n.t('Invalid variable name.'), browse: l10n.t('Browse...'),
      open: l10n.t('Open launchSettings.json'), active: l10n.t('Used by Start and Debug'), useForStart: l10n.t('Use for Start and Debug'),
      unsupported: l10n.t('Visual Studio starts this kind of profile; MS Solution Manager starts Project and Executable profiles.'),
      other: l10n.t('Other properties (edit launchSettings.json): {0}', '{0}'), noProfiles: l10n.t('No launch profiles.'), selectProfile: l10n.t('Select a launch profile.')
    },
    load: async () => {
      if (!fs.existsSync(file)) return { name: context.name, file, exists: false, profiles: [], kinds: [] };
      const current = active();
      const list = Object.entries(profiles()).map(([name, profile]) => {
        const commandName = String(profile.commandName ?? '');
        const fields = fieldsOf(commandName);
        const shown = new Set(['commandName', 'environmentVariables', ...fields.map(f => f.key)]);
        return {
          name, commandName, kind: kinds[commandName] ?? commandName, supported: supportedProfile({ name, commandName }),
          fields: fields.map(f => {
            const value = profile[f.key];
            return { key: f.key, type: f.type, label: labels[f.key], value: f.type === 'bool' ? (typeof value === 'boolean' ? value : f.default ?? false) : value === undefined || value === null ? '' : String(value) };
          }),
          variables: Object.entries(profile.environmentVariables ?? {}).map(([n, v]) => ({ name: n, value: String(v) })),
          other: Object.keys(profile).filter(key => !shown.has(key))
        };
      });
      const used = list.find(p => p.name === current && p.supported) ?? list.find(p => p.supported);
      return { name: context.name, file, exists: true, profiles: list, active: used?.name ?? null, kinds: profileKinds.map(k => ({ value: k, label: kinds[k] })) };
    },
    actions: {
      createLaunch: async () => {
        if (fs.existsSync(file)) return;
        await write(defaultLaunchSettings(project, await explorer.evaluation(solution, project)));
      },
      add: async ({ kind }: { kind: string }) => {
        if (!profileKinds.includes(kind)) throw new Error(l10n.t('This launch profile type is not supported.'));
        const name = uniqueProfileName(names(), kind === 'Project' ? context.name : kinds[kind] ?? kind);
        await write(setJsonValue(read(), ['profiles', name], newProfile(kind, await web())));
        return name;
      },
      copy: async ({ profile }: { profile: string }) => {
        const name = uniqueProfileName(names(), l10n.t('{0} - Copy', profile));
        await write(setJsonValue(read(), ['profiles', name], profileNamed(profile)));
        return name;
      },
      rename: async ({ profile, name: value }: { profile: string; name: string }) => {
        profileNamed(profile);
        const name = checkName(value, profile);
        if (name === profile) return name;
        await write(renameJsonKey(read(), ['profiles', profile], name));
        if (active() === profile) await setActive(name);
        return name;
      },
      remove: async ({ profile }: { profile: string }) => {
        profileNamed(profile);
        await write(setJsonValue(read(), ['profiles', profile], undefined));
        if (active() === profile) await setActive(undefined);
      },
      set: async ({ profile, key, value }: { profile: string; key: string; value: unknown }) => {
        const field = profileFields.find(f => f.key === key);
        if (!field || !fieldsOf(String(profileNamed(profile).commandName ?? '')).includes(field)) throw new Error(l10n.t('This property cannot be edited here.'));
        const text = field.type === 'bool' ? !!value : String(value ?? '').trim();
        await write(setJsonValue(read(), ['profiles', profile, key], text === '' ? undefined : text));
      },
      setVariable: async ({ profile, name: variable, value, previous }: { profile: string; name: string; value: string | null; previous?: string }) => {
        profileNamed(profile);
        const id = String(variable ?? '').trim();
        if (!validVariable(id)) throw new Error(l10n.t('Invalid variable name.'));
        let text = read();
        if (previous && previous !== id) text = setJsonValue(text, ['profiles', profile, 'environmentVariables', previous], undefined);
        text = setJsonValue(text, ['profiles', profile, 'environmentVariables', id], value === null || value === undefined ? undefined : String(value));
        await write(text);
      },
      setActive: async ({ profile }: { profile: string }) => {
        const entry = profileNamed(profile);
        if (!supportedProfile({ name: profile, commandName: String(entry.commandName ?? '') })) throw new Error(l10n.t('This launch profile type is not supported.'));
        await setActive(profile);
      },
      browse: async ({ key }: { key: string }) => {
        const folder = key === 'workingDirectory';
        if (!folder && key !== 'executablePath') return undefined;
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: !folder, canSelectFolders: folder, canSelectMany: false, defaultUri: vscode.Uri.file(path.dirname(project)),
          filters: folder ? undefined : process.platform === 'win32' ? { [l10n.t('Programs')]: ['exe', 'cmd', 'bat'], [l10n.t('All Files')]: ['*'] } : undefined
        });
        return picked?.[0]?.fsPath;
      },
      open: () => openFile(file)
    },
    free: ['open', 'browse']
  });
}
