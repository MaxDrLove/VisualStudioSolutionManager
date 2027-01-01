const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { parseJson, renameJsonKey, setJsonValue } = require('../../out/core/JsonEdit');
const h = require('../../out/core/HttpFile');
const launch = require('../../out/core/Launch');
const p = require('../../out/core/Publish');
const s = require('../../out/core/Services');
const x = require('../../out/core/ConfigTransforms');

// Pure logic of the services area: format-preserving JSON edits, user secrets, environments, Docker templates,
// WSDL / dotnet-svcutil, OpenAPI, gRPC, service dependencies, development certificates, containers, publish profiles,
// Web.config transforms and .http files (Endpoints Explorer).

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

// Publish profiles as Visual Studio writes them: Folder profiles of .NET projects and of ASP.NET Core projects (web template).
const vsFolder = {
  Configuration: 'Release', Platform: 'Any CPU', PublishDir: 'bin\\Release\\net8.0\\publish\\', PublishProtocol: 'FileSystem', _TargetId: 'Folder',
  TargetFramework: 'net8.0', SelfContained: 'false'
};
const vsWebFolder = {
  DeleteExistingFiles: 'false', LastUsedBuildConfiguration: 'Release', LastUsedPlatform: 'Any CPU', PublishProvider: 'FileSystem',
  PublishUrl: 'bin\\Release\\net8.0\\publish\\', WebPublishMethod: 'FileSystem', _TargetId: 'Folder', TargetFramework: 'net8.0'
};
const noDefaults = { framework: 'net8.0', properties: {} };

test('publish profiles: kinds of the Visual Studio profiles and the property of the folder location', () => {
  const kinds = [
    [vsFolder, 'folder'], [vsWebFolder, 'folder'], [{ PublishDir: 'out\\', RuntimeIdentifier: 'linux-x64' }, 'folder'],
    [{ PublishProtocol: 'ClickOnce', PublishDir: 'bin\\publish\\', PublishUrl: 'bin\\publish\\' }, 'clickOnce'],
    [{ WebPublishMethod: 'ZipDeploy', PublishProvider: 'AzureWebSite', _TargetId: 'AzureWebApp' }, 'azure'],
    [{ WebPublishMethod: 'MSDeploy', MSDeployServiceURL: 'server', _TargetId: 'IISWebDeploy' }, 'webDeploy'],
    [{ WebPublishMethod: 'Package', PackageLocation: 'app.zip' }, 'package'], [{ WebPublishMethod: 'FTP', PublishUrl: 'ftp://host/site' }, 'ftp'],
    [{ WebPublishMethod: 'Custom', PublishProvider: 'ContainerRegistry', _TargetId: 'DockerHub' }, 'container'],
    [{ WebPublishMethod: 'Custom', _TargetId: 'Something' }, 'other'], [{ publishprotocol: 'clickonce' }, 'clickOnce']
  ];
  for (const [properties, kind] of kinds) assert.equal(p.profileKind(properties), kind, JSON.stringify(properties));
  assert.equal(p.locationProperty(vsFolder), 'PublishDir');
  assert.equal(p.locationProperty(vsWebFolder), 'PublishUrl');
});

