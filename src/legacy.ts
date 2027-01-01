// Legacy .NET projects: Visual Studio's "Migrate packages.config to PackageReference..." on the References node, on the
// packages.config file and from Manage NuGet Packages of a packages.config project. The analysis (top-level and
// transitive packages, NuGet compatibility issues) is shown as a multiple selection; after confirmation the .NET helper
// migrates the project file in one transaction, keeps a backup and a report in the solution's MigrationBackup folder
// and undoes everything when MSBuild rejects the result (core/Features/Legacy/PackagesConfig.cs).
// "Migrate to Central Package Management..." on the solution moves the package versions of its projects to
// Directory.Packages.props the same way (core/Features/Legacy/CentralPackages.cs).
// "Convert to SDK-Style Project..." on a legacy C# project (Upgrade Assistant's project format conversion) shows the
// converted project file next to the current one, then converts it the same way (core/Features/Legacy/SdkConversion.cs).
import * as path from 'node:path';
import * as vscode from 'vscode';
import { analyzeCentralPackages, CentralMode, centralChanges, CentralPackagesMigration, hasVersionChoice, migrateCentralPackages } from './core/CentralPackages';
import { analyzePackagesConfig, ConfigPackage, migratePackagesConfig, PackagesConfigMigration } from './core/PackagesConfig';
import { packagesConfigFile } from './core/ProjectTypes';
import { analyzeSdkConversion, convertToSdk, SdkConversionResult } from './core/SdkConversion';
import { l10n } from './core/l10n';
import { needProject, registerFeature } from './features/registry';
import { checkSaved, confirm } from './ui';
import { SolutionExplorer } from './views/SolutionExplorer';

type PackageItem = vscode.QuickPickItem & { id?: string };

const projectName = (project: string) => path.basename(project, path.extname(project));

/** Migration choices: top-level packages, then dependencies; the packages Visual Studio installs as top-level are selected. */
export function migrationItems(packages: ConfigPackage[]): PackageItem[] {
  const item = (p: ConfigPackage): PackageItem => ({
    label: p.id,
    description: [p.version, p.developmentDependency ? l10n.t('development dependency') : '', p.found ? '' : l10n.t('not restored')]
      .filter(Boolean).join(' · '),
    detail: [p.topLevel ? '' : l10n.t('Dependency of {0}', p.dependants.join(', ')), ...p.issues.map(i => `$(warning) ${i.code}: ${i.message}`)]
      .filter(Boolean).join('  ') || undefined,
    picked: p.installAsTopLevel,
    id: p.id
  });
  const byId = (a: ConfigPackage, b: ConfigPackage) => a.id.localeCompare(b.id, 'en', { sensitivity: 'base' });
  const top = packages.filter(p => p.topLevel).sort(byId);
  const transitive = packages.filter(p => !p.topLevel).sort(byId);
  const separator = (label: string): PackageItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
  return [
    ...top.length ? [separator(l10n.t('Top-level dependencies')), ...top.map(item)] : [],
    ...transitive.length ? [separator(l10n.t('Transitive dependencies')), ...transitive.map(item)] : []
  ];
}

