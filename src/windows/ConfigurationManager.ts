// Configuration Manager window, like Visual Studio's dialog: active solution configuration and platform drop-downs
// (with <New...> and <Edit...>), the project contexts grid (project configuration, platform, Build and Deploy) of the
// active configuration, and Close. Every change is applied immediately through the core editor, like the quick pick
// version in managers.ts.
import * as path from 'node:path';
import { Configuration, configurationTable, projectChoicesBatch } from '../core/SolutionParser';
import { applyEdit } from '../ui';
import { configurationLabel, isUnloaded, SolutionExplorer } from '../views/SolutionExplorer';
import { CLOSE, Window } from './Window';
import { l10n } from '../core/l10n';

type Kind = 'configuration' | 'platform';

/** Change of one project context row: exactly one of mapping, build and deploy is set. */
interface ProjectChange {
  project: string;
  mapping?: Configuration;
  build?: boolean;
  deploy?: boolean;
}

const knownPlatforms = ['x64', 'x86', 'ARM64', 'Any CPU', 'ARM'];

function checkName(name: string | undefined, existing: string[]): string {
  const value = (name ?? '').trim();
  if (!value) throw new Error(l10n.t('A name is required.'));
  if (/[\\/:*?"<>|;%$@]/.test(value)) throw new Error(l10n.t('Reserved characters are not allowed.'));
  if (existing.some(e => e.toLowerCase() === value.toLowerCase())) throw new Error(l10n.t('"{0}" already exists.', value));
  return value;
}

export async function openConfigurationManager(explorer: SolutionExplorer, solution: string): Promise<Window | undefined> {
  if (!await explorer.approve(solution)) return undefined;

  const load = async () => {
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const table = await configurationTable(solution, settings);
    const active = settings.active ?? info.active;
    const key = configurationLabel(active);
    const rows = await Promise.all(table.projects.map(async project => {
      const entry = info.projects.find(p => p.path.toLowerCase() === project.path.toLowerCase());
      const row = project.rows.find(r => configurationLabel(r.solution) === key);
      // Only loaded projects that exist can be evaluated for their configurations.
      const editable = !!entry && entry.exists && entry.supported && !isUnloaded(settings, entry) && await explorer.approve(project.path);
      return { project, row, editable };
    }));
    // The configurations of all these projects are evaluated by one request, which shares MSBuild caches between them.
    const paths = rows.filter(r => r.editable).map(r => r.project.path);
    const evaluated = paths.length ? await projectChoicesBatch(solution, paths, settings).catch(() => []) : [];
    let next = 0;
    const projects = rows.map(({ project, row, editable }) => {
      const choices = editable ? evaluated[next++]?.choices ?? [] : [];
      return { name: project.name, path: project.path, editable: editable && !!row, row: row ?? null, choices };
    });
    return {
      name: path.basename(solution), active, buildTypes: info.buildTypes, platforms: info.platforms,
      known: knownPlatforms.filter(p => !info.platforms.some(e => e.toLowerCase() === p.toLowerCase())),
      projects
    };
  };

  return Window.open(`configurationManager:${solution.toLowerCase()}`, l10n.t('Configuration Manager — {0}', path.basename(solution)), explorer, {
    page: 'configurationManager',
    strings: {
      activeConfiguration: l10n.t('Active solution configuration:'), activePlatform: l10n.t('Active solution platform:'),
      contexts: l10n.t('Project contexts (check the project configurations to build or deploy):'),
      project: l10n.t('Project'), configuration: l10n.t('Configuration'), platform: l10n.t('Platform'), build: l10n.t('Build'), deploy: l10n.t('Deploy'),
      newEntry: l10n.t('<New...>'), noProjects: l10n.t('No projects in this solution.'), notMapped: l10n.t('not mapped'),
      notLoaded: l10n.t('The project is unloaded or cannot be evaluated.'),
      newConfiguration: l10n.t('New Solution Configuration'), newPlatform: l10n.t('New Solution Platform'),
      name: l10n.t('Name:'), newPlatformName: l10n.t('New platform:'), other: l10n.t('<Other...>'), otherName: l10n.t('Other platform name:'),
      copyFrom: l10n.t('Copy settings from:'), empty: l10n.t('<Empty>'),
      createConfigurations: l10n.t('Create new project configurations'), createPlatforms: l10n.t('Create new project platforms'),
      editConfigurations: l10n.t('Edit Solution Configurations'), editPlatforms: l10n.t('Edit Solution Platforms'),
      rename: l10n.t('Rename'), remove: l10n.t('Remove'), newName: l10n.t('New name:'),
      nameRequired: l10n.t('A name is required.'), reserved: l10n.t('Reserved characters are not allowed.'), exists: l10n.t('"{0}" already exists.'),
      removeQuestion: l10n.t('Remove "{0}" from the solution?'), removeDetail: l10n.t('Project configurations are not changed.'),
      keepOne: l10n.t('The solution must keep at least one value.')
    },
    load,
    actions: {
      setActive: async (active: Configuration) => {
        const settings = explorer.settings(solution);
        await explorer.configure(solution, { ...settings, active: { configurationName: active.configurationName, platform: active.platform } });
      },
      setProject: async (change: ProjectChange) => {
        const settings = explorer.settings(solution);
        const active = settings.active ?? (await explorer.info(solution)).active;
        const edit: Parameters<typeof applyEdit>[2] = { action: 'setProjectConfiguration', project: change.project, scope: active };
        if (change.mapping) {
          if (!await explorer.approve(change.project)) return false;
          edit.mapping = { configurationName: change.mapping.configurationName, platform: change.mapping.platform };
        } else if (change.build !== undefined) edit.flag = change.build;
        else if (change.deploy !== undefined) edit.deploy = change.deploy;
        else throw new Error('Nothing to change.');
        return !!await applyEdit(explorer, solution, edit);
      },
      add: async ({ kind, name, source, create }: { kind: Kind; name: string; source?: string | null; create?: boolean }) => {
        const info = await explorer.info(solution);
        const existing = kind === 'platform' ? info.platforms : info.buildTypes;
        const value = checkName(name, existing);
        if (source && !existing.includes(source)) throw new Error(l10n.t('Unknown value: {0}', source));
        return !!await applyEdit(explorer, solution, {
          action: kind === 'platform' ? 'addPlatform' : 'addConfiguration', name: value, source: source || undefined, flag: !!create
        }, [], { allProjects: true });
      },
      rename: async ({ kind, source, name }: { kind: Kind; source: string; name: string }) => {
        const platform = kind === 'platform';
        const info = await explorer.info(solution);
        const existing = platform ? info.platforms : info.buildTypes;
        if (!existing.includes(source)) throw new Error(l10n.t('Unknown value: {0}', source));
        const value = checkName(name, existing.filter(e => e !== source));
        if (value === source) return false;
        if (!await applyEdit(explorer, solution, { action: platform ? 'renamePlatform' : 'renameConfiguration', source, name: value })) return false;
        // Keep the stored active configuration pointing at the renamed value.
        const settings = explorer.settings(solution);
        const active = settings.active ?? info.active;
        if ((platform ? active.platform : active.configurationName) === source && settings.active) await explorer.configure(solution, {
          ...settings, active: platform ? { ...settings.active, platform: value } : { ...settings.active, configurationName: value }
        });
        return true;
      },
      remove: async ({ kind, name }: { kind: Kind; name: string }) => {
        const platform = kind === 'platform';
        const info = await explorer.info(solution);
        const existing = platform ? info.platforms : info.buildTypes;
        if (!existing.includes(name)) throw new Error(l10n.t('Unknown value: {0}', name));
        if (existing.length < 2) throw new Error(l10n.t('The solution must keep at least one value.'));
        if (!await applyEdit(explorer, solution, { action: platform ? 'removePlatform' : 'removeConfiguration', name })) return false;
        // The removed value can no longer be active: fall back to the solution default.
        const settings = explorer.settings(solution);
        const active = settings.active ?? info.active;
        if ((platform ? active.platform : active.configurationName) === name && settings.active)
          await explorer.configure(solution, { ...settings, active: undefined });
        return true;
      },
      close: () => CLOSE
    },
    free: ['close']
  });
}
