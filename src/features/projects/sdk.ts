// Project SDK Manager window: the MSBuild project SDKs of the project (<Project Sdk="...">, <Sdk Name Version />
// or <Import Sdk="..." />), the global.json that applies to its folder (sdk version, rollForward, allowPrerelease,
// msbuild-sdks; create, edit, delete), the installed .NET SDKs and the SDK actually resolved for the project folder.
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { isBundledSdk, knownSdks, rollForwardPolicies, sdkNameError, versionError } from '../../core/ProjectModel';
import { edit, openAt, ProjectContext, query, windowKey } from './common';
import { l10n } from '../../core/l10n';

interface SdkInfo {
  file: string;
  form: 'attribute' | 'element' | 'import' | 'none';
  sdks: { name: string; version: string | null; minimumVersion: string | null; line: number }[];
  globalJson: {
    path: string; version: string | null; rollForward: string | null; allowPrerelease: boolean | null;
    msbuildSdks: Record<string, string> | null; other: string[]; comments: boolean; error: string | null;
  } | null;
  defaultGlobalJson: string;
  installed: { version: string; path: string }[];
  resolved: string | null;
  resolveError: string | null;
  resolvedSdks: { name: string; version: string; path: string }[];
  msbuild: string | null;
  evaluationError: string | null;
}

interface GlobalJsonEdit {
  path: string;
  delete?: boolean;
  sdk?: { version: string | null; rollForward: string | null; allowPrerelease: boolean | null } | null;
  msbuildSdks?: Record<string, string>;
}

export async function openProjectSdks(explorer: SolutionExplorer, context: ProjectContext): Promise<Window> {
  const load = async () => {
    const info = await query<SdkInfo>(explorer, context, 'projectSdks');
    return {
      ...info, name: context.name,
      known: knownSdks.map(k => ({ name: k.name, description: k.description(), bundled: isBundledSdk(k.name) })),
      rollForward: rollForwardPolicies
    };
  };
  return Window.open(windowKey('projectSdk', context), l10n.t('Project SDKs — {0}', context.name), explorer, {
    page: 'projectSdk',
    strings: {
      title: l10n.t('Project SDKs'), projectSdks: l10n.t('MSBuild project SDKs'),
      formAttribute: l10n.t('Declared by the Sdk attribute of <Project>.'), formElement: l10n.t('Declared by <Sdk> elements.'),
      formImport: l10n.t('Imported explicitly (<Import Project="Sdk.props" Sdk="..." />): SDKs can be renamed or versioned.'),
      formNone: l10n.t('This project does not use MSBuild project SDKs (legacy project format).'),
      sdk: l10n.t('SDK'), version: l10n.t('Version'), description: l10n.t('Description'), resolvedPath: l10n.t('Resolved from'),
      other: l10n.t('Other SDK...'), otherTitle: l10n.t('MSBuild project SDK'), otherName: l10n.t('SDK name:'),
      versionHint: l10n.t('Empty: the version comes from global.json msbuild-sdks (NuGet SDKs) or the .NET SDK (bundled SDKs).'),
      addSdk: l10n.t('Add SDK'), remove: l10n.t('Remove'), applySdks: l10n.t('Apply'), reset: l10n.t('Reset'),
      duplicate: l10n.t('The SDK {0} is already listed.'),
      bundled: l10n.t('Bundled with the .NET SDK'), nuget: l10n.t('NuGet SDK'), line: l10n.t('Line {0}'),
      globalJson: l10n.t('global.json'), noGlobalJson: l10n.t('No global.json applies to this project: the latest installed .NET SDK is used.'),
      createIn: l10n.t('Create in:'), path: l10n.t('File:'), sdkVersion: l10n.t('SDK version:'), rollForward: l10n.t('Roll forward:'),
      allowPrerelease: l10n.t('Allow prerelease:'), notSet: l10n.t('(not set)'), true: l10n.t('true'), false: l10n.t('false'),
      msbuildSdks: l10n.t('msbuild-sdks (versions of NuGet project SDKs):'), addMsbuildSdk: l10n.t('Add...'), noMsbuildSdks: l10n.t('No msbuild-sdks.'),
      save: l10n.t('Save global.json'), create: l10n.t('Create global.json'), delete: l10n.t('Delete global.json'), open: l10n.t('Open'),
      deleteConfirm: l10n.t('Delete {0}?'), deleteDetail: l10n.t('The .NET SDK will be selected without it (latest installed).'),
      comments: l10n.t('This global.json contains comments: saving it rewrites the JSON without them.'),
      otherKeys: l10n.t('Other settings kept: {0}'), parseError: l10n.t('global.json cannot be read: {0}'),
      installed: l10n.t('Installed .NET SDKs'), resolved: l10n.t('Resolved'), noInstalled: l10n.t('No .NET SDK found (dotnet --list-sdks).'),
      resolvedSdk: l10n.t('.NET SDK resolved for the project folder: {0}'), resolveFailed: l10n.t('The .NET SDK cannot be resolved: {0}'),
      resolvedSdks: l10n.t('MSBuild SDKs resolved by the evaluation'), msbuild: l10n.t('MSBuild {0}'),
      evaluationError: l10n.t('Evaluation error: {0}'), saved: l10n.t('global.json saved; resolved .NET SDK: {0}'),
      deleted: l10n.t('global.json deleted; resolved .NET SDK: {0}'), applied: l10n.t('Project SDKs updated.')
    },
    load,
    actions: {
      setSdks: async ({ sdks }: { sdks: { name: string; version: string | null }[] }) => {
        const list = (sdks ?? []).map(s => ({ name: (s.name ?? '').trim(), version: (s.version ?? '').trim() || null }));
        if (!list.length) throw new Error(l10n.t('A project needs at least one SDK.'));
        for (const sdk of list) {
          const problem = sdkNameError(sdk.name) ?? versionError(sdk.version ?? '');
          if (problem) throw new Error(problem);
        }
        return edit(explorer, context, 'projectSetSdks', { sdks: list });
      },
      saveGlobalJson: async (args: GlobalJsonEdit) => {
        if (args.sdk?.version) {
          const problem = versionError(args.sdk.version);
          if (problem) throw new Error(problem);
        }
        return edit<{ path: string; resolved: string | null; deleted?: boolean }>(explorer, context, 'projectSaveGlobalJson', args, [args.path]);
      },
      open: async ({ file, line }: { file?: string; line?: number }) => openAt(file ?? context.project, line),
      close: () => CLOSE
    },
    free: ['open', 'close']
  });
}
