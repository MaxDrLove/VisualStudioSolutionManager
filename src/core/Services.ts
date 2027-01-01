// Pure logic of the services feature area (src/features/services/*): user secrets, environments, Docker templates,
// WCF (dotnet-svcutil) and OpenAPI helpers, development certificate status. No VS Code dependency (unit tested).
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonPath, parseJson, setJsonValue } from './JsonEdit';

// ===== User secrets =====

/** secrets.json of a UserSecretsId, where Microsoft.Extensions.Configuration.UserSecrets reads it. */
export function userSecretsPath(id: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform, home = os.homedir()): string {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`Invalid UserSecretsId: ${id}`);
  if (platform === 'win32') return path.win32.join(env.APPDATA ?? path.win32.join(home, 'AppData', 'Roaming'), 'Microsoft', 'UserSecrets', id, 'secrets.json');
  return path.posix.join(home, '.microsoft', 'usersecrets', id, 'secrets.json');
}

export interface SecretEntry {
  /** Configuration key, nested sections joined with ':' (e.g. ConnectionStrings:Default). */
  key: string;
  /** JSON path of the value in secrets.json. */
  path: JsonPath;
  value: string;
}

/** Flattens secrets.json like the configuration system: nested objects and arrays become "Section:Key" / "List:0". */
export function flattenSecrets(json: unknown): SecretEntry[] {
  const entries: SecretEntry[] = [];
  const visit = (value: unknown, keys: string[], at: JsonPath) => {
    if (Array.isArray(value)) value.forEach((item, index) => visit(item, [...keys, String(index)], [...at, index]));
    else if (value && typeof value === 'object') for (const [name, item] of Object.entries(value)) visit(item, [...keys, name], [...at, name]);
    else if (keys.length) entries.push({ key: keys.join(':'), path: at, value: value === null || value === undefined ? '' : String(value) });
  };
  visit(json, [], []);
  return entries;
}

export function readSecrets(text: string): SecretEntry[] {
  return flattenSecrets(text.trim() ? parseJson(text) : {});
}

/** Sets a secret: an existing key (flat or nested) is updated in place, a new one is added flat like dotnet user-secrets set. */
export function setSecret(text: string, key: string, value: string | undefined): string {
  const entry = readSecrets(text).find(e => e.key.toLowerCase() === key.toLowerCase());
  if (entry) {
    let result = setJsonValue(text, entry.path, value);
    // Removes the parent sections left empty.
    for (let at = entry.path.slice(0, -1); value === undefined && at.length; at = at.slice(0, -1)) {
      const parent = at.reduce<unknown>((node, k) => (node as Record<string, unknown>)?.[k as string], parseJson(result));
      if (parent && typeof parent === 'object' && !Object.keys(parent).length) result = setJsonValue(result, at, undefined);
      else break;
    }
    return result;
  }
  return value === undefined ? text : setJsonValue(text.trim() ? text : '{}\n', [key], value);
}

export function validSecretKey(key: string): boolean {
  return !!key.trim() && !/^:|:$|::/.test(key.trim());
}

// ===== Environments =====

export const environmentVariables = ['ASPNETCORE_ENVIRONMENT', 'DOTNET_ENVIRONMENT'];

/** Variable holding the environment of a launch profile: the one it already sets, else the one of the project type. */
export function environmentVariableOf(variables: Record<string, string> | undefined, web: boolean): string {
  return environmentVariables.find(name => variables && name in variables) ?? (web ? 'ASPNETCORE_ENVIRONMENT' : 'DOTNET_ENVIRONMENT');
}

export function validEnvironmentName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
}

/** Environment names of appsettings.{Environment}.json files. */
export function appSettingsEnvironments(files: string[]): string[] {
  return files.map(f => /^appsettings\.(.+)\.json$/i.exec(path.basename(f))?.[1]).filter((e): e is string => !!e && validEnvironmentName(e));
}

// ===== Docker =====

export interface DockerProject {
  /** Project file name without extension. */
  name: string;
  /** Project file path relative to the Docker build context (solution folder), with '/' separators. */
  file: string;
  /** Other project files (references) relative to the build context, restored before the copy. */
  references: string[];
  /** Assembly name (the entry point dll). */
  assembly: string;
  /** Target framework major version (8 for net8.0). */
  major: number;
  web: boolean;
  os: 'Linux' | 'Windows';
}

