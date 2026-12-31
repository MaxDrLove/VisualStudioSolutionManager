// Target Framework Manager window: the target frameworks of an SDK-style .NET project (TargetFramework or
// TargetFrameworks), checked in a list of the frameworks the installed SDK supports with their status (targeting pack
// installed, downloaded at restore, workload missing, newer SDK required, out of support), OS-specific frameworks
// (net9.0-windows10.0.19041.0...) and warnings about elements conditioned on frameworks that are no longer targeted.
// Apply rewrites the declaration in place (core Frameworks.Set), switching between TargetFramework and TargetFrameworks.
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import {
  compareFrameworks, composeFramework, frameworkGroup, frameworkProperty, frameworksError, frameworkSupport, isCommonFramework, isEndOfLife,
  normalizeFrameworks, parseFramework
} from '../../core/ProjectModel';
import { edit, openAt, ProjectContext, query, windowKey } from './common';
import { CLOSE } from '../../windows/Window';
import { l10n } from '../../core/l10n';

interface FrameworksInfo {
  file: string;
  declarations: { name: string; value: string; condition: string | null; line: number; primary: boolean }[];
  property: string | null;
  inherited: boolean;
  evaluated: string[];
  displayed: string | null;
  conditioned: { element: string; name: string | null; condition: string; line: number; frameworks: string[] }[];
  supported: { alias: string; displayName: string; identifier: string; version: string }[];
  packs: { framework: string; reference: string; name: string; version: string; installed: boolean }[];
  platforms: { name: string; displayName: string; installed: boolean }[];
  windowsVersions: { version: string; minimumNet: string }[];
  referenceAssemblies: string[];
  sdk: { version: string | null; maximum: string | null; minimumSupported: string | null; resolved: string | null; error: string | null;
    installed: { version: string; path: string }[] };
  error: string | null;
}

