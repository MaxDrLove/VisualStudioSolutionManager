// Batch Build window, like Visual Studio's dialog: the solution configurations with a Build check box (the active one
// checked by default) and the number of projects each one builds; Build / Rebuild / Clean build the solution once per
// checked configuration. The window stays open after a build; failures are shown in its status bar.
import * as path from 'node:path';
import { Configuration, configurationTable, Target } from '../core/SolutionParser';
import { configurationLabel, SolutionExplorer } from '../views/SolutionExplorer';
import { CLOSE, Window } from './Window';
import { l10n } from '../core/l10n';

/** Builds the solution once per configuration (builds.ts). Resolves false when cancelled; throws when a build failed. */
export type BatchRunner = (solution: string, configurations: Configuration[], target: Target) => Promise<boolean>;

const targets: Target[] = ['Build', 'Rebuild', 'Clean'];

export async function openBatchBuild(explorer: SolutionExplorer, solution: string, run: BatchRunner): Promise<Window | undefined> {
  if (!await explorer.approve(solution)) return undefined;

  const load = async () => {
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const table = await configurationTable(solution, settings);
    const active = settings.active ?? info.active;
    const rows = info.buildTypes.flatMap(configurationName => info.platforms.map(platform => {
      const key = configurationLabel({ configurationName, platform });
      return {
        configurationName, platform, key,
        projects: table.projects.filter(p => p.rows.some(r => configurationLabel(r.solution) === key && r.build)).length
      };
    }));
    return { name: path.basename(solution), active: configurationLabel(active), rows };
  };

  return Window.open(`batchBuild:${solution.toLowerCase()}`, l10n.t('Batch Build — {0}', path.basename(solution)), explorer, {
    page: 'batchBuild',
    strings: {
      check: l10n.t('Check the configurations to build:'), build: l10n.t('Build'), configuration: l10n.t('Solution Configuration'),
      platform: l10n.t('Platform'), projects: l10n.t('Projects'), rebuild: l10n.t('Rebuild'), clean: l10n.t('Clean'),
      selectAll: l10n.t('Select All'), deselectAll: l10n.t('Deselect All'), selected: l10n.t('{0} of {1} configurations selected'),
      succeeded: l10n.t('Batch Build succeeded.'), cancelled: l10n.t('Operation cancelled.'), none: l10n.t('No solution configurations.')
    },
    load,
    actions: {
      build: async ({ configurations, target }: { configurations: Configuration[]; target: Target }) => {
        if (!targets.includes(target)) throw new Error(l10n.t('Unknown target: {0}', target));
        if (!configurations?.length) throw new Error(l10n.t('Check at least one configuration.'));
        return await run(solution, configurations.map(c => ({ configurationName: c.configurationName, platform: c.platform })), target);
      },
      close: () => CLOSE
    },
    free: ['close']
  });
}