/** Target framework major version of net8.0, net10.0-windows... (0 for .NET Framework / netstandard). */
export function frameworkMajor(framework: string): number {
  const match = /^net(\d+)\.\d+/i.exec(framework);
  return match ? Number(match[1]) : 0;
}

export function imageTag(major: number, os: 'Linux' | 'Windows'): string {
  return `${major}.0${os === 'Windows' ? '-nanoserver-1809' : ''}`;
}

/** Multi-stage Dockerfile of the Visual Studio container tools template. */
export function dockerfile(p: DockerProject): string {
  const modern = p.major >= 8;
  const tag = imageTag(p.major, p.os);
  const directory = path.posix.dirname(p.file);
  const base = p.web ? 'aspnet' : 'runtime';
  const copies = [p.file, ...p.references].map(file => `COPY ["${file}", "${path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file) + '/'}"]`);
  const lines = [
    '# See https://aka.ms/customizecontainer to learn how to customize your debug container and how Visual Studio uses this Dockerfile to build your images for faster debugging.',
    '',
    '# This stage is used when running from VS in fast mode (Default for Debug configuration)',
    `FROM mcr.microsoft.com/dotnet/${base}:${tag} AS base`,
    ...modern && p.os === 'Linux' ? ['USER $APP_UID'] : [],
    'WORKDIR /app',
    ...p.web ? modern ? ['EXPOSE 8080', 'EXPOSE 8081'] : ['EXPOSE 80', 'EXPOSE 443'] : [],
    '',
    '',
    '# This stage is used to build the service project',
    `FROM mcr.microsoft.com/dotnet/sdk:${tag} AS build`,
    'ARG BUILD_CONFIGURATION=Release',
    'WORKDIR /src',
    ...copies,
    `RUN dotnet restore "./${p.file}"`,
    'COPY . .',
    `WORKDIR "/src/${directory === '.' ? '' : directory}"`,
    `RUN dotnet build "./${path.posix.basename(p.file)}" -c $BUILD_CONFIGURATION -o /app/build`,
    '',
    '# This stage is used to publish the service project to be copied to the final stage',
    'FROM build AS publish',
    'ARG BUILD_CONFIGURATION=Release',
    `RUN dotnet publish "./${path.posix.basename(p.file)}" -c $BUILD_CONFIGURATION -o /app/publish /p:UseAppHost=false`,
    '',
    '# This stage is used in production or when running from VS in regular mode (Default when not using the Debug configuration)',
    'FROM base AS final',
    'WORKDIR /app',
    'COPY --from=publish /app/publish .',
    `ENTRYPOINT ["dotnet", "${p.assembly}.dll"]`
  ];
  return lines.join('\n') + '\n';
}

/** .dockerignore of the Visual Studio container tools template. */
export function dockerignore(): string {
  return ['**/.classpath', '**/.dockerignore', '**/.env', '**/.git', '**/.gitignore', '**/.project', '**/.settings', '**/.toolstarget',
    '**/.vs', '**/.vscode', '**/*.*proj.user', '**/*.dbmdl', '**/*.jfm', '**/azds.yaml', '**/bin', '**/charts', '**/docker-compose*',
    '**/Dockerfile*', '**/node_modules', '**/npm-debug.log', '**/obj', '**/secrets.dev.yaml', '**/values.dev.yaml', 'LICENSE', 'README.md',
    '!**/.gitignore', '!.git/HEAD', '!.git/config', '!.git/packs-info', '!.git/refs/heads/**'].join('\n') + '\n';
}

/** Name and content of the launch profile Visual Studio adds with Docker support. */
export function dockerLaunchProfile(web: boolean, major: number): { name: string; profile: Record<string, unknown> } {
  const name = major >= 8 || !web ? 'Container (Dockerfile)' : 'Docker';
  if (!web) return { name, profile: { commandName: 'Docker' } };
  const profile: Record<string, unknown> = { commandName: 'Docker', launchBrowser: true, launchUrl: '{Scheme}://{ServiceHost}:{ServicePort}' };
  if (major >= 8) profile.environmentVariables = { ASPNETCORE_HTTPS_PORTS: '8081', ASPNETCORE_HTTP_PORTS: '8080' };
  return { name, profile: { ...profile, publishAllPorts: true, useSSL: true } };
}