export async function openTargetFrameworks(explorer: SolutionExplorer, context: ProjectContext): Promise<Window> {
  // Monikers added in the window (OS-specific, custom): listed with the supported ones until the window closes.
  const added: string[] = [];
  const load = async () => {
    const info = await query<FrameworksInfo>(explorer, context, 'projectFrameworks');
    const facts = {
      maximum: info.sdk.maximum, minimumSupported: info.sdk.minimumSupported, packs: info.packs,
      platforms: info.platforms, referenceAssemblies: info.referenceAssemblies
    };
    const monikers = normalizeFrameworks([...info.supported.map(s => s.alias), ...info.evaluated, ...added]).sort(compareFrameworks);
    const row = (moniker: string) => ({
      moniker, label: info.supported.find(s => s.alias.toLowerCase() === moniker.toLowerCase())?.displayName ?? moniker,
      group: frameworkGroup(moniker), common: isCommonFramework(moniker) || added.some(a => a.toLowerCase() === moniker.toLowerCase()),
      eol: isEndOfLife(moniker, facts), ...frameworkSupport(moniker, facts)
    });
    const net = (moniker: string) => parseFramework(moniker);
    return {
      name: context.name, file: info.file, property: info.property, inherited: info.inherited, declarations: info.declarations,
      current: info.evaluated, displayed: info.displayed, conditioned: info.conditioned,
      rows: monikers.map(row),
      // .NET 5+ versions that accept an OS part (net9.0-windows...).
      bases: monikers.filter(m => net(m)?.family === 'net' && !net(m)?.platform && Number.parseFloat(net(m)!.version) >= 5),
      platforms: info.platforms, windowsVersions: info.windowsVersions, sdk: info.sdk, error: info.error
    };
  };

  return Window.open(windowKey('targetFrameworks', context), l10n.t('Target Frameworks — {0}', context.name), explorer, {
    page: 'projectFrameworks',
    strings: {
      title: l10n.t('Target Frameworks'), sdk: l10n.t('.NET SDK {0} (resolved for this project folder), targets up to .NET {1}'),
      noSdk: l10n.t('No .NET SDK was resolved for this folder: {0}'), installedSdks: l10n.t('Installed SDKs: {0}'),
      search: l10n.t('Search frameworks'), empty: l10n.t('No target framework matches.'),
      showAll: l10n.t('Show all versions (.NET Core, .NET Standard 1.x, older .NET Framework)'),
      framework: l10n.t('Target framework'), description: l10n.t('Name'), status: l10n.t('Status'), details: l10n.t('Details'),
      installed: l10n.t('Installed'), restore: l10n.t('Restore'), workload: l10n.t('Workload missing'), unsupported: l10n.t('Not supported'),
      eol: l10n.t('Out of support'), eolDetail: l10n.t('This .NET version is out of support (the SDK reports warning NETSDK1138).'),
      selected: l10n.t('Selected target frameworks (in order):'), none: l10n.t('No target framework selected.'),
      moveUp: l10n.t('Move up'), remove: l10n.t('Remove'), preview: l10n.t('Project file after Apply:'),
      multi: l10n.t('Several frameworks: the project uses TargetFrameworks (multi-targeting).'),
      single: l10n.t('One framework: the project uses TargetFramework.'),
      osTitle: l10n.t('Add an OS-specific target framework'), osBase: l10n.t('.NET version:'), osPlatform: l10n.t('Platform:'),
      osVersion: l10n.t('Platform version:'), osAny: l10n.t('(none)'), add: l10n.t('Add'),
      customTitle: l10n.t('Other target framework moniker:'), customPlaceholder: l10n.t('e.g. net8.0-browser'),
      declarations: l10n.t('Declarations in the project file'), line: l10n.t('Line {0}'), conditionLabel: l10n.t('Condition: {0}'),
      inherited: l10n.t('The target frameworks come from an imported file (Directory.Build.props...): Apply declares them in the project file.'),
      conditionedTitle: l10n.t('Elements conditioned on the target framework'),
      orphaned: l10n.t('Applies only to {0}, which will no longer be targeted.'), mentions: l10n.t('Applies to {0}.'),
      displayed: l10n.t('Displayed target framework: {0}'), displayedRemoved: l10n.t('The displayed target framework {0} is removed: the tree will show the first framework.'),
      apply: l10n.t('Apply'), reset: l10n.t('Reset'), unsupportedWarning: l10n.t('{0}: {1}'), evaluationError: l10n.t('Evaluation error: {0}'),
      group: l10n.t('Group'), unchanged: l10n.t('No changes.'), applied: l10n.t('Target frameworks updated.')
    },
    load,
    actions: {
      // Adds an OS-specific or custom moniker to the list (checked by the page); returns the normalized moniker.
      add: ({ base, platform, version, moniker }: { base?: string; platform?: string; version?: string; moniker?: string }) => {
        const value = moniker !== undefined ? moniker.trim() : composeFramework(base ?? '', platform || undefined, version || undefined);
        if (!parseFramework(value)) throw new Error(l10n.t('"{0}" is not a valid target framework moniker.', value));
        if (!added.some(a => a.toLowerCase() === value.toLowerCase())) added.push(value);
        return value;
      },
      apply: async ({ frameworks }: { frameworks: string[] }) => {
        const values = normalizeFrameworks(frameworks ?? []);
        const problem = frameworksError(values);
        if (problem) throw new Error(problem);
        const result = await edit<{ frameworks: string[]; property: string }>(explorer, context, 'projectSetFrameworks',
          { frameworks: values, property: frameworkProperty(values) });
        // The framework displayed in the tree (Settings.frameworks) must still be targeted.
        const settings = explorer.settings(context.solution);
        const displayed = settings.frameworks?.[context.project];
        if (displayed && !values.some(v => v.toLowerCase() === displayed.toLowerCase())) {
          const next = { ...settings.frameworks };
          delete next[context.project];
          await explorer.configure(context.solution, { ...settings, frameworks: next });
        }
        return result;
      },
      open: async ({ line }: { line?: number }) => openAt(context.project, line),
      close: () => CLOSE
    },
    free: ['open', 'close']
  });
}
