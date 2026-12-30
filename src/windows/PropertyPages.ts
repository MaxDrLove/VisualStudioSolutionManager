// Project Property Pages window, like Visual Studio's "<Project> Property Pages" dialog: Configuration and Platform
// selectors, the page list, a property grid with its description pane, and OK / Cancel / Apply.
// Values are evaluated by MSBuild for the selected configuration (C++ opens on the active one, .NET on
// "All Configurations"); changes are kept per configuration in the page until applied through the core editor.
import * as vscode from 'vscode';
import { Configuration, evaluateProperties, projectChoices } from '../core/SolutionParser';
import { cppProperties, dotnetProperties, PropertyDefinition } from '../properties';
import { projectTools } from '../features/registry';
import { applyEdit } from '../ui';
import { configurationLabel, SolutionExplorer } from '../views/SolutionExplorer';
import { CLOSE, Window } from './Window';
import { l10n } from '../core/l10n';

/** One pending change sent by the page: `scope` null means All Configurations, `value` null removes the local definition. */
export interface PropertyChange {
  scope: Configuration | null;
  key: string;
  value: string | null;
}

const keyOf = (definition: PropertyDefinition) => definition.kind ? `${definition.kind}.${definition.name}` : definition.name;
const unique = (values: string[]) => values.filter((value, index) => values.findIndex(v => v.toLowerCase() === value.toLowerCase()) === index);

export async function openPropertyPages(explorer: SolutionExplorer, solution: string, project: string, name: string, page?: string): Promise<Window | undefined> {
  const key = `propertyPages:${project.toLowerCase()}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    if (page) await existing.send({ page });
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const base = await projectChoices(solution, project, explorer.settings(solution));
  if (base.engine === 'folder') throw new Error(l10n.t('This project type is read-only.'));
  const cpp = base.language === 'cpp';
  const current = await explorer.evaluation(solution, project);
  let scope: Configuration | undefined = cpp ? { configurationName: current.configuration, platform: current.platform } : undefined;
  // Properties added with "Add Property..." during this session (shown on the "Other" page).
  const custom: PropertyDefinition[] = [];
  const definitions = () => [...cpp ? cppProperties : dotnetProperties, ...custom];

  const load = async () => {
    const settings = explorer.settings(solution);
    const { choices } = await projectChoices(solution, project, settings);
    const evaluation = await evaluateProperties(solution, project, settings, definitions().filter(d => !d.kind).map(d => d.name), scope);
    // Static libraries use the Librarian page instead of the Linker page.
    const hidden = evaluation.properties.ConfigurationType === 'StaticLibrary' ? 'Link' : 'Lib';
    const pages: { name: string; properties: unknown[] }[] = [];
    for (const definition of definitions().filter(d => d.kind !== hidden)) {
      let entry = pages.find(p => p.name === definition.group);
      if (!entry) pages.push(entry = { name: definition.group, properties: [] });
      entry.properties.push({
        key: keyOf(definition), name: definition.name, kind: definition.kind ?? null, label: definition.label,
        values: definition.values ?? null, global: !!definition.global,
        value: (definition.kind ? evaluation.definitions[definition.kind]?.[definition.name] : evaluation.properties[definition.name]) ?? ''
      });
    }
    return {
      name, project, cpp, page: page ?? null, scope: scope ?? null, choices,
      configurations: unique(choices.map(c => c.configurationName)),
      evaluated: configurationLabel({ configurationName: evaluation.configuration, platform: evaluation.platform }),
      pages,
      // Feature windows that apply to this project (registerProjectTool), listed under "Tools".
      tools: projectTools.filter(tool => tool.applies(base)).map(tool => ({ command: tool.command, label: tool.label }))
    };
  };

  return Window.open(key, l10n.t('{0} Property Pages', name), explorer, {
    page: 'propertyPages',
    strings: {
      configuration: l10n.t('Configuration:'), platform: l10n.t('Platform:'), allConfigurations: l10n.t('All Configurations'),
      allPlatforms: l10n.t('All Platforms'), configurationManager: l10n.t('Configuration Manager...'),
      configurationProperties: l10n.t('Configuration Properties'), commonProperties: l10n.t('Common Properties'),
      editProjectFile: l10n.t('Edit Project File'), addProperty: l10n.t('Add Property...'), propertyName: l10n.t('MSBuild property name'),
      invalidName: l10n.t('Invalid property name.'), evaluated: l10n.t('Values evaluated for {0}'), searchProperties: l10n.t('Search properties'),
      msbuildProperty: l10n.t('MSBuild property: {0}'), metadata: l10n.t('Item definition metadata: {0}'),
      global: l10n.t('Applies to all configurations and platforms.'), perConfiguration: l10n.t('Applies to the selected configuration and platform.'),
      allScopes: l10n.t('Applies to every configuration and platform that does not override it.'),
      suggested: l10n.t('Suggested values: {0}'), unsaved: l10n.t('Unsaved changes: {0}'), noMatch: l10n.t('No properties match the search.'),
      discard: l10n.t('Discard the unsaved changes?'), discardAction: l10n.t('Discard'), tools: l10n.t('Tools')
    },
    load,
    actions: {
      scope: (value: Configuration | null) => {
        scope = value ?? undefined;
      },
      apply: async ({ changes, close }: { changes: PropertyChange[]; close?: boolean }) => {
        for (const change of changes) {
          const definition = definitions().find(d => keyOf(d) === change.key);
          if (!definition) throw new Error(l10n.t('Unknown property: {0}', change.key));
          const result = await applyEdit(explorer, solution, {
            action: 'setProperty', project, property: definition.name, value: change.value ?? undefined,
            scope: definition.global ? undefined : change.scope ?? undefined, kind: definition.kind
          });
          if (!result) throw new Error(l10n.t('Operation cancelled.'));
        }
        return close ? CLOSE : changes.length;
      },
      addProperty: ({ name: property }: { name: string }) => {
        if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(property ?? '')) throw new Error(l10n.t('Invalid property name.'));
        const known = definitions().find(d => !d.kind && d.name.toLowerCase() === property.toLowerCase());
        if (known) return keyOf(known);
        custom.push({ group: l10n.t('Other'), name: property, label: property });
        return property;
      },
      openProjectFile: async () => {
        await vscode.window.showTextDocument(vscode.Uri.file(project));
      },
      configurationManager: async () => {
        explorer.current = solution;
        await vscode.commands.executeCommand('drlove.configurationManager');
      },
      tool: async ({ command }: { command: string }) => {
        if (!projectTools.some(tool => tool.command === command)) throw new Error(`Unknown tool: ${command}`);
        await vscode.commands.executeCommand(`drlove.${command}`, { solution, project });
      },
      close: () => CLOSE
    },
    free: ['openProjectFile', 'configurationManager', 'tool', 'close']
  });
}
