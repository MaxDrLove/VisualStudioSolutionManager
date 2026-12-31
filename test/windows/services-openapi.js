// REST API Client on Lib, like `dotnet openapi add file`: a local OpenAPI specification is previewed, copied into
// OpenAPIs/ and referenced by <OpenApiReference> with the NSwag packages; building Lib generates the client. Refresh
// summarizes the changes of the specification, Remove deletes the reference, the file and the generator packages.
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

module.exports = async ({ assert, file, read, project, open, click, change, until }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const specs = file('specs');
  const spec = file('specs', 'petstore.json');
  const copied = file('Lib', 'OpenAPIs', 'petstore.json');
  const hadResult = fs.existsSync(file('Lib', 'result.txt'));
  const document = paths => JSON.stringify({
    openapi: '3.0.1', info: { title: 'Petstore', version: '1.0' }, paths,
    components: { schemas: { Pet: { type: 'object', properties: { id: { type: 'integer', format: 'int64' }, name: { type: 'string' } } } } }
  }, null, 2);
  const pets = { get: { operationId: 'ListPets', responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Pet' } } } } } } } };
  const pet = { get: { operationId: 'GetPet', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', format: 'int64' } }],
    responses: { 200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } } } } };
  // Page text once the page handled the results received so far (the preview and messages are drawn on the result).
  const text = async window => {
    await window.send({});
    return window.text;
  };
  let window;
  try {
    fs.mkdirSync(specs, { recursive: true });
    fs.writeFileSync(spec, document({ '/pets': pets }));
    window = await open('addRestApiClient', `openApiClient:${libFile.toLowerCase()}`, await project('Lib'));
    assert.deepEqual(window.state.references, []);
    assert.equal(window.state.namespace, 'Lib');
    assert.ok(window.text.includes('Add new OpenAPI service reference'));

    // Preview of the specification, then Add Reference with a namespace (class name proposed from the file name).
    await click(window, 'kind-file');
    await change(window, 'source', spec);
    await click(window, 'inspect');
    const preview = await text(window);
    assert.ok(preview.includes('Petstore 1.0'), 'specification previewed');
    assert.ok(/1 operations/.test(preview), preview);
    await change(window, 'namespace', 'Lib.Petstore');
    await click(window, 'add-reference');
    await until(() => window.state.references.length === 1, 'reference not added');
    const csproj = read('Lib', 'Lib.csproj');
    const item = /<OpenApiReference\s[^>]*>/.exec(csproj)?.[0];
    assert.ok(item, csproj);
    assert.match(item, /Include="OpenAPIs[\\/]petstore\.json"/);
    assert.match(item, /SourceUrl="file:\/\/\/[^"]*petstore\.json"/);
    assert.match(item, /CodeGenerator="NSwagCSharp"/);
    assert.match(item, /Namespace="Lib\.Petstore"/);
    assert.match(item, /ClassName="PetstoreClient"/);
    for (const id of ['Microsoft.Extensions.ApiDescription.Client', 'NSwag.ApiDescription.Client', 'Newtonsoft.Json'])
      assert.match(csproj, new RegExp(`<PackageReference Include="${id.replace(/\./g, '\\.')}"`), `${id} referenced`);
    assert.equal(fs.readFileSync(copied, 'utf8'), fs.readFileSync(spec, 'utf8'), 'specification copied into OpenAPIs');
    const reference = window.state.references[0];
    assert.equal(reference.className, 'PetstoreClient');
    assert.equal(reference.summary.operations, 1);
    assert.ok((await text(window)).includes('added'), 'confirmation shown');

    // The build generates the client from the copied specification.
    const build = spawnSync('dotnet', ['build', libFile, '-nologo', '-v', 'q'], { encoding: 'utf8', env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en' } });
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
    const generated = file('Lib', 'obj', 'petstoreClient.cs');
    assert.ok(fs.existsSync(generated), 'client generated in obj');
    const code = fs.readFileSync(generated, 'utf8');
    assert.match(code, /namespace Lib\.Petstore/);
    assert.match(code, /partial class PetstoreClient/);
    assert.match(code, /ListPetsAsync/);

    // Refresh: one operation added, then no change.
    fs.writeFileSync(spec, document({ '/pets': pets, '/pets/{id}': pet }));
    await click(window, 'refresh-0');
    assert.match(await text(window), /petstore\.json refreshed: \d+ changed lines, operations \+1 −0, schemas \+0 −0\./);
    assert.equal(fs.readFileSync(copied, 'utf8'), fs.readFileSync(spec, 'utf8'), 'specification refreshed');
    assert.equal(window.state.references[0].summary.operations, 2);
    await click(window, 'refresh-0');
    assert.ok((await text(window)).includes('the specification has not changed'));

    // Remove: confirmation, then the reference, the file and the packages go away.
    await click(window, 'remove-0');
    await click(window, 'confirm-ok');
    await until(() => !/NSwag\.ApiDescription\.Client/.test(read('Lib', 'Lib.csproj')), 'packages not removed');
    await window.idle();
    const after = read('Lib', 'Lib.csproj');
    assert.doesNotMatch(after, /OpenApiReference/);
    assert.doesNotMatch(after, /ApiDescription\.Client/);
    assert.ok(!fs.existsSync(copied), 'specification deleted');
    assert.deepEqual(window.state.references, []);
    window.close();
    console.log('windows: services-openapi (preview, add, generated client build, refresh diff, remove) verified');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(specs, { recursive: true, force: true });
    fs.rmSync(file('Lib', 'OpenAPIs'), { recursive: true, force: true });
    fs.rmSync(file('Lib', 'obj', 'petstoreClient.cs'), { force: true });
    if (!hadResult) fs.rmSync(file('Lib', 'result.txt'), { force: true });
  }
};
