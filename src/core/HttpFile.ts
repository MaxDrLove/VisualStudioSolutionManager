import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { l10n } from './l10n';
import { readSecrets, userSecretsPath } from './Services';

// .http files of Visual Studio (Endpoints Explorer, ASP.NET Core templates): requests separated by ### lines, file
// variables (@name = value), {{name}} references, environments of http-client.env.json ($shared, then the selected
// environment, then http-client.env.json.user; values from user secrets or DPAPI), the dynamic variables $guid,
// $randomInt, $timestamp, $datetime, $localDatetime, $processEnv and $dotenv, and the request variables of named requests
// (# @name login, then {{login.response.body.$.token}}). Comments are lines starting with # or //.

export interface HttpRequestBlock {
  /** Line of the request line (0-based). */
  line: number;
  /** Name given by a "# @name" comment before the request line, for request variables. */
  name?: string;
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
}
export interface HttpVariable { line: number; name: string; value: string }
export interface HttpFile { requests: HttpRequestBlock[]; variables: HttpVariable[] }
export interface ResolvedRequest { method: string; url: string; headers: [string, string][]; body?: string }
export interface HttpResponse { status: number; statusText: string; httpVersion: string; headers: [string, string][]; body: Buffer; elapsed: number }
/** Last request sent and its response, for the request variables of a named request. */
export interface NamedResult { request: ResolvedRequest; response: HttpResponse }
/** Value of an environment variable: text, or a secret read when a request uses it ({ provider, secretName | value }). */
export type EnvironmentValue = string | { provider: string; secretName?: string; value?: string; resourceId?: string; file: string };

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'];
const requestLine = new RegExp(`^(${methods.join('|')})\\s+(\\S.*?)(?:\\s+HTTP\\/[\\d.]+)?\\s*$`, 'i');
const variableLine = /^@([\w.-]+)\s*=\s*(.*?)\s*$/;
const nameComment = /^\s*(?:#|\/\/)\s*@name\s+([\w.-]+)\s*$/;
const isComment = (line: string) => /^\s*(#|\/\/)/.test(line);

export function parseHttpFile(text: string): HttpFile {
  const lines = text.split(/\r?\n/);
  const result: HttpFile = { requests: [], variables: [] };
  let current: HttpRequestBlock | undefined;
  let state: 'none' | 'headers' | 'body' = 'none';
  let body: string[] = [];
  let name: string | undefined;
  const close = () => {
    if (current && body.length) {
      while (body.length && !body[body.length - 1].trim()) body.pop();
      if (body.length) current.body = body.join('\n');
    }
    current = undefined;
    state = 'none';
    body = [];
    name = undefined;
  };
  lines.forEach((line, index) => {
    if (/^###/.test(line)) return close();
    if (state === 'body') return void body.push(line);
    if (state === 'headers') {
      if (!line.trim()) return void (state = 'body');
      if (isComment(line)) return;
      const header = /^([^:\s][^:]*):\s*(.*)$/.exec(line);
      if (header) return void current!.headers.push([header[1].trim(), header[2]]);
      state = 'body';
      return void body.push(line);
    }
    const variable = variableLine.exec(line);
    if (variable) return void result.variables.push({ line: index, name: variable[1], value: variable[2] });
    const named = nameComment.exec(line);
    if (named) return void (name = named[1]);
    if (!line.trim() || isComment(line)) return;
    const request = requestLine.exec(line.trim());
    const url = request ? request[2] : /^(https?:\/\/|\{\{)/i.test(line.trim()) ? line.trim().replace(/\s+HTTP\/[\d.]+$/i, '') : undefined;
    if (url === undefined) return;
    current = { line: index, ...name ? { name } : {}, method: request ? request[1].toUpperCase() : 'GET', url, headers: [] };
    result.requests.push(current);
    state = 'headers';
  });
  close();
  return result;
}

/** The request whose block contains `line`: the last request line at or before it. */
export function requestAt(file: HttpFile, line: number): HttpRequestBlock | undefined {
  return [...file.requests].reverse().find(r => r.line <= line);
}

/** Folders searched for http-client.env.json: the folder of the .http file and its parents, up to `root`. */
export function environmentFiles(httpFile: string, root?: string): string[] {
  const found: string[] = [];
  for (let folder = path.dirname(httpFile); ; folder = path.dirname(folder)) {
    const file = path.join(folder, 'http-client.env.json');
    if (fs.existsSync(file)) found.push(file);
    if (found.length || (root && path.relative(root, folder) === '') || path.dirname(folder) === folder) break;
  }
  return found;
}

type EnvironmentFile = Record<string, Record<string, unknown>>;
function readJson(file: string): EnvironmentFile | undefined {
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as EnvironmentFile;
  } catch (error) {
    throw new Error(l10n.t('{0} is not valid JSON: {1}', path.basename(file), (error as Error).message), { cause: error });
  }
}

/** Environments defined by the http-client.env.json of a .http file (and its .user file). */
export function environmentNames(httpFile: string, root?: string): string[] {
  const names = new Set<string>();
  for (const file of environmentFiles(httpFile, root))
    for (const source of [readJson(file), readJson(file + '.user')])
      for (const name of Object.keys(source ?? {})) if (name !== '$shared') names.add(name);
  return [...names];
}

/** Variables of an environment: $shared, then the environment, from http-client.env.json then its .user file. */
export function environmentVariables(httpFile: string, environment: string | undefined, root?: string): Record<string, EnvironmentValue> {
  const values: Record<string, EnvironmentValue> = {};
  for (const file of environmentFiles(httpFile, root))
    for (const source of [readJson(file), readJson(file + '.user')])
      for (const section of ['$shared', ...environment ? [environment] : []])
        for (const [name, value] of Object.entries(source?.[section] ?? {})) {
          const provider = value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { provider?: unknown }).provider === 'string';
          values[name] = provider ? { ...value as { provider: string }, file }
            : typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value);
        }
  return values;
}

/**
 * Value of a secret of an environment file: AspnetUserSecrets reads the user secrets of the project next to the
 * environment file, Encrypted decrypts a value protected with DPAPI for the current Windows user.
 */
export function secretValue(name: string, secret: Exclude<EnvironmentValue, string>): string {
  switch (secret.provider) {
    case 'AspnetUserSecrets': {
      const folder = path.dirname(secret.file);
      const project = fs.readdirSync(folder).find(f => /\.(cs|vb|fs)proj$/i.test(f));
      const id = project && /<UserSecretsId>\s*([^<]+?)\s*<\/UserSecretsId>/i.exec(fs.readFileSync(path.join(folder, project), 'utf8'))?.[1];
      if (!id) throw new Error(l10n.t('{0}: no project with a UserSecretsId is in the folder of {1}.', name, secret.file));
      const file = userSecretsPath(id);
      const entry = fs.existsSync(file) ? readSecrets(fs.readFileSync(file, 'utf8')).find(e => e.key.toLowerCase() === (secret.secretName ?? '').toLowerCase()) : undefined;
      if (!entry) throw new Error(l10n.t('{0}: the user secret "{1}" is not defined (UserSecretsId {2}).', name, secret.secretName ?? '', id));
      return entry.value;
    }
    case 'Encrypted': {
      if (process.platform !== 'win32') throw new Error(l10n.t('{0}: values encrypted with DPAPI can only be read on Windows.', name));
      if (!/^[A-Za-z0-9+/=\s]+$/.test(secret.value ?? '')) throw new Error(l10n.t('{0}: the encrypted value is not Base64.', name));
      // The value travels in an environment variable and the clear text comes back in Base64 (console code pages).
      const script = 'Add-Type -AssemblyName System.Security; $data = [Convert]::FromBase64String($env:MS_HTTP_SECRET); ' +
        '$clear = [Security.Cryptography.ProtectedData]::Unprotect($data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
        '[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::Convert([Text.Encoding]::Unicode, [Text.Encoding]::UTF8, $clear)))';
      try {
        const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
          { env: { ...process.env, MS_HTTP_SECRET: secret.value }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
        return Buffer.from(output.trim(), 'base64').toString('utf8');
      } catch {
        throw new Error(l10n.t('{0}: the value cannot be decrypted by the current Windows user.', name));
      }
    }
    default:
      throw new Error(l10n.t('{0}: the {1} provider is not supported; define the value in http-client.env.json.user.', name, secret.provider));
  }
}

function dotenv(httpFile: string, name: string): string | undefined {
  for (let folder = path.dirname(httpFile); ; folder = path.dirname(folder)) {
    const file = path.join(folder, '.env');
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (match?.[1] === name) return match[2].replace(/^(['"])(.*)\1$/, '$2');
      }
      return undefined;
    }
    if (path.dirname(folder) === folder) return undefined;
  }
}

const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
/** Now, moved by an offset option ("-1 d", "2 M", "1 y"...): months and years follow the calendar. */
function offsetDate(amount?: string, unit?: string): Date {
  const date = new Date();
  const count = Number(amount);
  if (amount === undefined || unit === undefined || !Number.isInteger(count)) return date;
  if (unit === 'M') date.setMonth(date.getMonth() + count);
  else if (unit === 'y') date.setFullYear(date.getFullYear() + count);
  else if (units[unit]) date.setTime(date.getTime() + count * units[unit]);
  return date;
}

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** .NET custom date and time format (yyyy, MM, dd, HH, mm, ss, fff, tt, zzz, 'literal'...), in UTC or local time. */
export function formatDate(date: Date, format: string, utc: boolean): string {
  const part = {
    year: utc ? date.getUTCFullYear() : date.getFullYear(), month: utc ? date.getUTCMonth() : date.getMonth(),
    day: utc ? date.getUTCDate() : date.getDate(), weekday: utc ? date.getUTCDay() : date.getDay(),
    hour: utc ? date.getUTCHours() : date.getHours(), minute: utc ? date.getUTCMinutes() : date.getMinutes(),
    second: utc ? date.getUTCSeconds() : date.getSeconds(), ms: date.getMilliseconds(), zone: utc ? 0 : -date.getTimezoneOffset()
  };
  const pad = (n: number, width = 2) => String(Math.trunc(Math.abs(n))).padStart(width, '0');
  const sign = part.zone >= 0 ? '+' : '-';
  return format.replace(/yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|f{1,7}|tt|zzz|zz|z|K|'[^']*'|"[^"]*"|\\./g, token => {
    switch (token) {
      case 'yyyy': return pad(part.year, 4);
      case 'yy': return pad(part.year % 100);
      case 'MMMM': return monthNames[part.month];
      case 'MMM': return monthNames[part.month].slice(0, 3);
      case 'MM': return pad(part.month + 1);
      case 'M': return String(part.month + 1);
      case 'dddd': return dayNames[part.weekday];
      case 'ddd': return dayNames[part.weekday].slice(0, 3);
      case 'dd': return pad(part.day);
      case 'd': return String(part.day);
      case 'HH': return pad(part.hour);
      case 'H': return String(part.hour);
      case 'hh': return pad(part.hour % 12 || 12);
      case 'h': return String(part.hour % 12 || 12);
      case 'mm': return pad(part.minute);
      case 'm': return String(part.minute);
      case 'ss': return pad(part.second);
      case 's': return String(part.second);
      case 'tt': return part.hour < 12 ? 'AM' : 'PM';
      case 'zzz': case 'K': return `${sign}${pad(part.zone / 60)}:${pad(part.zone % 60)}`;
      case 'zz': return `${sign}${pad(part.zone / 60)}`;
      case 'z': return `${sign}${Math.trunc(Math.abs(part.zone) / 60)}`;
      default:
        if (token.startsWith('f')) return pad(part.ms, 3).padEnd(7, '0').slice(0, token.length);
        return token.startsWith('\\') ? token.slice(1) : token.slice(1, -1);
    }
  });
}

/** Value of a dynamic variable ({{$guid}}, {{$randomInt 1 10}}, {{$datetime "dd-MM-yyyy" -1 d}}...); undefined when unknown. */
export function dynamicVariable(expression: string, httpFile: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const [name, ...args] = [...expression.trim().matchAll(/"([^"]*)"|(\S+)/g)].map(m => ({ text: m[1] ?? m[2], quoted: m[1] !== undefined }));
  switch (name.text) {
    case '$guid': return randomUUID();
    case '$randomInt': {
      const min = Number(args[0]?.text ?? 0), max = Number(args[1]?.text ?? 1000);
      return String(Math.floor(min + Math.random() * Math.max(0, max - min)));
    }
    case '$timestamp': return String(Math.floor(offsetDate(args[0]?.text, args[1]?.text).getTime() / 1000));
    case '$datetime':
    case '$localDatetime': {
      // [format] [offset option]: the format is iso8601, rfc1123 or a custom format in quotation marks.
      const format = args[0] && (args[0].quoted || !/^[-+]?\d+$/.test(args[0].text)) ? args.shift() : undefined;
      const date = offsetDate(args[0]?.text, args[1]?.text);
      const utc = name.text === '$datetime';
      if (format?.quoted) return formatDate(date, format.text, utc);
      if (format?.text === 'rfc1123') return utc ? date.toUTCString() : formatDate(date, 'ddd, dd MMM yyyy HH:mm:ss zz', false);
      return formatDate(date, "yyyy-MM-dd'T'HH:mm:ss.fffffffzzz", utc);
    }
    case '$processEnv': return args[0] ? env[args[0].text] : undefined;
    case '$dotenv': return args[0] ? dotenv(httpFile, args[0].text) : undefined;
    default: return undefined;
  }
}

/** Value selected by a simple JSONPath ($.a.b[0]['c']) in a JSON text: strings as is, other values as JSON. */
export function jsonPathValue(text: string, expression: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(l10n.t('The body is not JSON: {0} cannot be evaluated.', expression));
  }
  const steps = expression.slice(1).match(/\.[^.[\]]+|\[\s*\d+\s*\]|\[\s*'[^']*'\s*\]|\[\s*"[^"]*"\s*\]/g) ?? [];
  if (steps.join('').replace(/\s/g, '') !== expression.slice(1).replace(/\s/g, '')) throw new Error(l10n.t('Unsupported JSONPath expression: {0}', expression));
  for (const step of steps) {
    const key = step.startsWith('.') ? step.slice(1) : step.slice(1, -1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value === undefined ? undefined : typeof value === 'string' ? value : JSON.stringify(value);
}

/** {{name.(request|response).(body|headers).(*|JSONPath|header)}} of a named request already sent. */
function requestVariable(match: RegExpExecArray, named: (name: string) => NamedResult | undefined): string | undefined {
  const [, name, part, section, selector] = match;
  const result = named(name);
  if (!result) throw new Error(l10n.t('Send the request "{0}" first: its {1} is used by this request.', name, part));
  const headers = part === 'request' ? result.request.headers : result.response.headers;
  const body = part === 'request' ? result.request.body ?? '' : result.response.body.toString('utf8');
  if (section === 'headers') {
    const values = headers.filter(([header]) => header.toLowerCase() === selector.toLowerCase()).map(([, value]) => value);
    return values.length ? values.join(', ') : undefined;
  }
  if (selector === '*') return body;
  if (selector.startsWith('$')) return jsonPathValue(body, selector);
  throw new Error(l10n.t('XPath expressions are not supported: {0}', selector));
}

/**
 * The request at `request` with its {{variables}} replaced: file variables defined before it (the last definition wins,
 * over the environment's), the environment's, dynamic variables and the request variables of named requests (`named`
 * returns the last result of a request name); throws when a variable is not defined.
 */
export function resolveRequest(file: HttpFile, request: HttpRequestBlock, httpFile: string, environment: Record<string, EnvironmentValue> = {},
  options: { env?: NodeJS.ProcessEnv; named?: (name: string) => NamedResult | undefined } = {}): ResolvedRequest {
  const variables = new Map<string, EnvironmentValue>(Object.entries(environment));
  for (const variable of file.variables) if (variable.line < request.line) variables.set(variable.name, variable.value);
  const missing = new Set<string>();
  const expand = (text: string, depth = 0): string => text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (all, expression: string) => {
    if (expression.startsWith('$')) {
      const value = dynamicVariable(expression, httpFile, options.env);
      if (value === undefined) missing.add(expression);
      return value ?? all;
    }
    const value = variables.get(expression);
    const reference = value === undefined && /^([\w.-]+?)\.(request|response)\.(body|headers)\.(.+)$/.exec(expression);
    if (reference) {
      const result = requestVariable(reference, options.named ?? (() => undefined));
      if (result === undefined) missing.add(expression);
      return result ?? all;
    }
    if (value === undefined || depth > 10) {
      missing.add(expression);
      return all;
    }
    return typeof value === 'string' ? expand(value, depth + 1) : secretValue(expression, value);
  });
  const resolved: ResolvedRequest = {
    method: request.method, url: expand(request.url).trim(),
    headers: request.headers.map(([name, value]) => [expand(name), expand(value)]),
    body: request.body === undefined ? undefined : expand(request.body)
  };
  if (missing.size) throw new Error(l10n.t('Undefined variables: {0}.', [...missing].join(', ')));
  if (!/^https?:\/\//i.test(resolved.url)) throw new Error(l10n.t('The URL "{0}" does not start with http:// or https://.', resolved.url));
  return resolved;
}

const loopback = (host: string) => /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(host) || host.toLowerCase().endsWith('.localhost');

/**
 * Sends a request. The certificate of HTTPS servers on this machine (localhost, 127.x.x.x, ::1) is not checked: they use
 * the ASP.NET Core development certificate. Redirections are returned, not followed.
 */
export function sendHttpRequest(request: ResolvedRequest, signal?: AbortSignal, timeout = 100000): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(request.url);
    const started = Date.now();
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of request.headers) {
      const existing = headers[name];
      headers[name] = existing === undefined ? value : [...[existing].flat(), value];
    }
    const body = request.body === undefined ? undefined : Buffer.from(request.body, 'utf8');
    const options: https.RequestOptions = { method: request.method, headers, signal, timeout };
    if (url.protocol === 'https:' && loopback(url.hostname)) options.rejectUnauthorized = false;
    const client = url.protocol === 'https:' ? https : http;
    const outgoing = client.request(url, options, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const pairs: [string, string][] = [];
        for (let i = 0; i + 1 < response.rawHeaders.length; i += 2) pairs.push([response.rawHeaders[i], response.rawHeaders[i + 1]]);
        resolve({ status: response.statusCode ?? 0, statusText: response.statusMessage ?? '', httpVersion: response.httpVersion,
          headers: pairs, body: Buffer.concat(chunks), elapsed: Date.now() - started });
      });
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error(l10n.t('No response after {0} seconds.', timeout / 1000))));
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

