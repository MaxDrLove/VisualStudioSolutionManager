// Visual Studio Test Platform client: discovers and runs .NET tests (MSTest, xUnit, NUnit... any VSTest adapter) with
// the vstest.console of the project's .NET SDK, through its design-mode protocol (the "Editors API" used by IDEs:
// length-prefixed JSON messages over a local TCP connection, see docs/RFCs/0007-Editors-API-Specification.md in
// microsoft/vstest). Pure module (no vscode import): used by src/testing.ts and the tests.
import { ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { check } from './Cli';
import { l10n } from './l10n';

/** Protocol version requested by the extension; vstest.console answers with the version it supports. */
export const protocolVersion = 7;

/** Test case as vstest.console sends it, kept unchanged to run it again. */
export type RawTestCase = Record<string, unknown>;

export interface TestCase {
  /** Unique id of the test case (data rows of a method have their own id). */
  id: string;
  fullyQualifiedName: string;
  displayName: string;
  /** Test container (assembly). */
  source: string;
  codeFilePath?: string;
  /** 1-based line of the test method, when the adapter reports it. */
  lineNumber?: number;
  /** TestCase.Hierarchy property: container, namespace, class and method, when the adapter reports it. */
  hierarchy?: (string | null)[];
  traits: { name: string; value: string }[];
  /** Adapter that runs the test: executor://CppUnitTestExecutor/v1, executor://TestAdapterForGoogleTest/v1... */
  executorUri?: string;
  raw: RawTestCase;
}

export type Outcome = 'none' | 'passed' | 'failed' | 'skipped' | 'notFound';

export interface TestResult {
  test: TestCase;
  outcome: Outcome;
  displayName?: string;
  errorMessage?: string;
  errorStackTrace?: string;
  /** Milliseconds. */
  duration?: number;
  /** Output of the test: StdOutMsgs, StdErrMsgs, DebugTraceMessagesChannel, AdditionalInfo... */
  messages: { category: string; text: string }[];
}

export interface RunSummary {
  canceled: boolean;
  aborted: boolean;
  error?: string;
  executed: number;
  /** Files of the data collectors (code coverage reports...), when there are some. */
  attachments?: string[];
}

export interface DiscoverySummary {
  total: number;
  aborted: boolean;
  /** Sources that could not be discovered (no adapter, load error...). */
  notDiscovered: string[];
}

// ---- Messages -----------------------------------------------------------------------------------------------------

/** Frame of a message: 7-bit encoded length (BinaryWriter.Write(string)) followed by the UTF-8 JSON text. */
export function encodeMessage(message: object): Buffer {
  const json = Buffer.from(JSON.stringify(message), 'utf8');
  const prefix: number[] = [];
  let length = json.length;
  while (length >= 0x80) {
    prefix.push((length & 0x7f) | 0x80);
    length >>>= 7;
  }
  prefix.push(length);
  return Buffer.concat([Buffer.from(prefix), json]);
}

/** Splits the received bytes into messages, whatever the chunk boundaries. */
export class MessageReader {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): { MessageType: string; Payload?: unknown; Version?: number }[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const messages = [];
    for (;;) {
      let length = 0;
      let shift = 0;
      let offset = 0;
      let complete = false;
      while (offset < this.buffer.length && offset < 5) {
        const byte = this.buffer[offset++];
        length += (byte & 0x7f) * 2 ** shift;
        shift += 7;
        if (!(byte & 0x80)) {
          complete = true;
          break;
        }
      }
      if (!complete || this.buffer.length < offset + length) break;
      messages.push(JSON.parse(this.buffer.subarray(offset, offset + length).toString('utf8')));
      this.buffer = this.buffer.subarray(offset + length);
    }
    return messages;
  }
}

// Properties of protocol version 1 objects: [{ Key: { Id }, Value }].
function propertyBag(value: unknown): Map<string, unknown> {
  const bag = new Map<string, unknown>();
  const properties = (value as { Properties?: unknown })?.Properties;
  if (Array.isArray(properties))
    for (const property of properties) {
      const id = (property as { Key?: { Id?: unknown } })?.Key?.Id;
      if (typeof id === 'string') bag.set(id, (property as { Value?: unknown }).Value);
    }
  return bag;
}

