// Interactive managers: Configuration Manager, project dependencies and build order, project/file property pages
// (.NET and C++), assembly/framework/COM references, NuGet, vcpkg, dotnet new templates, the detected tools report
// and the solution reference analysis. With ms.dialogStyle = "window" (default), the dialogs that Visual Studio
// shows as windows open as graphical windows (src/windows); the quick pick versions below remain the fallback.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { check } from './core/Cli';
import {
  discoverTools, missingToolMessage, msvcMissingMessage, Tool, ToolInfo, Tools, toolSetting, VisualStudio, visualStudioInstallations
} from './core/BuildSystems';
import {
  addPackage, addPort, compareVersions, createManifest, findVcpkg, listPackages, packageVersions, portName, readManifest, removePackage, removePort, searchPackages, searchPorts
} from './core/Packages';
import {
  buildOrder, comLibraries, Configuration, configurationTable, evaluateProject, evaluateProperties, projectChoices, toolReport
} from './core/SolutionParser';
import { identifier, installedTemplatePackages, installTemplatePackage, uninstallTemplatePackage } from './core/Templates';
import { packagesConfigFile } from './core/ProjectTypes';
import { configurationLabel, isUnloaded, same, SolutionExplorer } from './views/SolutionExplorer';
import { folderToolOverrides } from './folders';
import { migrateToCentralPackages, offerMigration } from './legacy';
import { applyEdit, askName, checkSaved, confirm, currentSolution, errorText, need, register } from './ui';
import { copyLabels, cppProperties, dotnetProperties, itemTypes, PropertyDefinition } from './properties';
import { openConfigurationManager } from './windows/ConfigurationManager';
import { openPackageManager, openVcpkgManager } from './windows/PackageManager';
import { openPropertyPages } from './windows/PropertyPages';
import { openSolutionPropertyPages } from './windows/SolutionPropertyPages';
import { useWindows } from './windows/Window';
import { l10n } from './core/l10n';

type Item<T = Record<string, unknown>> = vscode.QuickPickItem & T;
const separator = (label: string): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });

/**
 * Asks for a property value: a list of suggested values (when known) or free text.
 * Resolves to `{ value: undefined }` to remove the local definition, or `undefined` when cancelled.
 */
async function pickValue(title: string, current: string, values?: string[]): Promise<{ value: string | undefined } | undefined> {
  if (values?.length) {
    const choice = await vscode.window.showQuickPick<Item<{ value?: string; other?: boolean }>>([
      ...values.map(value => ({ label: value, value, description: value === current ? l10n.t('Current') : '' })),
      { label: `$(edit) ${l10n.t('Other value...')}`, other: true },
      { label: `$(discard) ${l10n.t('<inherit from parent or project defaults>')}`, value: undefined }
    ], { title });
    if (!choice) return undefined;
    if (!choice.other) return { value: choice.value };
  }
  const text = await vscode.window.showInputBox({ title, value: current, prompt: l10n.t('Leave empty to remove the local definition and inherit the value.') });
  return text === undefined ? undefined : { value: text.trim() || undefined };
}

/** Renders the tools report (nested objects and arrays) as a Markdown bullet list. */
function markdown(value: unknown, depth = 0): string {
  const indent = '  '.repeat(depth);
  if (value === null || value === undefined || value === '') return `${indent}- _${l10n.t('not detected')}_\n`;
  if (Array.isArray(value)) return value.length ? value.map(entry =>
    typeof entry === 'object' && entry ? `${indent}-\n${markdown(entry, depth + 1)}` : `${indent}- ${String(entry)}\n`).join('') : `${indent}- _${l10n.t('none')}_\n`;
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>).map(([key, entry]) =>
    typeof entry === 'object' && entry !== null ? `${indent}- **${key}**\n${markdown(entry, depth + 1)}` : `${indent}- **${key}**: ${entry === '' || entry === null ? `_${l10n.t('not detected')}_` : String(entry)}\n`).join('');
  return `${indent}- ${String(value)}\n`;
}

/**
 * Build tools of folder projects (CMake, CTest, Ninja, Make, Meson): version, path and where each one was found, or
 * how to install it; on Windows, the Visual Studio installations whose MSVC tools Ninja and NMake builds use.
 */
async function nativeToolReport(): Promise<Record<string, string>> {
  const overrides = folderToolOverrides();
  const [tools, studios] = await Promise.all([
    discoverTools({ overrides }).catch((): Tools => ({})),
    process.platform === 'win32' ? visualStudioInstallations().catch((): VisualStudio[] => []) : Promise.resolve<VisualStudio[]>([])
  ]);
  const sources: Record<ToolInfo['source'], (tool: Tool) => string> = {
    setting: tool => toolSetting(tool), path: () => 'PATH', 'visual-studio': () => 'Visual Studio', standard: () => l10n.t('standard folder')
  };
  const names: [Tool, string][] = [['cmake', 'CMake'], ['ctest', 'CTest'], ['ninja', 'Ninja'], ['make', 'Make'], ['meson', 'Meson']];
  const report: Record<string, string> = {};
  for (const [tool, name] of names) {
    const info = tools[tool];
    report[name] = info ? `${info.version ?? '?'} — \`${info.path}\` (${sources[info.source](tool)})`
      : `_${l10n.t('not detected')}_ — ${missingToolMessage(tool, process.platform, overrides[tool])}`;
  }
  if (process.platform === 'win32') {
    const msvc = studios.filter(studio => studio.vcvars);
    report[l10n.t('MSVC for Ninja and NMake')] = msvc.length ? msvc.map(studio => `${studio.name} ${studio.version}`).join(', ') : `_${l10n.t('not detected')}_ — ${msvcMissingMessage()}`;
  }
  return report;
}

