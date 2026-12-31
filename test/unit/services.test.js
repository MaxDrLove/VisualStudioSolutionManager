const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { parseJson, setJsonValue } = require('../../out/core/JsonEdit');
const s = require('../../out/core/Services');

// Pure logic of the services area: format-preserving JSON edits, user secrets, environments, Docker templates,
// WSDL / dotnet-svcutil, OpenAPI, gRPC, service dependencies, development certificates and containers.

test('setJsonValue preserves comments, indentation, line endings and the other members', () => {
  const text = '\uFEFF{\r\n  // profiles\r\n  "profiles": {\r\n    "App": {\r\n      "commandName": "Project",\r\n    },\r\n  },\r\n}\r\n';
  const set = setJsonValue(text, ['profiles', 'App', 'environmentVariables', 'ASPNETCORE_ENVIRONMENT'], 'Staging');
  assert.ok(set.startsWith('\uFEFF{\r\n  // profiles\r\n'));
  assert.ok(!/[^\r]\n/.test(set), 'CRLF kept');
  assert.equal(parseJson(set).profiles.App.environmentVariables.ASPNETCORE_ENVIRONMENT, 'Staging');
  assert.equal(parseJson(set).profiles.App.commandName, 'Project');
  const changed = setJsonValue(set, ['profiles', 'App', 'commandName'], 'Executable');
  assert.equal(changed, set.replace('"Project"', '"Executable"'));
  const removed = setJsonValue(changed, ['profiles', 'App', 'environmentVariables'], undefined);
  assert.equal(parseJson(removed).profiles.App.environmentVariables, undefined);
  assert.ok(removed.includes('// profiles'));
  assert.equal(setJsonValue('{\n    "a": 1\n}\n', ['b'], true), '{\n    "a": 1,\n    "b": true\n}\n');
});

