// Assembly Information on Lib: SDK-style project (MSBuild properties and AssemblyAttribute items for Guid and
// ComVisible, read back, built into the assembly's version resource and attributes), then GenerateAssemblyInfo=false
// (Properties\AssemblyInfo.cs created and edited in place, built). Lib is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async ({ assert, explorer, Window, file, read, open, click, change, check, until, solution }) => {
  const csproj = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const key = `assemblyInfo:${csproj.toLowerCase()}`;
  const target = { solution, project: csproj };
  const build = () => {
    try {
      execFileSync('dotnet', ['build', csproj, '-nologo', '-v:q'], { cwd: path.dirname(csproj), stdio: 'pipe', timeout: 600000 });
    } catch (error) {
      throw new Error(`Lib build failed: ${error.stdout}`, { cause: error });
    }
    const tfm = fs.readdirSync(file('Lib', 'bin', 'Debug')).find(f => fs.existsSync(file('Lib', 'bin', 'Debug', f, 'Lib.dll')));
    const dll = file('Lib', 'bin', 'Debug', tfm, 'Lib.dll');
    const info = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command',
      `[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Item -LiteralPath '${dll}').VersionInfo | Select-Object FileDescription, CompanyName, ProductName, LegalCopyright, LegalTrademarks, FileVersion, ProductVersion, Comments | ConvertTo-Json`],
    { encoding: 'utf8' }));
    return { tfm, info };
  };
  const values = window => Object.fromEntries(window.state.fields.map(f => [f.key, f.value]));
  const fill = async (window, fields) => {
    for (const [name, value] of Object.entries(fields)) await change(window, `field-${name}`, value);
  };
  const closed = async () => until(() => !Window.all.has(key), 'OK did not close the window');
  try {
    // SDK-style project: MSBuild properties.
    let window = await open('assemblyInformation', key, target);
    assert.equal(window.state.mode, 'msbuild');
    for (const text of ['Assembly Information', 'Title', 'Assembly version', 'Make assembly COM-Visible', 'Stored in the project file']) {
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    }
    await fill(window, {
      title: 'Demo Library', description: 'Library used by the tests', company: 'Contoso', product: 'Demo Suite',
      copyright: 'Copyright © Contoso 2025', trademark: 'Demo™', assemblyVersion: '1.2.3.4', fileVersion: '1.2.3.5', neutralLanguage: 'en-US'
    });
    await change(window, 'field-comVisible', true);
    await click(window, 'new-guid');
    // An invalid version disables OK, like the dialog.
    await change(window, 'field-fileVersion', '1.x');
    await click(window, 'ok');
    assert.ok(Window.all.has(key), 'OK refused with an invalid version');
    await change(window, 'field-fileVersion', '1.2.3.5');
    await click(window, 'ok');
    await closed();
    let project = read('Lib', 'Lib.csproj');
    for (const [property, value] of [['AssemblyTitle', 'Demo Library'], ['Description', 'Library used by the tests'], ['Company', 'Contoso'],
      ['Product', 'Demo Suite'], ['Copyright', 'Copyright © Contoso 2025'], ['Trademark', 'Demo™'], ['AssemblyVersion', '1.2.3.4'],
      ['FileVersion', '1.2.3.5'], ['NeutralLanguage', 'en-US']]) {
      assert.ok(project.includes(`<${property}>${value}</${property}>`), `${property} written: ${project}`);
    }
    const guid = /<AssemblyAttribute Include="System\.Runtime\.InteropServices\.GuidAttribute">\s*<_Parameter1>([0-9a-f-]{36})<\/_Parameter1>/.exec(project)?.[1];
    assert.ok(guid, `Guid attribute item: ${project}`);
    assert.match(project, /<AssemblyAttribute Include="System\.Runtime\.InteropServices\.ComVisibleAttribute">\s*<_Parameter1>true<\/_Parameter1>\s*<_Parameter1_IsLiteral>true<\/_Parameter1_IsLiteral>/);

    // The values are read back.
    window = await open('assemblyInformation', key, target);
    assert.deepEqual(values(window), {
      title: 'Demo Library', description: 'Library used by the tests', company: 'Contoso', product: 'Demo Suite', copyright: 'Copyright © Contoso 2025',
      trademark: 'Demo™', assemblyVersion: '1.2.3.4', fileVersion: '1.2.3.5', guid, neutralLanguage: 'en-US', comVisible: 'true'
    });
    // Clearing a field removes the property; the GUID can be removed.
    await change(window, 'field-trademark', '');
    await change(window, 'field-guid', '');
    await change(window, 'field-comVisible', false);
    await click(window, 'ok');
    await closed();
    project = read('Lib', 'Lib.csproj');
    assert.ok(!project.includes('<Trademark>'), 'Trademark removed');
    assert.ok(!project.includes('GuidAttribute'), 'Guid attribute removed');

    let { tfm, info } = build();
    assert.equal(info.FileDescription, 'Demo Library');
    assert.equal(info.CompanyName, 'Contoso');
    assert.equal(info.ProductName, 'Demo Suite');
    assert.equal(info.LegalCopyright, 'Copyright © Contoso 2025');
    assert.equal(info.FileVersion, '1.2.3.5');
    assert.equal(info.Comments, 'Library used by the tests');
    const generated = read('Lib', 'obj', 'Debug', tfm, 'Lib.AssemblyInfo.cs');
    assert.match(generated, /\[assembly: System\.Reflection\.AssemblyVersionAttribute\("1\.2\.3\.4"\)\]/);
    assert.match(generated, /\[assembly: System\.Resources\.NeutralResourcesLanguageAttribute\("en-US"\)\]/);
    assert.match(generated, /\[assembly: System\.Runtime\.InteropServices\.ComVisibleAttribute\(false\)\]/, 'ComVisible written as a literal');

    // GenerateAssemblyInfo=false: Properties\AssemblyInfo.cs is created and edited in place.
    fs.writeFileSync(csproj, original.replace('</PropertyGroup>', '  <GenerateAssemblyInfo>false</GenerateAssemblyInfo>\n  </PropertyGroup>'));
    explorer.refresh();
    window = await open('assemblyInformation', key, target);
    assert.equal(window.state.mode, 'file');
    assert.equal(window.state.exists, false);
    assert.ok(window.text.includes('AssemblyInfo.cs will be created'), 'creation announced');
    await fill(window, { title: 'Classic Library', company: 'Fabrikam', assemblyVersion: '3.0.0.0', fileVersion: '3.0.1.0' });
    await click(window, 'new-guid');
    await click(window, 'ok');
    await closed();
    const infoFile = file('Lib', 'Properties', 'AssemblyInfo.cs');
    let source = fs.readFileSync(infoFile, 'utf8');
    assert.match(source, /\[assembly: AssemblyTitle\("Classic Library"\)\]/);
    assert.match(source, /\[assembly: AssemblyCompany\("Fabrikam"\)\]/);
    assert.match(source, /\[assembly: AssemblyVersion\("3\.0\.0\.0"\)\]/);
    assert.match(source, /\[assembly: AssemblyFileVersion\("3\.0\.1\.0"\)\]/);
    assert.match(source, /\[assembly: Guid\("[0-9a-f-]{36}"\)\]/);
    assert.match(source, /\[assembly: ComVisible\(false\)\]/);
    window = await open('assemblyInformation', key, target);
    assert.equal(window.state.exists, true);
    assert.equal(values(window).title, 'Classic Library');
    await change(window, 'field-copyright', 'Copyright © Fabrikam');
    await change(window, 'field-title', 'Classic "Library"');
    await click(window, 'ok');
    await closed();
    source = fs.readFileSync(infoFile, 'utf8');
    assert.match(source, /\[assembly: AssemblyTitle\("Classic \\"Library\\""\)\]/);
    assert.match(source, /\[assembly: AssemblyCopyright\("Copyright © Fabrikam"\)\]/);
    ({ info } = build());
    assert.equal(info.FileDescription, 'Classic "Library"');
    assert.equal(info.CompanyName, 'Fabrikam');
    assert.equal(info.FileVersion, '3.0.1.0');
    assert.equal(info.LegalCopyright, 'Copyright © Fabrikam');
    check('assembly information');
    console.log('windows: resources-assemblyinfo (MSBuild properties, AssemblyInfo.cs, builds) verified');
  } finally {
    for (const window of [...Window.all.values()]) if (window.key === key) window.close();
    fs.writeFileSync(csproj, original);
    fs.rmSync(file('Lib', 'Properties'), { recursive: true, force: true });
    explorer.refresh();
  }
};
