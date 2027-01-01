// Manifest designer and Add > Application Manifest on Lib (.NET): app.manifest from the template, ApplicationManifest
// property, every setting edited in the page (identity, execution level / uiAccess, supported OS, DPI awareness, long
// paths, UTF-8, segment heap, Common Controls), comments and the rest of the XML kept; Lib builds with the manifest
// embedded. Lib is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readManifest } = require('../../out/core/AppManifest');

module.exports = async ({ assert, vscode, explorer, Window, file, read, project, click, change, check, until }) => {
  const manifest = file('Lib', 'app.manifest');
  const csproj = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const key = `editor:ms.manifestEditor:${manifest.toLowerCase()}`;
  const win10 = '8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a';
  const win81 = '1f676c76-80e1-4239-95bb-83d0f6d0da78';
  try {
    await vscode.commands.executeCommand('ms.addApplicationManifest', await project('Lib'));
    check('addApplicationManifest');
    assert.ok(fs.existsSync(manifest), 'app.manifest created');
    assert.match(read('Lib', 'Lib.csproj'), /<ApplicationManifest>app\.manifest<\/ApplicationManifest>/);
    let editor;
    await until(() => (editor = Window.all.get(key)), 'manifest designer not opened');
    await editor.idle();
    const document = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === manifest.toLowerCase());
    assert.equal(editor.state.used, true, 'the project uses app.manifest');
    assert.deepEqual(editor.state.settings.identity, { name: 'Lib.app', version: '1.0.0.0', type: '', processorArchitecture: '' });
    assert.equal(editor.state.settings.executionLevel, 'asInvoker');
    for (const text of ['Application manifest of the project', 'User Account Control', 'Windows 10 / Windows 11', 'DPI awareness', 'Common Controls version 6']) {
      assert.ok(editor.text.includes(text), `"${text}" rendered`);
    }

    await change(editor, 'identity-name', 'Contoso.Lib');
    await change(editor, 'identity-version', '2.1.0.0');
    await assert.rejects(editor.invoke('set', { setting: 'identity', name: 'Contoso.Lib', version: '2.1' }), /not a valid version/);
    await change(editor, 'execution-level', 'requireAdministrator');
    await change(editor, 'ui-access', true);
    await change(editor, `os-${win10}`, true);
    await change(editor, `os-${win81}`, true);
    await change(editor, 'dpi', 'PerMonitorV2');
    await change(editor, 'long-path-aware', true);
    await change(editor, 'utf8', true);
    await change(editor, 'segment-heap', true);
    await change(editor, 'common-controls', true);
    assert.ok(document.isDirty, 'edits go through the document');
    await document.save();
    let text = read('Lib', 'app.manifest');
    assert.deepEqual(readManifest(text), {
      identity: { name: 'Contoso.Lib', version: '2.1.0.0', type: '', processorArchitecture: '' }, executionLevel: 'requireAdministrator', uiAccess: true,
      supportedOs: [win81, win10], dpi: 'PerMonitorV2', longPathAware: true, utf8: true, segmentHeap: true, commonControls: true
    });
    assert.match(text, /<assemblyIdentity version="2\.1\.0\.0" name="Contoso\.Lib"\s*\/>/);
    assert.match(text, /<requestedExecutionLevel level="requireAdministrator" uiAccess="true" \/>/);
    assert.match(text, /^\s*<supportedOS Id="\{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a\}" \/>/m);
    assert.match(text, /<!--<supportedOS Id="\{e2011457-1546-43c5-a5fe-008deee3d3f0\}" \/>-->/, 'unchecked versions stay commented');
    assert.match(text, /<dpiAwareness xmlns="http:\/\/schemas\.microsoft\.com\/SMI\/2016\/WindowsSettings">PerMonitorV2, PerMonitor<\/dpiAwareness>/);
    assert.match(text, /<dpiAware xmlns="http:\/\/schemas\.microsoft\.com\/SMI\/2005\/WindowsSettings">true\/pm<\/dpiAware>/, 'fallback for older Windows');
    assert.match(text, /<longPathAware xmlns="http:\/\/schemas\.microsoft\.com\/SMI\/2016\/WindowsSettings">true<\/longPathAware>/);
    assert.match(text, /<activeCodePage xmlns="http:\/\/schemas\.microsoft\.com\/SMI\/2019\/WindowsSettings">UTF-8<\/activeCodePage>/);
    assert.match(text, /<heapType xmlns="http:\/\/schemas\.microsoft\.com\/SMI\/2020\/WindowsSettings">SegmentHeap<\/heapType>/);
    assert.match(text, /<dependency>\s*<dependentAssembly>\s*<assemblyIdentity[\s\S]*?name="Microsoft\.Windows\.Common-Controls"/);
    assert.match(text, /<!-- Execution level requested from User Account Control/, 'template comments kept');

    // Settings are removed again without disturbing the rest.
    await change(editor, 'ui-access', false);
    await change(editor, 'execution-level', 'asInvoker');
    await change(editor, `os-${win81}`, false);
    await change(editor, 'segment-heap', false);
    await document.save();
    text = read('Lib', 'app.manifest');
    const settings = readManifest(text);
    assert.equal(settings.executionLevel, 'asInvoker');
    assert.equal(settings.uiAccess, false);
    assert.deepEqual(settings.supportedOs, [win10]);
    assert.equal(settings.segmentHeap, false);
    assert.equal(settings.dpi, 'PerMonitorV2');
    assert.ok(!/<heapType/.test(text.replace(/<!--[\s\S]*?-->/g, '')), 'heapType removed');

    // Lib builds with the manifest embedded in the assembly.
    try {
      execFileSync('dotnet', ['build', csproj, '-nologo', '-v:q'], { cwd: path.dirname(csproj), stdio: 'pipe', timeout: 600000 });
    } catch (error) {
      throw new Error(`Lib build failed: ${error.stdout}`, { cause: error });
    }
    const dll = fs.readdirSync(file('Lib', 'bin', 'Debug')).map(tfm => file('Lib', 'bin', 'Debug', tfm, 'Lib.dll')).find(f => fs.existsSync(f));
    const bytes = fs.readFileSync(dll).toString('latin1');
    assert.ok(bytes.includes('Contoso.Lib') && bytes.includes('PerMonitorV2'), 'manifest embedded in Lib.dll');

    // View XML opens the text editor.
    await click(editor, 'view-source');
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === manifest.toLowerCase(), 'View XML did not open the text editor');
    console.log('windows: resources-manifest (add, every setting, XML kept, build) verified');
  } finally {
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.uri.fsPath.toLowerCase() === manifest.toLowerCase()) await document.save();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.writeFileSync(csproj, original);
    fs.rmSync(manifest, { force: true });
    explorer.refresh();
  }
};