test('publish profiles: Folder settings and the changes Visual Studio makes with them', () => {
  assert.deepEqual(p.folderSettings(vsFolder, noDefaults), {
    location: 'bin\\Release\\net8.0\\publish\\', configuration: 'Release', platform: 'Any CPU', framework: 'net8.0', selfContained: false, runtime: '',
    singleFile: false, readyToRun: false, trimmed: false, deleteExisting: false
  });
  // The project's values apply where the profile sets nothing; the web template stores LastUsed* names.
  const web = p.folderSettings(vsWebFolder, { framework: 'net9.0', properties: { RuntimeIdentifier: 'linux-x64', PublishSingleFile: 'True' } });
  assert.deepEqual([web.configuration, web.platform, web.runtime, web.singleFile, web.framework], ['Release', 'Any CPU', 'linux-x64', true, 'net8.0']);
  // A runtime: the default location follows it.
  assert.deepEqual(p.folderChanges(vsFolder, noDefaults, { runtime: 'win-x64' }), { PublishDir: 'bin\\Release\\net8.0\\publish\\win-x64\\', RuntimeIdentifier: 'win-x64' });
  const specific = {
    ...vsFolder, PublishDir: 'bin\\Release\\net8.0\\publish\\win-x64\\', RuntimeIdentifier: 'win-x64', SelfContained: 'true', PublishSingleFile: 'true',
    PublishReadyToRun: 'true', PublishTrimmed: 'true'
  };
  // Back to Portable: framework-dependent, without single file, ReadyToRun or trimming.
  assert.deepEqual(p.folderChanges(specific, noDefaults, { runtime: '' }), {
    PublishDir: 'bin\\Release\\net8.0\\publish\\', RuntimeIdentifier: null, SelfContained: 'false', PublishSingleFile: 'false', PublishReadyToRun: 'false',
    PublishTrimmed: 'false'
  });
  assert.deepEqual(p.folderChanges(specific, noDefaults, { selfContained: false }), { SelfContained: 'false', PublishTrimmed: 'false' });
  // A chosen location stays; the web template keeps its own names; a runtime the project sets is emptied, not removed.
  assert.deepEqual(p.folderChanges({ ...vsFolder, PublishDir: 'D:\\deploy\\app' }, noDefaults, { configuration: 'Debug' }), { Configuration: 'Debug' });
  assert.deepEqual(p.folderChanges(vsWebFolder, noDefaults, { configuration: 'Debug', location: 'out\\site' }), { PublishUrl: 'out\\site\\', LastUsedBuildConfiguration: 'Debug' });
  assert.deepEqual(p.folderChanges({ ...vsFolder, RuntimeIdentifier: 'win-x64' }, { framework: 'net8.0', properties: { RuntimeIdentifier: 'win-x64' } }, { runtime: '' }),
    { RuntimeIdentifier: '' });
  // An emptied framework or configuration is removed (an empty TargetFramework would override the project's), never written empty.
  assert.deepEqual(p.folderChanges({ ...vsFolder, TargetFramework: 'net9.0', PublishDir: 'bin\\Release\\net9.0\\publish\\' }, noDefaults, { framework: '' }),
    { PublishDir: 'bin\\Release\\net8.0\\publish\\', TargetFramework: null });
  assert.deepEqual(p.folderChanges(vsFolder, noDefaults, { configuration: ' ' }), { Configuration: null });
  assert.deepEqual(p.folderChanges({ PublishDir: 'out\\' }, noDefaults, { framework: '' }), {});
  assert.equal(p.defaultLocation({ configuration: 'Release', framework: '', runtime: '' }), 'bin\\Release\\publish\\');
});

