// Central Package Management (Directory.Packages.props): analysis and migration of the PackageReference projects of a
// solution through the .NET helper (core/Features/Legacy/CentralPackages.cs).
import { invoke, Settings } from './SolutionParser';

/** "highest": every project uses the highest version of each package; "override": each project keeps its version, with
 *  a VersionOverride where it differs from the central one. */
export type CentralMode = 'highest' | 'override';

export interface CentralProjectPackage {
  id: string;
  /** Version used by the project before the migration. */
  version: string;
  /** Versions after a migration with "highest" / "override" (migrated projects only). */
  highest: string | null;
  central: string | null;
  /** "highest" changes the version of the project. */
  upgraded: boolean;
  /** "override" keeps the version with a VersionOverride. */
  overridden: boolean;
}

export interface CentralProject {
  path: string;
  name: string;
  /** migrate; current: already uses Central Package Management; none: no versioned package reference; skip: see reason. */
  status: 'migrate' | 'current' | 'none' | 'skip';
  reason: string | null;
  /** Directory.Packages.props used by the project (existing or created by the migration). */
  props: string | null;
  /** A skipped project gets ManagePackageVersionsCentrally=false so that its package versions keep working. */
  optOut: boolean;
  packages: CentralProjectPackage[];
}

export interface CentralPackage {
  id: string;
  props: string;
  highest: string;
  central: string;
  /** Version of the existing PackageVersion item, if any. */
  existing: string | null;
  /** Versions referenced by the projects. */
  versions: string[];
  /** "highest" changes the existing PackageVersion item. */
  raised: boolean;
}

export interface CentralPropsFile {
  path: string;
  exists: boolean;
  /** Projects below the file that are not part of the solution: they use Central Package Management as well. */
  outside: string[];
}

export interface CentralPackagesAnalysis {
  projects: CentralProject[];
  packages: CentralPackage[];
  props: CentralPropsFile[];
  /** Files the migration writes (created or modified). */
  modified: string[];
  /** False when a migrated project disables VersionOverride (CentralPackageVersionOverrideEnabled). */
  canOverride: boolean;
}

export interface CentralPackagesMigration {
  /** <solution>\MigrationBackup\<id>, with a copy of every modified file and the report. */
  backup: string;
  /** CentralPackageManagement.md in the backup folder. */
  report: string;
  migrated: string[];
  optedOut: string[];
  created: string[];
  modified: string[];
}

export function analyzeCentralPackages(solution: string, settings?: Settings): Promise<CentralPackagesAnalysis> {
  return invoke(solution, { action: 'centralPackages' }, settings);
}

export function migrateCentralPackages(solution: string, mode: CentralMode, settings?: Settings): Promise<CentralPackagesMigration> {
  return invoke(solution, { action: 'migrateCentralPackages', data: { mode } }, settings);
}

/** A version change made by a migration: in a project, or in an existing Directory.Packages.props (`props`). */
export interface CentralChange {
  /** Project name, or the Directory.Packages.props path. */
  target: string;
  props: boolean;
  id: string;
  from: string;
  to: string;
  /** The project keeps its version through a VersionOverride. */
  override: boolean;
}

/** The changes of a migration with `mode`: upgraded projects and raised central versions ("highest"), or the
 *  VersionOverride items ("override"). */
export function centralChanges(analysis: CentralPackagesAnalysis, mode: CentralMode): CentralChange[] {
  const changes: CentralChange[] = [];
  for (const project of analysis.projects.filter(p => p.status === 'migrate'))
    for (const used of project.packages) {
      if (mode === 'highest' && used.upgraded && used.highest)
        changes.push({ target: project.name, props: false, id: used.id, from: used.version, to: used.highest, override: false });
      else if (mode === 'override' && used.overridden)
        changes.push({ target: project.name, props: false, id: used.id, from: used.version, to: used.version, override: true });
    }
  if (mode === 'highest')
    for (const central of analysis.packages.filter(p => p.raised && p.existing))
      changes.push({ target: central.props, props: true, id: central.id, from: central.existing!, to: central.highest, override: false });
  return changes;
}

/** Whether the two modes differ: a package is referenced with several versions, or differs from its central version. */
export function hasVersionChoice(analysis: CentralPackagesAnalysis): boolean {
  return analysis.packages.some(p => p.versions.length > 1 || p.raised) ||
    analysis.projects.some(p => p.packages.some(used => used.upgraded || used.overridden));
}
