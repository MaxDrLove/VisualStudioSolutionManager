// Build Events window (Visual Studio "Build Events" page). .NET projects: pre-build and post-build command lines,
// written as Visual Studio does (<Target Name="PreBuild" BeforeTargets="PreBuildEvent"><Exec Command="..." />, or the
// PreBuildEvent/PostBuildEvent properties of legacy projects) and "Run the post-build event" (RunPostBuildEvent).
// C++ projects: PreBuildEvent, PreLinkEvent and PostBuildEvent Command/Message per configuration|platform.
// "Macros >>" lists the evaluated values of $(ProjectDir), $(TargetPath), $(Configuration)...
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { ProjectContext, edit, openAt, query, windowKey } from './common';
import { l10n } from '../../core/l10n';

interface Scope { configurationName: string; platform: string }

export async function openBuildEvents(explorer: SolutionExplorer, context: ProjectContext): Promise<Window> {
  // C++: configuration|platform whose item definitions are edited (null: the unconditioned ItemDefinitionGroup).
  let scope: Scope | null | undefined;
  const load = async () => {
    let info = await query<{ kind: 'dotnet' | 'cpp'; configurations?: Scope[] } & Record<string, unknown>>(explorer, context, 'projectBuildEvents', { scope: scope ?? null });
    if (info.kind === 'cpp' && scope === undefined) {
      // First load: the configuration of the active solution configuration, like Visual Studio's property pages.
      const active = explorer.settings(context.solution).active;
      const list = info.configurations ?? [];
      scope = list.find(c => c.configurationName === active?.configurationName && c.platform === active?.platform)
        ?? list.find(c => c.configurationName === active?.configurationName) ?? list[0] ?? null;
      if (scope) info = await query(explorer, context, 'projectBuildEvents', { scope });
    }
    return { ...info, name: context.name, scope: scope ?? null };
  };
  return Window.open(windowKey('buildEvents', context), l10n.t('Build Events — {0}', context.name), explorer, {
    page: 'buildEvents',
    strings: {
      title: l10n.t('Build Events'), pre: l10n.t('Pre-build event command line:'), post: l10n.t('Post-build event command line:'),
      preLink: l10n.t('Pre-link event command line:'), message: l10n.t('Description (Message):'), runPost: l10n.t('Run the post-build event:'),
      always: l10n.t('Always'), onBuildSuccess: l10n.t('On successful build'), onOutputUpdated: l10n.t('When the build updates the project output'),
      configuration: l10n.t('Configuration:'), allConfigurations: l10n.t('All configurations (no condition)'),
      macros: l10n.t('Macros >>'), hideMacros: l10n.t('<< Macros'), macro: l10n.t('Macro'), value: l10n.t('Value'), insert: l10n.t('Insert'),
      filter: l10n.t('Filter macros'), expanded: l10n.t('Evaluated command:'), apply: l10n.t('Apply'), reset: l10n.t('Reset'),
      customized: l10n.t('The {0} target was customized in the project file (line {1}): edit it there.'), openLine: l10n.t('Open in the project file'),
      legacy: l10n.t('Legacy project: the events are stored in the PreBuildEvent and PostBuildEvent properties.'),
      sdkHint: l10n.t('Stored as MSBuild targets (PreBuild before PreBuildEvent, PostBuild after PostBuildEvent), like Visual Studio. Leave empty to remove an event.'),
      cppHint: l10n.t('Commands run by the C++ build (cmd.exe); several lines are allowed. Leave empty to remove a command.'),
      useInBuild: l10n.t('Excluded from the build (UseInBuild=false).'),
      evaluationError: l10n.t('Macros cannot be evaluated: {0}'), applied: l10n.t('Build events updated.'), unchanged: l10n.t('No changes.')
    },
    load,
    actions: {
      scope: ({ value }: { value: Scope | null }) => { scope = value; },
      apply: async (data: Record<string, unknown>) => {
        const payload = { ...data };
        if (scope) payload.scope = scope;
        return edit(explorer, context, 'projectSetBuildEvents', payload);
      },
      open: async ({ line }: { line?: number }) => openAt(context.project, line),
      close: () => CLOSE
    },
    free: ['scope', 'open', 'close']
  });
}
