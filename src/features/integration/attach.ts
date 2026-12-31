// Attach to Process (Ctrl+Alt+P in Visual Studio) and Reattach to Process (Shift+Alt+P): pick a running process; its
// code type is detected from the modules it loaded (.NET, .NET Framework or native), like Visual Studio's "Automatic"
// code type, and the C# or C/C++ debugger attaches to it.
import * as vscode from 'vscode';
import { debuggerExtension } from '../../core/Launch';
import { l10n } from '../../core/l10n';
import { attachConfiguration, CodeType, detectCodeType, listProcesses, ProcessEntry, processProgram } from '../../core/Processes';

const lastAttached = 'drlove.lastAttachedProcess';

/** Arguments of drlove.attachToProcess for scripts and tests: the process (skips the list) and its code type (skips detection). */
interface AttachArguments { processId?: number; type?: CodeType }

const codeTypes = (): { label: string; type: CodeType }[] => [
  { label: l10n.t('Managed (.NET Core, .NET 5+) code'), type: 'coreclr' },
  ...process.platform === 'win32' ? [{ label: l10n.t('Managed (.NET Framework 4.x) code'), type: 'clr' as const }] : [],
  { label: l10n.t('Native code'), type: 'native' }
];

export function registerAttach(context: vscode.ExtensionContext): void {
  // Checks that the debugger extension is installed (offers to install it) and attaches.
  const attach = async (entry: ProcessEntry, type: CodeType): Promise<vscode.DebugSession | undefined> => {
    const extension = debuggerExtension(type === 'native' ? 'cpp' : 'cs');
    if (!vscode.extensions.getExtension(extension.id)) {
      const install = l10n.t('Install Extension');
      if (await vscode.window.showWarningMessage(l10n.t('Attaching to {0} requires the {1} extension.', entry.name, extension.label), { modal: true }, install) === install)
        await vscode.commands.executeCommand('workbench.extensions.installExtension', extension.id);
      return undefined;
    }
    const program = type === 'native' && process.platform !== 'win32' ? await processProgram(entry.pid) : undefined;
    const configuration = attachConfiguration(entry, type, process.platform, program);
    let session: vscode.DebugSession | undefined;
    const started = vscode.debug.onDidStartDebugSession(s => {
      if (s.configuration.processId === configuration.processId && s.type === configuration.type) session = s;
    });
    try {
      if (!await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], configuration as vscode.DebugConfiguration))
        throw new Error(l10n.t('Unable to attach the debugger to {0} ({1}).', entry.name, entry.pid));
    } finally {
      started.dispose();
    }
    await context.workspaceState.update(lastAttached, { name: entry.name, type });
    return session;
  };

  context.subscriptions.push(vscode.commands.registerCommand('drlove.attachToProcess', async (args?: AttachArguments) => {
    try {
      let entry: ProcessEntry | undefined;
      if (typeof args?.processId === 'number') {
        entry = (await listProcesses()).find(p => p.pid === args.processId);
        if (!entry) throw new Error(l10n.t('Process {0} is not running.', args.processId));
      } else {
        type Item = vscode.QuickPickItem & { entry: ProcessEntry };
        const items = listProcesses().then(list => list.filter(p => p.pid !== process.pid).map((p): Item => ({
          label: p.name, description: `PID ${p.pid}`, detail: p.command, entry: p
        })));
        const picked = await vscode.window.showQuickPick<Item>(items,
          { title: l10n.t('Attach to Process'), placeHolder: l10n.t('Process name or PID'), matchOnDescription: true, matchOnDetail: true });
        entry = picked?.entry;
      }
      if (!entry) return undefined;
      let type = args?.type ?? await detectCodeType(entry.pid);
      if (!type) {
        type = (await vscode.window.showQuickPick(codeTypes(), { title: l10n.t('Attach to {0}: Code Type', entry.name) }))?.type;
        if (!type) return undefined;
      }
      return await attach(entry, type);
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }));

  // Attaches again to a process with the name and code type of the last one (a new instance after a restart).
  context.subscriptions.push(vscode.commands.registerCommand('drlove.reattachToProcess', async () => {
    try {
      const last = context.workspaceState.get<{ name: string; type: CodeType }>(lastAttached);
      if (!last) return await vscode.commands.executeCommand('drlove.attachToProcess');
      const matches = (await listProcesses()).filter(p => p.name.toLowerCase() === last.name.toLowerCase() && p.pid !== process.pid);
      if (!matches.length) throw new Error(l10n.t('No process named {0} is running.', last.name));
      const entry = matches.length === 1 ? matches[0] : (await vscode.window.showQuickPick(matches.map(p => ({
        label: p.name, description: `PID ${p.pid}`, detail: p.command, entry: p
      })), { title: l10n.t('Reattach to Process') }))?.entry;
      return entry ? await attach(entry, last.type) : undefined;
    } catch (error) {
      void vscode.window.showErrorMessage(`MS: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }));
}