/** Analyzes the project, asks for the top-level packages and a confirmation, migrates it, then opens the report. */
export async function migrateProject(explorer: SolutionExplorer, solution: string, project: string): Promise<PackagesConfigMigration | undefined> {
  const config = packagesConfigFile(project);
  if (!config) throw new Error(l10n.t('{0} has no packages.config file.', path.basename(project)));
  if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
  checkSaved([project, config]);
  const name = projectName(project);
  const settings = explorer.settings(solution);
  const analysis = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Analyzing {0}...', path.basename(config)) },
    () => analyzePackagesConfig(solution, project, settings));
  if (!analysis.supported) throw new Error(analysis.reason ?? l10n.t('This project cannot be migrated to PackageReference.'));
  let topLevel: string[] = [];
  if (analysis.packages.length) {
    const picked = await vscode.window.showQuickPick(migrationItems(analysis.packages), {
      title: l10n.t('Migrate packages.config to PackageReference: {0}', name), canPickMany: true, matchOnDescription: true, matchOnDetail: true,
      ignoreFocusOut: true, placeHolder: l10n.t('Packages to install as top-level PackageReference items; the others are restored as dependencies')
    });
    if (!picked) return undefined;
    topLevel = picked.map(item => item.id).filter((id): id is string => !!id);
  }
  const issues = analysis.packages.reduce((count, p) => count + p.issues.length, 0);
  const detail = [
    l10n.t('{0} packages become PackageReference items and {1} are left to transitive restore.', topLevel.length, analysis.packages.length - topLevel.length),
    issues ? l10n.t('{0} package compatibility issues were found: see the migration report.', issues) : '',
    ...analysis.warnings,
    l10n.t('{0} and {1} are backed up in the MigrationBackup folder of the solution.', path.basename(project), path.basename(config))
  ].filter(Boolean).join('\n\n');
  if (!await confirm(l10n.t('Migrate {0} to PackageReference?', name), detail, l10n.t('Migrate'))) return undefined;
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Migrating {0} to PackageReference...', name) },
    () => migratePackagesConfig(solution, project, topLevel, settings));
  explorer.refresh();
  await vscode.window.showTextDocument(vscode.Uri.file(result.report), { preview: false });
  const restore = l10n.t('Restore');
  void vscode.window.showInformationMessage(l10n.t('{0} now uses PackageReference. Restore the packages, then build the project.', name), restore)
    .then(async choice => {
      if (choice !== restore) return;
      // The command that migrated the project (or the NuGet manager that proposed it) may still hold the explorer.
      for (let wait = 0; explorer.busy && wait < 300; wait++) await new Promise(resolve => setTimeout(resolve, 100));
      const node = await explorer.locate(project, false);
      if (node) await vscode.commands.executeCommand('ms.restore', node);
    });
  return result;
}

/**
 * Manage NuGet Packages on a packages.config project: the dotnet CLI only manages PackageReference items, so the
 * extension proposes the migration first. Resolves to true when the package manager can open (no packages.config, or
 * migrated).
 */
export async function offerMigration(explorer: SolutionExplorer, solution: string, project: string): Promise<boolean> {
  const config = packagesConfigFile(project);
  if (!config) return true;
  const migrate = l10n.t('Migrate...');
  const open = l10n.t('Open {0}', path.basename(config));
  const choice = await vscode.window.showWarningMessage(l10n.t('{0} manages its NuGet packages with {1}.', path.basename(project), path.basename(config)), {
    modal: true,
    detail: l10n.t('MS Solution Manager manages NuGet packages with the dotnet CLI, which supports PackageReference only. Migrate the project to PackageReference (Visual Studio: Migrate packages.config to PackageReference...) to manage its packages here.')
  }, migrate, open);
  if (choice === open) await vscode.window.showTextDocument(vscode.Uri.file(config));
  return choice === migrate && !!await migrateProject(explorer, solution, project);
}

/**
 * Migrate to Central Package Management...: analyzes the package versions of the solution, asks how to resolve the
 * packages referenced with several versions, shows every change for confirmation, migrates, then opens the report.
 */
