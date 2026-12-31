// Analyzers manager of a C# / Visual Basic project, like Visual Studio's Dependencies > Analyzers node, "Set severity"
// and the Code Analysis property page in one window:
// - Rules: the catalog of every analyzer assembly (ID, title, category, default and effective severity with its
//   origin), and the severity configured in a chosen .editorconfig / .globalconfig (dotnet_diagnostic.<ID>.severity);
// - Analyzer assemblies: SDK, framework, NuGet and explicit Analyzer items, add a package or a DLL, remove a DLL;
// - Settings: the project switches (EnableNETAnalyzers, AnalysisLevel, AnalysisMode, EnforceCodeStyleInBuild...) per
//   configuration.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { addPackage } from '../../core/Packages';
import { Configuration, evaluateProperties, invoke, projectChoices } from '../../core/SolutionParser';
import { configuredSeverities, setSourceValue, severities, severityKey } from '../../core/EditorConfig';
import { applyEdit, checkSaved } from '../../ui';
import { configurationLabel, SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { Catalog, defaultEol, readCatalog, readTextFile, severityLabels, writeTextFile } from './catalog';

const bool = ['true', 'false'];

/** Project switches of the Settings tab (Visual Studio's Code Analysis page and the analyzer MSBuild properties). */
function switches(): { name: string; label: string; values?: string[]; description: string; category: string }[] {
  const analysis = l10n.t('Code Analysis');
  const errors = l10n.t('Errors and warnings');
  return [
    { category: analysis, name: 'RunAnalyzersDuringBuild', label: l10n.t('Run on build'), values: bool,
      description: l10n.t('Runs the analyzers when the project is built (RunAnalyzersDuringBuild).') },
    { category: analysis, name: 'RunAnalyzersDuringLiveAnalysis', label: l10n.t('Run on live analysis'), values: bool,
      description: l10n.t('Runs the analyzers while editing (RunAnalyzersDuringLiveAnalysis).') },
    { category: analysis, name: 'EnableNETAnalyzers', label: l10n.t('Enable .NET analyzers'), values: bool,
      description: l10n.t('Enables the code quality analyzers (CAxxxx) shipped with the .NET SDK (EnableNETAnalyzers).') },
    { category: analysis, name: 'EnforceCodeStyleInBuild', label: l10n.t('Enforce code style on build'), values: bool,
      description: l10n.t('Reports the code style rules (IDExxxx) configured as warnings or errors during the build (EnforceCodeStyleInBuild).') },
    { category: analysis, name: 'AnalysisLevel', label: l10n.t('Analysis level'),
      values: ['latest', 'latest-minimum', 'latest-recommended', 'latest-all', 'preview', 'none', '9.0', '8.0', '7.0', '6.0', '5.0'],
      description: l10n.t('Set of .NET analyzer rules enabled by default, by .NET version (AnalysisLevel).') },
    { category: analysis, name: 'AnalysisMode', label: l10n.t('Analysis mode'), values: ['Default', 'None', 'Minimum', 'Recommended', 'All'],
      description: l10n.t('Enables more or fewer .NET analyzer rules as build warnings (AnalysisMode).') },
    { category: errors, name: 'TreatWarningsAsErrors', label: l10n.t('Treat warnings as errors'), values: bool,
      description: l10n.t('Reports every warning as an error (TreatWarningsAsErrors).') },
    { category: errors, name: 'CodeAnalysisTreatWarningsAsErrors', label: l10n.t('Treat code analysis warnings as errors'), values: bool,
      description: l10n.t('Reports the code analysis warnings as errors (CodeAnalysisTreatWarningsAsErrors).') },
    { category: errors, name: 'CodeAnalysisRuleSet', label: l10n.t('Rule set'),
      description: l10n.t('Code analysis rule set (.ruleset) applied to the project (CodeAnalysisRuleSet).') }
  ];
}

/** Origin of an effective severity, as shown in the Effective column. */
function sourceLabel(source: string, file: string | null): string {
  const name = file ? path.basename(file) : '';
  switch (source) {
    case 'config': return name;
    case 'category': return l10n.t('category in {0}', name);
    case 'bulk': return l10n.t('all rules in {0}', name);
    case 'noWarn': return 'NoWarn';
    case 'warningsAsErrors': return l10n.t('warnings as errors');
    case 'warningsNotAsErrors': return 'WarningsNotAsErrors';
    case 'ruleSet': return l10n.t('rule set {0}', name);
    case 'commandLine': return l10n.t('compiler options');
    default: return l10n.t('default');
  }
}

export async function openAnalyzers(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `analyzers:${project.toLowerCase()}`;
  if (!Window.all.get(key) && !await explorer.approve(project)) return undefined;
  const name = path.basename(project, path.extname(project));
  const directory = path.dirname(project);
  let target: string | undefined;
  let scope: Configuration | undefined;
  let refresh = false;
  let catalog: Catalog | undefined;

  // Files where severities can be written: the user's config files that apply to the project, and new files next to it.
  const targets = (current: Catalog) => {
    const files = current.configs.filter(c => !c.generated).map(c => ({ path: c.path, global: c.global, exists: true }));
    for (const file of ['.editorconfig', '.globalconfig']) {
      const candidate = path.join(directory, file);
      if (!files.some(f => f.path.toLowerCase() === candidate.toLowerCase())) files.push({ path: candidate, global: file === '.globalconfig', exists: false });
    }
    return files.map(f => ({
      ...f, label: `${path.relative(path.dirname(solution), f.path) || path.basename(f.path)}${f.exists ? '' : ` ${l10n.t('(new)')}`}`
    }));
  };
  // Default target: the closest existing .editorconfig, else an existing global config, else a new .editorconfig.
  const defaultTarget = (list: ReturnType<typeof targets>) =>
    [...list].filter(f => f.exists && !f.global).sort((a, b) => b.path.length - a.path.length)[0]?.path
    ?? list.find(f => f.exists)?.path ?? path.join(directory, '.editorconfig');

  const load = async () => {
    const settings = explorer.settings(solution);
    catalog = await readCatalog(explorer, solution, project, refresh);
    refresh = false;
    const files = targets(catalog);
    if (!target || !files.some(f => f.path.toLowerCase() === target!.toLowerCase())) target = defaultTarget(files);
    const file = readTextFile(target);
    const configured = file.exists ? configuredSeverities(file.text, target, catalog.language) : {};
    const labels = severityLabels();
    const rules = catalog.assemblies.flatMap((assembly, index) => assembly.rules.map(rule => ({
      assembly: index, id: rule.id, title: rule.title, category: rule.category, helpLink: rule.helpLink, description: rule.description,
      message: rule.message, configurable: rule.configurable, enabledByDefault: rule.enabledByDefault,
      defaultSeverity: rule.enabledByDefault ? labels[rule.defaultSeverity] ?? rule.defaultSeverity : labels.none,
      effective: rule.effective, effectiveLabel: labels[rule.effective] ?? rule.effective,
      source: rule.source, sourceLabel: sourceLabel(rule.source, rule.sourceFile),
      configured: configured[rule.id.toUpperCase()] ?? null
    })));
    const { choices } = await projectChoices(solution, project, settings);
    const evaluation = await evaluateProperties(solution, project, settings, switches().map(s => s.name), scope);
    return {
      name, project, title: l10n.t('Analyzers — {0}', name), language: catalog.language,
      languageLabel: catalog.language === 'vb' ? 'Visual Basic' : 'C#', targetFramework: catalog.targetFramework,
      evaluated: configurationLabel({ configurationName: catalog.configuration, platform: catalog.platform }),
      target, targets: files, targetGlobal: files.find(f => f.path === target)?.global ?? false,
      severities: severities.filter(s => s !== 'default').map(value => ({ value, label: labels[value] })),
      assemblies: catalog.assemblies.map(a => ({
        name: a.name, version: a.version, origin: a.origin, package: a.package, packageVersion: a.packageVersion, path: a.path,
        explicit: a.explicit, analyzers: a.analyzers, generators: a.generators, rules: a.rules.length, errors: a.errors
      })),
      rules, ruleSet: catalog.ruleSet, noWarn: catalog.noWarn, warningsAsErrors: catalog.warningsAsErrors,
      scope: scope ? configurationLabel(scope) : null,
      choices: choices.map(c => ({ value: configurationLabel(c), configuration: c })),
      settings: switches().map(s => ({ ...s, value: evaluation.properties[s.name] ?? '' })),
      settingsEvaluated: configurationLabel({ configurationName: evaluation.configuration, platform: evaluation.platform })
    };
  };

  const setSeverity = async (id: string, severity: string | null) => {
    if (!catalog || !target) throw new Error(l10n.t('The analyzers are not loaded.'));
    if (severity !== null && !severities.includes(severity)) throw new Error(l10n.t('Unknown severity: {0}', severity));
    const language = catalog.language;
    const file = target;
    const global = path.basename(file).toLowerCase() === '.globalconfig';
    const written = await writeTextFile(explorer, file, (text, exists) => {
      const initial = exists ? text : global ? `is_global = true${defaultEol()}` : '';
      return setSourceValue(initial, file, language, severityKey(id), severity);
    });
    if (!written) throw new Error(l10n.t('Operation cancelled.'));
  };

  return Window.open(key, l10n.t('Analyzers — {0}', name), explorer, {
    page: 'analyzers',
    strings: {
      rules: l10n.t('Rules'), assemblies: l10n.t('Analyzer assemblies'), settings: l10n.t('Settings'),
      subtitle: l10n.t('{0} · {1} · evaluated for {2}'),
      id: l10n.t('ID'), ruleTitle: l10n.t('Title'), category: l10n.t('Category'), defaultSeverity: l10n.t('Default severity'),
      effective: l10n.t('Effective severity'), severity: l10n.t('Severity'), notSet: l10n.t('(not set)'),
      writeTo: l10n.t('Write severities to:'), searchRules: l10n.t('Search rules (ID, title, category)'), refresh: l10n.t('Refresh'),
      showAll: l10n.t('All rules'), showConfigured: l10n.t('Configured in this file'), showEnabled: l10n.t('Enabled rules'),
      show: l10n.t('Show:'), help: l10n.t('Help'), message: l10n.t('Message: {0}'), notConfigurable: l10n.t('This rule cannot be configured.'),
      ruleCount: l10n.t('{0} rules'), shownCount: l10n.t('{0} of {1} rules shown'), noRules: l10n.t('No rules match the search.'),
      name: l10n.t('Name'), version: l10n.t('Version'), origin: l10n.t('Origin'), analyzersCount: l10n.t('Analyzers'),
      generatorsCount: l10n.t('Generators'), rulesCount: l10n.t('Rules'), file: l10n.t('File'),
      addPackage: l10n.t('Add Analyzer Package...'), addFile: l10n.t('Add Analyzer Assembly...'), remove: l10n.t('Remove'),
      packageId: l10n.t('Package ID'), packageVersion: l10n.t('Version (optional, latest when empty)'),
      packageTitle: l10n.t('Add Analyzer Package'), packageRequired: l10n.t('A package ID is required.'),
      removeConfirm: l10n.t('Remove the analyzer {0} from the project?'),
      originSDK: l10n.t('.NET SDK'), originFramework: l10n.t('Framework'), originNuGet: l10n.t('NuGet package {0}'),
      originProject: l10n.t('Analyzer item'), originFile: l10n.t('Compiler option'), errors: l10n.t('Load errors: {0}'),
      configuration: l10n.t('Configuration:'), allConfigurations: l10n.t('All Configurations'),
      settingsHint: l10n.t('Values evaluated for {0}. Changes are written to the project file for the selected configuration.'),
      ruleSet: l10n.t('Rule set: {0}'), noWarn: l10n.t('Suppressed warnings (NoWarn): {0}'),
      warningsAsErrors: l10n.t('Warnings as errors: {0}'), newGlobal: l10n.t('Global analyzer config (applies to every file of the project)'),
      close: l10n.t('Close')
    },
    load,
    actions: {
      target: ({ path: file }: { path: string }) => {
        target = file;
      },
      severity: async ({ id, severity }: { id: string; severity: string | null }) => setSeverity(id, severity),
      refresh: () => {
        refresh = true;
      },
      scope: ({ value }: { value: Configuration | null }) => {
        scope = value ?? undefined;
      },
      setting: async ({ name: property, value }: { name: string; value: string | null }) => {
        if (!switches().some(s => s.name === property)) throw new Error(l10n.t('Unknown property: {0}', property));
        const result = await applyEdit(explorer, solution, { action: 'setProperty', project, property, value: value || undefined, scope });
        if (!result) throw new Error(l10n.t('Operation cancelled.'));
      },
      addPackage: async ({ id, version }: { id: string; version?: string }) => {
        if (!id?.trim()) throw new Error(l10n.t('A package ID is required.'));
        if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
        checkSaved([project]);
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Installing {0} {1}...', id.trim(), version?.trim() ?? '') },
          () => addPackage(project, id.trim(), version?.trim() || undefined));
        refresh = true;
        explorer.refresh();
      },
      addFile: async ({ file }: { file?: string } = {}) => {
        let chosen = file;
        if (!chosen) {
          const picked = await vscode.window.showOpenDialog({
            title: l10n.t('Add Analyzer Assembly'), canSelectMany: false, defaultUri: vscode.Uri.file(directory),
            filters: { [l10n.t('Analyzer assemblies')]: ['dll'] }
          });
          chosen = picked?.[0]?.fsPath;
        }
        if (!chosen) return;
        if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
        checkSaved([project]);
        await invoke(solution, { action: 'addAnalyzerFile', project, file: chosen }, explorer.settings(solution));
        refresh = true;
        explorer.refresh();
      },
      remove: async ({ path: file }: { path: string }) => {
        const result = await applyEdit(explorer, solution, { action: 'removeReference', project, kind: 'Analyzer', file });
        if (!result) throw new Error(l10n.t('Operation cancelled.'));
        refresh = true;
      },
      help: async ({ url }: { url: string }) => {
        if (/^https?:\/\//i.test(url ?? '')) await vscode.env.openExternal(vscode.Uri.parse(url));
      },
      openFile: async ({ path: file }: { path: string }) => {
        await vscode.window.showTextDocument(vscode.Uri.file(file));
      },
      close: () => CLOSE
    },
    free: ['help', 'openFile', 'close']
  });
}
