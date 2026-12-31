import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { l10n } from './l10n';

export interface Configuration {
  configurationName: string;
  platform: string;
}

export interface StartupEntry {
  project: string;
  action: 'start' | 'run';
}

export interface Settings {
  active?: Configuration;
  frameworks?: Record<string, string>;
  startup?: StartupEntry[];
  profiles?: Record<string, string>;
  unloaded?: string[];
  loaded?: string[];
}

export interface ProjectInfo {
  name: string;
  path: string;
  folder: string | null;
  supported: boolean;
  exists: boolean;
  filtered: boolean;
  build: boolean;
  deploy: boolean;
  mapping: Configuration;
  dependencies: string[];
}

export interface FolderInfo {
  name: string;
  path: string;
  parent: string | null;
  files: string[];
}

export interface SolutionInfo {
  path: string;
  filter: string | null;
  active: Configuration;
  buildTypes: string[];
  platforms: string[];
  folders: FolderInfo[];
  projects: ProjectInfo[];
}

export interface ProjectFile {
  path: string;
  logicalPath: string;
  kind: string;
  exists: boolean;
  link: boolean;
  metadata: Record<string, string>;
}

export interface Reference {
  kind: string;
  name: string;
  path: string | null;
  version: string | null;
  exists: boolean;
  implicit: boolean;
}

export interface Issue {
  severity: 'error' | 'warning';
  message: string;
  file: string | null;
}

export interface Evaluation {
  configuration: string;
  platform: string;
  targetFramework: string;
  targetFrameworks: string[];
  choices: Configuration[];
  executable: boolean;
  targetPath: string;
  engine: 'msbuild' | 'native' | 'folder';
  language: 'cs' | 'vb' | 'fs' | 'cpp' | 'shared' | 'other';
  sdkStyle: boolean;
  properties: Record<string, string>;
  definitions: Record<string, Record<string, string>>;
  files: ProjectFile[];
  filters: string[];
  extra: string[];
  references: Reference[];
  packages: { name: string; version: string; type: string; dependencies: string[] }[];
  issues: Issue[];
  vcpkg: string | null;
  vcpkgDependencies: string[];
  /** Custom item types declared by the project (AvailableItemName), offered as extra Build Actions. */
  itemTypes?: string[];
}

export interface ConfigurationTable {
  buildTypes: string[];
  platforms: string[];
  projects: {
    name: string;
    path: string;
    rows: { solution: Configuration; project: Configuration; build: boolean; deploy: boolean }[];
  }[];
}

export interface Edit {
  action: string;
  project?: string;
  folder?: string;
  file?: string;
  files?: string[];
  projects?: string[];
  name?: string;
  mapping?: Configuration;
  scope?: Configuration;
  link?: string;
  value?: string;
  property?: string;
  source?: string;
  flag?: boolean;
  deploy?: boolean;
  destination?: string;
  target?: string;
  item?: string;
  metadata?: string;
  kind?: string;
}

const host = path.join(__dirname, 'host', 'SolutionManager.dll');
// DRLOVE_L10N: translation bundle of the VS Code display language, used by the helper for its own messages.
const environment = () => ({
  ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', ...l10n.bundleFile ? { DRLOVE_L10N: l10n.bundleFile } : {}
});

// Long-lived .NET helper process (core/) reused across requests. Protocol: one JSON request per stdin line,
// one JSON reply per stdout line, matched by `id`; replies carry either `result` or `error`.
class Server {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private next = 1;
  private errors = '';
  alive = true;

