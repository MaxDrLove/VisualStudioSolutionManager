// CTest in the Test Explorer: the tests of a configured CMake build folder as ctest lists them (--show-only=json-v1,
// CMake 3.14+) with the location of their add_test call, the ctest command lines that run some of them, and their
// results from ctest's progress lines and JUnit report (--output-junit, CMake 3.21+). Under the debugger, the test
// program gets the environment ctest would give it, and the outcome comes from its exit code. Pure module (no vscode
// import): used by src/testing.ts and the tests.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { l10n } from './l10n';

export interface CTestCase {
  /** Number of the test in ctest's list ("Test #N" of its progress lines). */
  number: number;
  name: string;
  /** Program and arguments; empty when the test has no program in this configuration. */
  command: string[];
  workingDirectory?: string;
  environment: { name: string; value: string }[];
  /** ENVIRONMENT_MODIFICATION entries (CMake 3.22+): NAME=operation:value, applied after ENVIRONMENT. */
  environmentModification: string[];
  labels: string[];
  disabled: boolean;
  /** WILL_FAIL: the test passes when its program fails. */
  willFail: boolean;
  /** SKIP_RETURN_CODE. */
  skipReturnCode?: number;
  /** The outcome also depends on the output (PASS_REGULAR_EXPRESSION, FAIL_REGULAR_EXPRESSION, SKIP_REGULAR_EXPRESSION). */
  checksOutput: boolean;
  /** CMakeLists.txt of the add_test call, and its 1-based line. */
  file?: string;
  line?: number;
}

