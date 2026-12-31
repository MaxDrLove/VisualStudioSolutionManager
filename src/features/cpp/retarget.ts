// Retarget Projects (Visual Studio's "Retarget Projects" dialog for a solution or a project): Windows SDK version
// ("10.0 (latest installed version)" or an installed SDK) and Platform Toolset ("No Upgrade" or an installed toolset)
// applied to the checked C++ projects; and the C++ toolsets overview (Visual Studio / Build Tools instances, MSVC
// versions, toolsets per platform, Clang) from core/Features/Cpp/CppRetarget.cs.
import * as path from 'node:path';
import { invoke } from '../../core/SolutionParser';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { cppEdit, cppRead, lower, projectName, reveal } from './common';

export interface ToolsInfo {
  instances: {
    name: string; version: string; productLine?: string | null; product?: string | null; path: string;
    vc: { version: string; path: string; platforms: Record<string, string[]> }[];
    msvc: { version: string; targets: string[] }[];
    clang?: string | null;
  }[];
  legacy: { version: string; path: string; platforms: Record<string, string[]> }[];
  toolsets: { name: string; label: string; platforms: string[] }[];
  preferred: Record<string, unknown>;
  sdks: string[];
}

export interface RetargetInfo {
  projects: {
    path: string; name: string; exists: boolean; error?: string;
    windowsTargetPlatformVersion?: string[]; toolsets?: Record<string, string | null>; platforms?: string[];
  }[];
  sdks: string[];
}

let tools: Promise<ToolsInfo> | undefined;

/** Installed C++ tools (cached: scanning every instance takes a moment); `refresh` scans again. */
export function toolsInfo(cwd: string, refresh = false): Promise<ToolsInfo> {
  if (refresh || !tools) {
    tools = invoke<ToolsInfo>(path.join(cwd, '_'), { action: 'cppToolsInfo' });
    tools.catch(() => { tools = undefined; });
  }
  return tools;
}

const toolsStrings = () => ({
  toolsetsTitle: l10n.t('C++ Toolsets'), instances: l10n.t('Visual Studio Instances'), toolsets: l10n.t('Platform Toolsets'),
  msvc: l10n.t('MSVC Compilers'), sdks: l10n.t('Windows SDKs'), clang: l10n.t('Clang (ClangCL)'), notInstalled: l10n.t('Not installed'),
  version: l10n.t('Version'), path: l10n.t('Path'), platforms: l10n.t('Platforms'), targets: l10n.t('Targets'), legacy: l10n.t('Visual Studio 2015 and older'),
  vcTargets: l10n.t('VC targets {0}', '{0}'), none: l10n.t('(none)'), toolset: l10n.t('Platform Toolset'), preferred: l10n.t('Default for new projects: {0}', '{0}'),
  refreshTools: l10n.t('Scan Again')
});

export async function openRetarget(explorer: SolutionExplorer, solution: string, project?: string): Promise<Window | undefined> {
  const key = `cppRetarget:${lower(solution)}|${project ? lower(project) : '*'}`;
  const existing = reveal(key);
  if (existing) return existing;
  if (project && !await explorer.approve(project)) return undefined;
  const cwd = path.dirname(solution);
  const title = l10n.t('Retarget Projects');
  const apply = async ({ projects, sdk, toolset }: { projects: string[]; sdk?: string | null; toolset?: string | null }) => {
    if (!projects.length || !sdk && !toolset) return [];
    const result = await cppEdit<{ success: true; projects: string[] }>(explorer, solution, 'cppRetarget', undefined, { projects, sdk, toolset },
      projects, l10n.t('Retargeting projects...'));
    return result.projects;
  };
  return Window.open(key, project ? l10n.t('Retarget Projects - {0}', projectName(project)) : title, explorer, {
    page: 'cppRetarget',
    strings: {
      title, subtitle: project ? projectName(project) : path.basename(solution),
      intro: l10n.t('Select the Windows SDK version and the Platform Toolset of the checked C++ projects. Projects are modified in place.'),
      sdk: l10n.t('Windows SDK Version'), latest: l10n.t('10.0 (latest installed version)'),
      noUpgrade: l10n.t('No Upgrade'), noChange: l10n.t('No Change'), projects: l10n.t('Projects'), project: l10n.t('Project'),
      currentSdk: l10n.t('Current SDK'), currentToolset: l10n.t('Current Toolset'), notFound: l10n.t('(not found)'), default: l10n.t('(default)'),
      selectAll: l10n.t('Select All'), selectNone: l10n.t('Clear'), toolsetsButton: l10n.t('C++ Toolsets...'),
      toolsetMissing: l10n.t('not installed'), retargeted: l10n.t('{0} project(s) retargeted.', '{0}'),
      nothing: l10n.t('No C++ project in the solution.'), loadingTools: l10n.t('Scanning the installed toolsets...'),
      ...toolsStrings()
    },
    load: async () => {
      const [info, installed] = await Promise.all([
        cppRead<RetargetInfo>(explorer, solution, 'cppRetargetInfo', undefined, project ? { projects: [project] } : {}),
        toolsInfo(cwd).catch(() => undefined)
      ]);
      return { ...info, tools: installed ?? null };
    },
    actions: {
      apply,
      ok: async (data: { projects: string[]; sdk?: string | null; toolset?: string | null }) => {
        await apply(data);
        return CLOSE;
      },
      cancel: () => CLOSE,
      refreshTools: async () => {
        await toolsInfo(cwd, true);
      },
      toolsets: async () => {
        await openToolsets(explorer, cwd);
      }
    },
    free: ['cancel', 'refreshTools', 'toolsets']
  });
}

/** C++ toolsets overview (also opened from Retarget Projects). */
export async function openToolsets(explorer: SolutionExplorer, cwd: string): Promise<Window | undefined> {
  const key = 'cppToolsets';
  const existing = reveal(key);
  if (existing) return existing;
  return Window.open(key, l10n.t('C++ Toolsets'), explorer, {
    page: 'cppToolsets',
    strings: toolsStrings(),
    load: async () => ({ tools: await toolsInfo(cwd) }),
    actions: {
      refreshTools: async () => {
        await toolsInfo(cwd, true);
      }
    },
    free: ['refreshTools']
  });
}