test('publish profiles: target folder, publish request and problems', () => {
  const file = 'C:\\src\\App\\Properties\\PublishProfiles\\FolderProfile.pubxml';
  const profile = properties => ({ name: 'FolderProfile', file, properties, user: false });
  const settings = properties => p.folderSettings(properties, noDefaults);
  const folder = properties => p.profileFolder('C:\\src\\App\\App.csproj', profile(properties), settings(properties), 'win32');
  assert.equal(folder(vsFolder), 'C:\\src\\App\\bin\\Release\\net8.0\\publish');
  assert.equal(folder({ ...vsFolder, PublishDir: 'D:\\deploy\\app\\' }), 'D:\\deploy\\app');
  assert.equal(folder({ ...vsFolder, PublishDir: '$(MSBuildThisFileDirectory)..\\..\\out\\$(Configuration)\\' }), 'C:\\src\\App\\out\\Release');
  assert.equal(folder({ ...vsFolder, Drop: 'C:\\drop', PublishDir: '$(Drop)\\$(TargetFramework)\\' }), 'C:\\drop\\net8.0');
  assert.equal(folder({ ...vsFolder, PublishDir: '$(SolutionDir)out\\' }), undefined);
  // No location: the .NET SDK default, with the platform folder.
  assert.equal(folder({ Configuration: 'Debug', Platform: 'x64', RuntimeIdentifier: 'win-x64' }), 'C:\\src\\App\\bin\\x64\\Debug\\net8.0\\win-x64\\publish');
  assert.equal(p.profileFolder('/src/App/App.csproj', { ...profile(vsFolder), file: '/src/App/Properties/PublishProfiles/FolderProfile.pubxml' },
    settings(vsFolder), 'linux'), '/src/App/bin/Release/net8.0/publish');

  assert.deepEqual(p.publishRequest(profile(vsFolder), settings(vsFolder), ['net8.0'], 'C:\\x'), { profile: 'FolderProfile', configuration: 'Release', platform: 'AnyCPU' });
  const multi = { ...vsFolder, TargetFramework: 'net9.0' };
  assert.equal(p.publishRequest(profile(multi), settings(multi), ['net8.0', 'net9.0'], 'C:\\x').framework, 'net9.0');
  assert.deepEqual(p.publishRequest(profile(vsWebFolder), settings(vsWebFolder), ['net8.0'], 'C:\\src\\App\\site'),
    { profile: 'FolderProfile', configuration: 'Release', platform: 'AnyCPU', publishDir: `C:\\src\\App\\site${path.sep}` });

  assert.deepEqual(p.profileProblems(settings(vsFolder), ['net8.0']), []);
  assert.match(p.profileProblems(settings({ ...vsFolder, TargetFramework: 'net6.0' }), ['net8.0', 'net9.0'])[0], /net6\.0.*net8\.0, net9\.0/);
  assert.equal(p.profileProblems(settings({ ...vsFolder, SelfContained: 'true', PublishSingleFile: 'true', PublishReadyToRun: 'true' }), ['net8.0']).length, 3);
  assert.equal(p.profileProblems(settings({ ...vsFolder, RuntimeIdentifier: 'win-x64', PublishTrimmed: 'true' }), ['net8.0']).length, 1);
});

test('publish profiles: Visual Studio templates, profile names and folders never emptied', () => {
  assert.equal(p.folderProfileText({ web: false, configuration: 'Release', platform: 'AnyCPU', framework: 'net8.0', location: 'bin\\Release\\net8.0\\publish\\' }),
    '\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n<!--\r\nhttps://go.microsoft.com/fwlink/?LinkID=208121.\r\n-->\r\n<Project>\r\n  <PropertyGroup>\r\n' +
    '    <Configuration>Release</Configuration>\r\n    <Platform>Any CPU</Platform>\r\n    <PublishDir>bin\\Release\\net8.0\\publish\\</PublishDir>\r\n' +
    '    <PublishProtocol>FileSystem</PublishProtocol>\r\n    <_TargetId>Folder</_TargetId>\r\n    <TargetFramework>net8.0</TargetFramework>\r\n' +
    '    <SelfContained>false</SelfContained>\r\n  </PropertyGroup>\r\n</Project>\r\n');
  const web = p.folderProfileText({ web: true, configuration: 'Release', platform: 'x64', framework: 'net9.0', location: 'out & more\\' });
  assert.match(web, /<LastUsedBuildConfiguration>Release<\/LastUsedBuildConfiguration>\r\n {4}<LastUsedPlatform>x64<\/LastUsedPlatform>/);
  assert.match(web, /<PublishUrl>out &amp; more\\<\/PublishUrl>\r\n {4}<WebPublishMethod>FileSystem<\/WebPublishMethod>/);
  assert.match(web, /<SiteUrlToLaunchAfterPublish \/>/);

  assert.equal(p.nextProfileName([]), 'FolderProfile');
  assert.equal(p.nextProfileName(['folderprofile', 'FolderProfile1']), 'FolderProfile2');
  assert.equal(p.profileNameProblem('Local', ['FolderProfile']), undefined);
  for (const name of ['', '  ', 'a/b', 'a:b', 'name.', 'CON', 'tab\there', 'folderprofile']) assert.ok(p.profileNameProblem(name, ['FolderProfile']), name);

  const home = path.resolve(os.homedir());
  const project = path.join(home, 'src', 'App', 'App.csproj');
  const solution = path.join(home, 'src', 'App.slnx');
  for (const folder of [path.join(home, 'src', 'App', 'bin', 'publish'), path.join(home, 'deploy')]) assert.equal(p.deletionProblem(folder, project, solution), undefined, folder);
  for (const folder of [path.parse(home).root, home, path.join(home, 'src'), path.join(home, 'src', 'App')]) assert.ok(p.deletionProblem(folder, project, solution), folder);
});