export function registerManagers(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const channel = 'MS — Packages';
  const output = vscode.window.createOutputChannel(channel);
  const analysis = vscode.languages.createDiagnosticCollection('ms-analysis');
  context.subscriptions.push(output, analysis);

  // Runs a dotnet CLI package operation on a trusted project and logs its output to the Packages channel.
  const cli = async (project: string, title: string, work: () => Promise<string>) => {
    if (!await explorer.approve(project)) return false;
    checkSaved([project]);
    const text = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, work);
    output.appendLine(`> ${title}`);
    output.appendLine(text.trim());
    explorer.refresh();
    return true;
  };

  // ===== Configuration Manager =====
  // Loops on the main quick pick so several changes can be made in a row, like the Visual Studio dialog.
  r('configurationManager', async node => {
    const solution = await currentSolution(explorer, node);
    if (useWindows()) {
      await openConfigurationManager(explorer, solution);
      return;
    }
    for (;;) {
      const settings = explorer.settings(solution);
      const info = await explorer.info(solution);
      const table = await configurationTable(solution, settings);
      const active = settings.active ?? info.active;
      const key = configurationLabel(active);
      type Choice = Item<{ action?: string; project?: typeof table.projects[number] }>;
      const items: Choice[] = [
        { label: `$(gear) ${l10n.t('Active solution configuration: {0}', key)}`, action: 'active' },
        separator(l10n.t('Project contexts for {0}', key)),
        ...table.projects.map(project => {
          const row = project.rows.find(r => configurationLabel(r.solution) === key);
          return {
            label: `$(project) ${project.name}`, project,
            description: row ? configurationLabel(row.project) : l10n.t('not mapped'),
            detail: row ? `${row.build ? `$(check) ${l10n.t('Build')}` : `$(close) ${l10n.t('Do not build')}`}${row.deploy ? ` · $(rocket) ${l10n.t('Deploy')}` : ''}` : ''
          };
        }),
        separator(l10n.t('Solution configurations and platforms')),
        { label: `$(add) ${l10n.t('New configuration...')}`, action: 'addConfiguration', description: info.buildTypes.join(', ') },
        { label: `$(edit) ${l10n.t('Rename configuration...')}`, action: 'renameConfiguration' },
        { label: `$(trash) ${l10n.t('Remove configuration...')}`, action: 'removeConfiguration' },
        { label: `$(add) ${l10n.t('New platform...')}`, action: 'addPlatform', description: info.platforms.join(', ') },
        { label: `$(edit) ${l10n.t('Rename platform...')}`, action: 'renamePlatform' },
        { label: `$(trash) ${l10n.t('Remove platform...')}`, action: 'removePlatform' }
      ];
      const choice = await vscode.window.showQuickPick(items, { title: l10n.t('Configuration Manager — {0}', path.basename(solution)) });
      if (!choice) return;
      try {
        if (choice.action === 'active') {
          const picked = await vscode.window.showQuickPick(info.buildTypes.flatMap(configurationName => info.platforms.map(platform => ({
            label: configurationLabel({ configurationName, platform }), value: { configurationName, platform }
          }))), { title: l10n.t('Active solution configuration') });
          if (picked) await explorer.configure(solution, { ...settings, active: picked.value });
        } else if (choice.project) {
          // Project context row: change the mapped project configuration or the Build/Deploy flags.
          const project = choice.project;
          const row = project.rows.find(r => configurationLabel(r.solution) === key);
          if (!row) continue;
          const action = await vscode.window.showQuickPick<Item<{ action: string }>>([
            { label: l10n.t('Project configuration: {0}', configurationLabel(row.project)), action: 'mapping' },
            { label: row.build ? `$(close) ${l10n.t('Do not build in this configuration')}` : `$(check) ${l10n.t('Build in this configuration')}`, action: 'build' },
            { label: row.deploy ? `$(close) ${l10n.t('Do not deploy')}` : `$(rocket) ${l10n.t('Deploy')}`, action: 'deploy' }
          ], { title: `${project.name} — ${key}` });
          if (!action) continue;
          const edit = { action: 'setProjectConfiguration', project: project.path, scope: active } as Parameters<typeof applyEdit>[2];
          if (action.action === 'mapping') {
            if (!await explorer.approve(project.path)) continue;
            const { choices } = await projectChoices(solution, project.path, settings);
            const mapping = await vscode.window.showQuickPick(choices.map(value => ({ label: configurationLabel(value), value })),
              { title: l10n.t('{0} — project configuration for {1}', project.name, key) });
            if (!mapping) continue;
            edit.mapping = mapping.value;
          } else if (action.action === 'build') edit.flag = !row.build;
          else edit.deploy = !row.deploy;
          await applyEdit(explorer, solution, edit);
        } else if (choice.action === 'addConfiguration' || choice.action === 'addPlatform') {
          const platform = choice.action === 'addPlatform';
          const existing = platform ? info.platforms : info.buildTypes;
          let name: string | undefined;
          if (platform) {
            const known = ['x64', 'x86', 'ARM64', 'Any CPU', 'ARM'].filter(p => !existing.some(e => e.toLowerCase() === p.toLowerCase()));
            const picked = await vscode.window.showQuickPick<Item<{ other?: boolean }>>([...known.map(label => ({ label })), { label: `$(edit) ${l10n.t('Other...')}`, other: true }],
              { title: l10n.t('New solution platform') });
            if (!picked) continue;
            name = picked.other ? await askName(l10n.t('Platform name')) : picked.label;
          } else name = await askName(l10n.t('New configuration name'), 'Test');
          if (!name) continue;
          const source = await vscode.window.showQuickPick([{ label: l10n.t('<Empty>'), value: undefined as string | undefined },
            ...existing.map(value => ({ label: value, value: value as string | undefined }))], { title: l10n.t('Copy settings from') });
          if (!source) continue;
          const create = await vscode.window.showQuickPick([
            { label: l10n.t('Yes'), description: l10n.t('Also adds the value to {0} in .NET SDK projects', '<Configurations>/<Platforms>'), value: true },
            { label: l10n.t('No'), description: l10n.t('Projects will use the closest matching configuration'), value: false }
          ], { title: platform ? l10n.t('Create new project platforms?') : l10n.t('Create new project configurations?') });
          if (!create) continue;
          await applyEdit(explorer, solution, { action: choice.action, name, source: source.value, flag: create.value }, [], { allProjects: true });
        } else if (choice.action?.startsWith('rename') || choice.action?.startsWith('remove')) {
          const platform = choice.action.endsWith('Platform');
          const existing = platform ? info.platforms : info.buildTypes;
          const picked = await vscode.window.showQuickPick(existing, { title: platform ? l10n.t('Platform') : l10n.t('Configuration') });
          if (!picked) continue;
          if (choice.action.startsWith('rename')) {
            const name = await askName(l10n.t('New name'), picked);
            if (!name || name === picked) continue;
            await applyEdit(explorer, solution, { action: choice.action, source: picked, name });
            // Keep the stored active configuration pointing at the renamed value.
            const current = (platform ? active.platform : active.configurationName) === picked;
            if (current && settings.active) await explorer.configure(solution, {
              ...settings, active: platform ? { ...settings.active, platform: name } : { ...settings.active, configurationName: name }
            });
          } else {
            if (existing.length < 2) throw new Error(l10n.t('The solution must keep at least one value.'));
            if (!await confirm(l10n.t('Remove "{0}" from the solution?', picked), l10n.t('Project configurations are not changed.'), l10n.t('Remove'))) continue;
            await applyEdit(explorer, solution, { action: choice.action, name: picked });
            // The removed value can no longer be active: fall back to the solution default.
            if ((platform ? active.platform : active.configurationName) === picked && settings.active)
              await explorer.configure(solution, { ...settings, active: undefined });
          }
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  // ===== Dependencies and build order =====
  r('projectDependencies', async node => {
    const solution = await currentSolution(explorer, node);
    if (useWindows()) {
      await openSolutionPropertyPages(explorer, solution, 'dependencies', node?.kind === 'project' || node?.kind === 'unloaded' ? node.project!.path : undefined);
      return;
    }
    const info = await explorer.info(solution);
    let project = node?.kind === 'project' || node?.kind === 'unloaded' ? info.projects.find(p => same(p.path, node.project!.path)) : undefined;
    if (!project) {
      const picked = await vscode.window.showQuickPick(info.projects.map(p => ({ label: p.name, description: p.path, project: p })),
        { title: l10n.t('Project Dependencies') });
      if (!picked) return;
      project = picked.project;
    }
    // Project references always build first; show them so the user knows the dependency is implicit.
    const evaluation = project.exists && project.supported && await explorer.approve(project.path)
      ? await explorer.evaluation(solution, project.path).catch(() => undefined) : undefined;
    const references = (evaluation?.references ?? []).filter(r => r.kind === 'ProjectReference').map(r => r.path ?? '');
    const picked = await vscode.window.showQuickPick(info.projects.filter(p => !same(p.path, project!.path)).map(p => ({
      label: p.name, description: references.some(r => same(r, p.path)) ? l10n.t('project reference (always built first)') : p.path,
      path: p.path, picked: project!.dependencies.some(d => same(d, p.path))
    })), { title: l10n.t('{0} depends on...', project.name), canPickMany: true });
    if (!picked) return;
    await applyEdit(explorer, solution, { action: 'setDependencies', project: project.path, projects: picked.map(p => p.path) });
  });

  r('buildOrder', async node => {
    const solution = await currentSolution(explorer, node);
    if (useWindows()) {
      await openSolutionPropertyPages(explorer, solution, 'buildOrder');
      return;
    }
    const order = await buildOrder(solution, explorer.settings(solution));
    const picked = await vscode.window.showQuickPick(order.map((entry, index) => ({
      label: `${index + 1}. ${entry.name}`, description: entry.dependencies.length ? l10n.t('after {0}', entry.dependencies.map(d => path.basename(d, path.extname(d))).join(', ')) : '',
      detail: entry.path, path: entry.path
    })), { title: l10n.t('Project Build Order — {0}', path.basename(solution)) });
    if (picked) await vscode.window.showTextDocument(vscode.Uri.file(picked.path));
  });

  // ===== Project properties =====
  // Property pages: values are evaluated by MSBuild for the selected configuration (C++ starts on the
  // active one, .NET on "All Configurations") and written back through the core editor.
  r('projectProperties', async node => {
    const target = need(node, 'project');
    const solution = target.solution;
    const project = target.project!.path;
    if (useWindows()) {
      await openPropertyPages(explorer, solution, project, target.name);
      return;
    }
    if (!await explorer.approve(project)) return;
    const settings = explorer.settings(solution);
    const base = await projectChoices(solution, project, settings);
    if (base.engine === 'folder') throw new Error(l10n.t('This project type is read-only.'));
    const cpp = base.language === 'cpp';
    const current = await explorer.evaluation(solution, project);
    let scope: Configuration | undefined = cpp ? { configurationName: current.configuration, platform: current.platform } : undefined;
    for (;;) {
      const all = cpp ? cppProperties : dotnetProperties;
      const extra = all.filter(d => !d.kind).map(d => d.name);
      const evaluation = await evaluateProperties(solution, project, settings, extra, scope);
      const type = evaluation.properties.ConfigurationType;
      // Static libraries use the Librarian page instead of the Linker page.
      const definitions = all.filter(d => d.kind !== (type === 'StaticLibrary' ? 'Link' : 'Lib'));
      const value = (d: PropertyDefinition) => (d.kind ? evaluation.definitions[d.kind]?.[d.name] : evaluation.properties[d.name]) ?? '';
      type Choice = Item<{ action?: string; definition?: PropertyDefinition }>;
      const items: Choice[] = [
        { label: `$(filter) ${l10n.t('Configuration: {0}', scope ? configurationLabel(scope) : l10n.t('All Configurations'))}`, action: 'scope',
          description: l10n.t('values evaluated for {0} | {1}', evaluation.configuration, evaluation.platform) },
        { label: `$(go-to-file) ${l10n.t('Edit Project File')}`, action: 'open' }
      ];
      let group = '';
      for (const definition of definitions) {
        if (definition.group !== group) items.push(separator(group = definition.group));
        items.push({ label: definition.label, description: value(definition) || l10n.t('(empty)'), detail: definition.kind ? `${definition.kind}.${definition.name}` : definition.name, definition });
      }
      items.push(separator(l10n.t('Other')), { label: `$(add) ${l10n.t('Other MSBuild property...')}`, action: 'custom' });
      const choice = await vscode.window.showQuickPick(items, { title: l10n.t('Properties — {0}', target.name), matchOnDescription: true, matchOnDetail: true });
      if (!choice) return;
      try {
        if (choice.action === 'open') {
          await vscode.window.showTextDocument(vscode.Uri.file(project));
          return;
        }
        if (choice.action === 'scope') {
          const picked = await vscode.window.showQuickPick([{ label: l10n.t('All Configurations'), value: undefined as Configuration | undefined },
            ...base.choices.map(value => ({ label: configurationLabel(value), value: value as Configuration | undefined }))], { title: l10n.t('Configuration to edit') });
          if (picked) scope = picked.value;
          continue;
        }
        let definition = choice.definition;
        if (choice.action === 'custom') {
          const name = await vscode.window.showInputBox({ title: l10n.t('MSBuild property name'),
            validateInput: text => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(text) ? undefined : l10n.t('Invalid property name.') });
          if (!name) continue;
          // Evaluate the custom property so the input box starts from its current value.
          const evaluated = await evaluateProperties(solution, project, settings, [name], scope);
          definition = { group: l10n.t('Other'), name, label: name };
          evaluation.properties[name] = evaluated.properties[name] ?? '';
        }
        if (!definition) continue;
        const effectiveScope = definition.global ? undefined : scope;
        const picked = await pickValue(`${definition.label} — ${effectiveScope ? configurationLabel(effectiveScope) : l10n.t('All Configurations')}`,
          value(definition) || (evaluation.properties[definition.name] ?? ''), definition.values);
        if (!picked) continue;
        await applyEdit(explorer, solution, {
          action: 'setProperty', project, property: definition.name, value: picked.value, scope: effectiveScope, kind: definition.kind
        });
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  // ===== File properties =====
  // C++ files expose a per-configuration "Excluded From Build"; .NET files expose the copy/generator metadata.
  r('fileProperties', async node => {
    const target = need(node, 'file');
    if (useWindows()) {
      await vscode.commands.executeCommand('ms.showProperties', target);
      return;
    }
    const solution = target.solution;
    const project = target.project!.path;
    const file = target.file!;
    for (;;) {
      const evaluation = await evaluateProject(solution, project, explorer.settings(solution));
      const entries = evaluation.files.filter(f => same(f.path, file));
      if (!entries.length) throw new Error(l10n.t('This file is no longer part of the project.'));
      const item = entries[0];
      const cpp = evaluation.language === 'cpp';
      const metadata = item.metadata;
      const excluded = metadata.ExcludedFromBuild?.toLowerCase() === 'true';
      const scope = { configurationName: evaluation.configuration, platform: evaluation.platform };
      // `title` names the editor opened for an entry (the label also shows the current value).
      type Choice = Item<{ action?: string; title?: string }>;
      const items: Choice[] = [
        { label: l10n.t('Build Action: {0}', entries.map(e => e.kind).join(', ')), action: 'type' },
        ...cpp ? [{ label: l10n.t('Excluded From Build ({0}): {1}', configurationLabel(scope), excluded ? l10n.t('Yes') : l10n.t('No')), action: 'exclude' }] : [
          { label: l10n.t('Copy to Output Directory: {0}', copyLabels[metadata.CopyToOutputDirectory ?? ''] ?? metadata.CopyToOutputDirectory),
            action: 'CopyToOutputDirectory', title: l10n.t('Copy to Output Directory') },
          { label: l10n.t('Copy to Publish Directory: {0}', copyLabels[metadata.CopyToPublishDirectory ?? ''] ?? metadata.CopyToPublishDirectory),
            action: 'CopyToPublishDirectory', title: l10n.t('Copy to Publish Directory') },
          { label: l10n.t('Custom Tool: {0}', metadata.Generator || l10n.t('(none)')), action: 'Generator', title: l10n.t('Custom Tool') }
        ],
        { label: l10n.t('Depends Upon: {0}', metadata.DependentUpon || l10n.t('(none)')), action: 'DependentUpon', title: l10n.t('Depends Upon') },
        separator(l10n.t('Information')),
        { label: `$(copy) ${l10n.t('Full Path')}`, description: file, action: 'copy' },
        { label: `$(link) ${l10n.t('Link')}`, description: item.link ? item.logicalPath : l10n.t('no'), action: 'none' }
      ];
      const choice = await vscode.window.showQuickPick(items, { title: l10n.t('Properties — {0}', path.basename(file)) });
      if (!choice) return;
      try {
        switch (choice.action) {
          case 'copy':
            await vscode.env.clipboard.writeText(file);
            break;
          case 'type': {
            const types = [...cpp ? itemTypes.cpp : itemTypes.dotnet, ...evaluation.itemTypes ?? []];
            const picked = await vscode.window.showQuickPick(types.map(label => ({ label, description: entries.some(e => e.kind === label) ? l10n.t('Current') : '' })),
              { title: l10n.t('Build Action') });
            if (picked) await applyEdit(explorer, solution, { action: 'setItemType', project, files: [file], item: picked.label });
            break;
          }
          case 'exclude':
            await applyEdit(explorer, solution, { action: 'excludeFromConfiguration', project, files: [file], scope, flag: !excluded });
            break;
          case 'CopyToOutputDirectory':
          case 'CopyToPublishDirectory': {
            const picked = await vscode.window.showQuickPick([
              { label: l10n.t('Do not copy'), value: undefined as string | undefined }, { label: l10n.t('Copy if newer'), value: 'PreserveNewest' },
              { label: l10n.t('Copy always'), value: 'Always' }
            ], { title: choice.title });
            if (picked) await applyEdit(explorer, solution, { action: 'setMetadata', project, files: [file], metadata: choice.action, value: picked.value });
            break;
          }
          case 'Generator':
          case 'DependentUpon': {
            const value = await vscode.window.showInputBox({ title: choice.title, value: metadata[choice.action] ?? '',
              prompt: l10n.t('Leave empty to remove.') });
            if (value !== undefined)
              await applyEdit(explorer, solution, { action: 'setMetadata', project, files: [file], metadata: choice.action, value: value.trim() || undefined });
            break;
          }
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  // ===== Other references =====
  r('addAssemblyReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    const project = target.project!.path;
    const mode = await vscode.window.showQuickPick([
      { label: `$(folder-opened) ${l10n.t('Browse...')}`, description: l10n.t('Local assembly ({0})', '.dll, .exe, .winmd'), browse: true },
      { label: `$(symbol-namespace) ${l10n.t('Framework assembly...')}`, description: l10n.t('By name, for example {0}', 'System.Windows.Forms'), browse: false }
    ], { title: l10n.t('Add Assembly Reference') });
    if (!mode) return;
    if (mode.browse) {
      const files = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { [l10n.t('Assemblies')]: ['dll', 'exe', 'winmd'] }, openLabel: l10n.t('Add Reference') });
      for (const file of files ?? []) await applyEdit(explorer, target.solution, { action: 'addAssemblyReference', project, file: file.fsPath });
    } else {
      const name = await vscode.window.showInputBox({ title: l10n.t('Assembly name'), placeHolder: 'System.Windows.Forms' });
      if (name?.trim()) await applyEdit(explorer, target.solution, { action: 'addAssemblyReference', project, name: name.trim() });
    }
  });

  r('addFrameworkReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    const other = `$(edit) ${l10n.t('Other...')}`;
    const picked = await vscode.window.showQuickPick([
      'Microsoft.AspNetCore.App', 'Microsoft.WindowsDesktop.App', 'Microsoft.WindowsDesktop.App.WPF', 'Microsoft.WindowsDesktop.App.WindowsForms', other
    ], { title: l10n.t('Add Shared Framework Reference') });
    if (!picked) return;
    const name = picked === other ? (await vscode.window.showInputBox({ title: l10n.t('Shared framework name') }))?.trim() : picked;
    if (name) await applyEdit(explorer, target.solution, { action: 'addFrameworkReference', project: target.project!.path, name });
  });

  // COM references are read from the registered type libraries (Windows registry) by the core.
  r('addComReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    if (target.language === 'cpp') throw new Error(l10n.t('In C++, use #import or the header files generated by MIDL.'));
    const libraries = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Reading COM libraries...') },
      () => comLibraries(target.solution));
    if (!libraries.length) throw new Error(l10n.t('No registered COM type libraries found (Windows only).'));
    const picked = await vscode.window.showQuickPick(libraries.map(library => ({
      label: library.name, description: `${library.version} · ${library.guid}`, library
    })), { title: l10n.t('Add COM Reference'), matchOnDescription: true });
    if (!picked) return;
    const { library } = picked;
    await applyEdit(explorer, target.solution, {
      action: 'addComReference', project: target.project!.path, name: identifier(library.name), value: library.guid, metadata: library.version, kind: library.lcid
    });
  });

  // ===== NuGet =====
  // Typing " -pre" after the search term includes prerelease versions (search and version list).
  const choosePackage = async (cwd: string) => {
    const term = await vscode.window.showInputBox({ title: l10n.t('Search NuGet packages'), placeHolder: 'Newtonsoft.Json' });
    if (!term?.trim()) return undefined;
    const prerelease = term.includes(' -pre');
    const results = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Searching for "{0}"...', term) },
      () => searchPackages(term.replace(' -pre', '').trim(), cwd, prerelease));
    if (!results.length) throw new Error(l10n.t('No packages found.'));
    const picked = await vscode.window.showQuickPick(results.map(result => ({
      label: result.id, description: `${result.version}${result.downloads ? ` · ${l10n.t('{0} downloads', result.downloads.toLocaleString(vscode.env.language))}` : ''}`,
      detail: result.description, result
    })), { title: l10n.t('NuGet results'), matchOnDetail: true });
    if (!picked) return undefined;
    const version = await chooseVersion(picked.result.id, cwd, prerelease, picked.result.version);
    return version && { id: picked.result.id, version };
  };
  // Versions are listed newest first; falls back to the known version when the feed returns nothing.
  const chooseVersion = async (id: string, cwd: string, prerelease: boolean, current?: string) => {
    const versions = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Loading versions of {0}...', id) },
      () => packageVersions(id, cwd, prerelease));
    const picked = await vscode.window.showQuickPick((versions.length ? versions : current ? [current] : []).map((label, index) => ({
      label, description: index === 0 ? l10n.t('Latest') : label === current ? l10n.t('Current') : ''
    })), { title: l10n.t('Version of {0}', id) });
    return picked?.label;
  };

  r('manageNuGet', async node => {
    const target = need(node, 'project', 'dependencies', 'group', 'package');
    const project = target.project!.path;
    const solution = target.solution;
    if (target.language === 'cpp') throw new Error(l10n.t('For C++ projects, use the vcpkg manager.'));
    // The dotnet CLI manages PackageReference only: packages.config projects are migrated first, as Visual Studio proposes.
    if (!await offerMigration(explorer, solution, project)) return;
    if (useWindows()) {
      await openPackageManager(explorer, { solution, project, cli, output });
      return;
    }
    const cwd = path.dirname(project);
    for (;;) {
      const evaluation = await explorer.evaluation(solution, project);
      const installed = evaluation.references.filter(r => r.kind === 'PackageReference' && !r.implicit);
      type Choice = Item<{ action?: string; id?: string; version?: string }>;
      const choice = await vscode.window.showQuickPick<Choice>([
        { label: `$(search) ${l10n.t('Browse...')}`, action: 'browse', description: l10n.t('Add "{0}" to include prerelease versions', '-pre') },
        { label: `$(arrow-up) ${l10n.t('Updates...')}`, action: 'updates' },
        { label: `$(shield) ${l10n.t('Vulnerabilities...')}`, action: 'vulnerable' },
        separator(l10n.t('Installed ({0})', installed.length)),
        ...installed.map(r => ({ label: `$(package) ${r.name}`, description: r.version ?? '', id: r.name, version: r.version ?? undefined }))
      ], { title: `NuGet — ${target.project!.name}` });
      if (!choice) return;
      try {
        if (choice.action === 'browse') {
          const selected = await choosePackage(cwd);
          if (selected) await cli(project, l10n.t('Installing {0} {1}...', selected.id, selected.version), () => addPackage(project, selected.id, selected.version));
        } else if (choice.action === 'updates') {
          if (!await explorer.approve(project)) continue;
          const outdated = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Checking for updates...') },
            () => listPackages(project, { outdated: true }));
          const updates = outdated.filter(p => !p.transitive && p.latest && p.requested !== p.latest);
          if (!updates.length) {
            void vscode.window.showInformationMessage(l10n.t('All packages are up to date.'));
            continue;
          }
          const picked = await vscode.window.showQuickPick(updates.map(p => ({
            label: p.id, description: `${p.requested ?? p.resolved} → ${p.latest}`, detail: p.framework, entry: p, picked: true
          })), { title: l10n.t('Update'), canPickMany: true });
          for (const update of picked ?? [])
            await cli(project, l10n.t('Updating {0} to {1}...', update.entry.id, update.entry.latest), () => addPackage(project, update.entry.id, update.entry.latest));
        } else if (choice.action === 'vulnerable') {
          if (!await explorer.approve(project)) continue;
          const list = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Auditing vulnerabilities...') },
            () => listPackages(project, { vulnerable: true, transitive: true }));
          const vulnerable = list.filter(p => p.vulnerable);
          output.appendLine(l10n.t('Vulnerabilities — {0}', project));
          for (const p of vulnerable) output.appendLine(`  ${p.transitive ? `${l10n.t('(transitive)')} ` : ''}${p.id} ${p.resolved} [${p.framework}]`);
          output.show(true);
          void vscode.window.showInformationMessage(vulnerable.length ? l10n.t('{0} vulnerable package(s). See the {1} output for details.', vulnerable.length, channel)
            : l10n.t('No known vulnerabilities.'));
        } else if (choice.id) {
          const id = choice.id;
          const action = await vscode.window.showQuickPick([
            { label: `$(versions) ${l10n.t('Change version...')}`, value: 'version' }, { label: `$(trash) ${l10n.t('Uninstall')}`, value: 'remove' }
          ], { title: id });
          if (action?.value === 'version') {
            // A '-' in the installed version means a prerelease: list prerelease versions too.
            const version = await chooseVersion(id, cwd, /-/.test(choice.version ?? ''), choice.version);
            if (version) await cli(project, l10n.t('Installing {0} {1}...', id, version), () => addPackage(project, id, version));
          } else if (action?.value === 'remove' && await confirm(l10n.t('Uninstall {0}?', id), project, l10n.t('Uninstall')))
            await cli(project, l10n.t('Uninstalling {0}...', id), () => removePackage(project, id));
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  r('manageSolutionNuGet', async node => {
    const solution = await currentSolution(explorer, node);
    if (useWindows()) {
      await openPackageManager(explorer, { solution, cli, output });
      return;
    }
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    // packages.config projects are left out: the dotnet CLI cannot manage them until they are migrated.
    const dotnet = info.projects.filter(p => p.exists && /\.(cs|vb|fs)proj$/i.test(p.path) && !isUnloaded(settings, p) && !packagesConfigFile(p.path));
    const cwd = path.dirname(info.path);
    // Lists the packages of every loaded .NET project; projects that fail to list are skipped.
    const list = async (options: Parameters<typeof listPackages>[1], title: string) => {
      for (const project of dotnet) if (!await explorer.approve(project.path)) throw new Error(l10n.t('Operation cancelled.'));
      return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async () =>
        (await Promise.all(dotnet.map(p => listPackages(p.path, options).catch(() => [])))).flat());
    };
    for (;;) {
      const choice = await vscode.window.showQuickPick([
        { label: `$(search) ${l10n.t('Browse and install...')}`, action: 'browse' },
        { label: `$(arrow-up) ${l10n.t('Updates...')}`, action: 'updates' },
        { label: `$(merge) ${l10n.t('Consolidate versions...')}`, action: 'consolidate' },
        { label: `$(shield) ${l10n.t('Vulnerabilities...')}`, action: 'vulnerable' },
        { label: `$(list-tree) ${l10n.t('Package sources')}`, action: 'sources' },
        { label: `$(settings-gear) ${l10n.t('NuGet Package Manager Settings...')}`, action: 'settings' },
        { label: `$(package) ${l10n.t('Migrate to Central Package Management...')}`, action: 'central' }
      ], { title: l10n.t('NuGet for Solution — {0}', path.basename(solution)) });
      if (!choice) return;
      try {
        if (choice.action === 'browse') {
          const selected = await choosePackage(cwd);
          if (!selected) continue;
          const projects = await vscode.window.showQuickPick(dotnet.map(p => ({ label: p.name, description: p.path, path: p.path })),
            { title: l10n.t('Install {0} {1} into...', selected.id, selected.version), canPickMany: true });
          for (const project of projects ?? [])
            await cli(project.path, `${selected.id} → ${project.label}...`, () => addPackage(project.path, selected.id, selected.version));
        } else if (choice.action === 'updates') {
          const updates = (await list({ outdated: true }, l10n.t('Checking for updates...'))).filter(p => !p.transitive && p.latest && p.requested !== p.latest);
          if (!updates.length) {
            void vscode.window.showInformationMessage(l10n.t('All packages are up to date.'));
            continue;
          }
          const picked = await vscode.window.showQuickPick(updates.map(p => ({
            label: p.id, description: `${path.basename(p.project)}: ${p.requested ?? p.resolved} → ${p.latest}`, entry: p, picked: true
          })), { title: l10n.t('Update'), canPickMany: true });
          // A multi-targeted project lists the same package once per framework: update it only once.
          const done = new Set<string>();
          for (const { entry } of picked ?? []) {
            const key = `${entry.project}\0${entry.id}`.toLowerCase();
            if (done.has(key)) continue;
            done.add(key);
            await cli(entry.project, `${entry.id} ${entry.latest} → ${path.basename(entry.project)}...`, () => addPackage(entry.project, entry.id, entry.latest));
          }
        } else if (choice.action === 'consolidate') {
          // Packages referenced with different versions across projects; the user picks the common version.
          const packages = (await list({}, l10n.t('Reading packages...'))).filter(p => !p.transitive);
          const byId = new Map<string, typeof packages>();
          for (const p of packages) byId.set(p.id.toLowerCase(), [...byId.get(p.id.toLowerCase()) ?? [], p]);
          const divergent = Array.from(byId.values()).filter(entries => new Set(entries.map(e => e.requested ?? e.resolved)).size > 1);
          if (!divergent.length) {
            void vscode.window.showInformationMessage(l10n.t('All versions are already consolidated.'));
            continue;
          }
          const picked = await vscode.window.showQuickPick(divergent.map(entries => ({
            label: entries[0].id, description: Array.from(new Set(entries.map(e => e.requested ?? e.resolved))).join(', '), entries
          })), { title: l10n.t('Packages with multiple versions') });
          if (!picked) continue;
          const versions = Array.from(new Set(picked.entries.map(e => e.requested ?? e.resolved ?? ''))).filter(Boolean).sort(compareVersions).reverse();
          const version = await vscode.window.showQuickPick(versions, { title: l10n.t('Common version for {0}', picked.label) });
          if (!version) continue;
          for (const entry of picked.entries.filter(e => (e.requested ?? e.resolved) !== version))
            await cli(entry.project, `${entry.id} ${version} → ${path.basename(entry.project)}...`, () => addPackage(entry.project, entry.id, version));
        } else if (choice.action === 'vulnerable') {
          const vulnerable = (await list({ vulnerable: true, transitive: true }, l10n.t('Auditing vulnerabilities...'))).filter(p => p.vulnerable);
          output.appendLine(l10n.t('Vulnerabilities — {0}', solution));
          for (const p of vulnerable) output.appendLine(`  ${path.basename(p.project)}: ${p.transitive ? `${l10n.t('(transitive)')} ` : ''}${p.id} ${p.resolved}`);
          output.show(true);
          void vscode.window.showInformationMessage(vulnerable.length ? l10n.t('{0} vulnerable package(s).', vulnerable.length) : l10n.t('No known vulnerabilities.'));
        } else if (choice.action === 'sources') {
          output.appendLine(await check('dotnet', ['nuget', 'list', 'source'], cwd, 60000));
          output.show(true);
        } else if (choice.action === 'settings') {
          await vscode.commands.executeCommand('ms.nugetSettings', { solution });
          return;
        } else if (choice.action === 'central') {
          if (await migrateToCentralPackages(explorer, solution)) return;
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  // ===== vcpkg =====
  // Manifest mode only: ports are edited directly in vcpkg.json and installed by MSBuild at build time.
  r('manageVcpkg', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    if (target.language !== 'cpp') throw new Error(l10n.t('vcpkg applies to C++ projects only.'));
    const solution = target.solution;
    const project = target.project!.path;
    if (useWindows()) {
      await openVcpkgManager(explorer, solution, project);
      return;
    }
    const tool = findVcpkg();
    for (;;) {
      const evaluation = await explorer.evaluation(solution, project);
      const manifest = evaluation.vcpkg ?? path.join(path.dirname(project), 'vcpkg.json');
      const ports = fs.existsSync(manifest) ? (readManifest(manifest).dependencies ?? []).map(portName) : [];
      const enabled = evaluation.properties.VcpkgEnableManifest?.toLowerCase() === 'true';
      type Choice = Item<{ action?: string; port?: string }>;
      const choice = await vscode.window.showQuickPick<Choice>([
        { label: `$(add) ${l10n.t('Add port...')}`, action: 'add', description: tool ? tool : l10n.t('vcpkg not detected: manual entry') },
        ...fs.existsSync(manifest) ? [{ label: `$(go-to-file) ${l10n.t('Open {0}', 'vcpkg.json')}`, action: 'open', description: manifest }] : [],
        ...enabled ? [] : [{ label: `$(check) ${l10n.t('Enable manifest mode in the project')}`, action: 'enable', description: 'VcpkgEnableManifest=true' }],
        separator(l10n.t('Ports ({0})', ports.length)),
        ...ports.map(port => ({ label: `$(package) ${port}`, port }))
      ], { title: `vcpkg — ${target.project!.name}` });
      if (!choice) return;
      try {
        if (choice.action === 'open') await vscode.window.showTextDocument(vscode.Uri.file(manifest));
        else if (choice.action === 'enable')
          await applyEdit(explorer, solution, { action: 'setProperty', project, property: 'VcpkgEnableManifest', value: 'true' });
        else if (choice.action === 'add') {
          let port: string | undefined;
          if (!fs.existsSync(manifest)) {
            if (!await explorer.approve(project)) continue;
            await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Creating vcpkg manifest...') },
              () => createManifest(tool, path.dirname(manifest), path.basename(project, path.extname(project))));
          }
          // Without a vcpkg executable the port cannot be searched: the name is typed by hand.
          if (tool) {
            const term = await vscode.window.showInputBox({ title: l10n.t('Search vcpkg ports'), placeHolder: 'fmt' });
            if (!term?.trim()) continue;
            const results = await vscode.window.withProgress(
              { location: vscode.ProgressLocation.Notification, title: `vcpkg search ${term}...`, cancellable: true },
              (progress, token) => {
                progress.report({ message: l10n.t('The first search downloads the vcpkg registry and can take several minutes.') });
                const stop = new AbortController();
                token.onCancellationRequested(() => stop.abort());
                return searchPorts(tool, term.trim(), path.dirname(manifest), stop.signal)
                  .catch(error => stop.signal.aborted ? undefined : Promise.reject(error));
              });
            if (!results) continue;
            const picked = await vscode.window.showQuickPick(results.map(r => ({ label: r.name, description: r.version, detail: r.description })),
              { title: l10n.t('vcpkg ports'), matchOnDetail: true });
            port = picked?.label;
          } else {
            port = (await vscode.window.showInputBox({ title: l10n.t('vcpkg port name'), placeHolder: l10n.t('{0} or {1}', 'fmt', 'fmt[feature]'),
              prompt: l10n.t('vcpkg is not installed: the manifest will be updated and the port installed at build time.') }))?.trim();
          }
          if (!port) continue;
          checkSaved([manifest]);
          addPort(manifest, port, path.basename(project, path.extname(project)));
          explorer.refresh();
        } else if (choice.port && await confirm(l10n.t('Remove port {0}?', choice.port), manifest, l10n.t('Remove'))) {
          checkSaved([manifest]);
          removePort(manifest, choice.port);
          explorer.refresh();
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  // ===== Templates =====
  // Installs and uninstalls dotnet new template packages; works without an open solution.
  r('manageTemplates', async node => {
    const cwd = node?.solution ? path.dirname(node.solution) : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    for (;;) {
      const installed = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: l10n.t('Reading templates...') },
        () => installedTemplatePackages(cwd));
      const choice = await vscode.window.showQuickPick<Item<{ id?: string; install?: boolean }>>([
        { label: `$(cloud-download) ${l10n.t('Install template package...')}`, install: true, description: l10n.t('NuGet ID, folder or {0} file', '.nupkg') },
        separator(l10n.t('Installed ({0})', installed.length)),
        ...installed.map(id => ({ label: id, id }))
      ], { title: l10n.t('Project and Item Templates ({0})', 'dotnet new') });
      if (!choice) return;
      try {
        if (choice.install) {
          const id = await vscode.window.showInputBox({ title: l10n.t('Template package'), placeHolder: 'Microsoft.DotNet.Web.ProjectTemplates.9.0' });
          if (!id?.trim()) continue;
          output.appendLine(await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Installing {0}...', id) },
            () => installTemplatePackage(id.trim(), cwd)));
        } else if (choice.id && await confirm(l10n.t('Uninstall {0}?', choice.id), l10n.t('Templates from this package will no longer be offered.'), l10n.t('Uninstall'))) {
          output.appendLine(await uninstallTemplatePackage(choice.id, cwd));
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    }
  });

  // ===== Tools and analysis =====
  r('showTools', async node => {
    // Without an open solution, a placeholder path in the workspace still lets the core detect the tools.
    const solution = await currentSolution(explorer, node).catch(() => path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(), '_.slnx'));
    const [report, native] = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Detecting SDKs and compilers...') },
      () => Promise.all([toolReport(solution), nativeToolReport()]));
    const document = await vscode.workspace.openTextDocument({ language: 'markdown',
      content: `# ${l10n.t('Detected SDKs and Compilers')}\n\n${markdown(report)}\n## ${l10n.t('Native build tools')}\n\n${markdown(native)}` });
    await vscode.window.showTextDocument(document, { preview: true });
  });

  // Reports broken references (missing projects, references and files, unknown dependencies) in the
  // Problems panel, for the whole solution or only the selected project.
  r('analyze', async node => {
    const solution = await currentSolution(explorer, node);
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const only = node?.project && node.kind !== 'solution' ? node.project.path : undefined;
    analysis.clear();
    let count = 0;
    // Project and solution files carry no position for these issues: anchor them on the first character.
    const add = (file: string, message: string, severity: vscode.DiagnosticSeverity) => {
      const uri = vscode.Uri.file(file);
      const entry = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), message, severity);
      entry.source = 'MS';
      analysis.set(uri, [...analysis.get(uri) ?? [], entry]);
      count++;
    };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Analyzing references...') }, async () => {
      for (const project of info.projects) {
        if (only && !same(project.path, only)) continue;
        if (!project.exists) {
          add(info.path, l10n.t('Project not found: {0}', project.path), vscode.DiagnosticSeverity.Error);
          continue;
        }
        for (const dependency of project.dependencies)
          if (!info.projects.some(p => same(p.path, dependency))) add(info.path, l10n.t('{0}: unknown solution dependency {1}', project.name, dependency), vscode.DiagnosticSeverity.Warning);
        // Unloaded, unsupported or untrusted projects are not evaluated.
        if (isUnloaded(settings, project) || !project.supported || !await explorer.approve(project.path)) continue;
        try {
          const evaluation = await evaluateProject(solution, project.path, settings);
          for (const issue of evaluation.issues)
            add(issue.file ?? project.path, issue.message, issue.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
          for (const reference of evaluation.references.filter(r => !r.exists && r.kind !== 'PackageReference'))
            add(project.path, l10n.t('Reference not found ({0}): {1}', reference.kind, reference.path ?? reference.name), vscode.DiagnosticSeverity.Warning);
          for (const reference of evaluation.references.filter(r => r.kind === 'ProjectReference' && r.path && !info.projects.some(p => same(p.path, r.path!))))
            add(project.path, l10n.t('Referenced project is not in the solution: {0}', reference.path), vscode.DiagnosticSeverity.Warning);
          for (const file of evaluation.files.filter(f => !f.exists && f.kind !== 'Folder'))
            add(project.path, l10n.t('File not found ({0}): {1}', file.kind, file.path), vscode.DiagnosticSeverity.Warning);
        } catch (error) {
          add(project.path, l10n.t('Evaluation failed: {0}', errorText(error)), vscode.DiagnosticSeverity.Error);
        }
      }
    });
    if (count) await vscode.commands.executeCommand('workbench.actions.view.problems');
    void vscode.window.showInformationMessage(count ? l10n.t('Analysis complete: {0} problem(s) in the Problems panel.', count) : l10n.t('Analysis complete: no problems found.'));
  });
}
