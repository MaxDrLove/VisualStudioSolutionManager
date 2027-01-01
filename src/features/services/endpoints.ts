// Endpoints Explorer (Visual Studio's View > Other Windows > Endpoints Explorer) and .http files: the endpoints of the
// ASP.NET Core projects of the current solution, found in their C# sources by the .NET helper (src/core/Endpoints.ts);
// Generate Request appends a request to <Project>.http; Send Request (CodeLens of .http files) sends the request at the
// cursor with the environment selected among those of http-client.env.json, and shows the response beside the file.
// When the REST Client extension (humao.rest-client) is installed, its own CodeLenses send the requests.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Endpoint, findEndpoints, hostAddress, httpFileOf, isWebProject, sourceFiles } from '../../core/Endpoints';
import {
  appendRequest, environmentFiles, environmentNames, environmentVariables, formatHttpResponse, hostVariable, NamedResult, parseHttpFile,
  requestAt, resolveRequest, sendHttpRequest
} from '../../core/HttpFile';
import { Evaluation } from '../../core/SolutionParser';
import { l10n } from '../../core/l10n';
import { errorText } from '../../ui';
import { isUnloaded, SolutionExplorer } from '../../views/SolutionExplorer';

const restClient = 'humao.rest-client';
const responseScheme = 'ms-http-response';

export class EndpointProjectNode extends vscode.TreeItem {
  constructor(readonly solution: string, readonly project: string, readonly evaluation: Evaluation) {
    super(path.basename(project, path.extname(project)), vscode.TreeItemCollapsibleState.Expanded);
    this.id = `endpoints\0${project}`;
    this.contextValue = 'endpointProject';
    this.iconPath = new vscode.ThemeIcon('globe');
    this.tooltip = project;
  }
}

export class EndpointNode extends vscode.TreeItem {
  constructor(readonly parent: EndpointProjectNode, readonly endpoint: Endpoint) {
    super(`${endpoint.method} ${endpoint.route}`, vscode.TreeItemCollapsibleState.None);
    this.id = `endpoints\0${parent.project}\0${endpoint.method}\0${endpoint.route}\0${endpoint.file}\0${endpoint.line}`;
    this.description = endpoint.handler;
    this.contextValue = `endpoint ${endpoint.kind}`;
    this.iconPath = new vscode.ThemeIcon(endpoint.kind === 'controller' ? 'symbol-method' : 'symbol-event');
    this.tooltip = `${endpoint.method} ${endpoint.route}\n${endpoint.handler ? `${endpoint.handler}\n` : ''}${endpoint.file}:${endpoint.line + 1}`;
    this.command = { command: 'ms.openEndpoint', title: l10n.t('Open in Editor'), arguments: [this] };
  }
}

class MessageNode extends vscode.TreeItem {
  constructor(message: string) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('warning');
  }
}

type Node = EndpointProjectNode | EndpointNode | MessageNode;

const methodOrder = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'ANY'];

export class EndpointsProvider implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  // Endpoints of each project, until its C# files are saved or the solution is reloaded.
  private readonly endpoints = new Map<string, { files: Set<string>; result: Promise<Endpoint[]> }>();
  private solution: string | undefined;

  constructor(private readonly explorer: SolutionExplorer) {}

  dispose(): void {
    this.changed.dispose();
  }

  refresh(): void {
    this.endpoints.clear();
    this.changed.fire(undefined);
  }

  /** A C# file was saved: projects compiling it list their endpoints again. */
  saved(file: string): void {
    let changed = false;
    for (const [project, entry] of this.endpoints)
      if (entry.files.has(file.toLowerCase())) {
        this.endpoints.delete(project);
        changed = true;
      }
    if (changed) this.changed.fire(undefined);
  }

  /** The current solution changed. */
  solutionChanged(): void {
    if (this.solution === this.explorer.current) return;
    this.solution = this.explorer.current;
    this.refresh();
  }

  getTreeItem(node: Node): vscode.TreeItem { return node; }

  getParent(node: Node): Node | undefined {
    return node instanceof EndpointNode ? node.parent : undefined;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (!node) {
      const solution = this.solution = this.explorer.current;
      if (!solution) return [];
      return this.projects(solution);
    }
    if (!(node instanceof EndpointProjectNode)) return [];
    let entry = this.endpoints.get(node.project);
    if (!entry) {
      const files = sourceFiles(node.evaluation);
      entry = { files: new Set(files.map(f => f.toLowerCase())), result: findEndpoints(node.solution, files) };
      this.endpoints.set(node.project, entry);
      const failed = entry;
      entry.result.catch(() => { if (this.endpoints.get(node.project) === failed) this.endpoints.delete(node.project); });
    }
    try {
      const list = await entry.result;
      return [...list].sort((a, b) => a.route.localeCompare(b.route, undefined, { sensitivity: 'base' }) ||
        methodOrder.indexOf(a.method) - methodOrder.indexOf(b.method)).map(endpoint => new EndpointNode(node, endpoint));
    } catch (error) {
      return [new MessageNode(errorText(error))];
    }
  }

  // ASP.NET Core projects of the solution, loaded and in the workspace (other projects need an approval to be evaluated).
  private async projects(solution: string): Promise<Node[]> {
    const info = await this.explorer.info(solution);
    const settings = this.explorer.settings(solution);
    const candidates = info.projects.filter(p => p.supported && p.exists && /\.csproj$/i.test(p.path) && !isUnloaded(settings, p) &&
      vscode.workspace.getWorkspaceFolder(vscode.Uri.file(p.path)));
    const evaluated = await Promise.all(candidates.map(p => this.explorer.evaluation(solution, p.path).then(e => ({ path: p.path, e }), () => undefined)));
    return evaluated.filter((p): p is { path: string; e: Evaluation } => !!p && isWebProject(p.e))
      .map(p => new EndpointProjectNode(solution, p.path, p.e));
  }
}

