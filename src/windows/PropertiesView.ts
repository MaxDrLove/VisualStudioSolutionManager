// Properties window docked under Solution Explorer, like Visual Studio's (F4): it follows the tree selection and
// shows the properties of the solution, project, file, folder or reference in a categorized grid with a description
// pane. File properties (Build Action, Copy to Output Directory, Custom Tool, Depends Upon, Excluded From Build) are
// editable and applied immediately; the toolbar opens the Property Pages of projects and solutions.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke } from '../core/SolutionParser';
import { itemTypes } from '../properties';
import { applyEdit } from '../ui';
import { configurationLabel, groups, isUnloaded, isWebsite, projectRoot, same, SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { Window } from './Window';
import { l10n } from '../core/l10n';

export interface Row {
  key: string;
  label: string;
  value: string | null;
  editor: 'readonly' | 'select' | 'text';
  options?: { value: string | null; label: string }[];
  description?: string;
}

interface State {
  name: string;
  type: string;
  kind: string;
  pages: boolean;
  categories: { name: string; rows: Row[] }[];
}

/** Extra read-only categories contributed by feature areas for a node (e.g. project capabilities); failures are ignored. */
export const propertyProviders: ((node: SolutionNode, explorer: SolutionExplorer) => Promise<{ name: string; rows: Row[] }[]>)[] = [];

const readonly = (key: string, label: string, value: string | null | undefined, description?: string): Row =>
  ({ key, label, value: value ?? '', editor: 'readonly', description });
const yesNo = (value: boolean) => value ? l10n.t('Yes') : l10n.t('No');

export class PropertiesView implements vscode.WebviewViewProvider {
  static readonly id = 'drloveProperties';
  window?: Window<State>;
  /** Node whose properties are shown (the tree selection, or the node passed to the Properties command). */
  target?: SolutionNode;
  private view?: vscode.WebviewView;

  constructor(private readonly explorer: SolutionExplorer) {}

  /** Shows the properties of `node` and reveals the view. */
  async show(node: SolutionNode | undefined): Promise<void> {
    this.target = node;
    await vscode.commands.executeCommand(`${PropertiesView.id}.focus`);
    if (this.window) await this.window.reload();
  }

  /** Follows the Solution Explorer selection. */
  select(node: SolutionNode | undefined): void {
    this.target = node;
    if (this.window && this.view?.visible) void this.window.reload();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.window = new Window<State>('properties', view.webview, {
      page: 'properties',
      strings: {
        noSelection: l10n.t('Select an item in Solution Explorer to see its properties.'), categorized: l10n.t('Categorized'),
        alphabetical: l10n.t('Alphabetical'), propertyPages: l10n.t('Property Pages'), properties: l10n.t('Properties')
      },
      load: () => this.load(),
      actions: {
        set: ({ key, value }: { key: string; value: string | null }) => this.set(key, value),
        propertyPages: async () => {
          const target = this.target;
          if (target) await vscode.commands.executeCommand('drlove.propertyPages', target);
        }
      },
      free: ['propertyPages']
    }, this.explorer, () => undefined);
    view.onDidChangeVisibility(() => {
      if (view.visible) void this.window?.reload();
    });
    view.onDidDispose(() => {
      this.window?.dispose();
      this.window = undefined;
      this.view = undefined;
    });
  }

  private async load(): Promise<State> {
    const node = this.target;
    const empty: State = { name: '', type: '', kind: '', pages: false, categories: [] };
    if (!node) return empty;
    try {
      const state = await this.describe(node);
      for (const provider of propertyProviders) {
        try {
          state.categories.push(...(await provider(node, this.explorer)).filter(c => c.rows.length));
        } catch { /* optional categories */ }
      }
      return state;
    } catch {
      return empty;
    }
  }

  private async describe(node: SolutionNode): Promise<State> {
    const explorer = this.explorer;
    const misc = l10n.t('Misc');
    const state = (type: string, categories: State['categories'], pages = false): State =>
      ({ name: node.name, type, kind: node.kind, pages, categories: categories.filter(c => c.rows.length) });
    switch (node.kind) {
      case 'solution': {
        const info = await explorer.info(node.solution);
        const settings = explorer.settings(node.solution);
        const startup = (settings.startup ?? []).map(s => info.projects.find(p => same(p.path, s.project))?.name ?? path.basename(s.project));
        return state(l10n.t('Solution Properties'), [{
          name: misc, rows: [
            readonly('name', l10n.t('(Name)'), path.basename(node.solution, path.extname(node.solution)), l10n.t('The name of the solution file.')),
            readonly('active', l10n.t('Active config'), configurationLabel(settings.active ?? info.active), l10n.t('The active solution configuration and platform.')),
            readonly('path', l10n.t('Path'), node.solution, l10n.t('The location of the solution file.')),
            readonly('format', l10n.t('Format'), path.extname(node.solution).slice(1).toUpperCase()),
            readonly('startup', l10n.t('Startup project'), startup.join(', ') || l10n.t('(none)'), l10n.t('The projects started by F5 and Ctrl+F5.')),
            readonly('projects', l10n.t('Projects'), String(info.projects.length))
          ]
        }], true);
      }
      case 'project':
      case 'unloaded': {
        const project = node.project!;
        const info = await explorer.info(node.solution);
        const settings = explorer.settings(node.solution);
        const entry = info.projects.find(p => same(p.path, project.path)) ?? project;
        const startup = (settings.startup ?? []).some(s => same(s.project, project.path));
        const website = isWebsite(project);
        const rows = [
          readonly('name', l10n.t('(Name)'), node.name, l10n.t('The name of the project.')),
          website ? readonly('type', l10n.t('Type'), l10n.t('Web Site'), l10n.t('A web site project: a folder without a project file.'))
            : readonly('file', l10n.t('Project File'), path.basename(project.path), l10n.t('The name of the file containing build, configuration, and other information about the project.')),
          website ? readonly('fullPath', l10n.t('Full Path'), projectRoot(project), l10n.t('The location of the web site.'))
            : readonly('folder', l10n.t('Project Folder'), path.dirname(project.path), l10n.t('The location of the project file.')),
          readonly('mapping', l10n.t('Project configuration'), configurationLabel(entry.mapping)),
          readonly('startup', l10n.t('Startup project'), yesNo(startup))
        ];
        // Unavailable projects show where the solution expects them and why they could not be loaded, like Visual Studio.
        const failure = project.exists && !isUnloaded(settings, entry) ? explorer.failure(node.solution, project.path) : undefined;
        if (!project.exists || failure !== undefined)
          return state(l10n.t('Project Properties'), [{ name: misc, rows: [...rows,
            readonly('path', l10n.t('Path'), project.path, l10n.t('The location of the project in the solution.')),
            readonly('status', l10n.t('Status'), failure !== undefined ? l10n.t('Load failed') : l10n.t('Project not found')),
            readonly('error', l10n.t('Error'), failure ?? l10n.t('The project file was not found: {0}', project.path))] }]);
        if (node.kind === 'unloaded' || isUnloaded(settings, entry))
          return state(l10n.t('Project Properties'), [{ name: misc, rows: [...rows, readonly('status', l10n.t('Status'), l10n.t('Unloaded'))] }]);
        const evaluation = await explorer.evaluation(node.solution, project.path);
        const build = [
          readonly('configuration', l10n.t('Configuration'), configurationLabel({ configurationName: evaluation.configuration, platform: evaluation.platform })),
          readonly('framework', l10n.t('Target framework'), evaluation.targetFrameworks.join('; ') || evaluation.targetFramework),
          readonly('output', l10n.t('Output type'), evaluation.properties.OutputType ?? evaluation.properties.ConfigurationType),
          readonly('target', l10n.t('Target path'), evaluation.targetPath, l10n.t('The file produced by the build.')),
          readonly('sdk', l10n.t('SDK-style project'), yesNo(evaluation.sdkStyle))
        ].filter(row => row.value);
        // Web sites: the WebsiteProperties section of the solution (virtual path, port, target framework...).
        const site = website ? await invoke<{ properties: Record<string, string> }>(node.solution,
          { action: 'solution.websiteProperties', data: { project: project.path } }, settings).catch(() => undefined) : undefined;
        const siteRows = Object.entries(site?.properties ?? {}).map(([key, value]) => readonly(`site.${key}`, key, value));
        return state(website ? l10n.t('Web Site Properties') : l10n.t('Project Properties'),
          [{ name: misc, rows }, { name: l10n.t('Build'), rows: build }, { name: l10n.t('Web Site'), rows: siteRows }], evaluation.engine !== 'folder');
      }
      case 'file': {
        const file = node.file!;
        const project = node.project!.path;
        const evaluation = await explorer.evaluation(node.solution, project);
        const entries = evaluation.files.filter(f => same(f.path, file));
        const item = entries[0] ?? node.item;
        if (!item) return state(l10n.t('File Properties'), []);
        const cpp = evaluation.language === 'cpp';
        const metadata = item.metadata;
        const types = [...cpp ? itemTypes.cpp : itemTypes.dotnet, ...evaluation.itemTypes ?? []];
        const copy = [{ value: null, label: l10n.t('Do not copy') }, { value: 'PreserveNewest', label: l10n.t('Copy if newer') },
          { value: 'Always', label: l10n.t('Copy always') }];
        const copyValue = (value?: string) => !value || value === 'Never' ? null : value;
        const editable = evaluation.engine !== 'folder';
        const edit = (row: Row): Row => editable ? row : { ...row, editor: 'readonly', value: row.options?.find(o => o.value === row.value)?.label ?? row.value };
        const advanced: Row[] = [
          edit({ key: 'type', label: l10n.t('Build Action'), value: entries.map(e => e.kind).join(', ') || item.kind, editor: 'select',
            options: types.map(value => ({ value, label: value })), description: l10n.t('How the file relates to the build and deployment processes.') }),
          ...cpp ? [
            edit({ key: 'exclude', label: l10n.t('Excluded From Build'), value: metadata.ExcludedFromBuild?.toLowerCase() === 'true' ? 'true' : 'false', editor: 'select',
              options: [{ value: 'true', label: l10n.t('Yes') }, { value: 'false', label: l10n.t('No') }],
              description: l10n.t('Excludes the file from the build in {0}.', configurationLabel({ configurationName: evaluation.configuration, platform: evaluation.platform })) })
          ] : [
            edit({ key: 'CopyToOutputDirectory', label: l10n.t('Copy to Output Directory'), value: copyValue(metadata.CopyToOutputDirectory), editor: 'select', options: copy,
              description: l10n.t('Specifies whether the file is copied to the output directory.') }),
            edit({ key: 'CopyToPublishDirectory', label: l10n.t('Copy to Publish Directory'), value: copyValue(metadata.CopyToPublishDirectory), editor: 'select', options: copy,
              description: l10n.t('Specifies whether the file is copied to the publish directory.') }),
            edit({ key: 'Generator', label: l10n.t('Custom Tool'), value: metadata.Generator ?? '', editor: 'text',
              description: l10n.t('The tool that transforms the file at design time and places its output in another file.') })
          ],
          edit({ key: 'DependentUpon', label: l10n.t('Depends Upon'), value: metadata.DependentUpon ?? '', editor: 'text',
            description: l10n.t('The file this item is nested under in Solution Explorer.') })
        ];
        const info = [
          readonly('fileName', l10n.t('File Name'), path.basename(file), l10n.t('Name of the file or folder.')),
          readonly('fullPath', l10n.t('Full Path'), file, l10n.t('Location of the file.')),
          readonly('link', l10n.t('Link'), item.link ? item.logicalPath : l10n.t('No'), l10n.t('Path shown in Solution Explorer for a linked file.')),
          readonly('exists', l10n.t('Exists'), yesNo(item.exists))
        ];
        return state(l10n.t('File Properties'), [{ name: l10n.t('Advanced'), rows: advanced }, { name: misc, rows: info }]);
      }
      case 'folder':
        return state(node.flags.includes('filter') ? l10n.t('Filter Properties') : l10n.t('Folder Properties'), [{
          name: misc, rows: [
            readonly('name', l10n.t('Folder Name'), node.name),
            node.file ? readonly('fullPath', l10n.t('Full Path'), node.file) : readonly('logical', l10n.t('Filter'), node.logical)
          ]
        }]);
      case 'reference':
      case 'package': {
        const reference = node.reference!;
        return state(l10n.t('Reference Properties'), [{
          name: misc, rows: [
            readonly('name', l10n.t('(Name)'), reference.name),
            readonly('type', l10n.t('Type'), groups[reference.kind] ?? reference.kind),
            readonly('version', l10n.t('Version'), reference.version ?? (node.description as string | undefined)),
            readonly('path', l10n.t('Path'), reference.path),
            readonly('implicit', l10n.t('Implicit'), yesNo(reference.implicit)),
            readonly('resolved', l10n.t('Resolved'), yesNo(reference.exists))
          ].filter(row => row.value)
        }]);
      }
      case 'solutionFolder':
        return state(l10n.t('Solution Folder Properties'), [{ name: misc, rows: [readonly('name', l10n.t('(Name)'), node.name)] }]);
      case 'solutionFile':
      case 'extraFile':
        return state(l10n.t('File Properties'), [{
          name: misc, rows: [readonly('fileName', l10n.t('File Name'), node.name), readonly('fullPath', l10n.t('Full Path'), node.file)]
        }]);
      default:
        return state('', [{ name: misc, rows: [readonly('name', l10n.t('(Name)'), node.name)] }]);
    }
  }

  // Applies an edited file property right away, like the Visual Studio Properties window.
  private async set(key: string, value: string | null): Promise<void> {
    const node = this.target;
    if (!node || node.kind !== 'file' || !node.file || !node.project) throw new Error(l10n.t('This item has no editable properties.'));
    const solution = node.solution;
    const project = node.project.path;
    const files = [node.file];
    if (key === 'type') {
      if (!value) return;
      await applyEdit(this.explorer, solution, { action: 'setItemType', project, files, item: value });
    } else if (key === 'exclude') {
      const evaluation = await this.explorer.evaluation(solution, project);
      const scope = { configurationName: evaluation.configuration, platform: evaluation.platform };
      await applyEdit(this.explorer, solution, { action: 'excludeFromConfiguration', project, files, scope, flag: value === 'true' });
    } else if (['CopyToOutputDirectory', 'CopyToPublishDirectory', 'Generator', 'DependentUpon'].includes(key)) {
      await applyEdit(this.explorer, solution, { action: 'setMetadata', project, files, metadata: key, value: value?.trim() || undefined });
    } else throw new Error(l10n.t('Unknown property: {0}', key));
  }
}
