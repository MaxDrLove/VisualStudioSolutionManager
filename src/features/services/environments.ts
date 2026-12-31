// Environment Manager: the environment of each launch profile (ASPNETCORE_ENVIRONMENT / DOTNET_ENVIRONMENT and the other
// environmentVariables of Properties/launchSettings.json) and the appsettings.{Environment}.json files of a project.
// JSON edits keep the formatting and comments of the files (core/JsonEdit.ts).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultLaunchSettings, launchSettingsPath } from '../../core/Launch';
import { parseJson, setJsonValue } from '../../core/JsonEdit';
import { appSettingsEnvironments, environmentVariableOf, validEnvironmentName } from '../../core/Services';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { applyChange, isWeb, lower, openFile, projectName, serviceItems } from './common';

interface Profile {
  commandName?: string;
  environmentVariables?: Record<string, string>;
}

export async function openEnvironments(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `environments:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  const settingsFile = launchSettingsPath(project);
  const appSettings = (environment?: string) => path.join(directory, environment ? `appsettings.${environment}.json` : 'appsettings.json');
  const readLaunch = () => fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : '';
  const profiles = () => {
    const json = readLaunch() ? parseJson(readLaunch()) as { profiles?: Record<string, Profile> } | undefined : undefined;
    return json?.profiles ?? {};
  };
  const web = async () => isWeb((await serviceItems(solution, project, [])).sdk, await explorer.evaluation(solution, project).catch(() => undefined));
  const writeLaunch = async (path: (string | number)[], value: unknown) =>
    applyChange(explorer, solution, project, { files: [{ path: settingsFile, text: setJsonValue(readLaunch(), path, value) }] }, l10n.t('Updating launch profiles...'));
  const profileNamed = (profile: string) => {
    const entry = profiles()[profile];
    if (!entry) throw new Error(l10n.t('The launch profile "{0}" no longer exists.', profile));
    return entry;
  };

  return Window.open(key, l10n.t('Environments: {0}', name), explorer, {
    page: 'environments',
    strings: {
      title: l10n.t('Environments: {0}', '{0}'), profiles: l10n.t('Launch profiles'), settings: l10n.t('Configuration files'),
      launchFile: l10n.t('Launch settings: {0}', '{0}'), noLaunch: l10n.t('This project has no launchSettings.json.'),
      createLaunch: l10n.t('Create launchSettings.json'), environment: l10n.t('Environment'), variables: l10n.t('Environment variables'),
      name: l10n.t('Name'), value: l10n.t('Value'), addVariable: l10n.t('Add Variable'), remove: l10n.t('Remove'), noVariables: l10n.t('No environment variables.'),
      newEnvironment: l10n.t('New environment...'), environmentName: l10n.t('Environment name'), notSet: l10n.t('(not set)'),
      invalidName: l10n.t('Invalid name: use letters, digits, ".", "_" and "-".'), invalidVariable: l10n.t('Invalid variable name.'),
      createSettings: l10n.t('Add Environment File...'), copyBase: l10n.t('Copy the content of appsettings.json'), create: l10n.t('Create'),
      open: l10n.t('Open'), delete: l10n.t('Delete'), confirmDelete: l10n.t('Delete {0}?', '{0}'), exists: l10n.t('{0} already exists.', '{0}'),
      base: l10n.t('Base settings (all environments)'), missing: l10n.t('missing'), command: l10n.t('Launch: {0}', '{0}'),
      variableHint: l10n.t('The environment is read from {0} when the profile starts; appsettings.{Environment}.json overrides appsettings.json.', '{0}'),
      selectProfile: l10n.t('Select a launch profile.'), usedBy: l10n.t('Used by: {0}', '{0}')
    },
    load: async () => {
      const isWebProject = await web();
      const entries = Object.entries(profiles());
      const files = fs.readdirSync(directory).filter(f => /^appsettings\..+\.json$/i.test(f));
      const list = entries.map(([profile, value]) => {
        const variable = environmentVariableOf(value.environmentVariables, isWebProject);
        return {
          name: profile, commandName: value.commandName ?? '', variable,
          environment: value.environmentVariables?.[variable] ?? null,
          variables: Object.entries(value.environmentVariables ?? {}).map(([n, v]) => ({ name: n, value: String(v) }))
        };
      });
      const fromFiles = appSettingsEnvironments(files);
      const environments = [...new Set(['Development', 'Staging', 'Production', ...fromFiles, ...list.map(p => p.environment).filter((e): e is string => !!e)])];
      return {
        name, web: isWebProject, launchFile: settingsFile, launchExists: fs.existsSync(settingsFile), profiles: list, environments,
        base: fs.existsSync(appSettings()) ? 'appsettings.json' : null,
        files: fromFiles.map(environment => ({
          environment, file: `appsettings.${environment}.json`,
          profiles: list.filter(p => p.environment?.toLowerCase() === environment.toLowerCase()).map(p => p.name)
        }))
      };
    },
    actions: {
      createLaunch: async () => {
        if (fs.existsSync(settingsFile)) return;
        const evaluation = await explorer.evaluation(solution, project);
        await applyChange(explorer, solution, project, { files: [{ path: settingsFile, text: defaultLaunchSettings(project, evaluation) }] },
          l10n.t('Creating launchSettings.json...'));
      },
      setEnvironment: async ({ profile, value }: { profile: string; value: string | null }) => {
        const entry = profileNamed(profile);
        const variable = environmentVariableOf(entry.environmentVariables, await web());
        const text = value === null || value === undefined ? '' : String(value).trim();
        if (text && !validEnvironmentName(text)) throw new Error(l10n.t('Invalid name: use letters, digits, ".", "_" and "-".'));
        await writeLaunch(['profiles', profile, 'environmentVariables', variable], text || undefined);
      },
      setVariable: async ({ profile, name: variable, value, previous }: { profile: string; name: string; value: string | null; previous?: string }) => {
        profileNamed(profile);
        const id = String(variable ?? '').trim();
        if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(id)) throw new Error(l10n.t('Invalid variable name.'));
        let text = readLaunch();
        if (previous && previous !== id) text = setJsonValue(text, ['profiles', profile, 'environmentVariables', previous], undefined);
        text = setJsonValue(text, ['profiles', profile, 'environmentVariables', id], value === null || value === undefined ? undefined : String(value));
        await applyChange(explorer, solution, project, { files: [{ path: settingsFile, text }] }, l10n.t('Updating launch profiles...'));
      },
      createSettings: async ({ environment, copy }: { environment: string; copy: boolean }) => {
        const env = String(environment ?? '').trim();
        if (!validEnvironmentName(env)) throw new Error(l10n.t('Invalid name: use letters, digits, ".", "_" and "-".'));
        const target = appSettings(env);
        if (fs.existsSync(target)) throw new Error(l10n.t('{0} already exists.', path.basename(target)));
        const base = appSettings();
        const files = copy && fs.existsSync(base) ? [{ path: target, from: base }] : [{ path: target, text: '{\n}\n' }];
        await applyChange(explorer, solution, project, { files }, l10n.t('Creating {0}...', path.basename(target)));
      },
      deleteSettings: async ({ environment }: { environment: string }) => {
        const target = appSettings(String(environment ?? ''));
        if (!fs.existsSync(target) || !validEnvironmentName(String(environment))) return;
        await applyChange(explorer, solution, project, { deletes: [target] }, l10n.t('Deleting {0}...', path.basename(target)));
      },
      open: async ({ environment, launch }: { environment?: string; launch?: boolean }) => {
        if (launch) await openFile(settingsFile);
        else await openFile(appSettings(environment || undefined));
      }
    },
    free: ['open']
  });
}