/** Text of a response: status line, headers, then the body (indented JSON, text, or the size of binary content). */
export function formatHttpResponse(response: HttpResponse): string {
  const type = response.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  let body = '';
  if (response.body.length) {
    const text = response.body.toString('utf8');
    // eslint-disable-next-line no-control-regex
    const binary = text.includes('\uFFFD') || /[\0-\x08\x0E-\x1F]/.test(text);
    const textual = /json|xml|text|javascript|html|charset|form-urlencoded|problem/i.test(type) || (!type && !binary);
    if (/json/i.test(type)) {
      try { body = JSON.stringify(JSON.parse(text), null, 2); } catch { body = text; }
    } else body = textual ? text : l10n.t('({0} bytes of binary content)', response.body.length);
  }
  return [`HTTP/${response.httpVersion} ${response.status} ${response.statusText}`.trimEnd(),
    ...response.headers.map(([name, value]) => `${name}: ${value}`), '', body].join('\n');
}

/** Variable name of the host address of a project in its .http file, like the ASP.NET Core templates. */
export function hostVariable(projectName: string): string {
  return `${projectName.replace(/[^\w.-]/g, '_')}_HostAddress`;
}

/**
 * Appends the request of an endpoint (Generate Request of Endpoints Explorer): the host address variable is declared
 * at the top when missing, route parameters become variables declared before the request, and requests with a body
 * get a JSON body to complete. Returns the new text and the line of the request.
 */
