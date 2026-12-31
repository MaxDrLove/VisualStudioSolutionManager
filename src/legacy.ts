// Legacy .NET projects: Visual Studio's "Migrate packages.config to PackageReference..." on the References node, on the
// packages.config file and from Manage NuGet Packages of a packages.config project. The analysis (top-level and
// transitive packages, NuGet compatibility issues) is shown as a multiple selection; after confirmation the .NET helper
// migrates the project file in one transaction, keeps a backup and a report in the solution's MigrationBackup folder
// and undoes everything when MSBuild rejects the result (core/Features/Legacy/PackagesConfig.cs).
import * as path from 'node:path';
import * as vscode from 'vscode';
import { analyzePackagesConfig, ConfigPackage, migratePackagesConfig, PackagesConfigMigration } from './core/PackagesConfig';
import { packagesConfigFile } from './core/ProjectTypes';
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
      const node = await explorer.locate(project);
      if (node) await vscode.commands.executeCommand('drlove.restore', node);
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

export function registerLegacy(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerFeature(context, explorer, 'migratePackagesConfig', async target => {
    const { solution, project } = needProject(target);
    await migrateProject(explorer, solution, project);
  });
}
