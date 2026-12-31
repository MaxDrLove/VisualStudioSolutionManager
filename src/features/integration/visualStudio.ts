// Open in Visual Studio (Windows): the solution, or the selected files with devenv /Edit, in an installed Visual Studio
// 2026, 2022 or 2019 IDE. When several are installed, a quick pick lists them with the one used last first.
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { devenvArguments, opensSlnx, VisualStudio, visualStudioInstallations } from '../../core/BuildSystems';
import { l10n } from '../../core/l10n';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { registerFeature } from '../registry';

const lastUsed = 'drlove.visualStudioInstance';

// Tree items opened as files (devenv /Edit); any other item opens its solution.
const fileKinds = ['file', 'solutionFile', 'extraFile'];

/** Starts devenv.exe detached from the extension host: Visual Studio keeps running when VS Code closes. */
function launch(devenv: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(devenv, args, { cwd, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export function registerVisualStudio(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  // The IDE to use: the only one installed, else the user's choice (the one used last in this workspace comes first).
  const instance = async (): Promise<VisualStudio | undefined> => {
    if (process.platform !== 'win32') throw new Error(l10n.t('Visual Studio runs on Windows only.'));
    const ides = (await visualStudioInstallations()).filter(vs => vs.devenv);
    if (!ides.length) throw new Error(l10n.t('Visual Studio was not found. Install Visual Studio 2026, 2022 or 2019 (the Build Tools do not include the IDE).'));
    if (ides.length === 1) return ides[0];
    const last = context.workspaceState.get<string>(lastUsed);
    const ordered = [...ides].sort((a, b) => Number(b.path === last) - Number(a.path === last));
    const picked = await vscode.window.showQuickPick(ordered.map(vs => ({ label: vs.name, description: vs.version, detail: vs.devenv, vs })),
      { title: l10n.t('Open in Visual Studio') });
    if (!picked) return undefined;
    await context.workspaceState.update(lastUsed, picked.vs.path);
    return picked.vs;
  };

  const open = async (files: string[], solution: string) => {
    const vs = await instance();
    if (!vs) return;
    const targets = files.length ? files : [solution];
    if (!files.length && /\.slnx$/i.test(solution) && !opensSlnx(vs.version))
      throw new Error(l10n.t('{0} cannot open .slnx solutions: Visual Studio 2022 17.13 or later is required.', vs.name));
    await launch(vs.devenv!, devenvArguments(targets), path.dirname(targets[0]));
    vscode.window.setStatusBarMessage(l10n.t('Opening {0} in {1}...', targets.map(file => path.basename(file)).join(', '), vs.name), 5000);
  };

  // Context menu: the selected files with /Edit; a solution, project or any other item opens the solution.
  registerFeature(context, explorer, 'openInVisualStudio', async (target, nodes) => {
    if (!target) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    const selected = nodes.length ? nodes : target.node ? [target.node] : [];
    const files = selected.filter(n => fileKinds.includes(n.kind) && n.file && !n.flags.includes('missing')).map(n => n.file!);
    await open(selected.length && files.length === selected.length ? files : [], target.solution);
  }, false);

  // Title bar and Command Palette: the solution of the selected item (or the current one), whatever item is selected.
  registerFeature(context, explorer, 'openSolutionInVisualStudio', async target => {
    if (!target) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    await open([], target.solution);
  }, false);
}
