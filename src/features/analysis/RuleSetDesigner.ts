// Code Analysis rule set designer (.ruleset), like Visual Studio's rule set editor: name and description, rules grouped
// by analyzer (AnalyzerId / RuleNamespace) with their action and the titles of the rule catalog, <Include> and
// <IncludeAll> elements, the projects that use the rule set (CodeAnalysisRuleSet per configuration) and
// "Migrate to .globalconfig" (dotnet_diagnostic severities; the projects then use the global config instead).
// Edits are minimal text changes of the document (src/core/RuleSet.ts): comments and formatting are kept.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Configuration, invoke, projectChoices } from '../../core/SolutionParser';
import { parseRuleSet, ruleActions, RuleSetModel, setInclude, setIncludeAll, setRuleAction, setRuleSetAttribute } from '../../core/RuleSet';
import { applyEdit, checkSaved } from '../../ui';
import { configurationLabel, SolutionExplorer } from '../../views/SolutionExplorer';
import { openWithDesigner, replaceDocument } from '../../windows/editors';
import { Window, WindowSpec } from '../../windows/Window';
import { Target } from '../registry';
import { l10n } from '../../core/l10n';
import { cachedCatalog, FolderProject, inside, projectsFor, readCatalog, severityLabels } from './catalog';

export const ruleSetViewType = 'drlove.ruleSet';

interface RuleSetUse { project: string; name: string; condition: string | null; value: string; matches: boolean; conditional: boolean }
interface RuleSetProject { project: string; name: string; language: string; evaluated: string; matches: boolean; uses: RuleSetUse[] }
interface MigrateResult { path: string; projects: string[]; skipped: string[] }

const actionPattern = /^(None|Hidden|Info|Warning|Error|Default)$/;

/** Projects of the open solutions that use (or could use) a rule set, with the solution they belong to. */
async function ruleSetUsage(explorer: SolutionExplorer, file: string): Promise<(RuleSetProject & { solution: string })[]> {
  const result: (RuleSetProject & { solution: string })[] = [];
  for (const solution of await explorer.solutions()) {
    const projects = await invoke<RuleSetProject[]>(solution, { action: 'ruleSetUsage', data: { ruleSet: file } }, explorer.settings(solution));
    for (const project of projects) if (!result.some(p => p.project.toLowerCase() === project.project.toLowerCase())) result.push({ ...project, solution });
  }
  return result;
}

