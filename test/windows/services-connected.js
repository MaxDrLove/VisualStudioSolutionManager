// Connected Services on Lib: service dependencies read from Properties/serviceDependencies.json, a gRPC reference
// added from the template (Protos/*.proto, Protobuf item, Grpc.Tools / Grpc.Net.Client / Google.Protobuf) and built,
// the generated class type switched, removals (dependency entry; gRPC item with its file), and the OpenAPI / WCF entry
// points opening their windows.
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

module.exports = async ({ assert, Window, file, read, project, open, click, change, until }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const properties = file('Lib', 'Properties');
  const hadProperties = fs.existsSync(properties);
  const dependencies = file('Lib', 'Properties', 'serviceDependencies.json');
  const proto = file('Lib', 'Protos', 'greeter.proto');
  const hadResult = fs.existsSync(file('Lib', 'result.txt'));
  const text = async window => {
    await window.send({});
    return window.text;
  };
  let window;
  try {
    fs.mkdirSync(properties, { recursive: true });
    fs.writeFileSync(dependencies, JSON.stringify({ dependencies: {
      secrets1: { type: 'secrets', connectionId: 'VaultUri' },
      mssql1: { type: 'mssql', connectionId: 'ConnectionStrings:Db' }
    } }, null, 2));
    window = await open('connectedServices', `connectedServices:${libFile.toLowerCase()}`, await project('Lib'));
    assert.deepEqual(window.state.services.map(s => [s.kind, s.name, s.type]), [['dependency', 'secrets1', 'secrets'], ['dependency', 'mssql1', 'mssql']]);
    for (const label of ['Service References (OpenAPI, gRPC, WCF)', 'Service Dependencies', 'Connection: ConnectionStrings:Db'])
      assert.ok(window.text.includes(label), `"${label}" rendered`);

    // gRPC client from a new .proto file.
    await click(window, 'add-grpc');
    await change(window, 'grpc-name', 'greeter');
    await click(window, 'grpc-finish');
    await until(() => window.state.services.some(s => s.kind === 'grpc'), 'gRPC reference not added');
    assert.ok(fs.existsSync(proto), 'Protos/greeter.proto created');
    assert.match(fs.readFileSync(proto, 'utf8'), /option csharp_namespace = "Lib";[\s\S]*service Greeter/);
    let csproj = read('Lib', 'Lib.csproj');
    assert.match(csproj, /<Protobuf Include="Protos[\\/]greeter\.proto" GrpcServices="Client" \/>/);
    for (const id of ['Google.Protobuf', 'Grpc.Net.Client', 'Grpc.Tools'])
      assert.match(csproj, new RegExp(`<PackageReference Include="${id.replace(/\./g, '\\.')}"`), `${id} referenced`);
    const grpc = window.state.services.findIndex(s => s.kind === 'grpc');
    assert.equal(grpc, 0, 'references listed before dependencies');
    assert.equal(window.state.services[grpc].details.grpcServices, 'Greeter');
    assert.ok((await text(window)).includes('Services: Greeter'));

    // The build generates the messages and the client.
    const build = spawnSync('dotnet', ['build', libFile, '-nologo', '-v', 'q'], { encoding: 'utf8', env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en' } });
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
    const generated = fs.readdirSync(file('Lib', 'obj'), { recursive: true }).map(String).filter(f => /GreeterGrpc\.cs$/i.test(f));
    assert.ok(generated.length, 'GreeterGrpc.cs generated');
    assert.match(fs.readFileSync(file('Lib', 'obj', generated[0]), 'utf8'), /class GreeterClient/);

    // Type of class to be generated: Both adds Grpc.AspNetCore.
    await change(window, `services-${grpc}`, 'Both');
    csproj = read('Lib', 'Lib.csproj');
    assert.match(csproj, /<Protobuf Include="Protos[\\/]greeter\.proto" GrpcServices="Both" \/>/);
    assert.match(csproj, /<PackageReference Include="Grpc\.AspNetCore"/);
    assert.equal(window.state.services[grpc].type, 'gRPC (Both)');

    // Removing a service dependency edits serviceDependencies.json.
    const mssql = window.state.services.findIndex(s => s.name === 'mssql1');
    await click(window, `remove-${mssql}`);
    await click(window, 'confirm-ok');
    await until(() => !fs.readFileSync(dependencies, 'utf8').includes('mssql1'), 'mssql1 not removed');
    await window.idle();
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(dependencies, 'utf8')).dependencies), ['secrets1']);

    // Removing the gRPC reference deletes its file when asked to.
    await click(window, `remove-${grpc}`);
    await change(window, 'confirm-deleteFile', true);
    await click(window, 'confirm-ok');
    await until(() => !/<Protobuf /.test(read('Lib', 'Lib.csproj')), 'Protobuf item not removed');
    await window.idle();
    assert.ok(!fs.existsSync(proto), 'greeter.proto deleted');
    assert.deepEqual(window.state.services.map(s => s.name), ['secrets1']);

    // The OpenAPI and WCF entry points open their windows.
    await click(window, 'add-openapi');
    await until(() => Window.all.get(`openApiClient:${libFile.toLowerCase()}`), 'REST API Client window not opened');
    await click(window, 'add-wcf');
    await until(() => Window.all.get(`serviceReference:${libFile.toLowerCase()}`), 'Service Reference window not opened');
    for (const key of [`openApiClient:${libFile.toLowerCase()}`, `serviceReference:${libFile.toLowerCase()}`]) {
      await Window.all.get(key).idle();
      Window.all.get(key).close();
    }
    window.close();
    console.log('windows: services-connected (dependencies, gRPC add/build/type/remove, OpenAPI and WCF entry points) verified');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(file('Lib', 'Protos'), { recursive: true, force: true });
    if (hadProperties) fs.rmSync(dependencies, { force: true });
    else fs.rmSync(properties, { recursive: true, force: true });
    if (!hadResult) fs.rmSync(file('Lib', 'result.txt'), { force: true });
  }
};