/** Docker Compose service name of a project (lower case, as Visual Studio does). */
export function composeServiceName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_.-]/g, '');
}

/** docker-compose.yml with the project's service added (the file is created when `existing` is empty). */
export function composeFile(existing: string, service: string, dockerfilePath: string): string {
  const block = [`  ${service}:`, `    image: \${DOCKER_REGISTRY-}${service}`, '    build:', '      context: .', `      dockerfile: ${dockerfilePath}`];
  return addComposeService(existing, service, block);
}

/** docker-compose.override.yml with the development settings of the service (ports, environment, secrets and certificates). */
export function composeOverride(existing: string, service: string, web: boolean, major: number): string {
  const home = major >= 8 ? '/home/app' : '/root';
  const block = [`  ${service}:`, '    environment:', `      - ${web ? 'ASPNETCORE' : 'DOTNET'}_ENVIRONMENT=Development`];
  if (web) {
    const ports = major >= 8 ? ['8080', '8081'] : ['80', '443'];
    block.push(...major >= 8 ? ['      - ASPNETCORE_HTTP_PORTS=8080', '      - ASPNETCORE_HTTPS_PORTS=8081'] : ['      - ASPNETCORE_URLS=https://+:443;http://+:80'],
      '    ports:', ...ports.map(port => `      - "${port}"`),
      '    volumes:', `      - \${APPDATA}/Microsoft/UserSecrets:${home}/.microsoft/usersecrets:ro`, `      - \${APPDATA}/ASP.NET/Https:${home}/.aspnet/https:ro`);
  }
  return addComposeService(existing, service, block);
}

