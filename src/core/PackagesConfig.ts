// packages.config projects (NuGet before PackageReference): analysis and migration to PackageReference through the
// .NET helper (core/Features/Legacy/PackagesConfig.cs), which follows Visual Studio's NuGet migrator.
import { invoke, Settings } from './SolutionParser';

/** Compatibility issue of a package, with NuGet's code (NU5101, NU5120, NU5121, NU5122, NU5500). */
export interface PackageIssue {
  code: string;
  message: string;
}

export interface ConfigPackage {
  id: string;
  version: string;
  /** Framework the package was installed for (packages.config targetFramework). */
  targetFramework: string | null;
  developmentDependency: boolean;
  /** Version constraint of packages.config, which PackageReference does not support. */
  allowedVersions: string | null;
  /** Whether the package is restored in the packages folder (its dependencies and issues are known). */
  found: boolean;
  folder: string | null;
  /** No other listed package depends on it. */
  topLevel: boolean;
  /** Proposed as a PackageReference item: top-level, development dependency, untransitive assets or not restored. */
  installAsTopLevel: boolean;
  /** Listed packages that depend on it. */
  dependants: string[];
  /** Its dependencies for the project's framework. */
  dependencies: string[];
  issues: PackageIssue[];
}

export interface PackagesConfigAnalysis {
  project: string;
  /** packages.config or packages.<project>.config. */
  file: string;
  packagesFolder: string;
  /** Project framework used to read the package dependencies (net472...). */
  framework: string | null;
  /** False for projects that cannot use PackageReference (C++...), with the reason. */
  supported: boolean;
  reason: string | null;
  warnings: string[];
  packages: ConfigPackage[];
}

export interface PackagesConfigMigration {
  /** Backup folder: <solution>\MigrationBackup\<id>\<project>, with the project file, packages.config and the report. */
  backup: string;
  /** NuGetUpgradeLog.md in the backup folder. */
  report: string;
  installed: string[];
  transitive: string[];
  removed: { references: number; analyzers: number; imports: number; checks: number; items: number };
  added: number;
}

export function analyzePackagesConfig(solution: string, project: string, settings?: Settings): Promise<PackagesConfigAnalysis> {
  return invoke(solution, { action: 'packagesConfig', project }, settings);
}

/** Migrates the project; `topLevel` lists the packages that become PackageReference items (the others are transitive). */
export function migratePackagesConfig(solution: string, project: string, topLevel: string[], settings?: Settings): Promise<PackagesConfigMigration> {
  return invoke(solution, { action: 'migratePackagesConfig', project, data: { topLevel } }, settings);
}
