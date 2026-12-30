// Extension points shared by the feature areas (src/features/*.ts):
// - registerFeature: commands that accept a Solution Explorer node or a plain target { solution, project, file },
//   so windows, other commands and tests can open them without a tree node;
// - registerProjectTool: tools listed in the "Tools" group of the Project Property Pages.
import * as vscode from 'vscode';
import { Evaluation } from '../core/SolutionParser';
import { currentSolution, errorText } from '../ui';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { l10n } from '../core/l10n';

/** What a feature command applies to. `node` is set when the command comes from the tree. */
export interface Target {
  solution: string;
  /** Project file (.csproj, .vcxproj...), when the command applies to a project or one of its items. */
  project?: string;
  /** File or folder of the selected item, when any. */
  file?: string;
  node?: SolutionNode;
}

export type FeatureHandler = (target: Target | undefined, nodes: SolutionNode[]) => Promise<unknown> | unknown;

const isTarget = (value: unknown): value is Target =>
  !!value && typeof value === 'object' && !(value instanceof SolutionNode) && typeof (value as Target).solution === 'string';

/** Target of a tree node: its solution, its project (projects and their items) and its file or folder. */
export function targetOf(node: SolutionNode): Target {
  return { solution: node.solution, project: node.project?.path, file: node.file ?? node.folder, node };
}

/**
 * Registers `drlove.<name>`. The handler receives a Target built from the tree node (context menus, keybindings use the
 * selection) or the Target passed as first argument (windows, other commands, tests), and the selected nodes.
 * Without either, the target is the current solution (or undefined when no solution is open).
 * Exclusive commands are serialized through explorer.busy; thrown errors are shown as error notifications.
 */
export function registerFeature(context: vscode.ExtensionContext, explorer: SolutionExplorer, name: string, handler: FeatureHandler,
  exclusive = true): void {
  context.subscriptions.push(vscode.commands.registerCommand(`drlove.${name}`, async (arg?: unknown, all?: unknown) => {
    const selected = explorer.view?.selection ?? [];
    const node = arg instanceof SolutionNode ? arg : arg === undefined ? selected[0] : undefined;
    const nodes = Array.isArray(all) && all.length && all.every(n => n instanceof SolutionNode) ? all as SolutionNode[]
      : node ? (arg === undefined ? [...selected] : [node]) : [];
    if (exclusive && explorer.busy) return vscode.window.showWarningMessage(l10n.t('A Dr.Love operation is already running.'));
    if (exclusive) explorer.busy = true;
    try {
      let target = isTarget(arg) ? arg : node ? targetOf(node) : undefined;
      if (!target && (await explorer.solutions()).length) target = { solution: await currentSolution(explorer) };
      if (target?.solution) explorer.current = target.solution;
      return await handler(target, nodes);
    } catch (error) {
      void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
    } finally {
      if (exclusive) explorer.busy = false;
    }
  }));
}

/** Returns the target's project, or throws when the command needs a project and none was given. */
export function needProject(target: Target | undefined): Target & { project: string } {
  if (!target?.project) throw new Error(l10n.t('Select a project in Solution Explorer.'));
  return target as Target & { project: string };
}

/** A tool shown in the "Tools" group of the Project Property Pages. */
export interface ProjectTool {
  /** Command id without the "drlove." prefix; it is executed with the Target { solution, project }. */
  command: string;
  /** Localized label (l10n.t), Visual Studio wording, ending with "..." when it opens a window. */
  label: string;
  /** Whether the tool applies to a project, from its evaluation (language, SDK style, properties...). */
  applies: (evaluation: Evaluation) => boolean;
}

export const projectTools: ProjectTool[] = [];

export function registerProjectTool(tool: ProjectTool): void {
  projectTools.push(tool);
}
