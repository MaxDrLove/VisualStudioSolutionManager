// WCF Web Service Reference on Lib from a WSDL file written here (no external service): dotnet-svcutil detected, or
// installed as a local tool of the fixture solution folder; Go lists the services and operations; Finish generates
// "Connected Services/Calc" (Reference.cs, ConnectedService.json, WCFMetadata item, System.ServiceModel packages) with the
// chosen options; the client builds; Update regenerates it; Remove deletes the files, the item and the packages.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

module.exports = async ({ assert, file, read, project, open, click, change, until, check }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const wsdl = file('wsdl', 'calc.wsdl');
  const folder = file('Lib', 'Connected Services', 'Calc');
  const manifests = [file('.config', 'dotnet-tools.json'), file('dotnet-tools.json')];
  const hadManifest = manifests.some(m => fs.existsSync(m));
  const hadResult = fs.existsSync(file('Lib', 'result.txt'));
  const text = async window => {
    await window.send({});
    return window.text;
  };
  // Generation and tool installation can take minutes (packages downloaded): wait for the effect, not the default idle.
  const slow = async (window, id, condition, message) => {
    await window.send({ click: id });
    await until(async () => window.errors.length || await condition(), message, 600000);
    await window.idle(600000);
    check(`click #${id} in ${window.key}`);
  };
  let window;
  try {
    fs.mkdirSync(path.dirname(wsdl), { recursive: true });
    fs.writeFileSync(wsdl, `<?xml version="1.0" encoding="utf-8"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:tns="http://tempuri.org/" targetNamespace="http://tempuri.org/" name="CalculatorService">
  <wsdl:types>
    <xs:schema elementFormDefault="qualified" targetNamespace="http://tempuri.org/">
      <xs:element name="Add"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/><xs:element name="b" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
      <xs:element name="AddResponse"><xs:complexType><xs:sequence><xs:element name="AddResult" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
      <xs:element name="History"><xs:complexType><xs:sequence/></xs:complexType></xs:element>
      <xs:element name="HistoryResponse"><xs:complexType><xs:sequence><xs:element name="HistoryResult" type="tns:ArrayOfInt" nillable="true"/></xs:sequence></xs:complexType></xs:element>
      <xs:complexType name="ArrayOfInt"><xs:sequence><xs:element name="int" type="xs:int" minOccurs="0" maxOccurs="unbounded"/></xs:sequence></xs:complexType>
    </xs:schema>
  </wsdl:types>
  <wsdl:message name="AddRequest"><wsdl:part name="parameters" element="tns:Add"/></wsdl:message>
  <wsdl:message name="AddResponse"><wsdl:part name="parameters" element="tns:AddResponse"/></wsdl:message>
  <wsdl:message name="HistoryRequest"><wsdl:part name="parameters" element="tns:History"/></wsdl:message>
  <wsdl:message name="HistoryResponse"><wsdl:part name="parameters" element="tns:HistoryResponse"/></wsdl:message>
  <wsdl:portType name="ICalculator">
    <wsdl:operation name="Add"><wsdl:input message="tns:AddRequest"/><wsdl:output message="tns:AddResponse"/></wsdl:operation>
    <wsdl:operation name="History"><wsdl:input message="tns:HistoryRequest"/><wsdl:output message="tns:HistoryResponse"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="BasicHttpBinding_ICalculator" type="tns:ICalculator">
    <soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Add"><soap:operation soapAction="http://tempuri.org/ICalculator/Add" style="document"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="History"><soap:operation soapAction="http://tempuri.org/ICalculator/History" style="document"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="CalculatorService"><wsdl:port name="BasicHttpBinding_ICalculator" binding="tns:BasicHttpBinding_ICalculator"><soap:address location="http://localhost:8080/Calculator.svc"/></wsdl:port></wsdl:service>
</wsdl:definitions>
`);
    window = await open('addServiceReference', `serviceReference:${libFile.toLowerCase()}`, await project('Lib'));
    assert.ok(['local', 'global', 'missing'].includes(window.state.tool), window.state.tool);
    assert.deepEqual(window.state.references, []);
    assert.equal(window.state.defaultNamespace, 'ServiceReference1');
    if (window.state.tool === 'missing') {
      // Installed as a local tool of the solution folder (the temporary fixture), never globally.
      await slow(window, 'install-tool', () => window.state.tool !== 'missing', 'dotnet-svcutil not installed');
      assert.equal(window.state.tool, 'local');
      assert.ok(manifests.some(m => fs.existsSync(m)), 'tool manifest created in the solution folder');
    }

    // Go: services, endpoints and operations of the WSDL.
    await change(window, 'address', wsdl);
    await click(window, 'go');
    const discovered = await text(window);
    for (const label of ['CalculatorService', 'BasicHttpBinding_ICalculator', 'http://localhost:8080/Calculator.svc', 'ICalculator', 'Add', 'History'])
      assert.ok(discovered.includes(label), `"${label}" discovered`);

    // Finish with a namespace, List<T> collections and synchronous operations.
    await change(window, 'namespace', 'Calc');
    await change(window, 'collection-type', 'System.Collections.Generic.List`1');
    await change(window, 'sync', true);
    await slow(window, 'finish', () => window.state.references.length === 1, 'service reference not added');
    const reference = fs.readFileSync(path.join(folder, 'Reference.cs'), 'utf8');
    assert.match(reference, /namespace Calc/);
    assert.match(reference, /partial class CalculatorClient/);
    assert.match(reference, /System\.Threading\.Tasks\.Task<int> AddAsync\(int a, int b\)/);
    assert.match(reference, /public int Add\(int a, int b\)/, 'synchronous operation generated');
    assert.match(reference, /System\.Collections\.Generic\.List<int>/, 'List<T> collections');
    const connected = JSON.parse(fs.readFileSync(path.join(folder, 'ConnectedService.json'), 'utf8'));
    assert.equal(connected.ProviderId, 'Microsoft.VisualStudio.ConnectedService.Wcf');
    assert.deepEqual(connected.ExtendedData.inputs, [wsdl]);
    assert.deepEqual(connected.ExtendedData.namespaceMappings, ['*, Calc']);
    assert.equal(connected.ExtendedData.sync, true);
    assert.equal(connected.ExtendedData.collectionTypes[0], 'System.Collections.Generic.List`1');
    let csproj = read('Lib', 'Lib.csproj');
    assert.match(csproj, /<WCFMetadata Include="Connected Services" \/>/);
    assert.match(csproj, /<PackageReference Include="System\.ServiceModel\.Http"/);
    assert.deepEqual(window.state.references.map(r => [r.name, r.collectionType, r.sync]), [['Calc', 'System.Collections.Generic.List`1', true]]);
    assert.ok((await text(window)).includes('Calc added.'));

    // The generated client compiles.
    const build = spawnSync('dotnet', ['build', libFile, '-nologo', '-v', 'q'], { encoding: 'utf8', env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en' } });
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);

    // Update regenerates from the recorded options.
    fs.appendFileSync(path.join(folder, 'Reference.cs'), '\n// stale\n');
    // The folder is moved to a backup while svcutil regenerates it.
    const regenerated = () => fs.existsSync(path.join(folder, 'Reference.cs')) && !fs.readFileSync(path.join(folder, 'Reference.cs'), 'utf8').includes('// stale');
    await slow(window, 'update-Calc', regenerated, 'service reference not updated');
    assert.match(fs.readFileSync(path.join(folder, 'Reference.cs'), 'utf8'), /public int Add\(int a, int b\)/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'ConnectedService.json'), 'utf8')).ExtendedData.sync, true);
    assert.ok(!fs.readdirSync(path.dirname(folder)).some(f => f.endsWith('.backup')), 'backup removed');
    assert.ok((await text(window)).includes('Calc updated.'));

    // Remove: files, WCFMetadata item and System.ServiceModel packages.
    await click(window, 'remove-Calc');
    await click(window, 'confirm-ok');
    await until(() => !/System\.ServiceModel/.test(read('Lib', 'Lib.csproj')), 'packages not removed');
    await window.idle();
    csproj = read('Lib', 'Lib.csproj');
    assert.doesNotMatch(csproj, /WCFMetadata/);
    assert.ok(!fs.existsSync(folder), 'Connected Services/Calc deleted');
    assert.deepEqual(window.state.references, []);
    window.close();
    console.log(`windows: services-wcf (dotnet-svcutil ${hadManifest ? 'found' : 'local tool'}, discover, generate, build, update, remove) verified`);
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(file('Lib', 'Connected Services'), { recursive: true, force: true });
    fs.rmSync(path.dirname(wsdl), { recursive: true, force: true });
    if (!hadManifest) {
      for (const manifest of manifests) fs.rmSync(manifest, { force: true });
      if (fs.existsSync(file('.config')) && !fs.readdirSync(file('.config')).length) fs.rmdirSync(file('.config'));
    }
    if (!hadResult) fs.rmSync(file('Lib', 'result.txt'), { force: true });
  }
};