/** Generate Request: appends the endpoint's request to <Project>.http (created when missing) and shows it. */
async function generateRequest(node: EndpointNode): Promise<void> {
  const project = node.parent.project;
  const file = httpFileOf(project);
  const uri = vscode.Uri.file(file);
  const host = { name: hostVariable(path.basename(project, path.extname(project))), address: hostAddress(project) };
  let line: number;
  if (!fs.existsSync(file)) {
    const eol = vscode.workspace.getConfiguration('files', uri).get<string>('eol');
    const result = appendRequest('', host, node.endpoint);
    await fs.promises.writeFile(file, result.text.split('\n').join(eol === '\n' || eol === '\r\n' ? eol : os.EOL));
    line = result.line;
  } else {
    const document = await vscode.workspace.openTextDocument(uri);
    const dirty = document.isDirty;
    const result = appendRequest(document.getText(), host, node.endpoint);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, document.validateRange(new vscode.Range(0, 0, document.lineCount, 0)), result.text);
    if (!await vscode.workspace.applyEdit(edit)) throw new Error(l10n.t('{0} cannot be edited.', path.basename(file)));
    if (!dirty) await document.save();
    line = result.line;
  }
  const editor = await vscode.window.showTextDocument(uri, { preview: false });
  const position = new vscode.Position(line, 0);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/** Send Request and the environments of .http files; the responses are read-only documents beside the .http file. */
export class HttpRequests implements vscode.CodeLensProvider, vscode.TextDocumentContentProvider {
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private readonly contentChanged = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.contentChanged.event;
  // Last result of each named request (# @name), per .http file, for the request variables.
  private readonly named = new Map<string, Map<string, NamedResult>>();
  private readonly responses = new Map<string, string>();

  constructor(private readonly state: vscode.Memento) {}

  dispose(): void {
    this.lensesChanged.dispose();
    this.contentChanged.dispose();
  }

  updateLenses(): void { this.lensesChanged.fire(); }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (vscode.extensions.getExtension(restClient)) return [];
    const file = parseHttpFile(document.getText());
    const lenses = file.requests.map(request => new vscode.CodeLens(new vscode.Range(request.line, 0, request.line, 0),
      { title: l10n.t('Send Request'), command: 'ms.sendHttpRequest', arguments: [document.uri, request.line] }));
    if (lenses.length && document.uri.scheme === 'file' && environmentFiles(document.uri.fsPath).length)
      lenses.unshift(new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
        title: l10n.t('Environment: {0}', this.environment(document.uri.fsPath) ?? l10n.t('(none)')),
        command: 'ms.selectHttpEnvironment', arguments: [document.uri]
      }));
    return lenses;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.responses.get(uri.toString()) ?? '';
  }

  /** Selected environment of a .http file: the one chosen for its http-client.env.json, else the first one. */
  environment(httpFile: string): string | undefined {
    const [file] = environmentFiles(httpFile);
    if (!file) return undefined;
    let names: string[];
    try {
      names = environmentNames(httpFile);
    } catch {
      // Invalid JSON: Send Request reports it.
      return undefined;
    }
    const chosen = this.state.get<Record<string, string>>('ms.httpEnvironments', {})[file.toLowerCase()];
    return chosen !== undefined && (chosen === '' || names.includes(chosen)) ? chosen || undefined : names[0];
  }

  async selectEnvironment(uri: vscode.Uri | undefined): Promise<void> {
    const httpFile = this.httpFile(uri);
    const [file] = environmentFiles(httpFile);
    if (!file) throw new Error(l10n.t('No http-client.env.json file is in the folder of {0} or its parents.', path.basename(httpFile)));
    const current = this.environment(httpFile);
    const none = l10n.t('(none)');
    const picked = await vscode.window.showQuickPick([...environmentNames(httpFile), none].map(label => ({ label, picked: label === (current ?? none),
      description: label === (current ?? none) ? l10n.t('current') : undefined })), { title: l10n.t('Environment of {0}', path.basename(httpFile)) });
    if (!picked) return;
    const all = this.state.get<Record<string, string>>('ms.httpEnvironments', {});
    await this.state.update('ms.httpEnvironments', { ...all, [file.toLowerCase()]: picked.label === none ? '' : picked.label });
    this.lensesChanged.fire();
  }

  /** Sends the request of `line` (the cursor's by default) and shows the response. */
  async send(uri: vscode.Uri | undefined, line: number | undefined): Promise<string> {
    const httpFile = this.httpFile(uri);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(httpFile));
    const editor = vscode.window.activeTextEditor;
    const at = line ?? (editor?.document.uri.fsPath === httpFile ? editor.selection.active.line : 0);
    const file = parseHttpFile(document.getText());
    const request = requestAt(file, at);
    if (!request) throw new Error(l10n.t('No request at the cursor: requests start with a line such as GET https://localhost:5001/api.'));
    const named = this.named.get(httpFile) ?? new Map<string, NamedResult>();
    const resolved = resolveRequest(file, request, httpFile, environmentVariables(httpFile, this.environment(httpFile)), { named: name => named.get(name) });
    const response = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
      title: l10n.t('Sending {0} {1}...', resolved.method, resolved.url) }, (_, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      return sendHttpRequest(resolved, controller.signal);
    });
    if (request.name) this.named.set(httpFile, named.set(request.name, { request: resolved, response }));
    const text = [`${resolved.method} ${resolved.url}`, l10n.t('Response time: {0} ms', response.elapsed), '', formatHttpResponse(response)].join('\n');
    const target = vscode.Uri.from({ scheme: responseScheme, path: `/${l10n.t('Response')} - ${path.basename(httpFile)}`, query: httpFile });
    this.responses.set(target.toString(), text);
    this.contentChanged.fire(target);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(target),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: true });
    return text;
  }

  private httpFile(uri: vscode.Uri | undefined): string {
    const target = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!target || target.scheme !== 'file' || !/\.(http|rest)$/i.test(target.fsPath)) throw new Error(l10n.t('Open a .http file.'));
    return target.fsPath;
  }
}

