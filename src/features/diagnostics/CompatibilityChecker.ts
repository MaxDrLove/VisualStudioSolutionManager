// Project Compatibility Checker (solution): collects the facts of every project (target frameworks, platform targets,
// project references with NuGet's nearest-framework compatibility, restore errors, C++ toolsets and Windows SDKs) and
// of the machine (installed .NET SDKs and global.json, .NET Framework targeting packs, C++ toolsets, Windows SDKs),
// then reports the findings by severity with explanations, navigation, safe quick fixes (each verified by an MSBuild
// re-evaluation and rolled back otherwise) and diagnostics in the Problems panel.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CompatibilityFacts, compatibilityFindings, Finding } from '../../core/Diagnostics';
import { l10n } from '../../core/l10n';
import { checkSaved, errorText } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { downloadSdk, openLocation, request } from './common';

let collection: vscode.DiagnosticCollection | undefined;

/** Problems panel entries of the checker (source "Dr.Love", one collection for every solution). */
export function compatibilityDiagnostics(): vscode.DiagnosticCollection {
  return collection ??= vscode.languages.createDiagnosticCollection('drlove-compatibility');
}

function publish(solution: string, findings: Finding[]): void {
  const diagnostics = compatibilityDiagnostics();
  const root = path.dirname(solution).toLowerCase();
  // Entries of this solution are replaced; other solutions' entries stay.
  diagnostics.forEach(uri => {
    if (uri.fsPath.toLowerCase().startsWith(root)) diagnostics.delete(uri);
  });
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const finding of findings) {
    const line = Math.max(0, finding.line - 1);
    const column = Math.max(0, finding.column - 1);
    const severity = finding.severity === 'error' ? vscode.DiagnosticSeverity.Error
      : finding.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
    const entry = new vscode.Diagnostic(new vscode.Range(line, column, line, column + 1), `${finding.projectName}: ${finding.message}`, severity);
    entry.source = 'Dr.Love';
    entry.code = finding.code;
    const list = byFile.get(finding.file) ?? [];
    list.push(entry);
    byFile.set(finding.file, list);
  }
  for (const [file, entries] of byFile) diagnostics.set(vscode.Uri.file(file), entries);
}

/** Opens (or reveals) the checker of a solution and runs the check. */
export async function openCompatibilityChecker(explorer: SolutionExplorer, solution: string): Promise<Window> {
  const key = `compatibility:${solution.toLowerCase()}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    await existing.invoke('recheck');
    return existing;
  }
  if (!await explorer.approve(solution)) throw new Error(l10n.t('Operation cancelled.'));

  let facts: CompatibilityFacts | undefined;
  let findings: Finding[] = [];
  let failure: string | undefined;
  let checking: Promise<void> | undefined;
  let checked: Date | undefined;
  let window: Window;

  const check = () => checking ??= (async () => {
    try {
      facts = await request<CompatibilityFacts>(explorer, solution, 'compatibilityFacts');
      findings = compatibilityFindings(facts);
      failure = undefined;
      checked = new Date();
      publish(solution, findings);
    } catch (error) {
      failure = errorText(error);
    } finally {
      checking = undefined;
    }
  })();

  const load = async () => {
    if (!facts && !failure && !checking) void check().then(() => window.reload());
    const counts = { error: 0, warning: 0, info: 0 };
    for (const finding of findings) counts[finding.severity]++;
    return {
      solution: path.basename(solution), checking: !!checking, failure: failure ?? null, checked: checked?.toISOString() ?? null,
      projects: facts?.projects.length ?? 0, counts, findings,
      environment: facts ? {
        sdks: facts.environment.sdks.map(s => s.version), cliSdk: facts.environment.cliSdk, globalJson: facts.environment.globalJson?.path ?? null,
        frameworkPacks: facts.environment.frameworkPacks, toolsets: facts.environment.toolsets, windowsSdks: facts.environment.windowsSdks
      } : null
    };
  };

  window = Window.open(key, l10n.t('Project Compatibility — {0}', path.basename(solution)), explorer, {
    page: 'compatibility',
    strings: {
      title: l10n.t('Project Compatibility Checker'), recheck: l10n.t('Check Again'), checking: l10n.t('Checking projects...'),
      errors: l10n.t('Errors'), warnings: l10n.t('Warnings'), messages: l10n.t('Messages'), all: l10n.t('All'), filter: l10n.t('Filter'),
      noFindings: l10n.t('No compatibility problem found in {0} projects.'), projectsChecked: l10n.t('{0} projects checked'), checkedAt: l10n.t('Checked at {0}'),
      project: l10n.t('Project'), reference: l10n.t('Reference'), code: l10n.t('Code'), category: l10n.t('Category'), explanation: l10n.t('Why'),
      fixes: l10n.t('Quick fixes'), goTo: l10n.t('Go to Location'), selectFinding: l10n.t('Select a problem to see its explanation and fixes.'),
      noFix: l10n.t('No automatic fix: change the projects or install the missing component.'), download: l10n.t('Download .NET SDK'),
      installedSdks: l10n.t('Installed .NET SDKs'), frameworkPacks: l10n.t('.NET Framework targeting packs'), toolsets: l10n.t('C++ toolsets'),
      windowsSdks: l10n.t('Windows SDKs'), environment: l10n.t('Environment'), notFound: l10n.t('Not found'), groupBy: l10n.t('Group by'),
      bySeverity: l10n.t('Severity'), byProject: l10n.t('Project'), byCategory: l10n.t('Category'),
      category_framework: l10n.t('Target frameworks'), category_package: l10n.t('Packages'), category_sdk: l10n.t('.NET SDK'),
      category_targetingPack: l10n.t('Targeting packs'), category_toolset: l10n.t('C++ toolsets'), category_windowsSdk: l10n.t('Windows SDK'),
      category_platform: l10n.t('Platforms'), category_nonDotnet: l10n.t('Non-.NET references'), category_missing: l10n.t('Missing projects'),
      category_load: l10n.t('Project load'), severity_error: l10n.t('Error'), severity_warning: l10n.t('Warning'), severity_info: l10n.t('Message'),
      fixApplied: l10n.t('Fix applied: {0}'), close: l10n.t('Close')
    },
    load,
    actions: {
      recheck: () => check(),
      open: ({ file, line, column }: { file: string; line?: number; column?: number }) => openLocation(file, line, column),
      download: async () => { await downloadSdk(); },
      fix: async ({ finding, fix }: { finding: number; fix: number }) => {
        const chosen = findings[finding]?.fixes[fix];
        if (!chosen) throw new Error(l10n.t('This problem has changed: check the projects again.'));
        if (!await explorer.approve(chosen.project)) return undefined;
        checkSaved([chosen.project]);
        await request(explorer, solution, 'compatibilityFix', {
          project: chosen.project,
          data: { kind: chosen.kind, value: chosen.value, name: chosen.name, previous: chosen.previous, reference: chosen.reference }
        });
        explorer.refresh();
        await check();
        return chosen.label;
      },
      close: () => CLOSE
    },
    free: ['recheck', 'open', 'download', 'close']
  });
  return window;
}