const text = (value: unknown) => typeof value === 'string' && value.length ? value : undefined;

/** Test case of protocol version 1 (property bag) or 2+ (fields). */
export function testCaseOf(raw: RawTestCase): TestCase {
  const bag = propertyBag(raw);
  const field = (name: string) => raw[name] ?? bag.get(`TestCase.${name}`);
  const fullyQualifiedName = text(field('FullyQualifiedName')) ?? '';
  const line = Number(field('LineNumber'));
  const hierarchy = bag.get('TestCase.Hierarchy');
  const traits = bag.get('TestObject.Traits');
  return {
    id: text(field('Id')) ?? fullyQualifiedName,
    fullyQualifiedName,
    displayName: text(field('DisplayName')) ?? fullyQualifiedName,
    source: text(field('Source')) ?? '',
    codeFilePath: text(field('CodeFilePath')),
    lineNumber: line > 0 ? line : undefined,
    hierarchy: Array.isArray(hierarchy) ? hierarchy.map(part => typeof part === 'string' ? part : null) : undefined,
    traits: Array.isArray(traits) ? traits.map(t => ({ name: String(t?.Key ?? ''), value: String(t?.Value ?? '') })) : [],
    executorUri: text(field('ExecutorUri')),
    raw
  };
}

const outcomes: Outcome[] = ['none', 'passed', 'failed', 'skipped', 'notFound'];

/** Test result of protocol version 1 (property bag) or 2+ (fields). */
export function testResultOf(raw: Record<string, unknown>): TestResult {
  const bag = propertyBag(raw);
  const field = (name: string) => raw[name] ?? bag.get(`TestResult.${name}`);
  const messages = Array.isArray(raw.Messages) ? raw.Messages : [];
  return {
    test: testCaseOf((raw.TestCase ?? {}) as RawTestCase),
    outcome: outcomes[Number(field('Outcome'))] ?? 'none',
    displayName: text(field('DisplayName')),
    errorMessage: text(field('ErrorMessage')),
    errorStackTrace: text(field('ErrorStackTrace')),
    duration: parseTimeSpan(field('Duration')),
    messages: messages.map(m => ({ category: String(m?.Category ?? ''), text: String(m?.Text ?? '') })).filter(m => m.text)
  };
}

/** .NET TimeSpan text ([d.]hh:mm:ss[.fffffff]) in milliseconds. */
export function parseTimeSpan(value: unknown): number | undefined {
  const match = /^(-)?(?:(\d+)\.)?(\d+):(\d+):(\d+)(?:\.(\d+))?$/.exec(String(value ?? ''));
  if (!match) return undefined;
  const [, negative, days = '0', hours, minutes, seconds, fraction = '0'] = match;
  const total = ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60000 + Number(seconds) * 1000 + Number(`0.${fraction}`) * 1000;
  return negative ? -total : total;
}

export interface StackFrame {
  label: string;
  file?: string;
  /** 1-based. */
  line?: number;
}

/**
 * Frames of a .NET stack trace. Frames with a location read "at Method() in File:line N", in English or in the
 * language of the runtime ("à ... dans ...:ligne N", "bei ... in ...:Zeile N", "場所 ... 場所 ...:行 N").
 */
export function stackFrames(trace: string | undefined): StackFrame[] {
  return (trace ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const match = /^\S+\s+(.+?)\s+\S+\s+((?:[A-Za-z]:[\\/]|\\\\|\/).+?):\S+\s*(\d+)$/.exec(line);
    if (match) return { label: match[1], file: match[2], line: Number(match[3]) };
    return { label: line.replace(/^at\s+/, '') };
  });
}

// ---- Visual Studio Test Explorer grouping ---------------------------------------------------------------------------

export interface TestNode {
  /** Relative id: ns:<namespace>, class:<full class name>, method:<full method name> or test:<test case id>. */
  id: string;
  kind: 'namespace' | 'class' | 'method' | 'test';
  label: string;
  children: TestNode[];
  test?: TestCase;
}