/** Whether a CMake project enables CTest: enable_testing() or include(CTest) in its top-level CMakeLists.txt. */
export function cmakeEnablesTesting(file: string): boolean {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  return /^[ \t]*(enable_testing[ \t]*\(|include[ \t]*\([ \t]*CTest[ \t]*\))/im.test(text.replace(/#.*$/gm, ''));
}

/** ctest arguments that list the tests of the build folder (the working directory) for a configuration. */
export const ctestListArguments = (configuration: string) => ['-C', configuration, '--show-only=json-v1'];

const truthy = (value: unknown) => value === true || /^(1|on|yes|true|y)$/i.test(String(value ?? ''));
const list = (value: unknown) => Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? value.split(';') : [];

/** Tests listed by `ctest --show-only=json-v1`. */
export function parseCTestList(text: string): CTestCase[] {
  type Test = { name?: unknown; command?: unknown; backtrace?: unknown; properties?: { name?: unknown; value?: unknown }[] };
  let data: { kind?: string; backtraceGraph?: { files?: string[]; nodes?: { file?: number; line?: number }[] }; tests?: Test[] } | undefined;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (data?.kind !== 'ctestInfo' || !Array.isArray(data.tests))
    throw new Error(l10n.t('ctest did not list the tests: {0}', text.trim().split(/\r?\n/).slice(-3).join(' ') || l10n.t('no output')));
  const files = data.backtraceGraph?.files ?? [];
  const nodes = data.backtraceGraph?.nodes ?? [];
  return data.tests.map((test, index) => {
    const properties = new Map((test.properties ?? []).map(property => [String(property.name), property.value]));
    const node = typeof test.backtrace === 'number' ? nodes[test.backtrace] : undefined;
    const skip = properties.get('SKIP_RETURN_CODE');
    const directory = properties.get('WORKING_DIRECTORY');
    return {
      number: index + 1,
      name: String(test.name ?? ''),
      command: Array.isArray(test.command) ? test.command.map(String) : [],
      workingDirectory: typeof directory === 'string' && directory ? path.normalize(directory) : undefined,
      environment: list(properties.get('ENVIRONMENT')).flatMap(entry => {
        const separator = entry.indexOf('=');
        return separator > 0 ? [{ name: entry.slice(0, separator), value: entry.slice(separator + 1) }] : [];
      }),
      environmentModification: list(properties.get('ENVIRONMENT_MODIFICATION')),
      labels: list(properties.get('LABELS')),
      disabled: truthy(properties.get('DISABLED')),
      willFail: truthy(properties.get('WILL_FAIL')),
      skipReturnCode: skip !== undefined && skip !== '' && Number.isInteger(Number(skip)) ? Number(skip) : undefined,
      checksOutput: ['PASS_REGULAR_EXPRESSION', 'FAIL_REGULAR_EXPRESSION', 'SKIP_REGULAR_EXPRESSION'].some(name => properties.has(name)),
      file: node && typeof node.file === 'number' && files[node.file] ? path.normalize(files[node.file]) : undefined,
      line: typeof node?.line === 'number' && node.line > 0 ? node.line : undefined
    };
  });
}

/** Regular expression of ctest -R that matches exactly these test names. */
export const ctestRegex = (names: string[]) => `^(${names.map(name => name.replace(/[\\^$.|?*+()[\]{}]/g, '\\$&')).join('|')})$`;

/** Names in groups whose -R expression stays short enough for a command line. */
export function nameGroups(names: string[], limit = 6000): string[][] {
  const groups: string[][] = [];
  let length = 0;
  for (const name of names) {
    if (!groups.length || length + name.length * 2 + 1 > limit) {
      groups.push([]);
      length = 0;
    }
    groups[groups.length - 1].push(name);
    length += name.length * 2 + 1;
  }
  return groups;
}

/** ctest arguments that run the tests of the build folder (the working directory): all of them, or these names. */
export function ctestRunArguments(configuration: string, options: { names?: string[]; junit?: string } = {}): string[] {
  return ['-C', configuration, '--output-on-failure', ...options.names ? ['-R', ctestRegex(options.names)] : [],
    ...options.junit ? ['--output-junit', options.junit] : []];
}

/** Whether this ctest version writes JUnit reports (--output-junit, CMake 3.21+). */
export function supportsJUnit(version: string | undefined): boolean {
  const [major, minor] = (version ?? '').split('.').map(Number);
  return major > 3 || major === 3 && minor >= 21;
}

export type CTestOutcome = 'passed' | 'failed' | 'skipped' | 'notRun';

export type CTestProgress =
  | { kind: 'start'; number: number; name: string }
  | { kind: 'result'; number: number; name: string; outcome: CTestOutcome; status: string; duration: number };

/**
 * Progress line of ctest: "Start 2: name", or "2/8 Test #2: name .....***Failed  0.01 sec" with the status Passed,
 * Failed (and its reason), Not Run, Not Run (Disabled), Skipped, Timeout or Exception: <kind>. The required regular
 * expressions of a failure end with line breaks: CTestLines joins those lines first.
 */
export function parseCTestLine(line: string): CTestProgress | undefined {
  const start = /^\s*Start\s+(\d+):\s(.*)$/.exec(line);
  if (start) return { kind: 'start', number: Number(start[1]), name: start[2].trim() };
  const result = /^\s*\d+\/\d+\s+Test\s+#(\d+):\s(.*?)\s\.+(?:\s+|(?=\*\*\*))(?:\*\*\*)?([\s\S]*?)\s+(\d+(?:\.\d+)?)\s+sec\s*$/.exec(line);
  if (!result) return undefined;
  // "Regex=[first\nsecond\n]" becomes "Regex=[first; second]".
  const status = result[3].trim().replace(/\r?\n\]/g, ']').replace(/\r?\n/g, '; ');
  const outcome: CTestOutcome = /^Passed\b/.test(status) ? 'passed'
    : /^(Skipped\b|Not Run \(Disabled\))/.test(status) ? 'skipped'
      : /^Not Run\b/.test(status) ? 'notRun' : 'failed';
  return { kind: 'result', number: Number(result[1]), name: result[2].trim(), outcome, status, duration: Number(result[4]) * 1000 };
}

/** Output lines of ctest with its split result lines joined again (see parseCTestLine). */
export class CTestLines {
  private pending: string[] = [];

  /** Lines complete with this one: none while a result line goes on. */
  push(line: string): string[] {
    if (this.pending.length) {
      this.pending.push(line);
      const joined = this.pending.join('\n');
      if (parseCTestLine(joined)) {
        this.pending = [];
        return [joined];
      }
      return this.pending.length < 50 ? [] : this.flush();
    }
    if (/^\s*\d+\/\d+\s+Test\s+#\d+:/.test(line) && !parseCTestLine(line)) {
      this.pending = [line];
      return [];
    }
    return [line];
  }

  /** Lines still waiting at the end of the output. */
  flush(): string[] {
    const lines = this.pending;
    this.pending = [];
    return lines;
  }
}

export interface CTestReport {
  name: string;
  /** run, fail, notrun or disabled. */
  status: string;
  message?: string;
  output?: string;
}

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const character = (entity: string, match: string) => {
  const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  try { return String.fromCodePoint(code); } catch { return match; }
};
// CDATA sections are raw text: their & are escaped first so that decoding the entities leaves them unchanged.
const decode = (text: string) => text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data: string) => data.replace(/&/g, '&amp;'))
  .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, entity: string) => entity[0] === '#' ? character(entity, match) : entities[entity] ?? match);
