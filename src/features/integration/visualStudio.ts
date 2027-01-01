// Open in Visual Studio (Windows): the solution, or the selected files with devenv /Edit, in an installed Visual Studio
// 2026, 2022 or 2019 IDE. When several are installed, a quick pick lists them with the one used last first.
// Also the Developer Command Prompt and Developer PowerShell of an installation, in the folder of the selected item.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { developerShell, devenvArguments, opensSlnx, VisualStudio, visualStudioInstallations } from '../../core/BuildSystems';
import { l10n } from '../../core/l10n';
import { nodeDirectory } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { registerFeature, Target } from '../registry';

const lastUsed = 'ms.visualStudioInstance';
const lastShell = 'ms.developerShellInstance';

// Tree items opened as files (devenv /Edit); any other item opens its solution.
const fileKinds = ['file', 'solutionFile', 'extraFile', 'fsFile'];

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

  // Developer Command Prompt / Developer PowerShell in the folder of the selected item (the solution's folder from the
  // Command Palette), with the build tools of the active solution platform, like Visual Studio's Tools > Command Line.
  // Build Tools installations count too; the installation used last in this workspace is proposed first.
  const developer = async (kind: 'cmd' | 'powershell', target: Target | undefined) => {
    if (process.platform !== 'win32') throw new Error(l10n.t('Developer command prompts are available on Windows only.'));
    if (!target) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    const all = await visualStudioInstallations();
    const required = kind === 'cmd' ? 'VsDevCmd.bat' : 'Microsoft.VisualStudio.DevShell.dll';
    const installations = all.filter(vs => fs.existsSync(path.join(vs.path, 'Common7', 'Tools', required)));
    if (!installations.length) throw new Error(kind === 'cmd'
      ? l10n.t('Visual Studio or the Visual Studio Build Tools were not found.')
      : l10n.t('The Developer PowerShell needs Visual Studio 2019 or later, or its Build Tools.'));
    const last = context.workspaceState.get<string>(lastShell);
    let vs = installations.length === 1 ? installations[0] : undefined;
    if (!vs) {
      const ordered = [...installations].sort((a, b) => Number(b.path === last) - Number(a.path === last));
      const picked = await vscode.window.showQuickPick(ordered.map(item => ({ label: item.name, description: item.version, detail: item.path, vs: item })),
        { title: kind === 'cmd' ? l10n.t('Developer Command Prompt') : l10n.t('Developer PowerShell') });
      if (!picked) return;
      vs = picked.vs;
      await context.workspaceState.update(lastShell, vs.path);
    }
    let platform: string | undefined;
    try {
      platform = (explorer.settings(target.solution).active ?? (await explorer.info(target.solution)).active)?.platform;
    } catch { /* the processor's architecture */ }
    const shell = developerShell(kind, vs, platform);
    const cwd = target.node ? nodeDirectory(target.node) : path.dirname(target.solution);
    vscode.window.createTerminal({
      name: shell.name, shellPath: shell.shellPath, shellArgs: shell.shellArgs, env: shell.env, cwd,
      iconPath: new vscode.ThemeIcon(kind === 'cmd' ? 'terminal-cmd' : 'terminal-powershell')
    }).show();
  };
  registerFeature(context, explorer, 'openDeveloperCommandPrompt', target => developer('cmd', target), false);
  registerFeature(context, explorer, 'openDeveloperPowerShell', target => developer('powershell', target), false);
}