// Separator of the parts of a full test name, outside generic arguments and parameter lists: "::" for CppUnitTest
// (Namespace::Class::Method), "." for .NET and Google Test (Suite.Test), "/" for Boost.Test (Suite/Case).
function separatorOf(name: string): string {
  let depth = 0;
  let slash = false;
  for (let index = 0; index < name.length; index++) {
    const char = name[index];
    if ('<[('.includes(char)) depth++;
    else if ('>])'.includes(char)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && char === ':' && name[index + 1] === ':') return '::';
    else if (depth === 0 && char === '.') return '.';
    else if (depth === 0 && char === '/') slash = true;
  }
  return slash ? '/' : '.';
}

// Splits a full name on the separators that are outside generic arguments and parameter lists.
function nameParts(name: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let index = 0; index < name.length; index++) {
    const char = name[index];
    if ('<[('.includes(char)) depth++;
    else if ('>])'.includes(char)) depth = Math.max(0, depth - 1);
    if (depth === 0 && name.startsWith(separator, index)) {
      parts.push(current);
      current = '';
      index += separator.length - 1;
    } else current += char;
  }
  parts.push(current);
  return parts;
}

// Fully qualified name without its parameter list (NUnit test cases), and its separator.
function qualifiedName(test: TestCase): { name: string; separator: string } {
  const name = test.fullyQualifiedName.replace(/\(.*\)$/s, '');
  return { name, separator: separatorOf(name) };
}

/** Namespace, class and method of a test, from the TestCase.Hierarchy property or else its fully qualified name. */
export function testLocation(test: TestCase): { namespace: string; className: string; method: string } {
  const [, namespace, className, method] = test.hierarchy ?? [];
  if (className && method) return { namespace: namespace ?? '', className, method: method.replace(/\(.*\)$/s, '') };
  const { name, separator } = qualifiedName(test);
  const parts = nameParts(name, separator);
  const last = parts.pop() ?? test.fullyQualifiedName;
  const owner = parts.pop() ?? '';
  return { namespace: parts.join(separator), className: owner, method: last };
}

/** Label of a test in the tree: its display name without the namespace and class prefix (xUnit, Google Test display names). */
export function testLabel(test: TestCase): string {
  const { namespace, className } = testLocation(test);
  const separator = test.hierarchy?.[2] && test.hierarchy[3] ? '.' : qualifiedName(test).separator;
  const owner = [namespace, className].filter(Boolean).join(separator);
  return owner && test.displayName.startsWith(`${owner}${separator}`) ? test.displayName.slice(owner.length + separator.length) : test.displayName;
}

/**
 * Tree of the tests of a project, like Visual Studio's Test Explorer (group by namespace, class): data rows and
 * other test cases of the same method are grouped under the method. Display names lose their namespace and class
 * prefix (xUnit). Children are sorted by label.
 */
export function testTree(tests: TestCase[]): TestNode[] {
  const roots: TestNode[] = [];
  const nodes = new Map<string, TestNode>();
  const node = (parent: TestNode[], id: string, kind: TestNode['kind'], label: string) => {
    let found = nodes.get(id);
    if (!found) {
      found = { id, kind, label, children: [] };
      nodes.set(id, found);
      parent.push(found);
    }
    return found;
  };
  const byMethod = new Map<string, TestCase[]>();
  for (const test of tests) {
    const { namespace, className, method } = testLocation(test);
    const key = [namespace, className, method].join('\u0000');
    byMethod.set(key, [...byMethod.get(key) ?? [], test]);
  }
  for (const cases of byMethod.values()) {
    const { namespace, className, method } = testLocation(cases[0]);
    const owner = [namespace, className].filter(Boolean).join('.');
    let siblings = roots;
    if (namespace) siblings = node(siblings, `ns:${namespace}`, 'namespace', namespace).children;
    if (className) siblings = node(siblings, `class:${owner}`, 'class', className).children;
    if (cases.length > 1) siblings = node(siblings, `method:${owner}.${method}`, 'method', method).children;
    for (const test of cases) siblings.push({ id: `test:${test.id}`, kind: 'test', label: testLabel(test), children: [], test });
  }
  const sort = (list: TestNode[]) => {
    list.sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }));
    for (const entry of list) sort(entry.children);
  };
  sort(roots);
  return roots;
}