test('config transforms: names, new transform files, the temporary MSBuild project and the TransformXml messages', () => {
  const folder = path.join(os.tmpdir(), 'Web App');
  const web = path.join(folder, 'Web.config');
  assert.equal(x.transformSource(path.join(folder, 'Web.Release.config')), web);
  assert.equal(x.transformSource(path.join(folder, 'My.App.Staging.config')), path.join(folder, 'My.App.config'));
  assert.equal(x.transformSource(web), undefined);
  assert.equal(x.transformFile(web, 'Staging'), path.join(folder, 'Web.Staging.config'));
  // Release of an ASP.NET (.NET Framework) project removes debug compilation, like the VS template.
  assert.match(x.newTransform('Release', true), /<configuration xmlns:xdt="http:\/\/schemas\.microsoft\.com\/XML-Document-Transform">[\s\S]*<compilation xdt:Transform="RemoveAttributes\(debug\)" \/>/);
  assert.doesNotMatch(x.newTransform('Release', false), /<compilation/);
  assert.doesNotMatch(x.newTransform('Debug', true), /<compilation/);
  assert.ok(!/[^\r]\n/.test(x.newTransform('Debug', true)), 'CRLF');

  // Paths are escaped for XML and MSBuild (%, $, @, ;, ').
  const project = x.transformProject(path.join(folder, "a;b's $(x)@1%.config"), path.join(folder, 'T&1.config'), path.join(folder, 'out.config'));
  assert.ok(project.includes(`Source="${path.join(folder, 'a%3Bb%27s %24(x)%401%25.config')}"`), project);
  assert.ok(project.includes(`Transform="${path.join(folder, 'T&amp;1.config')}"`), project);
  assert.match(project, /<UsingTask TaskName="TransformXml" AssemblyFile="\$\(MsXdtTasks\)"/);

  const transform = path.join(folder, 'Web.Release.config');
  assert.deepEqual(x.parseTransformMessages([
    "  Tasks: C:\\dotnet\\sdk\\Microsoft.NET.Sdk.Publish.Tasks.dll",
    `${transform}(5,6): warning : Aucun élément du document source ne correspond à '/configuration/appSettings/add[@key='Missing']' [C:\\Temp\\ms-xdt-1\\transform.proj]`,
    `${transform}(3,16): error : Impossible de résoudre 'Bogus' en tant que type de Transform [C:\\Temp\\ms-xdt-1\\transform.proj]`,
    'C:\\Temp\\ms-xdt-1\\transform.proj : error MSB4036: The "TransformXml" task was not found. [C:\\Temp\\ms-xdt-1\\transform.proj]'
  ].join('\r\n'), transform), [
    { file: transform, line: 4, column: 5, severity: 'warning', code: undefined, message: "Aucun élément du document source ne correspond à '/configuration/appSettings/add[@key='Missing']'" },
    { file: transform, line: 2, column: 15, severity: 'error', code: undefined, message: "Impossible de résoudre 'Bogus' en tant que type de Transform" },
    { file: transform, line: 0, column: 0, severity: 'error', code: 'MSB4036', message: 'The "TransformXml" task was not found.' }
  ]);
});