const attribute = (attributes: string, name: string) => {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attributes);
  return match ? decode(match[1]) : undefined;
};

/** Test cases of the JUnit report written by ctest --output-junit, in run order. */
export function parseCTestJUnit(xml: string): CTestReport[] {
  const reports: CTestReport[] = [];
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = match[2] ?? '';
    const problem = /<(failure|skipped|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    const output = /<system-out>([\s\S]*?)<\/system-out>/.exec(body);
    reports.push({
      name: attribute(match[1], 'name') ?? '',
      status: attribute(match[1], 'status') ?? '',
      message: problem ? attribute(problem[2], 'message') ?? (problem[3] ? decode(problem[3]).trim() : undefined) : undefined,
      output: output ? decode(output[1]) : undefined
    });
  }
  return reports;
}

/** Outcome of a test run under the debugger, from the exit code of its program (SKIP_RETURN_CODE, WILL_FAIL). */
export function exitOutcome(test: CTestCase, exitCode: number): 'passed' | 'failed' | 'skipped' {
  if (test.skipReturnCode !== undefined && exitCode === test.skipReturnCode) return 'skipped';
  return (exitCode === 0) !== test.willFail ? 'passed' : 'failed';
}

/**
 * Variables to set for a test program started without ctest (under the debugger) so that it gets the environment
 * ctest gives it: the base environment (the build's environment) with the test's ENVIRONMENT, then its
 * ENVIRONMENT_MODIFICATION operations, as ctest applies them; only the variables that differ from the current
 * environment (removed ones are set empty). Names are case-insensitive on Windows.
 */
export function testEnvironment(test: CTestCase, base: NodeJS.ProcessEnv, current: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform): { name: string; value: string }[] {
  const fold = (name: string) => platform === 'win32' ? name.toUpperCase() : name;
  const variables = (environment: NodeJS.ProcessEnv) => new Map(Object.entries(environment).filter(([, value]) => value !== undefined)
    .map(([name, value]) => [fold(name), { name, value: value! }]));
  // ENVIRONMENT replaces variables; the modifications start from the result ("reset" goes back to it).
  const environment = variables(base);
  for (const { name, value } of test.environment) environment.set(fold(name), { name: environment.get(fold(name))?.name ?? name, value });
  const changes = new Map<string, { name: string; value?: string }>();
  const separator = platform === 'win32' ? ';' : ':';
  for (const entry of test.environmentModification) {
    const match = /^([^=]+)=([a-z_]+):([\s\S]*)$/.exec(entry);
    if (!match) continue;
    const [, name, operation, value] = match;
    const id = fold(name);
    const update = (edit: (old: string) => string) => {
      // Like ctest, an operation after "unset" starts again from the variable's value.
      const old = changes.get(id)?.value ?? environment.get(id)?.value ?? '';
      changes.set(id, { name: environment.get(id)?.name ?? name, value: edit(old) });
    };
    switch (operation) {
      case 'reset': changes.delete(id); break;
      case 'set': changes.set(id, { name: environment.get(id)?.name ?? name, value }); break;
      case 'unset': changes.set(id, { name: environment.get(id)?.name ?? name }); break;
      case 'string_append': update(old => old + value); break;
      case 'string_prepend': update(old => value + old); break;
      case 'path_list_append': update(old => old ? `${old}${separator}${value}` : value); break;
      case 'path_list_prepend': update(old => old ? `${value}${separator}${old}` : value); break;
      case 'cmake_list_append': update(old => old ? `${old};${value}` : value); break;
      case 'cmake_list_prepend': update(old => old ? `${value};${old}` : value); break;
    }
  }
  for (const [id, change] of changes) {
    if (change.value === undefined) environment.delete(id);
    else environment.set(id, { name: change.name, value: change.value });
  }
  const now = variables(current);
  return [
    ...[...environment].filter(([id, { value }]) => now.get(id)?.value !== value).map(([, variable]) => variable),
    ...[...now].filter(([id]) => !environment.has(id)).map(([, { name }]) => ({ name, value: '' }))
  ];
}