// ---- Run settings and the test platform of the SDK ------------------------------------------------------------------

const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Run settings of a design-mode run: the project's .runsettings file (RunSettingsFilePath) when there is one,
 * otherwise source information on and the results in `resultsDirectory`.
 */
export function runSettings(options: { file?: string; resultsDirectory?: string }): string {
  if (options.file && fs.existsSync(options.file)) return fs.readFileSync(options.file, 'utf8').replace(/^\uFEFF/, '');
  const results = options.resultsDirectory ? `<ResultsDirectory>${escapeXml(options.resultsDirectory)}</ResultsDirectory>` : '';
  return `<RunSettings><RunConfiguration><DesignMode>true</DesignMode><CollectSourceInformation>true</CollectSourceInformation>${results}</RunConfiguration></RunSettings>`;
}

/** vstest.console.dll of the .NET SDK selected in `cwd` (global.json included). */
export async function sdkTestPlatform(cwd: string): Promise<string> {
  const version = (await check('dotnet', ['--version'], cwd, 60000)).trim();
  const sdks = await check('dotnet', ['--list-sdks'], cwd, 60000);
  // "dotnet --list-sdks" lines read "<version> [<sdk folder>]".
  const line = sdks.split(/\r?\n/).map(entry => entry.trim()).find(entry => entry.startsWith(`${version} [`) && entry.endsWith(']'));
  const file = line ? path.join(line.slice(version.length + 2, -1), version, 'vstest.console.dll') : undefined;
  if (!file || !fs.existsSync(file)) throw new Error(l10n.t('The .NET SDK {0} has no test platform (vstest.console.dll).', version));
  return file;
}

/** Adds folders to the TestAdaptersPaths of run settings (where the test platform looks for adapters and collectors). */
export function withTestAdaptersPaths(settings: string, folders: string[]): string {
  let text = settings.replace(/<RunSettings(\s[^>]*)?\/>/, '<RunSettings$1></RunSettings>');
  const unescape = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&');
  for (const folder of folders) {
    const paths = /<TestAdaptersPaths>([^<]*)<\/TestAdaptersPaths>/.exec(text);
    const entry = escapeXml(folder);
    if (paths) {
      const list = unescape(paths[1]).split(';').map(item => item.trim()).filter(Boolean);
      if (!list.some(item => item.toLowerCase() === folder.toLowerCase()))
        text = text.replace(paths[0], () => `<TestAdaptersPaths>${[...list, folder].map(escapeXml).join(';')}</TestAdaptersPaths>`);
    } else if (/<RunConfiguration\s*\/>/.test(text)) text = text.replace(/<RunConfiguration\s*\/>/, () => `<RunConfiguration><TestAdaptersPaths>${entry}</TestAdaptersPaths></RunConfiguration>`);
    else if (/<RunConfiguration\b[^>]*>/.test(text)) text = text.replace(/<RunConfiguration\b[^>]*>/, tag => `${tag}<TestAdaptersPaths>${entry}</TestAdaptersPaths>`);
    else text = text.replace(/<RunSettings\b[^>]*>/, tag => `${tag}<RunConfiguration><TestAdaptersPaths>${entry}</TestAdaptersPaths></RunConfiguration>`);
  }
  return text;
}

// ---- Visual Studio's test platform: C++ tests -----------------------------------------------------------------------

export interface VisualStudioTestPlatform {
  /** vstest.console.exe of the installation. */
  console: string;
  /** Name of the Visual Studio or Build Tools installation. */
  name: string;
  /** Folders of the Google Test and Boost.Test adapters that the installation has (C++ workload components). */
  adapters: string[];
  /** Microsoft Code Coverage comes with the test platform (code coverage of native code). */
  coverage: boolean;
}

