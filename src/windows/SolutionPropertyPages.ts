// Solution Property Pages window, like Visual Studio's "Solution '<name>' Property Pages" dialog: Startup Project,
// Project Dependencies and Build Order (Common Properties), and the Configuration page (Configuration Properties).
// Startup and dependency changes are kept in the page until applied; startup projects go to the per-solution
// settings, dependencies to the solution file through the core editor.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildOrder, configurationTable, evaluateProject, StartupEntry } from '../core/SolutionParser';
import { applyEdit, errorText } from '../ui';
import { configurationLabel, isUnloaded, same, SolutionExplorer } from '../views/SolutionExplorer';
import { CLOSE, Window } from './Window';
import { l10n } from '../core/l10n';

export type SolutionPage = 'startup' | 'dependencies' | 'buildOrder' | 'configuration';

/** Changes sent by the page: the new startup list (when changed) and the new dependency lists of changed projects. */
interface SolutionChanges {
  startup?: StartupEntry[];
  dependencies?: { project: string; projects: string[] }[];
  close?: boolean;
}

export async function openSolutionPropertyPages(explorer: SolutionExplorer, solution: string, page: SolutionPage = 'startup', project?: string): Promise<Window | undefined> {
  const key = `solutionPropertyPages:${solution.toLowerCase()}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    await existing.send({ page, project: project ?? null });
    return existing;
  }
  const name = path.basename(solution);

  // Evaluations run MSBuild: only projects inside the workspace are evaluated without asking (cached by the explorer).
  const evaluate = async (file: string) => {
    if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))) return undefined;
    return explorer.evaluation(solution, file).catch(() => undefined);
  };

  const load = async () => {
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const projects = await Promise.all(info.projects.map(async p => {
      const usable = p.exists && p.supported && !isUnloaded(settings, p);
      const evaluation = usable ? await evaluate(p.path) : undefined;
      return {
        name: p.name, path: p.path, usable,
        executable: evaluation ? evaluation.executable : null,
        dependencies: p.dependencies,
        references: (evaluation?.references ?? []).filter(r => r.kind === 'ProjectReference' && r.path).map(r => r.path!)
      };
    }));
    let order: { name: string; path: string; dependencies: string[] }[] = [];
    let orderError: string | null = null;
    try {
      order = (await buildOrder(solution, settings)).map(entry => ({
        name: entry.name, path: entry.path,
        dependencies: entry.dependencies.map(d => info.projects.find(p => same(p.path, d))?.name ?? path.basename(d, path.extname(d)))
      }));
    } catch (error) {
      orderError = errorText(error);
    }
    const active = settings.active ?? info.active;
    const label = configurationLabel(active);
    let configurations: { name: string; configuration: string; platform: string; build: boolean; deploy: boolean }[] = [];
    let configurationError: string | null = null;
    try {
      const table = await configurationTable(solution, settings);
      configurations = table.projects.flatMap(p => {
        const row = p.rows.find(r => configurationLabel(r.solution) === label);
        return row ? [{ name: p.name, configuration: row.project.configurationName, platform: row.project.platform, build: row.build, deploy: row.deploy }] : [];
      });
    } catch (error) {
      configurationError = errorText(error);
    }
    return {
      name, page, project: project ?? null, projects, startup: settings.startup ?? [],
      order, orderError, active: label, configurations, configurationError
    };
  };

  return Window.open(key, l10n.t("Solution '{0}' Property Pages", path.basename(solution, path.extname(solution))), explorer, {
    page: 'solutionPropertyPages',
    strings: {
      commonProperties: l10n.t('Common Properties'), configurationProperties: l10n.t('Configuration Properties'),
      startupProject: l10n.t('Startup Project'), projectDependencies: l10n.t('Project Dependencies'), buildOrder: l10n.t('Build Order'),
      configuration: l10n.t('Configuration'), single: l10n.t('Single startup project'), multiple: l10n.t('Multiple startup projects'),
      project: l10n.t('Project'), action: l10n.t('Action'), actionNone: l10n.t('None'), actionStart: l10n.t('Start'),
      actionRun: l10n.t('Start without debugging'), moveUp: l10n.t('Move Up'), moveDown: l10n.t('Move Down'),
      notExecutable: l10n.t('{0} (does not produce an executable)'), noProjects: l10n.t('No startup project can be selected.'),
      projects: l10n.t('Projects:'), dependsOn: l10n.t('Depends on:'), projectReference: l10n.t('project reference (always built first)'),
      buildsInOrder: l10n.t('Projects build in this order:'), after: l10n.t('after {0}'),
      orderNote: l10n.t('The build order reflects pending dependency changes only after Apply.'),
      activeConfiguration: l10n.t('Project contexts for the active solution configuration: {0}'), platform: l10n.t('Platform'),
      build: l10n.t('Build'), deploy: l10n.t('Deploy'), configurationManager: l10n.t('Configuration Manager...'),
      unsaved: l10n.t('Unsaved changes: {0}'), discard: l10n.t('Discard the unsaved changes?'), discardAction: l10n.t('Discard')
    },
    load,
    actions: {
      apply: async ({ startup, dependencies, close }: SolutionChanges) => {
        if (startup) {
          const settings = explorer.settings(solution);
          const info = await explorer.info(solution);
          for (const entry of startup) {
            const label = info.projects.find(p => same(p.path, entry.project))?.name ?? path.basename(entry.project);
            if (!await explorer.approve(entry.project)) throw new Error(l10n.t('Operation cancelled.'));
            const result = await evaluateProject(solution, entry.project, settings);
            if (!result.executable) throw new Error(l10n.t('{0} does not produce an executable.', label));
          }
          await explorer.configure(solution, { ...settings, startup: startup.map(e => ({ project: e.project, action: e.action === 'run' ? 'run' : 'start' })) });
        }
        for (const change of dependencies ?? []) {
          const result = await applyEdit(explorer, solution, { action: 'setDependencies', project: change.project, projects: change.projects });
          if (!result) throw new Error(l10n.t('Operation cancelled.'));
        }
        return close ? CLOSE : true;
      },
      configurationManager: async () => {
        explorer.current = solution;
        await vscode.commands.executeCommand('drlove.configurationManager');
      },
      close: () => CLOSE
    },
    free: ['configurationManager', 'close']
  });
}