  constructor(root: string) {
    this.child = spawn('dotnet', [host, '--server', root], { cwd: path.dirname(host), windowsHide: true, env: environment() });
    createInterface({ input: this.child.stdout }).on('line', line => {
      let reply: { id: number; result?: unknown; error?: string };
      try { reply = JSON.parse(line); } catch { return; }
      const entry = this.pending.get(reply.id);
      if (!entry) return;
      this.pending.delete(reply.id);
      clearTimeout(entry.timer);
      if (reply.error !== undefined) entry.reject(new Error(reply.error));
      else entry.resolve(reply.result);
      this.hold();
    });
    this.child.stderr.on('data', chunk => { this.errors = (this.errors + chunk).slice(-4000); });
    this.child.stdin.on('error', () => undefined);
    const stop = (reason: string) => {
      this.alive = false;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${l10n.t('.NET helper process stopped ({0}).', reason)} ${this.errors.trim()}`.trim()));
      }
      this.pending.clear();
    };
    this.child.on('error', error => stop(error.message));
    this.child.on('exit', code => stop(l10n.t('code {0}', String(code))));
    this.hold();
  }

  // Keep Node alive only while requests are pending.
  private hold(): void {
    const streams = [this.child.stdin, this.child.stdout, this.child.stderr] as unknown as { ref(): void; unref(): void }[];
    if (this.pending.size) {
      this.child.ref();
      for (const stream of streams) stream.ref?.();
    } else {
      this.child.unref();
      for (const stream of streams) stream.unref?.();
    }
  }

  request<T>(payload: object, timeout = 300000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.alive) return reject(new Error(l10n.t('.NET helper process stopped.')));
      const id = this.next++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(l10n.t('The .NET helper process did not respond in time.')));
        this.dispose();
      }, timeout);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.hold();
      this.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    });
  }

  dispose(): void {
    this.alive = false;
    this.child.stdin.end();
    setTimeout(() => this.child.kill(), 2000).unref();
  }
}

const servers = new Map<string, Server>();

// One helper per solution directory (nearest existing ancestor); a dead helper is replaced on the next request.
function server(solution: string): Server {
  let directory = path.dirname(solution);
  while (!existsSync(directory) && path.dirname(directory) !== directory) directory = path.dirname(directory);
  const key = process.platform === 'win32' ? directory.toLowerCase() : directory;
  let current = servers.get(key);
  if (!current?.alive) {
    current = new Server(directory);
    servers.set(key, current);
  }
  return current;
}

export function shutdown(): void {
  for (const entry of servers.values()) entry.dispose();
  servers.clear();
}

export function invoke<T>(solution: string, request: Edit | { action: string; [key: string]: unknown }, settings?: Settings): Promise<T> {
  return server(solution).request<T>({ solution, settings, ...request });
}

export function parseSolution(solution: string, settings?: Settings): Promise<SolutionInfo> {
  return invoke(solution, { action: 'read' }, settings);
}

export function evaluateProject(solution: string, project: string, settings?: Settings, showAll = false): Promise<Evaluation> {
  return invoke(solution, { action: 'evaluate', project, flag: showAll }, settings);
}

// Evaluates extra properties, optionally for an explicit project configuration.
export function evaluateProperties(solution: string, project: string, settings: Settings | undefined, properties: string[],
  scope?: Configuration): Promise<Evaluation> {
  return invoke(solution, { action: 'evaluate', project, property: properties.join(';'), scope }, settings);
}

export function projectChoices(solution: string, project: string, settings: Settings): Promise<Evaluation> {
  return invoke(solution, { action: 'choices', project }, settings);
}

export function configurationTable(solution: string, settings?: Settings): Promise<ConfigurationTable> {
  return invoke(solution, { action: 'configurations' }, settings);
}

export function buildOrder(solution: string, settings?: Settings): Promise<{ name: string; path: string; dependencies: string[] }[]> {
  return invoke(solution, { action: 'buildOrder' }, settings);
}

export function editSolution<T = { success: true; path?: string }>(solution: string, edit: Edit, settings?: Settings): Promise<T> {
  return invoke(solution, edit, settings);
}

export function createSolution(file: string): Promise<{ path: string }> {
  return invoke(file, { action: 'createSolution' });
}

export interface CppTools { toolsets: string[]; platforms: string[]; msBuild: string | null }

export function cppToolsets(cwd: string): Promise<CppTools> {
  return invoke(path.join(cwd, '_'), { action: 'toolsets' });
}

export function createCppProject(solution: string, file: string, kind: string, platforms?: string[], toolset?: string): Promise<{ path: string; toolset: string; platforms: string[] }> {
  return invoke(solution, { action: 'createCppProject', file, kind, projects: platforms, value: toolset });
}

export function toolReport(solution: string): Promise<Record<string, unknown>> {
  return invoke(solution, { action: 'tools' });
}

export function comLibraries(solution: string): Promise<{ guid: string; name: string; version: string; lcid: string }[]> {
  return invoke(solution, { action: 'comLibraries' });
}

export type Target = 'Build' | 'Rebuild' | 'Clean' | 'Restore' | 'Publish' | 'Test' | 'Pack';

// Builds in a dedicated helper process that streams MSBuild output line by line. Aborting the signal writes
// "cancel" to its stdin; resolves with the exit code (2 when cancelled before starting).
// `data` is the free-form payload of the request (e.g. { binaryLog } to record the build in a binary log).
export function build(solution: string, project: string | undefined, target: Target, settings: Settings,
  log: (line: string) => void, signal: AbortSignal, projectOnly = false, data?: Record<string, unknown>): Promise<number> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve(2);
    const child = spawn('dotnet', [host], { cwd: path.dirname(host), windowsHide: true, env: environment() });
    const cancel = () => child.stdin.end('cancel\n');
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', reject);
    child.stdin.on('error', error => {
      if (!signal.aborted) reject(error);
    });
    for (const input of [child.stdout, child.stderr]) createInterface({ input }).on('line', log);
    child.on('close', (code, reason) => {
      signal.removeEventListener('abort', cancel);
      if (code === null) reject(new Error(l10n.t('Build interrupted: {0}', reason)));
      else resolve(code);
    });
    child.stdin.write(JSON.stringify({ action: 'build', solution, project, target, settings, flag: projectOnly, data }) + '\n');
  });
}