function addComposeService(existing: string, service: string, block: string[]): string {
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  if (!existing.trim()) return ['services:', ...block].join('\n') + '\n';
  const lines = existing.split(/\r?\n/);
  if (lines.some(line => line.replace(/\s+$/, '') === `  ${service}:`)) return existing;
  const index = lines.findIndex(line => /^services:\s*(#.*)?$/.test(line));
  if (index < 0) return existing.replace(/\s*$/, '') + eol + ['services:', ...block].join(eol) + eol;
  lines.splice(index + 1, 0, ...block);
  return lines.join(eol);
}

// ===== WCF (dotnet-svcutil) =====

export interface WsdlService {
  name: string;
  ports: { name: string; binding: string; address: string }[];
}

export interface WsdlSummary {
  targetNamespace: string;
  services: WsdlService[];
  contracts: { name: string; operations: string[] }[];
}

const localName = (value: string) => value.replace(/^.*:/, '');
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`).exec(tag)?.[2] ?? '';

/** Services, endpoints and contracts (port types and their operations) of a WSDL 1.1 document. */
export function parseWsdl(text: string): WsdlSummary {
  if (!/<(\w+:)?definitions[\s>]/.test(text)) throw new Error('The document is not a WSDL 1.1 service description.');
  const definitions = /<(\w+:)?definitions\b[^>]*>/.exec(text)![0];
  const block = (name: string) => Array.from(text.matchAll(new RegExp(`<(\\w+:)?${name}\\b([^>]*?)(/>|>([\\s\\S]*?)</(\\w+:)?${name}>)`, 'g')));
  const services = block('service').map(match => ({
    name: attribute(match[0].slice(0, match[0].indexOf('>') + 1), 'name'),
    ports: Array.from((match[4] ?? '').matchAll(/<(\w+:)?port\b([^>]*?)(\/>|>([\s\S]*?)<\/(\w+:)?port>)/g)).map(port => ({
      name: attribute(port[0].slice(0, port[0].indexOf('>') + 1), 'name'),
      binding: localName(attribute(port[0].slice(0, port[0].indexOf('>') + 1), 'binding')),
      address: attribute(/<\w+:address\b[^>]*>/.exec(port[4] ?? '')?.[0] ?? '', 'location')
    }))
  }));
  const contracts = block('portType').map(match => ({
    name: attribute(match[0].slice(0, match[0].indexOf('>') + 1), 'name'),
    operations: Array.from((match[4] ?? '').matchAll(/<(\w+:)?operation\b[^>]*>/g)).map(op => attribute(op[0], 'name')).filter(Boolean)
  }));
  return { targetNamespace: attribute(definitions, 'targetNamespace'), services, contracts };
}

export interface SvcutilOptions {
  /** URL or file of the metadata. */
  input: string;
  namespace: string;
  /** Output folder relative to the project folder, e.g. "Connected Services/ServiceReference1". */
  outputDir: string;
  collectionType?: string;
  sync?: boolean;
  internal?: boolean;
  reuseTypes?: boolean;
  targetFramework?: string;
  project?: string;
}

export const collectionTypes = ['System.Array', 'System.Collections.Generic.List`1', 'System.Collections.ObjectModel.Collection`1',
  'System.Collections.ObjectModel.ObservableCollection`1', 'System.Collections.Generic.LinkedList`1', 'System.Collections.ArrayList'];

/** dotnet-svcutil arguments generating the client like the WCF Web Service Reference provider of Visual Studio. */
export function svcutilArguments(o: SvcutilOptions): string[] {
  const args = [o.input, '--outputDir', o.outputDir, '--outputFile', 'Reference.cs', '--namespace', `*,${o.namespace}`];
  if (o.project) args.push('--projectFile', o.project);
  if (o.targetFramework) args.push('--targetFramework', o.targetFramework);
  if (o.collectionType && o.collectionType !== 'System.Array') args.push('--collectionType', o.collectionType);
  if (o.sync) args.push('--sync');
  if (o.internal) args.push('--internal');
  if (o.reuseTypes === false) args.push('--noTypeReuse');
  args.push('--noLogo', '--verbosity', 'Minimal');
  return args;
}

/** ConnectedService.json written by Visual Studio for WCF service references (read back by Update). */
export function wcfConnectedService(o: SvcutilOptions): string {
  return JSON.stringify({
    ExtendedData: {
      inputs: [o.input],
      collectionTypes: [o.collectionType ?? 'System.Array', 'System.Collections.Generic.Dictionary`2'],
      internalTypeAccess: !!o.internal,
      namespaceMappings: [`*, ${o.namespace}`],
      outputFile: 'Reference.cs',
      references: [],
      sync: !!o.sync,
      targetFramework: o.targetFramework ?? '',
      typeReuseMode: o.reuseTypes === false ? 'None' : 'All'
    },
    ProviderId: 'Microsoft.VisualStudio.ConnectedService.Wcf',
    Version: '15.0.40203.910'
  }, null, 2) + '\n';
}

/** Options of a WCF reference from its ConnectedService.json. */
export function readWcfConnectedService(text: string, outputDir: string): SvcutilOptions | undefined {
  const json = parseJson(text) as { ProviderId?: string; ExtendedData?: Record<string, unknown> } | undefined;
  if (!json || !/Wcf/i.test(json.ProviderId ?? '')) return undefined;
  const data = json.ExtendedData ?? {};
  const mapping = String((data.namespaceMappings as string[] | undefined)?.[0] ?? '');
  return {
    input: String((data.inputs as string[] | undefined)?.[0] ?? ''),
    namespace: mapping.includes(',') ? mapping.slice(mapping.indexOf(',') + 1).trim() : path.basename(outputDir),
    outputDir,
    collectionType: String((data.collectionTypes as string[] | undefined)?.[0] ?? 'System.Array'),
    sync: data.sync === true,
    internal: data.internalTypeAccess === true,
    reuseTypes: data.typeReuseMode !== 'None',
    targetFramework: typeof data.targetFramework === 'string' && data.targetFramework ? data.targetFramework : undefined
  };
}

/** Whether `dotnet tool list` output lists the package. */
export function toolListed(output: string, id: string): boolean {
  return output.split(/\r?\n/).some(line => line.trim().split(/\s+/)[0]?.toLowerCase() === id.toLowerCase());
}

export function validNamespace(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value);
}

// ===== OpenAPI =====

export const openApiGenerators = ['NSwagCSharp', 'NSwagTypeScript'];