/** Default destination of "Migrate to .globalconfig": .globalconfig next to the rule set, else <name>.globalconfig. */
function defaultMigrationTarget(file: string): string {
  const global = path.join(path.dirname(file), '.globalconfig');
  return fs.existsSync(global) ? path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.globalconfig`) : global;
}

export function ruleSetDesigner(explorer: SolutionExplorer, document: vscode.TextDocument): WindowSpec<unknown> {
  const file = document.uri.fsPath;
  const folder = path.dirname(file);
  let projects: FolderProject[] | undefined;
  let project: string | undefined;
  let rulesError: string | null = null;
  let usage: (RuleSetProject & { solution: string })[] | undefined;
  let usageError: string | null = null;
  let scopes: Configuration[] = [];
  let scope: Configuration | undefined;

  const text = () => document.getText();
  const edit = async (updated: string) => {
    if (!await replaceDocument(document, updated)) throw new Error(l10n.t('The document could not be edited.'));
  };

  const loadUsage = async () => {
    try {
      usage = await ruleSetUsage(explorer, file);
      usageError = null;
      const all: Configuration[] = [];
      for (const entry of usage) {
        const { choices } = await projectChoices(entry.solution, entry.project, explorer.settings(entry.solution));
        for (const choice of choices) if (!all.some(c => configurationLabel(c) === configurationLabel(choice))) all.push(choice);
      }
      scopes = all;
    } catch (error) {
      usageError = error instanceof Error ? error.message : String(error);
    }
  };

  const load = async () => {
    let model: RuleSetModel;
    try {
      model = parseRuleSet(text());
    } catch (error) {
      return { file, name: path.basename(file), invalid: error instanceof Error ? error.message : String(error) };
    }
    projects ??= await projectsFor(explorer, folder);
    if (!project || !projects.some(p => p.project === project)) project = projects[0]?.project;
    const catalog = project ? cachedCatalog(project) : undefined;
    const labels = severityLabels();

    // Groups of the file (in file order), then the analyzer assemblies of the catalog; each rule ID appears once:
    // in its group of the file when configured, else in the group of the assembly that reports it.
    const groups: { analyzerId: string; ruleNamespace: string; rules: { id: string; action: string | null; title: string; category: string;
      defaultSeverity: string; description: string; helpLink: string | null }[] }[] = [];
    const group = (analyzerId: string, ruleNamespace: string) => {
      let found = groups.find(g => g.analyzerId.toLowerCase() === analyzerId.toLowerCase() && g.ruleNamespace.toLowerCase() === ruleNamespace.toLowerCase());
      if (!found) groups.push(found = { analyzerId, ruleNamespace, rules: [] });
      return found;
    };
    const known = new Map<string, { title: string; category: string; defaultSeverity: string; description: string; helpLink: string | null }>();
    for (const assembly of catalog?.assemblies ?? []) {
      for (const rule of assembly.rules) {
        if (!known.has(rule.id.toUpperCase())) known.set(rule.id.toUpperCase(), {
          title: rule.title, category: rule.category, description: rule.description, helpLink: rule.helpLink,
          defaultSeverity: rule.enabledByDefault ? labels[rule.defaultSeverity] ?? rule.defaultSeverity : labels.none
        });
      }
    }
    const configured = new Set<string>();
    for (const rule of model.rules) {
      configured.add(rule.id.toUpperCase());
      const info = known.get(rule.id.toUpperCase());
      group(rule.analyzerId, rule.ruleNamespace).rules.push({
        id: rule.id, action: rule.action, title: info?.title ?? '', category: info?.category ?? '', defaultSeverity: info?.defaultSeverity ?? '',
        description: info?.description ?? '', helpLink: info?.helpLink ?? null
      });
    }
    const listed = new Set(configured);
    for (const assembly of catalog?.assemblies ?? []) {
      for (const rule of assembly.rules) {
        if (listed.has(rule.id.toUpperCase())) continue;
        listed.add(rule.id.toUpperCase());
        const info = known.get(rule.id.toUpperCase())!;
        group(assembly.name, assembly.name).rules.push({ id: rule.id, action: null, ...info });
      }
    }
    for (const entry of groups) entry.rules.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));

    return {
      file, name: path.basename(file), invalid: null,
      ruleSetName: model.name, description: model.description, toolsVersion: model.toolsVersion,
      actions: ruleActions, includeAll: model.includeAll,
      includes: model.includes.map(i => {
        const resolved = path.resolve(folder, i.path);
        return { path: i.path, action: i.action, exists: fs.existsSync(resolved), resolved };
      }),
      groups, configuredCount: model.rules.length,
      projects: projects.map(p => ({ value: p.project, label: p.name })), project: project ?? null, rulesLoaded: !!catalog, rulesError,
      usageLoaded: !!usage, usageError,
      usage: (usage ?? []).map(u => ({
        solution: u.solution, project: u.project, name: u.name, evaluated: u.evaluated, matches: u.matches,
        uses: u.uses.map(use => ({ condition: use.condition, value: use.value, matches: use.matches, conditional: use.conditional }))
      })),
      scopes: scopes.map(c => ({ value: configurationLabel(c), configuration: c })), scope: scope ? configurationLabel(scope) : null,
      migrationTarget: defaultMigrationTarget(file)
    };
  };

  const setRuleSetProperty = async (entry: { solution: string; project: string }, value: string | undefined) => {
    if (!usage?.some(u => u.project === entry.project && u.solution === entry.solution)) throw new Error(l10n.t('Unknown project: {0}', entry.project));
    const result = await applyEdit(explorer, entry.solution, { action: 'setProperty', project: entry.project, property: 'CodeAnalysisRuleSet', value, scope });
    if (!result) throw new Error(l10n.t('Operation cancelled.'));
    await loadUsage();
  };

  return {
    page: 'ruleSet',
    strings: {
      invalid: l10n.t('This file is not a valid rule set: {0}'), openText: l10n.t('Open in Text Editor'),
      name: l10n.t('Name'), description: l10n.t('Description'), rules: l10n.t('Rules'), includes: l10n.t('Includes'), projects: l10n.t('Projects'),
      migrate: l10n.t('Migrate to .globalconfig...'), migrateTitle: l10n.t('Migrate to .globalconfig'),
      migrateMessage: l10n.t('Writes the rule actions (with the included rule sets) as dotnet_diagnostic severities to a global analyzer config, and makes the projects that use this rule set use it instead.'),
      migrateTarget: l10n.t('Global analyzer config file'), overwrite: l10n.t('Overwrite the file if it exists'), preview: l10n.t('Preview:'),
      targetRequired: l10n.t('Enter the path of a .globalconfig file.'),
      id: l10n.t('ID'), ruleTitle: l10n.t('Title'), category: l10n.t('Category'), defaultSeverity: l10n.t('Default severity'), action: l10n.t('Action'),
      notSet: l10n.t('(not set)'), searchRules: l10n.t('Search rules (ID, title, category)'), show: l10n.t('Show:'), showAll: l10n.t('All rules'),
      showConfigured: l10n.t('Rules in this rule set'), project: l10n.t('Rules of project:'), refresh: l10n.t('Refresh'),
      loadingRules: l10n.t('Reading the analyzers of the project...'), noProject: l10n.t('No C# or Visual Basic project uses this folder: only the rules of the file are listed.'),
      ruleCount: l10n.t('{0} rules'), shownCount: l10n.t('{0} of {1} rules shown'), configuredCount: l10n.t('{0} rules configured'), help: l10n.t('Help'),
      includeAll: l10n.t('Action of all other rules (IncludeAll):'), path: l10n.t('Path'), addInclude: l10n.t('Add Include...'), remove: l10n.t('Remove'),
      includeTitle: l10n.t('Add Include'), includePath: l10n.t('Rule set path (relative to this file)'), pathRequired: l10n.t('Enter the path of a .ruleset file.'),
      missing: l10n.t('not found'), open: l10n.t('Open'),
      configuration: l10n.t('Configuration:'), allConfigurations: l10n.t('All Configurations'), evaluated: l10n.t('CodeAnalysisRuleSet (active configuration)'),
      uses: l10n.t('Uses this rule set'), use: l10n.t('Use'), stopUsing: l10n.t('Stop Using'), loadingUsage: l10n.t('Evaluating the projects...'),
      noUsage: l10n.t('No C# or Visual Basic project in the open solutions.'), condition: l10n.t('Condition: {0}'),
      projectsHint: l10n.t('"Use" writes CodeAnalysisRuleSet (relative path) to the project file for the selected configuration.')
    },
    load,
    actions: {
      attribute: async ({ name, value }: { name: string; value: string }) => {
        if (name !== 'Name' && name !== 'Description') throw new Error(l10n.t('Unknown attribute: {0}', name));
        await edit(setRuleSetAttribute(text(), name, value ?? ''));
      },
      action: async ({ analyzerId, ruleNamespace, id, action }: { analyzerId: string; ruleNamespace: string; id: string; action: string | null }) => {
        if (!/^[\w.\-]+$/.test(id ?? '')) throw new Error(l10n.t('Invalid diagnostic ID: {0}', id));
        if (action !== null && !actionPattern.test(action)) throw new Error(l10n.t('Unknown action: {0}', action));
        await edit(setRuleAction(text(), analyzerId, ruleNamespace || analyzerId, id, action));
      },
      includeAll: async ({ action }: { action: string | null }) => {
        if (action !== null && !actionPattern.test(action)) throw new Error(l10n.t('Unknown action: {0}', action));
        await edit(setIncludeAll(text(), action));
      },
      include: async ({ path: includePath, action }: { path: string; action: string | null }) => {
        if (!includePath?.trim()) throw new Error(l10n.t('Enter the path of a .ruleset file.'));
        if (action !== null && !actionPattern.test(action)) throw new Error(l10n.t('Unknown action: {0}', action));
        await edit(setInclude(text(), includePath.trim(), action));
      },
      openInclude: async ({ path: includePath }: { path: string }) => {
        const resolved = path.resolve(folder, includePath);
        if (!fs.existsSync(resolved)) throw new Error(l10n.t('The file "{0}" was not found.', resolved));
        await openWithDesigner(resolved, ruleSetViewType);
      },
      project: ({ value }: { value: string }) => {
        project = value;
        rulesError = null;
      },
      loadRules: async ({ refresh }: { refresh?: boolean } = {}) => {
        projects = await projectsFor(explorer, folder);
        const entry = projects.find(p => p.project === project) ?? projects[0];
        if (!entry) return;
        project = entry.project;
        try {
          await readCatalog(explorer, entry.solution, entry.project, !!refresh);
          rulesError = null;
        } catch (error) {
          rulesError = error instanceof Error ? error.message : String(error);
        }
      },
      loadUsage,
      scope: ({ value }: { value: Configuration | null }) => {
        scope = value ?? undefined;
      },
      use: async ({ solution, project: target }: { solution: string; project: string }) =>
        setRuleSetProperty({ solution, project: target }, path.relative(path.dirname(target), file) || path.basename(file)),
      stopUsing: async ({ solution, project: target }: { solution: string; project: string }) => setRuleSetProperty({ solution, project: target }, undefined),
      preview: async () => {
        const solution = (await explorer.solutions())[0];
        if (!solution) return '';
        if (document.isDirty) await document.save();
        const result = await invoke<{ text: string }>(solution, { action: 'ruleSetGlobalConfig', data: { ruleSet: file } }, explorer.settings(solution));
        return result.text;
      },
      migrate: async ({ target, overwrite }: { target: string; overwrite?: boolean }) => {
        if (!target?.trim()) throw new Error(l10n.t('Enter the path of a .globalconfig file.'));
        const destination = path.resolve(folder, target.trim());
        const solutions = await explorer.solutions();
        const solution = solutions.find(s => inside(file, path.dirname(s))) ?? solutions[0];
        if (!solution) throw new Error(l10n.t('Open a solution first.'));
        // The migration reads the rule set from disk and edits the projects that use it.
        if (document.isDirty) await document.save();
        const users = (usage ?? await ruleSetUsage(explorer, file)).filter(u => u.solution === solution && u.uses.some(use => use.matches));
        for (const entry of [destination, ...users.map(u => u.project)]) if (!await explorer.approve(entry)) throw new Error(l10n.t('Operation cancelled.'));
        checkSaved([destination, ...users.map(u => u.project)]);
        const result = await invoke<MigrateResult>(solution, { action: 'migrateRuleSet', data: { ruleSet: file, target: destination, overwrite: !!overwrite } },
          explorer.settings(solution));
        explorer.refresh();
        await loadUsage();
        const names = result.projects.map(p => path.basename(p, path.extname(p)));
        void vscode.window.showInformationMessage(names.length
          ? l10n.t('Migrated {0} to {1}; projects updated: {2}.', path.basename(file), path.basename(result.path), names.join(', '))
          : l10n.t('Migrated {0} to {1}.', path.basename(file), path.basename(result.path)));
        if (result.skipped.length) {
          void vscode.window.showInformationMessage(l10n.t('CodeAnalysisRuleSet values with their own condition were left unchanged in: {0}.',
            result.skipped.map(p => path.basename(p)).join(', ')));
        }
        await vscode.window.showTextDocument(vscode.Uri.file(result.path), { preview: false });
        return result;
      },
      help: async ({ url }: { url: string }) => {
        if (/^https?:\/\//i.test(url ?? '')) await vscode.env.openExternal(vscode.Uri.parse(url));
      },
      openText: async () => {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      }
    },
    free: ['project', 'scope', 'loadRules', 'loadUsage', 'openInclude', 'openText', 'help']
  };
}

/** Migrate to .globalconfig from Solution Explorer: opens the rule set designer and its migration dialog. */
export async function migrateRuleSet(target: Target): Promise<void> {
  const file = target.file;
  if (!file || path.extname(file).toLowerCase() !== '.ruleset') throw new Error(l10n.t('Select a .ruleset file in Solution Explorer.'));
  await openWithDesigner(file, ruleSetViewType);
  const key = `editor:${ruleSetViewType}:${vscode.Uri.file(file).fsPath.toLowerCase()}`;
  for (let i = 0; i < 100 && !Window.all.get(key)?.state; i++) await new Promise(resolve => setTimeout(resolve, 100));
  await Window.all.get(key)?.send({ migrate: true });
}