const adapterFolders = new Map<string, string[]>();

/**
 * Test platform that runs the tests of Visual Studio C++ projects, like Visual Studio's Test Explorer: the
 * vstest.console.exe of the newest installation (Visual Studio or Build Tools, newest first) that has the C++ unit test
 * adapter (CppUnitTest), with the Test Adapter for Google Test and the Test Adapter for Boost.Test of its extensions.
 */
export function visualStudioTestPlatform(installations: { path: string; name: string }[]): VisualStudioTestPlatform | undefined {
  for (const installation of installations) {
    const extensions = path.join(installation.path, 'Common7', 'IDE', 'Extensions');
    const platform = path.join(extensions, 'TestPlatform');
    const console = path.join(platform, 'vstest.console.exe');
    if (!fs.existsSync(console) || !fs.existsSync(path.join(platform, 'Extensions', 'Cpp'))) continue;
    let adapters = adapterFolders.get(extensions);
    if (!adapters) {
      adapters = [];
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(extensions, { withFileTypes: true }); } catch { /* no extensions */ }
      for (const entry of entries) {
        const folder = path.join(extensions, entry.name);
        if (entry.isDirectory() && ['GoogleTestAdapter.TestAdapter.dll', 'BoostTestAdapter.dll'].some(name => fs.existsSync(path.join(folder, name))))
          adapters.push(folder);
      }
      adapterFolders.set(extensions, adapters);
    }
    return {
      console, name: installation.name, adapters,
      coverage: fs.existsSync(path.join(platform, 'Extensions', 'Microsoft.VisualStudio.TraceDataCollector.dll'))
    };
  }
  return undefined;
}

/** Test framework of a C++ test, from the adapter that discovered it. */
export function nativeTestFramework(test: TestCase): 'cppunittest' | 'googletest' | 'boost' | undefined {
  const executor = test.executorUri?.toLowerCase() ?? '';
  if (executor.startsWith('executor://cppunittestexecutor/')) return 'cppunittest';
  if (executor.startsWith('executor://testadapterforgoogletest/')) return 'googletest';
  if (executor.startsWith('executor://boosttestexecutor/')) return 'boost';
  return undefined;
}

/**
 * Command-line arguments that run only `test` in its Google Test or Boost.Test program (--gtest_filter, --run_test), to
 * debug it: their adapters only start the program under Visual Studio's debugger.
 */
export function nativeTestArguments(test: TestCase): string[] | undefined {
  switch (nativeTestFramework(test)) {
    case 'googletest': return [`--gtest_filter=${test.fullyQualifiedName}`];
    case 'boost': return [`--run_test=${test.fullyQualifiedName}`];
    default: return undefined;
  }
}

/** Google Test tests that are disabled (DISABLED_ prefix of the suite or test name): the adapter does not run them. */
export function isDisabledGoogleTest(test: TestCase): boolean {
  return nativeTestFramework(test) === 'googletest' && /(^|[./])DISABLED_/.test(test.fullyQualifiedName);
}

// ---- Session --------------------------------------------------------------------------------------------------------

/**
 * Path of a data collector attachment. Its URI comes as the test platform wrote it: "file://C:/x y/r.xml" (Windows path,
 * not escaped), "file:///home/r.xml", or escaped like a URL.
 */
export function attachmentPath(uri: string): string {
  if (!/^file:/i.test(uri)) return uri;
  let file = uri.replace(/^file:(\/\/)?/i, '');
  if (/^\/[a-z]:[\\/]/i.test(file)) file = file.slice(1);
  if (!fs.existsSync(file) && /%[0-9a-f]{2}/i.test(file)) try { file = decodeURIComponent(file); } catch { /* not escaped */ }
  if (/^[a-z]:[\\/]/i.test(file)) return path.win32.normalize(file);
  // file://server/share/r.xml: a UNC path.
  return file.startsWith('/') || !/^file:\/\//i.test(uri) ? file : path.win32.normalize(`\\\\${file}`);
}