/** Packages dotnet-openapi adds for a code generator. */
export function openApiPackages(generator: string): string[] {
  return generator === 'NSwagTypeScript'
    ? ['NSwag.ApiDescription.Client', 'Microsoft.Extensions.ApiDescription.Client']
    : ['Newtonsoft.Json', 'NSwag.ApiDescription.Client', 'Microsoft.Extensions.ApiDescription.Client'];
}

/** File name of a specification downloaded from a URL or copied from a file (openapi.json when the URL has none). */
export function openApiFileName(source: string): string {
  let name = source;
  try {
    if (/^https?:/i.test(source)) name = decodeURIComponent(new URL(source).pathname);
  } catch { /* plain path */ }
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(/[^A-Za-z0-9._-]/g, '');
  if (!/\.(json|ya?ml)$/i.test(name)) name = name ? `${name}.json` : 'openapi.json';
  return name;
}

/** Default client class name from the specification file, like Visual Studio (petstore.json → PetstoreClient). */
export function defaultClassName(file: string): string {
  const base = path.basename(file).replace(/\.(json|ya?ml)$/i, '').replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase());
  const name = base ? base[0].toUpperCase() + base.slice(1) : 'Api';
  return /^[0-9]/.test(name) ? `Api${name}Client` : `${name}Client`;
}

export interface OpenApiSummary {
  title: string;
  version: string;
  operations: string[];
  schemas: string[];
}

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** Members of an OpenAPI 2/3 JSON document read by its summary. */
interface OpenApiJson {
  openapi?: unknown;
  swagger?: unknown;
  info?: { title?: unknown; version?: unknown };
  paths?: Record<string, Record<string, unknown>>;
  components?: { schemas?: Record<string, unknown> };
  definitions?: Record<string, unknown>;
}