/** The Endpoints Explorer tree and the requests of .http files in this session (host tests). */
export const endpointsState: { provider?: EndpointsProvider; requests?: HttpRequests } = {};

export function registerEndpoints(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const provider = new EndpointsProvider(explorer);
  const requests = new HttpRequests(context.workspaceState);
  Object.assign(endpointsState, { provider, requests });
  const view = vscode.window.createTreeView('msEndpoints', { treeDataProvider: provider, showCollapseAll: true });
  const command = (name: string, run: (...args: never[]) => unknown) =>
    vscode.commands.registerCommand(`ms.${name}`, async (...args: never[]) => {
      try {
        return await run(...args);
      } catch (error) {
        void vscode.window.showErrorMessage(`MS: ${errorText(error)}`);
      }
    });
  const updateRestClient = () => {
    void vscode.commands.executeCommand('setContext', 'ms.restClient', !!vscode.extensions.getExtension(restClient));
    requests.updateLenses();
  };
  updateRestClient();
  context.subscriptions.push(view, provider, requests,
    vscode.languages.registerCodeLensProvider({ language: 'http' }, requests),
    vscode.workspace.registerTextDocumentContentProvider(responseScheme, requests),
    vscode.extensions.onDidChange(updateRestClient),
    explorer.onDidChangeState(() => provider.solutionChanged()),
    explorer.onDidChangeTreeData(node => { if (!node) provider.refresh(); }),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (/\.cs$/i.test(document.uri.fsPath)) provider.saved(document.uri.fsPath);
      if (/[\\/]http-client\.env\.json(\.user)?$/i.test(document.uri.fsPath)) requests.updateLenses();
    }),
    command('endpointsExplorer', () => vscode.commands.executeCommand('msEndpoints.focus')),
    command('refreshEndpoints', () => provider.refresh()),
    command('openEndpoint', async (node: EndpointNode | undefined) => {
      const target = node ?? view.selection.find((n): n is EndpointNode => n instanceof EndpointNode);
      if (!target) throw new Error(l10n.t('Select an endpoint in Endpoints Explorer.'));
      const position = new vscode.Position(target.endpoint.line, target.endpoint.column);
      await vscode.window.showTextDocument(vscode.Uri.file(target.endpoint.file), { selection: new vscode.Range(position, position), preview: true });
    }),
    command('generateRequest', async (node: EndpointNode | undefined) => {
      const target = node ?? view.selection.find((n): n is EndpointNode => n instanceof EndpointNode);
      if (!target) throw new Error(l10n.t('Select an endpoint in Endpoints Explorer.'));
      await generateRequest(target);
    }),
    command('sendHttpRequest', (uri: vscode.Uri | undefined, line: number | undefined) => requests.send(uri, line)),
    command('selectHttpEnvironment', (uri: vscode.Uri | undefined) => requests.selectEnvironment(uri)));
}