test('launch profiles: renaming a member in place, the fields and defaults of each kind and free profile names', () => {
  const text = '\uFEFF{\r\n  "profiles": {\r\n    // main\r\n    "App": { "commandName": "Project" }, // keep\r\n    "Tool": { "commandName": "Executable" }\r\n  }\r\n}\r\n';
  const renamed = renameJsonKey(text, ['profiles', 'App'], 'App "HTTPS"');
  assert.equal(renamed, text.replace('"App":', '"App \\"HTTPS\\"":'));
  assert.deepEqual(Object.keys(parseJson(renamed).profiles), ['App "HTTPS"', 'Tool']);
  assert.throws(() => renameJsonKey(text, ['profiles', 'App'], 'Tool'), /already exists/);
  assert.throws(() => renameJsonKey(text, ['profiles', 'Missing'], 'X'), /No member/);

  const keys = kind => launch.fieldsOf(kind).map(f => f.key);
  assert.deepEqual(keys('Executable').slice(0, 3), ['executablePath', 'commandLineArgs', 'workingDirectory']);
  assert.ok(keys('Project').includes('applicationUrl') && !keys('Project').includes('executablePath'));
  assert.deepEqual(keys('Docker'), ['launchBrowser', 'launchUrl', 'publishAllPorts', 'useSSL', 'DockerfileRunArguments']);
  // Unknown kinds (MsixPackage, custom debug targets...) keep the common fields only.
  assert.deepEqual(keys('MsixPackage'), ['commandLineArgs', 'workingDirectory']);
  assert.equal(launch.fieldsOf('Project').find(f => f.key === 'hotReloadEnabled').default, true);

  assert.deepEqual(launch.newProfile('Project', false), { commandName: 'Project' });
  assert.deepEqual(launch.newProfile('Project', true), { commandName: 'Project', launchBrowser: true, environmentVariables: { ASPNETCORE_ENVIRONMENT: 'Development' } });
  assert.deepEqual(launch.newProfile('Executable', true), { commandName: 'Executable', executablePath: '' });
  assert.equal(launch.newProfile('SdkContainer', true).launchUrl, '{Scheme}://{ServiceHost}:{ServicePort}');
  assert.deepEqual(launch.newProfile('WSL2', false), { commandName: 'WSL2', launchBrowser: false, distributionName: '' });
  assert.ok(launch.profileKinds.every(kind => launch.newProfile(kind, true).commandName === kind));

  assert.equal(launch.uniqueProfileName([], 'App'), 'App');
  assert.equal(launch.uniqueProfileName(['app', 'App 2'], 'App'), 'App 3');
});

