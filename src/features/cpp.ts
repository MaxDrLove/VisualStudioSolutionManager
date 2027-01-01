// Advanced C++: Property Manager (property sheets), filters, precompiled headers, C++ modules, build customizations, Windows SDK and toolset retargeting,
// CMake Presets editor (CMakePresets.json / CMakeUserPresets.json designer, src/features/cpp/cmakePresets.ts).
// Every window opens from the C++ project context menu ("Project Tools", Retarget Projects at the top level like
// Visual Studio) and from the Tools group of the Project Property Pages; the .NET helper side is core/Features/Cpp.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { needProject, registerFeature, registerProjectTool, Target } from './registry';
import { l10n } from '../core/l10n';
import { initDiagnostics, isCppProject, needCpp } from './cpp/common';
import { openPropertyManager } from './cpp/propertyManager';
import { openFiltersEditor } from './cpp/filters';
import { openPchDiagnostics, openPrecompiledHeaders } from './cpp/pch';
import { openModules } from './cpp/modules';
import { openBuildCustomizations, openCustomBuild } from './cpp/buildCustomizations';
import { openRetarget, openToolsets } from './cpp/retarget';
import { cmakePresetsDesigner, cmakePresetsViewType } from './cpp/cmakePresets';
import { registerTextEditor } from '../windows/editors';

/** C++ project of a command target. */
function cppProject(target: Target | undefined): Target & { project: string } {
  const project = needProject(target);
  needCpp(project.project);
  return project;
}

/** Filter path ("Source Files\Sub") of a C++ filter node, as written in .vcxproj.filters. */
function filterOf(target: Target): string | undefined {
  const node = target.node;
  return node?.kind === 'folder' && node.logical ? node.logical.replace(/\//g, '\\') : undefined;
}

export function registerCppFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  initDiagnostics(context);
  registerTextEditor(context, explorer, cmakePresetsViewType, document => cmakePresetsDesigner(document));
  // Windows serialize their own edits through explorer.busy: the commands that open them are not exclusive.
  const r = (name: string, handler: Parameters<typeof registerFeature>[3]) => registerFeature(context, explorer, name, handler, false);
  const project = (open: (explorer: SolutionExplorer, solution: string, project: string) => Promise<unknown>) =>
    async (target: Target | undefined) => {
      const t = cppProject(target);
      await open(explorer, t.solution, t.project);
    };

  r('cppPropertyManager', project(openPropertyManager));
  r('cppFilters', async target => {
    const t = cppProject(target);
    await openFiltersEditor(explorer, t.solution, t.project, filterOf(t));
  });
  r('cppPrecompiledHeaders', project(openPrecompiledHeaders));
  r('cppPchDiagnostics', project(openPchDiagnostics));
  r('cppModules', project(openModules));
  r('cppNewModule', async target => {
    const t = cppProject(target);
    const window = await openModules(explorer, t.solution, t.project);
    if (!window) return;
    await window.idle().catch(() => undefined);
    await window.send({ click: 'new-module' });
  });
  r('cppBuildCustomizations', project(openBuildCustomizations));
  r('cppCustomBuildTool', async target => {
    const t = cppProject(target);
    // A file node (or a plain target's file) selects that file; the project node opens the list.
    const file = t.node ? t.node.kind === 'file' ? t.file : undefined : t.file;
    await openCustomBuild(explorer, t.solution, t.project, file);
  });
  // Retarget Projects: a C++ project, or every C++ project of the solution.
  r('cppRetarget', async target => {
    if (!target?.solution) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    const single = target.project && isCppProject(target.project) ? target.project : undefined;
    if (target.project && !single) throw new Error(l10n.t('This command applies to C++ projects (.vcxproj).'));
    await openRetarget(explorer, target.solution, single);
  });
  r('cppToolsets', async target => {
    const cwd = target?.solution ? path.dirname(target.solution) : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    await openToolsets(explorer, cwd);
  });

  const cpp = (evaluation: { language: string }) => evaluation.language === 'cpp';
  registerProjectTool({ command: 'cppPropertyManager', label: l10n.t('Property Manager...'), applies: cpp });
  registerProjectTool({ command: 'cppFilters', label: l10n.t('Filters...'), applies: cpp });
  registerProjectTool({ command: 'cppPrecompiledHeaders', label: l10n.t('Precompiled Headers...'), applies: cpp });
  registerProjectTool({ command: 'cppPchDiagnostics', label: l10n.t('Precompiled Header Diagnostics...'), applies: cpp });
  registerProjectTool({ command: 'cppModules', label: l10n.t('C++ Modules...'), applies: cpp });
  registerProjectTool({ command: 'cppBuildCustomizations', label: l10n.t('Build Customizations...'), applies: cpp });
  registerProjectTool({ command: 'cppCustomBuildTool', label: l10n.t('Custom Build Tool...'), applies: cpp });
  registerProjectTool({ command: 'cppRetarget', label: l10n.t('Retarget Projects...'), applies: cpp });
  registerProjectTool({ command: 'cppToolsets', label: l10n.t('C++ Toolsets...'), applies: cpp });
}