/** Operations ("GET /pets") and schemas of an OpenAPI 2/3 document (JSON, or YAML through a line scan). */
export function summarizeOpenApi(text: string): OpenApiSummary {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{')) {
    const json = parseJson(trimmed) as OpenApiJson | null;
    if (!json || !(json.openapi || json.swagger)) throw new Error('The document is not an OpenAPI specification.');
    const operations: string[] = [];
    for (const [route, item] of Object.entries<Record<string, unknown>>(json.paths ?? {}))
      for (const method of Object.keys(item ?? {})) if (methods.includes(method.toLowerCase())) operations.push(`${method.toUpperCase()} ${route}`);
    const schemas = Object.keys(json.components?.schemas ?? json.definitions ?? {});
    return { title: String(json.info?.title ?? ''), version: String(json.info?.version ?? ''), operations, schemas };
  }
  if (!/^(openapi|swagger)\s*:/m.test(trimmed)) throw new Error('The document is not an OpenAPI specification.');
  const operations: string[] = [];
  const schemas: string[] = [];
  let section = '';
  let route = '';
  let inSchemas = false;
  let title = '';
  let version = '';
  for (const line of trimmed.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      section = line.replace(/:.*$/, '').trim();
      inSchemas = section === 'definitions';
      continue;
    }
    const indent = /^ */.exec(line)![0].length;
    const key = line.trim().replace(/:.*$/, '').replace(/^['"]|['"]$/g, '');
    if (section === 'info' && indent === 2 && key === 'title') title = line.split(':').slice(1).join(':').trim().replace(/^['"]|['"]$/g, '');
    if (section === 'info' && indent === 2 && key === 'version') version = line.split(':').slice(1).join(':').trim().replace(/^['"]|['"]$/g, '');
    if (section === 'paths' && indent === 2) route = key;
    else if (section === 'paths' && indent === 4 && methods.includes(key.toLowerCase())) operations.push(`${key.toUpperCase()} ${route}`);
    if (section === 'components' && indent === 2) inSchemas = key === 'schemas';
    else if (inSchemas && indent === (section === 'components' ? 4 : 2) && key) schemas.push(key);
  }
  return { title, version, operations, schemas };
}

export interface OpenApiDiff {
  addedOperations: string[];
  removedOperations: string[];
  addedSchemas: string[];
  removedSchemas: string[];
  changedLines: number;
  identical: boolean;
}

/** What changed between two versions of a specification (Refresh summary). */
export function diffOpenApi(before: string, after: string): OpenApiDiff {
  const a = summarizeOpenApi(before);
  const b = summarizeOpenApi(after);
  const minus = (x: string[], y: string[]) => x.filter(entry => !y.includes(entry));
  const left = before.split(/\r?\n/);
  const right = after.split(/\r?\n/);
  // Changed lines: lines not in the longest common subsequence (bounded to keep big documents fast).
  let changed: number;
  if (left.length * right.length <= 4_000_000) {
    let previous = new Array<number>(right.length + 1).fill(0);
    for (let i = 1; i <= left.length; i++) {
      const row = new Array<number>(right.length + 1).fill(0);
      for (let j = 1; j <= right.length; j++)
        row[j] = left[i - 1] === right[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], row[j - 1]);
      previous = row;
    }
    changed = left.length + right.length - 2 * previous[right.length];
  } else {
    const set = new Set(left);
    changed = right.filter(line => !set.has(line)).length + left.filter(line => !new Set(right).has(line)).length;
  }
  return {
    addedOperations: minus(b.operations, a.operations), removedOperations: minus(a.operations, b.operations),
    addedSchemas: minus(b.schemas, a.schemas), removedSchemas: minus(a.schemas, b.schemas),
    changedLines: changed, identical: before === after
  };
}

/** file:/// URL of a local specification (SourceUrl metadata), as Visual Studio records it. */
export function fileUrl(file: string): string {
  return 'file:///' + path.resolve(file).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((part, i) => i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)).join('/');
}

/** Local path of a file:/// URL, undefined for other URLs. */
export function filePathOf(url: string): string | undefined {
  if (!/^file:/i.test(url)) return undefined;
  const decoded = decodeURIComponent(url.replace(/^file:\/*/i, ''));
  return /^[A-Za-z]:/.test(decoded) ? decoded.replace(/\//g, path.sep) : '/' + decoded;
}

// ===== gRPC =====

export const grpcServiceTypes = ['Client', 'Server', 'Both', 'None'];

/** Packages of a gRPC reference: Grpc.AspNetCore for services (it brings the client and the tools), else the client packages. */
export function grpcPackages(services: string): string[] {
  return services === 'Server' || services === 'Both' ? ['Grpc.AspNetCore'] : ['Google.Protobuf', 'Grpc.Net.Client', 'Grpc.Tools'];
}

export function protoTemplate(namespace: string, packageName: string): string {
  return [
    'syntax = "proto3";',
    '',
    `option csharp_namespace = "${namespace}";`,
    '',
    `package ${packageName};`,
    '',
    '// The greeting service definition.',
    'service Greeter {',
    '  // Sends a greeting',
    '  rpc SayHello (HelloRequest) returns (HelloReply);',
    '}',
    '',
    '// The request message containing the user\'s name.',
    'message HelloRequest {',
    '  string name = 1;',
    '}',
    '',
    '// The response message containing the greetings.',
    'message HelloReply {',
    '  string message = 1;',
    '}',
    ''
  ].join('\n');
}

/** Services and rpc methods declared in a .proto file. */
export function protoServices(text: string): { name: string; methods: string[] }[] {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  return Array.from(clean.matchAll(/\bservice\s+(\w+)\s*\{([\s\S]*?)\n?\}/g)).map(match => ({
    name: match[1], methods: Array.from(match[2].matchAll(/\brpc\s+(\w+)/g)).map(m => m[1])
  }));
}

// ===== Azure service dependencies =====

export interface ServiceDependency {
  name: string;
  type: string;
  connectionId: string;
  file: string;
}

/** Dependencies of Properties/serviceDependencies*.json (Visual Studio "Service Dependencies"). */
export function readServiceDependencies(file: string, text: string): ServiceDependency[] {
  const json = parseJson(text) as { dependencies?: Record<string, { type?: string; connectionId?: string }> } | undefined;
  return Object.entries(json?.dependencies ?? {}).map(([name, value]) => ({
    name, type: String(value?.type ?? ''), connectionId: String(value?.connectionId ?? ''), file
  }));
}

// ===== Development certificates =====

export interface DevCertificate {
  thumbprint: string;
  subject: string;
  notBefore: string;
  notAfter: string;
  trustLevel: string;
  version: number;
  exportable: boolean;
  names: string[];
}

/** Certificates reported by `dotnet dev-certs https --check-trust-machine-readable` (undefined when the output is not JSON). */
export function parseDevCertificates(output: string): DevCertificate[] | undefined {
  const start = output.indexOf('[');
  if (start < 0) return undefined;
  try {
    const list = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1)) as Record<string, unknown>[];
    return list.map(entry => ({
      thumbprint: String(entry.Thumbprint ?? ''), subject: String(entry.Subject ?? ''),
      notBefore: String(entry.ValidityNotBefore ?? ''), notAfter: String(entry.ValidityNotAfter ?? ''),
      trustLevel: String(entry.TrustLevel ?? ''), version: Number(entry.Version ?? 0), exportable: entry.IsExportable !== false,
      names: Array.isArray(entry.X509SubjectAlternativeNameExtension) ? entry.X509SubjectAlternativeNameExtension.map(String) : []
    }));
  } catch {
    return undefined;
  }
}

/** Status from the exit code of `dotnet dev-certs https --check --trust` (0 trusted, 6 missing, 7 untrusted). */
export function devCertStatus(code: number): 'trusted' | 'missing' | 'untrusted' | 'unknown' {
  return code === 0 ? 'trusted' : code === 6 ? 'missing' : code === 7 ? 'untrusted' : 'unknown';
}

export interface ConfiguredCertificate {
  /** Configuration key (e.g. Kestrel:Endpoints:Https:Certificate). */
  key: string;
  path?: string;
  keyPath?: string;
  store?: string;
  subject?: string;
  /** Whether a password is configured (the value itself is never returned). */
  hasPassword: boolean;
  /** Configured password, only used to open the file. */
  password?: string;
}

/** Kestrel certificates of an appsettings file (Kestrel:Certificates:* and Kestrel:Endpoints:*:Certificate). */
export function kestrelCertificates(json: unknown): ConfiguredCertificate[] {
  type Section = Record<string, Record<string, unknown>>;
  const kestrel = (json as { Kestrel?: { Certificates?: Section; Endpoints?: Section } } | null | undefined)?.Kestrel;
  if (!kestrel || typeof kestrel !== 'object') return [];
  const list: ConfiguredCertificate[] = [];
  const add = (key: string, value: Record<string, unknown> | undefined) => {
    if (!value || typeof value !== 'object') return;
    list.push({
      key, path: typeof value.Path === 'string' ? value.Path : undefined, keyPath: typeof value.KeyPath === 'string' ? value.KeyPath : undefined,
      store: typeof value.Store === 'string' ? value.Store : undefined, subject: typeof value.Subject === 'string' ? value.Subject : undefined,
      hasPassword: typeof value.Password === 'string' && !!value.Password, password: typeof value.Password === 'string' ? value.Password : undefined
    });
  };
  for (const [name, value] of Object.entries<Record<string, unknown>>(kestrel.Certificates ?? {})) add(`Kestrel:Certificates:${name}`, value);
  for (const [name, value] of Object.entries<Record<string, unknown>>(kestrel.Endpoints ?? {}))
    add(`Kestrel:Endpoints:${name}:Certificate`, value?.Certificate as Record<string, unknown> | undefined);
  return list;
}

export const certificateExtensions = ['.pfx', '.p12', '.pem', '.crt', '.cer'];

// ===== Containers (.NET SDK container publishing) =====

export const containerProperties = ['EnableSdkContainerSupport', 'ContainerRegistry', 'ContainerRepository', 'ContainerImageTag', 'ContainerImageTags',
  'ContainerBaseImage', 'ContainerFamily', 'ContainerRuntimeIdentifier', 'ContainerWorkingDirectory', 'ContainerUser', 'ContainerArchiveOutputPath'];

/** Arguments of `dotnet publish` building a container image (to the local daemon, a registry or a tar archive). */
export function publishContainerArguments(project: string, configuration: string, archive?: string): string[] {
  const args = ['publish', project, '-c', configuration, '-t:PublishContainer', '-nologo'];
  if (archive) args.push(`-p:ContainerArchiveOutputPath=${archive}`);
  return args;
}

/** Default repository name of the SDK (lower-cased assembly name). */
export function defaultRepository(assembly: string): string {
  return assembly.toLowerCase().replace(/[^a-z0-9._/-]/g, '-');
}