// .http files of Visual Studio: request blocks, # @name, comments, file variables (the last definition before a request
// wins over the environment), http-client.env.json in a parent folder with $shared and the .user file, dynamic variables.
test('.http files: requests, variables, environments and dynamic variables', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-http-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const api = path.join(dir, 'Api');
  fs.mkdirSync(api);
  const httpFile = path.join(api, 'Api.http');
  const file = h.parseHttpFile([
    '@Api_HostAddress = http://localhost:5076', '@path = /weatherforecast', '',
    '# @name forecast', 'GET {{Api_HostAddress}}{{path}}/?days={{days}} HTTP/1.1', 'Accept: application/json', '# a comment between headers',
    'X-User: {{$processEnv MS_HTTP_USER}}', '', '###', '',
    '// @name login', 'POST {{HostAddress}}/login', 'Content-Type: application/json', '', '{', '  "user": "{{user}}"', '}', '', '', '###',
    'https://example.com/plain HTTP/2', '###', '@path = /overridden', 'DELETE {{Api_HostAddress}}{{path}}', ''].join('\r\n'));
  assert.deepEqual(file.variables.map(v => [v.line, v.name, v.value]),
    [[0, 'Api_HostAddress', 'http://localhost:5076'], [1, 'path', '/weatherforecast'], [23, 'path', '/overridden']]);
  assert.deepEqual(file.requests.map(r => [r.line, r.name, r.method, r.url, r.headers, r.body]), [
    [4, 'forecast', 'GET', '{{Api_HostAddress}}{{path}}/?days={{days}}', [['Accept', 'application/json'], ['X-User', '{{$processEnv MS_HTTP_USER}}']], undefined],
    [12, 'login', 'POST', '{{HostAddress}}/login', [['Content-Type', 'application/json']], '{\n  "user": "{{user}}"\n}'],
    [21, undefined, 'GET', 'https://example.com/plain', [], undefined],
    [24, undefined, 'DELETE', '{{Api_HostAddress}}{{path}}', [], undefined]
  ]);
  assert.equal(h.requestAt(file, 8), file.requests[0]);
  assert.equal(h.requestAt(file, 3), undefined);

  fs.writeFileSync(path.join(dir, 'http-client.env.json'), JSON.stringify({
    $shared: { HostAddress: 'https://localhost:7001', user: 'shared' },
    dev: { user: 'dev', days: 3, Api_HostAddress: 'http://ignored' },
    staging: { HostAddress: 'https://staging.contoso.com' }
  }));
  fs.writeFileSync(path.join(dir, 'http-client.env.json.user'), JSON.stringify({ dev: { user: 'me' } }));
  assert.deepEqual(h.environmentFiles(httpFile), [path.join(dir, 'http-client.env.json')]);
  assert.deepEqual(h.environmentNames(httpFile), ['dev', 'staging']);
  const dev = h.environmentVariables(httpFile, 'dev');
  assert.deepEqual(dev, { HostAddress: 'https://localhost:7001', user: 'me', days: '3', Api_HostAddress: 'http://ignored' });
  const resolve = (index, environment, env = {}) => h.resolveRequest(file, file.requests[index], httpFile, environment, { env });
  assert.deepEqual(resolve(0, dev, { MS_HTTP_USER: 'max' }), {
    method: 'GET', url: 'http://localhost:5076/weatherforecast/?days=3', headers: [['Accept', 'application/json'], ['X-User', 'max']], body: undefined
  });
  assert.equal(resolve(1, dev).body, '{\n  "user": "me"\n}');
  assert.equal(resolve(1, h.environmentVariables(httpFile, 'staging')).url, 'https://staging.contoso.com/login');
  assert.equal(resolve(3, dev).url, 'http://localhost:5076/overridden');
  assert.throws(() => resolve(1, {}), /Undefined variables: HostAddress, user\./);
  assert.throws(() => resolve(0, {}), /Undefined variables: days, \$processEnv MS_HTTP_USER\./);
  assert.throws(() => h.resolveRequest(h.parseHttpFile('GET {{a}}\n'), h.parseHttpFile('GET {{a}}\n').requests[0], httpFile, { a: 'ftp://x' }),
    /does not start with http:\/\/ or https:\/\//);

  const dynamic = expression => h.dynamicVariable(expression, httpFile, {});
  assert.match(dynamic('$guid'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(['5', '6'].includes(dynamic('$randomInt 5 7')));
  assert.ok(Math.abs(Number(dynamic('$timestamp 1 d')) - (Math.floor(Date.now() / 1000) + 86400)) <= 2);
  assert.match(dynamic('$datetime iso8601'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}\+00:00$/);
  assert.match(dynamic('$localDatetime'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}[+-]\d\d:\d\d$/);
  assert.match(dynamic('$datetime rfc1123'), /^\w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT$/);
  const lastYear = new Date();
  lastYear.setFullYear(lastYear.getFullYear() - 1);
  const pad = n => String(n).padStart(2, '0');
  assert.equal(dynamic('$datetime "dd-MM-yyyy" -1 y'), `${pad(lastYear.getUTCDate())}-${pad(lastYear.getUTCMonth() + 1)}-${lastYear.getUTCFullYear()}`);
  assert.equal(h.formatDate(new Date(Date.UTC(2024, 0, 17, 22, 59, 55, 534)), "yyyy-MM-dd'T'HH:mm:ss.fffffffzzz", true), '2024-01-17T22:59:55.5340000+00:00');
  assert.equal(h.formatDate(new Date(Date.UTC(2024, 0, 7, 9, 5, 3)), 'dddd d MMMM yy, h:mm:ss tt', true), 'Sunday 7 January 24, 9:05:03 AM');
  assert.equal(dynamic('$processEnv MS_HTTP_MISSING'), undefined);
  assert.equal(dynamic('$unknown'), undefined);
  fs.writeFileSync(path.join(api, '.env'), '# comment\nexport USERNAME="fromDotenv"\n');
  assert.equal(dynamic('$dotenv USERNAME'), 'fromDotenv');
});

// Secrets of environment files: AspnetUserSecrets reads secrets.json of the project next to the environment file
// (APPDATA and HOME point to the temporary folder), unsupported providers are reported when a request uses them.
test('.http environment secrets: user secrets of the project, unsupported providers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-http-'));
  const saved = { APPDATA: process.env.APPDATA, HOME: process.env.HOME };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.APPDATA = path.join(dir, 'AppData');
  process.env.HOME = path.join(dir, 'home');
  fs.writeFileSync(path.join(dir, 'Api.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><UserSecretsId>ms-http-test</UserSecretsId></PropertyGroup></Project>');
  const environment = path.join(dir, 'http-client.env.json');
  fs.writeFileSync(environment, JSON.stringify({ dev: {
    ApiKey: { provider: 'AspnetUserSecrets', secretName: 'config:ApiKey' }, Missing: { provider: 'AspnetUserSecrets', secretName: 'nope' },
    Vault: { provider: 'AzureKeyVault', secretName: 'key', resourceId: '/subscriptions/x' }
  } }));
  const secrets = s.userSecretsPath('ms-http-test');
  assert.ok(secrets.startsWith(dir));
  fs.mkdirSync(path.dirname(secrets), { recursive: true });
  fs.writeFileSync(secrets, JSON.stringify({ config: { ApiKey: 'secret-key' } }));
  const httpFile = path.join(dir, 'Api.http');
  const variables = h.environmentVariables(httpFile, 'dev');
  assert.deepEqual(variables.ApiKey, { provider: 'AspnetUserSecrets', secretName: 'config:ApiKey', file: environment });
  const url = text => {
    const file = h.parseHttpFile(text);
    return h.resolveRequest(file, file.requests[0], httpFile, variables).url;
  };
  assert.equal(url('GET https://localhost/{{ApiKey}}'), 'https://localhost/secret-key');
  assert.throws(() => url('GET https://localhost/{{Missing}}'), /Missing: the user secret "nope" is not defined \(UserSecretsId ms-http-test\)/);
  assert.throws(() => url('GET https://localhost/{{Vault}}'), /Vault: the AzureKeyVault provider is not supported/);
  assert.equal(url('GET https://localhost/'), 'https://localhost/');
});