export function appendRequest(text: string, host: { name: string; address: string }, endpoint: { method: string; route: string }): { text: string; line: number } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const file = parseHttpFile(text);
  const lines = text.length ? text.split(/\r?\n/) : [];
  const blank = () => {
    if (lines.length && lines[lines.length - 1].trim()) lines.push('');
  };
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (file.requests.length && !/^###/.test(lines[lines.length - 1])) {
    blank();
    lines.push('###');
  }
  if (!file.variables.some(v => v.name === host.name)) lines.unshift(`@${host.name} = ${host.address}`, '');
  const parameters: string[] = [];
  const route = endpoint.route.replace(/\{\*{0,2}([^}:=?]+)[^}]*\}/g, (_, name: string) => {
    if (!parameters.includes(name)) parameters.push(name);
    return `{{${name}}}`;
  });
  const declared = new Set(parseHttpFile(lines.join('\n')).variables.map(v => v.name));
  const method = endpoint.method === 'ANY' ? 'GET' : endpoint.method;
  blank();
  lines.push(...parameters.filter(p => !declared.has(p)).map(p => `@${p}=0`));
  const line = lines.length;
  // Visual Studio ends literal routes with a slash (GET {{WebApplication1_HostAddress}}/weatherforecast/).
  lines.push(`${method} {{${host.name}}}${/[/}]$/.test(route) ? route : `${route}/`}`, 'Accept: application/json');
  if (['POST', 'PUT', 'PATCH'].includes(method)) lines.push('Content-Type: application/json', '', '{', '}');
  lines.push('', '###', '');
  return { text: lines.join(eol), line };
}