export async function migrateToCentralPackages(explorer: SolutionExplorer, solution: string): Promise<CentralPackagesMigration | undefined> {
  const info = await explorer.info(solution);
  for (const project of info.projects.filter(p => p.exists))
    if (!await explorer.approve(project.path)) throw new Error(l10n.t('Operation cancelled.'));
  const settings = explorer.settings(solution);
  const name = path.basename(solution);
  const analysis = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Analyzing the package versions of {0}...', name) },
    () => analyzeCentralPackages(solution, settings));
  const migrating = analysis.projects.filter(p => p.status === 'migrate');
  const skipped = analysis.projects.filter(p => p.status === 'skip');
  const notes = skipped.map(p => `${p.name}: ${p.reason ?? ''}`);
  if (!migrating.length) {
    const message = analysis.projects.some(p => p.status === 'current') && !skipped.length
      ? l10n.t('{0} already uses Central Package Management.', name)
      : l10n.t('No project of {0} can be migrated to Central Package Management.', name);
    void vscode.window.showInformationMessage(message, { modal: true, detail: notes.join('\n') || undefined });
    return undefined;
  }
  checkSaved(analysis.modified);
  let mode: CentralMode = 'highest';
  if (hasVersionChoice(analysis)) {
    const describe = (choice: CentralMode) => {
      const changes = centralChanges(analysis, choice);
      const shown = changes.slice(0, 3).map(c => `${c.props ? path.basename(c.target) : c.target}: ${c.id} ${c.override ? c.from : `${c.from} → ${c.to}`}`);
      return [...shown, changes.length > 3 ? l10n.t('{0} more', changes.length - 3) : ''].filter(Boolean).join(' · ');
    };
    const choices: (vscode.QuickPickItem & { mode: CentralMode })[] = [
      { label: l10n.t('Use the highest version in every project'), detail: describe('highest'), mode: 'highest' },
      ...analysis.canOverride ? [{ label: l10n.t('Keep the version of each project (VersionOverride)'), detail: describe('override'), mode: 'override' as const }] : []
    ];
    const picked = await vscode.window.showQuickPick(choices, {
      title: l10n.t('Migrate to Central Package Management: {0}', name), ignoreFocusOut: true,
      placeHolder: l10n.t('Some packages are referenced with different versions: choose the version of each project')
    });
    if (!picked) return undefined;
    mode = picked.mode;
  }
  const changes = centralChanges(analysis, mode);
  const relative = (file: string) => path.relative(path.dirname(solution), file) || path.basename(file);
  const detail = [
    l10n.t('Migrated projects: {0}', migrating.map(p => p.name).join(', ')),
    ...analysis.props.map(file => file.exists ? l10n.t('Updated: {0}', relative(file.path)) : l10n.t('Created: {0}', relative(file.path))),
    ...changes.length ? [[l10n.t('Version changes:'), ...changes.slice(0, 12).map(c => c.override
      ? `  ${c.target}: ${c.id} ${c.from} (VersionOverride)`
      : `  ${c.props ? relative(c.target) : c.target}: ${c.id} ${c.from} → ${c.to}`),
      ...changes.length > 12 ? [`  ${l10n.t('{0} more', changes.length - 12)}`] : []].join('\n')] : [],
    ...skipped.map(p => p.optOut
      ? l10n.t('{0} is not migrated ({1}): ManagePackageVersionsCentrally=false is added to keep its package versions.', p.name, p.reason ?? '')
      : l10n.t('{0} is not migrated: {1}', p.name, p.reason ?? '')),
    ...analysis.props.filter(file => file.outside.length).map(file => l10n.t('Projects that are not part of the solution also use {0}: {1}',
      relative(file.path), file.outside.map(project => path.basename(project)).join(', '))),
    l10n.t('The modified files are backed up in the MigrationBackup folder of the solution.')
  ].join('\n\n');
  if (!await confirm(l10n.t('Migrate {0} to Central Package Management?', name), detail, l10n.t('Migrate'))) return undefined;
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Migrating {0} to Central Package Management...', name) },
    () => migrateCentralPackages(solution, mode, settings));
  explorer.refresh();
  await vscode.window.showTextDocument(vscode.Uri.file(result.report), { preview: false });
  const restore = l10n.t('Restore');
  void vscode.window.showInformationMessage(l10n.t('{0} now uses Central Package Management. Restore the packages, then build the solution.', name), restore)
    .then(async choice => {
      if (choice !== restore) return;
      for (let wait = 0; explorer.busy && wait < 300; wait++) await new Promise(resolve => setTimeout(resolve, 100));
      await vscode.commands.executeCommand('ms.restore', explorer.solutionNode(solution));
    });
  return result;
}

const conversionScheme = 'ms-sdk-conversion';

/** Converted project files of Convert to SDK-Style Project..., shown in a diff editor next to the project file. */
export class ConversionPreviews implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();
  private count = 0;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.toString()) ?? '';
  }

  async show(file: string, text: string): Promise<vscode.Uri> {
    const uri = vscode.Uri.from({ scheme: conversionScheme, path: `/${path.basename(file)}`, query: String(++this.count) });
    this.texts.set(uri.toString(), text);
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(file), uri, l10n.t('{0} ↔ SDK-style (Preview)', path.basename(file)), { preview: true });
    return uri;
  }

  /** Closes the diff editors of a preview. */
  async close(uri: vscode.Uri): Promise<void> {
    const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs)
      .filter(tab => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === uri.toString());
    if (tabs.length) await vscode.window.tabGroups.close(tabs);
    this.forget(uri);
  }

  forget(uri: vscode.Uri): void {
    this.texts.delete(uri.toString());
  }
}