test('.http environment values encrypted with DPAPI are decrypted for the current Windows user', { skip: process.platform !== 'win32' }, () => {
  const { execFileSync } = require('node:child_process');
  const encrypted = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::Unicode.GetBytes('Héllo, World!'), $null, 'CurrentUser'))"],
  { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(h.secretValue('dpapiValue', { provider: 'Encrypted', value: encrypted, file: 'http-client.env.json' }), 'Héllo, World!');
  assert.throws(() => h.secretValue('bad', { provider: 'Encrypted', value: 'not base64!', file: 'http-client.env.json' }), /bad: the encrypted value is not Base64/);
});

// Generate Request of Endpoints Explorer: the format of Visual Studio (host address variable, Accept header, ### separator),
// route parameters declared as variables, request bodies for POST/PUT/PATCH, line endings of the existing file.
test('Generate Request appends requests to .http files like Visual Studio', () => {
  const host = { name: h.hostVariable('Api'), address: 'http://localhost:5076' };
  assert.equal(h.hostVariable('My Api'), 'My_Api_HostAddress');
  assert.deepEqual(h.appendRequest('', host, { method: 'GET', route: '/weatherforecast' }), {
    text: '@Api_HostAddress = http://localhost:5076\n\nGET {{Api_HostAddress}}/weatherforecast/\nAccept: application/json\n\n###\n', line: 2
  });
  const template = '@Api_HostAddress = http://localhost:5076\r\n\r\nGET {{Api_HostAddress}}/weatherforecast/\r\nAccept: application/json\r\n\r\n###\r\n';
  const put = h.appendRequest(template, host, { method: 'PUT', route: '/todos/{id:int}/items/{*rest}' });
  assert.deepEqual(put, {
    text: `${template}\r\n@id=0\r\n@rest=0\r\nPUT {{Api_HostAddress}}/todos/{{id}}/items/{{rest}}\r\nAccept: application/json\r\nContent-Type: application/json\r\n\r\n{\r\n}\r\n\r\n###\r\n`,
    line: 9
  });
  const parsed = h.parseHttpFile(put.text);
  const request = h.requestAt(parsed, put.line);
  assert.deepEqual(h.resolveRequest(parsed, request, 'Api.http'),
    { method: 'PUT', url: 'http://localhost:5076/todos/0/items/0', headers: [['Accept', 'application/json'], ['Content-Type', 'application/json']], body: '{\n}' });
  assert.deepEqual(h.appendRequest('@id=5\nGET https://contoso.com/{{id}}', host, { method: 'ANY', route: '/items/{id}' }), {
    text: '@Api_HostAddress = http://localhost:5076\n\n@id=5\nGET https://contoso.com/{{id}}\n\n###\n\nGET {{Api_HostAddress}}/items/{{id}}\nAccept: application/json\n\n###\n',
    line: 7
  });
});

