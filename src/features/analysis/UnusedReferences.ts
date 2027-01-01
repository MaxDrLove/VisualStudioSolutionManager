// Remove Unused References, like Visual Studio's project > Remove Unused References...: the references (projects,
// NuGet packages, assemblies) no code of the project uses, found by the .NET helper with the compiler's used assemblies
// for every target framework (core/Features/Analysis/UnusedReferences.cs). Checked references are removed with the
// existing edits: dotnet remove package for packages, the project file edit of Remove for the others.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { invoke } from '../../core/SolutionParser';
import { removePackage } from '../../core/Packages';
import { applyEdit, checkSaved } from '../../ui';
import { configurationLabel, SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';

export interface UnusedReferenceEntry {
  kind: 'ProjectReference' | 'PackageReference' | 'Reference';
  /** Package ID, assembly name, or full path of the referenced project. */
  name: string;
  version: string | null;
  /** unused, used, kept (TreatAsUsed) or unknown (brings no assembly, or the project did not compile). */
  status: 'unused' | 'used' | 'kept' | 'unknown';
  reason: string;
  /** Unused and nothing else in the build depends on it (no MSBuild props/targets, no using directive needs it). */
  safe: boolean;
  /** Declared in the project file itself (else in definedIn). */
  removable: boolean;
  definedIn: string | null;
  frameworks: string[];
  assemblies: string[];
}

export interface UnusedReferencesResult {
  project: string;
  language: 'cs' | 'vb';
  configuration: string;
  platform: string;
  targetFrameworks: string[];
  references: UnusedReferenceEntry[];
  errors: string[];
  notes: string[];
  milliseconds: number;
}

export function readUnusedReferences(explorer: SolutionExplorer, solution: string, project: string, refresh = false): Promise<UnusedReferencesResult> {
  return invoke<UnusedReferencesResult>(solution, { action: 'unusedReferences', project, data: { refresh } }, explorer.settings(solution));
}

/** Display name of a reference: project name, package ID or assembly name. */
export function referenceLabel(entry: Pick<UnusedReferenceEntry, 'kind' | 'name'>): string {
  return entry.kind === 'ProjectReference' ? path.basename(entry.name, path.extname(entry.name)) : entry.name;
}

/** Removes references of a project, one at a time; returns the errors of those that could not be removed. */
export async function removeReferences(explorer: SolutionExplorer, solution: string, project: string,
  entries: Pick<UnusedReferenceEntry, 'kind' | 'name'>[]): Promise<string[]> {
  const failures: string[] = [];
  for (const entry of entries) {
    try {
      if (entry.kind === 'PackageReference') {
        if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
        checkSaved([project]);
        await removePackage(project, entry.name);
      } else {
        const result = await applyEdit(explorer, solution, {
          action: 'removeReference', project, kind: entry.kind,
          file: entry.kind === 'ProjectReference' ? entry.name : undefined, name: entry.kind === 'Reference' ? entry.name : undefined
        });
        if (!result) throw new Error(l10n.t('Operation cancelled.'));
      }
    } catch (error) {
      failures.push(`${referenceLabel(entry)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  explorer.refresh();
  return failures;
}

export async function openUnusedReferences(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `unusedReferences:${project.toLowerCase()}`;
  if (!Window.all.get(key) && !await explorer.approve(project)) return undefined;
  const name = path.basename(project, path.extname(project));
  let refresh = false;
  let result: UnusedReferencesResult | undefined;

  const load = async () => {
    result = await readUnusedReferences(explorer, solution, project, refresh);
    refresh = false;
    const configuration = configurationLabel({ configurationName: result.configuration, platform: result.platform });
    return {
      name, title: l10n.t('Remove Unused References — {0}', name),
      subtitle: l10n.t('{0} · analyzed for {1} in {2} ms', result.targetFrameworks.join(', '), configuration, result.milliseconds),
      errors: result.errors, notes: result.notes,
      references: result.references.map((r, index) => ({
        index, kind: r.kind, label: referenceLabel(r), name: r.name, version: r.version, status: r.status, reason: r.reason,
        safe: r.safe, removable: r.removable, definedIn: r.definedIn && path.relative(path.dirname(project), r.definedIn) || r.definedIn,
        frameworks: r.frameworks.length < result!.targetFrameworks.length ? r.frameworks : []
      }))
    };
  };

  return Window.open(key, l10n.t('Remove Unused References — {0}', name), explorer, {
    page: 'unusedReferences',
    strings: {
      reference: l10n.t('Reference'), type: l10n.t('Type'), version: l10n.t('Version'), reason: l10n.t('Reason'),
      remove: l10n.t('Remove'), project: l10n.t('Project'), package: l10n.t('Package'), assembly: l10n.t('Assembly'),
      used: l10n.t('Used'), kept: l10n.t('Kept'), unknown: l10n.t('Unknown'), unused: l10n.t('Unused'),
      onlyFor: l10n.t('Only for {0}.'), definedIn: l10n.t('Defined in {0}: remove it there.'),
      none: l10n.t('No unused references were found.'), found: l10n.t('{0} unused references found.'),
      selected: l10n.t('{0} of {1} selected'), showAll: l10n.t('Show all references'),
      errors: l10n.t('The project does not compile: fix these errors, then refresh.'),
      hint: l10n.t('Checked references are removed from the project file. References that something else may need are not checked.'),
      apply: l10n.t('Remove Selected'), selectAll: l10n.t('Select All'), deselectAll: l10n.t('Deselect All'),
      refresh: l10n.t('Refresh'), close: l10n.t('Close')
    },
    load,
    actions: {
      refresh: () => {
        refresh = true;
      },
      apply: async ({ indexes }: { indexes: number[] }) => {
        const chosen = (indexes ?? []).map(i => result?.references[i]).filter((r): r is UnusedReferenceEntry => !!r && r.status === 'unused' && r.removable);
        if (!chosen.length) throw new Error(l10n.t('Select the references to remove.'));
        const failures = await removeReferences(explorer, solution, project, chosen);
        refresh = true;
        if (failures.length) throw new Error(l10n.t('Some references could not be removed: {0}', failures.join(' | ')));
        void vscode.window.showInformationMessage(l10n.t('{0} unused references removed from {1}.', chosen.length, name));
        return CLOSE;
      },
      close: () => CLOSE
    },
    free: ['close']
  });
}