/**
 * Convert to SDK-Style Project...: a packages.config project is migrated to PackageReference first; the .NET helper
 * then proposes the converted project file (MSBuild evaluates it like the current one in every configuration), shown in
 * a diff editor. After confirmation, the preview closes, the project file is backed up and converted, and the
 * conversion report opens. When the user declines, the preview stays open to be reviewed.
 */
export async function convertProjectToSdk(explorer: SolutionExplorer, previews: ConversionPreviews, solution: string, project: string): Promise<SdkConversionResult | undefined> {
  const name = projectName(project);
  const config = packagesConfigFile(project);
  if (config) {
    const migrate = l10n.t('Migrate...');
    const choice = await vscode.window.showWarningMessage(l10n.t('{0} manages its NuGet packages with {1}.', path.basename(project), path.basename(config)), {
      modal: true, detail: l10n.t('SDK-style projects use PackageReference: migrate the packages first (Migrate packages.config to PackageReference...), then convert the project.')
    }, migrate);
    if (choice !== migrate || !await migrateProject(explorer, solution, project)) return undefined;
  }
  if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
  checkSaved([project]);
  const settings = explorer.settings(solution);
  const analysis = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Analyzing {0}...', path.basename(project)) },
    () => analyzeSdkConversion(solution, project, settings));
  const text = analysis.text;
  if (!analysis.supported || text === null) throw new Error(analysis.reason ?? l10n.t('This project cannot be converted to an SDK-style project.'));
  const preview = await previews.show(project, text);
  const shown = analysis.changes.slice(0, 16);
  const detail = [
    ...analysis.warnings.map(warning => `⚠ ${warning}`),
    [...shown, ...analysis.changes.length > shown.length ? [l10n.t('{0} more', analysis.changes.length - shown.length)] : []].map(change => `• ${change}`).join('\n'),
    l10n.t('{0} is backed up in the MigrationBackup folder of the solution, with the conversion report.', path.basename(project))
  ].join('\n\n');
  if (!await confirm(l10n.t('Convert {0} to an SDK-style project ({1})?', name, analysis.framework ?? ''), detail, l10n.t('Convert'))) return undefined;
  // The left side of the preview is the project file that the conversion replaces.
  await previews.close(preview);
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Converting {0} to an SDK-style project...', name) },
    () => convertToSdk(solution, project, text, settings));
  explorer.refresh();
  await vscode.window.showTextDocument(vscode.Uri.file(result.report), { preview: false });
  const restore = l10n.t('Restore');
  void vscode.window.showInformationMessage(l10n.t('{0} is now an SDK-style project. Restore its packages, then build and test it.', name), restore)
    .then(async choice => {
      if (choice !== restore) return;
      for (let wait = 0; explorer.busy && wait < 300; wait++) await new Promise(resolve => setTimeout(resolve, 100));
      const node = await explorer.locate(project, false);
      if (node) await vscode.commands.executeCommand('ms.restore', node);
    });
  return result;
}

export function registerLegacy(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerFeature(context, explorer, 'migratePackagesConfig', async target => {
    const { solution, project } = needProject(target);
    await migrateProject(explorer, solution, project);
  });
  registerFeature(context, explorer, 'migrateToCentralPackages', async target => {
    if (!target?.solution) throw new Error(l10n.t('Open a solution first.'));
    await migrateToCentralPackages(explorer, target.solution);
  });
  const previews = new ConversionPreviews();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(conversionScheme, previews),
    vscode.workspace.onDidCloseTextDocument(document => { if (document.uri.scheme === conversionScheme) previews.forget(document.uri); }));
  registerFeature(context, explorer, 'convertToSdkStyle', async target => {
    const { solution, project } = needProject(target);
    return convertProjectToSdk(explorer, previews, solution, project);
  });
}