// Attachment files of TestExecution.Completed (RunAttachments, and the AttachmentSets of TestRunCompleteArgs that repeat
// them), once each.
function attachmentFiles(...sets: unknown[]): string[] {
  const files = new Map<string, string>();
  for (const list of sets)
    for (const set of Array.isArray(list) ? list as { Attachments?: { Uri?: unknown }[] }[] : [])
      for (const attachment of Array.isArray(set?.Attachments) ? set.Attachments : [])
        if (typeof attachment?.Uri === 'string') {
          const file = attachmentPath(attachment.Uri);
          files.set(process.platform === 'win32' ? file.toLowerCase() : file, file);
        }
  return [...files.values()];
}

export interface SessionOptions {
  /** vstest.console.dll (run by dotnet) or vstest.console.exe. */
  console: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Messages of the test platform (TestSession.Message) and of the adapters. */
  log?: (message: string, level: 'info' | 'warning' | 'error') => void;
  /** Milliseconds to wait for the connection of vstest.console. */
  timeout?: number;
}

export interface RunOptions {
  /** Runs every test of these containers... */
  sources?: string[];
  /** ...or these test cases (from a discovery). */
  tests?: TestCase[];
  runSettings: string;
  /** Debugging: attaches a debugger to the test host process and resolves with whether it is attached. */
  attach?: (processId: number, framework: string) => Promise<boolean>;
  signal?: AbortSignal;
  onResults?: (results: TestResult[]) => void;
  /** Tests that started running. */
  onStarted?: (tests: TestCase[]) => void;
}

type Message = { MessageType: string; Payload?: unknown };
type Operation = { handle(message: Message): void; fail(error: Error): void };

// Milliseconds granted to a cancellation, then to an abort, before the session is stopped.
const cancelTimeout = 5000;
const abortTimeout = 10000;

/** One vstest.console process in design mode; one discovery or run at a time. */
export class VsTestSession {
  private readonly reader = new MessageReader();
  private operation: Operation | undefined;
  private output: string[] = [];
  private closed = false;

  private constructor(private readonly options: SessionOptions, private readonly child: ChildProcess, private readonly socket: net.Socket) {
    socket.on('data', chunk => {
      let messages: Message[];
      try { messages = this.reader.push(chunk); } catch (error) {
        this.close(new Error(l10n.t('Invalid message from the test platform: {0}', error instanceof Error ? error.message : String(error))));
        return;
      }
      for (const message of messages) this.dispatch(message);
    });
    socket.on('error', error => this.close(error));
    socket.on('close', () => this.close());
    child.on('exit', () => this.close());
  }