// Send Request against a local server: responses, request variables of a named request (JSONPath and headers),
// cancellation and timeout.
test('Send Request: responses, request variables of named requests, cancellation and timeout', async t => {
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => body += chunk);
    request.on('end', () => {
      if (request.url === '/slow') return;
      if (request.url === '/login') {
        response.writeHead(200, { 'Content-Type': 'application/json', 'X-Session': 's1' });
        return response.end(JSON.stringify({ token: `t-${JSON.parse(body).user}`, roles: ['admin'] }));
      }
      response.writeHead(201, 'Created', { 'Content-Type': 'text/plain' });
      response.end(`${request.method} ${request.url} ${request.headers.authorization} ${request.headers['x-session']}`);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const file = h.parseHttpFile([`@base = http://127.0.0.1:${server.address().port}`, '# @name login', 'POST {{base}}/login', 'Content-Type: application/json', '',
    '{ "user": "max" }', '###', 'GET {{base}}/me', 'Authorization: Bearer {{login.response.body.$.token}}', 'X-Session: {{login.response.headers.x-session}}',
    '###', 'GET {{base}}/slow'].join('\n'));
  const named = new Map();
  const resolve = index => h.resolveRequest(file, file.requests[index], 'Api.http', {}, { named: name => named.get(name) });
  assert.throws(() => resolve(1), /Send the request "login" first/);
  const loginRequest = resolve(0);
  const login = await h.sendHttpRequest(loginRequest);
  assert.equal(login.status, 200);
  assert.match(h.formatHttpResponse(login), /^HTTP\/1\.1 200 OK\n[^]*\n\n\{\n {2}"token": "t-max",\n {2}"roles": \[\n {4}"admin"\n {2}\]\n\}$/);
  assert.equal(h.jsonPathValue(login.body.toString(), '$.roles[0]'), 'admin');
  assert.equal(h.jsonPathValue(login.body.toString(), "$['roles']"), '["admin"]');
  assert.equal(h.jsonPathValue(login.body.toString(), '$.missing.value'), undefined);
  named.set('login', { request: loginRequest, response: login });
  const me = resolve(1);
  assert.deepEqual(me.headers, [['Authorization', 'Bearer t-max'], ['X-Session', 's1']]);
  const created = h.formatHttpResponse(await h.sendHttpRequest(me));
  assert.match(created, /^HTTP\/1\.1 201 Created\n/);
  assert.match(created, /\n\nGET \/me Bearer t-max s1$/);

  const controller = new AbortController();
  const pending = h.sendHttpRequest(resolve(2), controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(h.sendHttpRequest(resolve(2), undefined, 200), /No response after 0\.2 seconds\./);
});