test('user secrets: path, flattening, set and remove (nested sections, flat keys)', () => {
  assert.equal(s.userSecretsPath('abc-1', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32'), 'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\UserSecrets\\abc-1\\secrets.json');
  assert.equal(s.userSecretsPath('abc-1', {}, 'linux', '/home/me'), '/home/me/.microsoft/usersecrets/abc-1/secrets.json');
  assert.throws(() => s.userSecretsPath('..\\x', {}, 'win32', 'C:\\'));
  const text = '{\n  "ConnectionStrings": {\n    "Default": "Server=.;"\n  },\n  "Api:Key": "k",\n  "List": [1, true]\n}\n';
  assert.deepEqual(s.readSecrets(text).map(e => [e.key, e.value]), [['ConnectionStrings:Default', 'Server=.;'], ['Api:Key', 'k'], ['List:0', '1'], ['List:1', 'true']]);
  const updated = s.setSecret(text, 'connectionstrings:default', 'Server=db;');
  assert.equal(parseJson(updated).ConnectionStrings.Default, 'Server=db;');
  const added = s.setSecret(updated, 'Smtp:Password', 'p');
  assert.equal(parseJson(added)['Smtp:Password'], 'p');
  const removed = s.setSecret(added, 'ConnectionStrings:Default', undefined);
  assert.equal(parseJson(removed).ConnectionStrings, undefined, 'empty parent section removed');
  assert.equal(s.setSecret('', 'A', 'b'), '{\n  "A": "b"\n}\n');
  assert.ok(s.validSecretKey('A:B') && !s.validSecretKey(':A') && !s.validSecretKey('A::B') && !s.validSecretKey(' '));
});

test('environments: variable of a profile, names and appsettings files', () => {
  assert.equal(s.environmentVariableOf({ DOTNET_ENVIRONMENT: 'x' }, true), 'DOTNET_ENVIRONMENT');
  assert.equal(s.environmentVariableOf(undefined, true), 'ASPNETCORE_ENVIRONMENT');
  assert.equal(s.environmentVariableOf({}, false), 'DOTNET_ENVIRONMENT');
  assert.deepEqual(s.appSettingsEnvironments(['a/appsettings.json', 'a/appsettings.Development.json', 'appsettings.Prod-1.json', 'other.json']), ['Development', 'Prod-1']);
  assert.ok(s.validEnvironmentName('Staging') && !s.validEnvironmentName('bad name') && !s.validEnvironmentName(''));
});

test('Docker: Dockerfile of the Visual Studio template, launch profile and compose files', () => {
  const web = s.dockerfile({ name: 'App', file: 'App/App.csproj', references: ['Lib/Lib.csproj'], assembly: 'App', major: 8, web: true, os: 'Linux' });
  assert.match(web, /^FROM mcr\.microsoft\.com\/dotnet\/aspnet:8\.0 AS base\nUSER \$APP_UID\nWORKDIR \/app\nEXPOSE 8080\nEXPOSE 8081$/m);
  assert.match(web, /^FROM mcr\.microsoft\.com\/dotnet\/sdk:8\.0 AS build$/m);
  assert.match(web, /^COPY \["App\/App\.csproj", "App\/"\]\nCOPY \["Lib\/Lib\.csproj", "Lib\/"\]\nRUN dotnet restore "\.\/App\/App\.csproj"$/m);
  assert.match(web, /^WORKDIR "\/src\/App"$/m);
  assert.match(web, /^ENTRYPOINT \["dotnet", "App\.dll"\]$/m);
  const console = s.dockerfile({ name: 'Tool', file: 'Tool.csproj', references: [], assembly: 'MyTool', major: 10, web: false, os: 'Windows' });
  assert.match(console, /^FROM mcr\.microsoft\.com\/dotnet\/runtime:10\.0-nanoserver-1809 AS base\nWORKDIR \/app\n\n/m);
  assert.ok(!console.includes('EXPOSE') && !console.includes('USER'));
  assert.match(console, /^COPY \["Tool\.csproj", ""\]$/m);
  assert.equal(s.frameworkMajor('net8.0-windows'), 8);
  assert.equal(s.frameworkMajor('netstandard2.0'), 0);
  assert.ok(s.dockerignore().includes('**/bin\n'));
  assert.deepEqual(s.dockerLaunchProfile(false, 8), { name: 'Container (Dockerfile)', profile: { commandName: 'Docker' } });
  assert.equal(s.dockerLaunchProfile(true, 8).profile.environmentVariables.ASPNETCORE_HTTP_PORTS, '8080');
  const compose = s.composeFile('', 'app', 'App/Dockerfile');
  assert.equal(compose, 'services:\n  app:\n    image: ${DOCKER_REGISTRY-}app\n    build:\n      context: .\n      dockerfile: App/Dockerfile\n');
  const both = s.composeFile(compose, 'lib', 'Lib/Dockerfile');
  assert.ok(both.includes('  lib:\n') && both.includes('  app:\n'));
  assert.equal(s.composeFile(both, 'lib', 'Lib/Dockerfile'), both, 'existing service kept');
  const override = s.composeOverride('', 'app', true, 8);
  assert.ok(override.includes('ASPNETCORE_HTTP_PORTS=8080') && override.includes('/home/app/.microsoft/usersecrets:ro'));
  assert.equal(s.composeServiceName('My App.Web'), 'myapp.web');
});

const wsdl = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:tns="urn:calc" targetNamespace="urn:calc">
  <wsdl:portType name="ICalculator">
    <wsdl:operation name="Add"><wsdl:input message="tns:AddRequest"/></wsdl:operation>
    <wsdl:operation name="Subtract"/>
  </wsdl:portType>
  <wsdl:service name="CalculatorService">
    <wsdl:port name="BasicHttpBinding_ICalculator" binding="tns:BasicHttpBinding_ICalculator">
      <soap:address location="http://localhost:5000/Calculator.svc"/>
    </wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

test('WCF: WSDL summary, dotnet-svcutil arguments and ConnectedService.json round trip', () => {
  const summary = s.parseWsdl(wsdl);
  assert.equal(summary.targetNamespace, 'urn:calc');
  assert.deepEqual(summary.contracts, [{ name: 'ICalculator', operations: ['Add', 'Subtract'] }]);
  assert.deepEqual(summary.services, [{ name: 'CalculatorService', ports: [{ name: 'BasicHttpBinding_ICalculator', binding: 'BasicHttpBinding_ICalculator', address: 'http://localhost:5000/Calculator.svc' }] }]);
  assert.throws(() => s.parseWsdl('<html/>'));
  const options = { input: 'calc.wsdl', namespace: 'Calc', outputDir: 'Connected Services/Calc', collectionType: 'System.Collections.Generic.List`1', sync: true, internal: true, reuseTypes: false, targetFramework: 'net8.0' };
  const args = s.svcutilArguments(options);
  assert.deepEqual(args.slice(0, 7), ['calc.wsdl', '--outputDir', 'Connected Services/Calc', '--outputFile', 'Reference.cs', '--namespace', '*,Calc']);
  for (const flag of ['--sync', '--internal', '--noTypeReuse', '--collectionType']) assert.ok(args.includes(flag), flag);
  assert.ok(!s.svcutilArguments({ ...options, collectionType: 'System.Array', sync: false, internal: false, reuseTypes: true }).some(a => ['--sync', '--internal', '--noTypeReuse', '--collectionType'].includes(a)));
  const json = s.wcfConnectedService(options);
  assert.equal(JSON.parse(json).ProviderId, 'Microsoft.VisualStudio.ConnectedService.Wcf');
  assert.deepEqual(s.readWcfConnectedService(json, options.outputDir), options);
  assert.equal(s.readWcfConnectedService('{"ProviderId":"Other"}', 'x'), undefined);
  assert.ok(s.toolListed('Package Id      Version  Commands\n--------\ndotnet-svcutil  8.0.0  dotnet-svcutil\n', 'dotnet-svcutil'));
  assert.ok(!s.toolListed('Package Id  Version\n', 'dotnet-svcutil'));
  assert.ok(s.validNamespace('A.B_c') && !s.validNamespace('A..B') && !s.validNamespace('1A'));
});

const spec = JSON.stringify({ openapi: '3.0.1', info: { title: 'Pets', version: '1.0' }, paths: { '/pets': { get: {}, post: {} } }, components: { schemas: { Pet: {} } } }, null, 2);

test('OpenAPI: packages, file and class names, summary (JSON and YAML), diff and file URLs', () => {
  assert.deepEqual(s.openApiPackages('NSwagCSharp'), ['Newtonsoft.Json', 'NSwag.ApiDescription.Client', 'Microsoft.Extensions.ApiDescription.Client']);
  assert.ok(!s.openApiPackages('NSwagTypeScript').includes('Newtonsoft.Json'));
  assert.equal(s.openApiFileName('https://example.com/v1/swagger.json?x=1'), 'swagger.json');
  assert.equal(s.openApiFileName('https://example.com/'), 'openapi.json');
  assert.equal(s.openApiFileName('C:\\specs\\pet store.yaml'), 'petstore.yaml');
  assert.equal(s.defaultClassName('pet-store.json'), 'PetStoreClient');
  assert.deepEqual(s.summarizeOpenApi(spec), { title: 'Pets', version: '1.0', operations: ['GET /pets', 'POST /pets'], schemas: ['Pet'] });
  const yaml = 'openapi: 3.0.1\ninfo:\n  title: Pets\n  version: "2"\npaths:\n  /pets:\n    get:\n      responses: {}\ncomponents:\n  schemas:\n    Pet:\n      type: object\n';
  assert.deepEqual(s.summarizeOpenApi(yaml), { title: 'Pets', version: '2', operations: ['GET /pets'], schemas: ['Pet'] });
  assert.throws(() => s.summarizeOpenApi('{"a":1}'));
  const next = JSON.stringify({ openapi: '3.0.1', info: { title: 'Pets', version: '1.1' }, paths: { '/pets': { get: {} }, '/owners': { get: {} } }, components: { schemas: { Pet: {}, Owner: {} } } }, null, 2);
  const diff = s.diffOpenApi(spec, next);
  assert.deepEqual([diff.addedOperations, diff.removedOperations, diff.addedSchemas, diff.removedSchemas, diff.identical], [['GET /owners'], ['POST /pets'], ['Owner'], [], false]);
  assert.ok(diff.changedLines > 0);
  assert.equal(s.diffOpenApi(spec, spec).changedLines, 0);
  if (process.platform === 'win32') {
    const url = s.fileUrl('C:\\My Specs\\a&b.json');
    assert.equal(url, 'file:///C:/My%20Specs/a%26b.json');
    assert.equal(s.filePathOf(url), 'C:\\My Specs\\a&b.json');
  }
  assert.equal(s.filePathOf('https://example.com/a.json'), undefined);
});

test('gRPC: packages, proto template services and service dependencies', () => {
  assert.deepEqual(s.grpcPackages('Client'), ['Google.Protobuf', 'Grpc.Net.Client', 'Grpc.Tools']);
  assert.deepEqual(s.grpcPackages('Both'), ['Grpc.AspNetCore']);
  const proto = s.protoTemplate('Lib.Protos', 'greet');
  assert.match(proto, /option csharp_namespace = "Lib\.Protos";/);
  assert.deepEqual(s.protoServices(proto + '\n/* service Hidden { rpc X } */\nservice Other {\n  rpc A (R) returns (R);\n  rpc B (R) returns (R);\n}\n'),
    [{ name: 'Greeter', methods: ['SayHello'] }, { name: 'Other', methods: ['A', 'B'] }]);
  const deps = s.readServiceDependencies('serviceDependencies.json', '{ "dependencies": { "secrets1": { "type": "secrets" }, "storage1": { "type": "storage", "connectionId": "AzureStorage" } } }');
  assert.deepEqual(deps.map(d => [d.name, d.type, d.connectionId]), [['secrets1', 'secrets', ''], ['storage1', 'storage', 'AzureStorage']]);
});

test('certificates: dev-certs output, status codes and Kestrel configuration', () => {
  const output = 'Some text\n[{"Thumbprint":"AB12","Subject":"CN=localhost","X509SubjectAlternativeNameExtension":["localhost","*.dev.localhost"],"Version":4,"ValidityNotBefore":"2025-01-01T00:00:00","ValidityNotAfter":"2026-01-01T00:00:00","IsHttpsDevelopmentCertificate":true,"IsExportable":true,"TrustLevel":"None"}]\n';
  assert.deepEqual(s.parseDevCertificates(output), [{ thumbprint: 'AB12', subject: 'CN=localhost', notBefore: '2025-01-01T00:00:00', notAfter: '2026-01-01T00:00:00', trustLevel: 'None', version: 4, exportable: true, names: ['localhost', '*.dev.localhost'] }]);
  assert.equal(s.parseDevCertificates('No certificate'), undefined);
  assert.deepEqual([0, 6, 7, 1].map(s.devCertStatus), ['trusted', 'missing', 'untrusted', 'unknown']);
  const kestrel = s.kestrelCertificates({ Kestrel: { Certificates: { Default: { Path: 'cert.pfx', Password: 'secret' } }, Endpoints: { Https: { Url: 'https://*:5001', Certificate: { Subject: 'localhost', Store: 'My' } }, Http: { Url: 'http://*:5000' } } } });
  assert.deepEqual(kestrel.map(c => [c.key, c.path, c.store, c.subject, c.hasPassword]),
    [['Kestrel:Certificates:Default', 'cert.pfx', undefined, undefined, true], ['Kestrel:Endpoints:Https:Certificate', undefined, 'My', 'localhost', false]]);
  assert.deepEqual(s.kestrelCertificates({}), []);
});

test('containers: publish arguments and default repository', () => {
  assert.deepEqual(s.publishContainerArguments('Lib.csproj', 'Release', path.join('bin', 'image.tar.gz')),
    ['publish', 'Lib.csproj', '-c', 'Release', '-t:PublishContainer', '-nologo', `-p:ContainerArchiveOutputPath=${path.join('bin', 'image.tar.gz')}`]);
  assert.equal(s.publishContainerArguments('Lib.csproj', 'Debug').length, 6);
  assert.equal(s.defaultRepository('My App'), 'my-app');
  assert.ok(s.containerProperties.includes('ContainerRepository'));
});