  /** Starts vstest.console and completes the handshake (connection, protocol version). */
  static start(options: SessionOptions): Promise<VsTestSession> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      const output: string[] = [];
      let child: ChildProcess | undefined;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        server.close();
        child?.kill();
        const lines = output.join('').trim().split(/\r?\n/).slice(-10).join('\n');
        reject(lines ? new Error(`${error.message}\n${lines}`) : error);
      };
      const timer = setTimeout(() => fail(new Error(l10n.t('The test platform did not start.'))), options.timeout ?? 60000);
      server.on('error', fail);
      server.once('connection', socket => {
        server.close();
        const reader = new MessageReader();
        const handshake = (chunk: Buffer) => {
          let messages: Message[];
          try { messages = reader.push(chunk); } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          for (const message of messages) {
            if (message.MessageType === 'TestSession.Connected') socket.write(encodeMessage({ MessageType: 'ProtocolVersion', Payload: protocolVersion }));
            else if (message.MessageType === 'ProtocolVersion' && !settled) {
              settled = true;
              clearTimeout(timer);
              socket.off('data', handshake);
              const session = new VsTestSession(options, child!, socket);
              session.output = output;
              resolve(session);
            }
          }
        };
        socket.on('data', handshake);
        socket.on('error', fail);
      });
      server.listen(0, '127.0.0.1', () => {
        const port = (server.address() as net.AddressInfo).port;
        const args = [`--port:${port}`, `--parentprocessid:${process.pid}`];
        const dll = /\.dll$/i.test(options.console);
        child = spawn(dll ? 'dotnet' : options.console, dll ? [options.console, ...args] : args, {
          cwd: options.cwd, windowsHide: true,
          env: { ...options.env ?? process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' }
        });
        for (const stream of [child.stdout, child.stderr]) stream?.on('data', chunk => {
          output.push(String(chunk));
          if (output.length > 200) output.splice(0, output.length - 200);
        });
        child.on('error', fail);
        child.on('exit', code => fail(new Error(l10n.t('The test platform stopped (exit code {0}).', String(code)))));
      });
    });
  }

  private send(type: string, payload: unknown): void {
    if (!this.closed) this.socket.write(encodeMessage({ Version: protocolVersion, MessageType: type, Payload: payload }));
  }

  private dispatch(message: Message): void {
    if (message.MessageType === 'TestSession.Message') {
      const payload = message.Payload as { MessageLevel?: number; Message?: string } | undefined;
      if (payload?.Message) this.options.log?.(payload.Message, payload.MessageLevel === 2 ? 'error' : payload.MessageLevel === 1 ? 'warning' : 'info');
      return;
    }
    this.operation?.handle(message);
  }

  private close(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    const lines = this.output.join('').trim().split(/\r?\n/).slice(-10).join('\n');
    const reason = error ?? new Error(l10n.t('The test platform stopped unexpectedly.'));
    this.operation?.fail(lines ? new Error(`${reason.message}\n${lines}`) : reason);
    this.operation = undefined;
    this.socket.destroy();
    if (this.child.exitCode === null) this.child.kill();
  }

  private begin<T>(start: () => void, handle: (message: Message, done: (value: T) => void) => void, signal: AbortSignal | undefined,
    cancel: string, abort?: string): Promise<T> {
    if (this.operation) return Promise.reject(new Error(l10n.t('The test platform is busy.')));
    if (this.closed) return Promise.reject(new Error(l10n.t('The test platform stopped unexpectedly.')));
    return new Promise<T>((resolve, reject) => {
      let killer: NodeJS.Timeout | undefined;
      const stop = () => this.close(new Error(l10n.t('The test platform did not stop in time.')));
      const onAbort = () => {
        this.send(cancel, null);
        // A cancellation does not interrupt a running test: the run is then aborted (the test platform stops the test
        // host), and the whole process tree is stopped as a last resort.
        killer = setTimeout(() => {
          if (!abort) return stop();
          this.send(abort, null);
          killer = setTimeout(stop, abortTimeout);
        }, abort ? cancelTimeout : cancelTimeout + abortTimeout);
      };
      const finish = () => {
        clearTimeout(killer);
        signal?.removeEventListener('abort', onAbort);
        this.operation = undefined;
      };
      this.operation = {
        handle: message => handle(message, value => {
          finish();
          resolve(value);
        }),
        fail: error => {
          finish();
          reject(error);
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      start();
      if (signal?.aborted) onAbort();
    });
  }

  /** Lists the tests of the containers (built test assemblies). */
  discover(sources: string[], settings: string, onFound: (tests: TestCase[]) => void, signal?: AbortSignal): Promise<DiscoverySummary> {
    return this.begin<DiscoverySummary>(() => this.send('TestDiscovery.Start', { Sources: sources, RunSettings: settings }), (message, done) => {
      const payload = message.Payload as Record<string, unknown> | undefined;
      if (message.MessageType === 'TestDiscovery.TestFound' && Array.isArray(message.Payload))
        onFound((message.Payload as RawTestCase[]).map(testCaseOf));
      else if (message.MessageType === 'TestDiscovery.Completed') {
        if (Array.isArray(payload?.LastDiscoveredTests)) onFound((payload!.LastDiscoveredTests as RawTestCase[]).map(testCaseOf));
        done({
          total: Number(payload?.TotalTests ?? 0), aborted: !!payload?.IsAborted,
          notDiscovered: Array.isArray(payload?.NotDiscoveredSources) ? (payload!.NotDiscoveredSources as string[]) : []
        });
      }
    }, signal, 'TestDiscovery.Cancel');
  }

  /** Runs tests; with `attach`, the test host waits for the debugger before running them. */
  run(options: RunOptions): Promise<RunSummary> {
    const debug = !!options.attach;
    const all = !options.tests;
    const type = debug
      ? all ? 'TestExecution.GetTestRunnerProcessStartInfoForRunAll' : 'TestExecution.GetTestRunnerProcessStartInfoForRunSelected'
      : all ? 'TestExecution.RunAllWithDefaultHost' : 'TestExecution.RunSelectedWithDefaultHost';
    const results = (list: unknown) => {
      if (Array.isArray(list) && list.length) options.onResults?.(list.map(r => testResultOf(r as Record<string, unknown>)));
    };
    let attachError: string | undefined;
    return this.begin<RunSummary>(() => this.send(type, {
      Sources: all ? options.sources ?? [] : null, TestCases: all ? null : options.tests!.map(t => t.raw),
      RunSettings: options.runSettings, KeepAlive: false, DebuggingEnabled: debug
    }), (message, done) => {
      const payload = message.Payload as Record<string, unknown> | undefined;
      switch (message.MessageType) {
        case 'TestExecution.StatsChange':
          results(payload?.NewTestResults);
          if (Array.isArray(payload?.ActiveTests) && payload!.ActiveTests.length)
            options.onStarted?.((payload!.ActiveTests as RawTestCase[]).map(testCaseOf));
          break;
        case 'TestExecution.EditorAttachDebugger2':
        case 'TestExecution.EditorAttachDebugger': {
          // Version 2 carries { ProcessID, TargetFramework, Sources }; the first version only the process id.
          const processId = typeof message.Payload === 'number' ? message.Payload : Number(payload?.ProcessID);
          const framework = String(payload?.TargetFramework ?? '');
          const reply = (attached: boolean, error?: string) => {
            // Without its debugger the test host would run the tests anyway: the run is aborted instead.
            if (!attached) {
              attachError = error;
              this.send('TestExecution.Abort', null);
            }
            this.send('TestExecution.EditorAttachDebuggerCallback', { Attached: attached, ErrorMessage: error ?? null });
          };
          (options.attach ? options.attach(processId, framework) : Promise.resolve(false))
            .then(attached => reply(attached, attached ? undefined : l10n.t('The debugger could not attach to the test host.')),
              error => reply(false, error instanceof Error ? error.message : String(error)));
          break;
        }
        case 'TestExecution.CustomTestHostLaunch':
          // Older test platforms ask the editor to start the test host: not supported (the run fails with this message).
          this.send('TestExecution.CustomTestHostLaunchCallback', {
            HostProcessId: -1, ErrorMessage: l10n.t('Debugging tests needs the test platform of the .NET SDK 8 or later.')
          });
          break;
        case 'TestExecution.Completed': {
          const complete = (payload?.TestRunCompleteArgs ?? {}) as Record<string, unknown>;
          results((payload?.LastRunTests as Record<string, unknown> | undefined)?.NewTestResults);
          const error = complete.Error;
          const statistics = complete.TestRunStatistics as { ExecutedTests?: number } | undefined;
          const attachments = attachmentFiles(payload?.RunAttachments, complete.AttachmentSets);
          done({
            canceled: !!complete.IsCanceled, aborted: !!complete.IsAborted, executed: Number(statistics?.ExecutedTests ?? 0),
            error: attachError ?? (typeof error === 'string' ? error || undefined : text((error as { Message?: unknown } | null)?.Message)),
            ...attachments.length ? { attachments } : {}
          });
          break;
        }
      }
    }, options.signal, 'TestExecution.Cancel', 'TestExecution.Abort');
  }

  /** Ends the session; vstest.console exits. */
  dispose(): void {
    if (this.closed) return;
    this.send('TestSession.Terminate', null);
    const child = this.child;
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 3000).unref();
    this.closed = true;
    this.operation = undefined;
    this.socket.end();
  }
}
