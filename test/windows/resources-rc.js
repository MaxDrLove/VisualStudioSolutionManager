// Resource script designer and Resource View on a temporary C++ DLL project: a UTF-16 LE (BOM) Native.rc written like
// Visual Studio (icon, dialog, menu, accelerators, version info, string table, RCDATA, TEXTINCLUDE) and its resource.h.
// String Table edits (new string with an _APS_NEXT_* ID, caption, rename, symbol value, delete), Version Info edits
// (fixed info, values, new and deleted blocks), previews, Resource View navigation, Add > Application Manifest (Manifest
// item); the file keeps its encoding, line endings and every other line, resource.h is saved with it, and the project
// builds with MSBuild (rc.exe) with the edited version resource. Skipped when C++ projects cannot be evaluated here.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { applyEdit } = require('../../out/ui');

const crlf = lines => lines.join('\r\n') + '\r\n';

const vcxproj = crlf([
  '<?xml version="1.0" encoding="utf-8"?>',
  '<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">',
  '  <ItemGroup Label="ProjectConfigurations">',
  '    <ProjectConfiguration Include="Debug|x64">',
  '      <Configuration>Debug</Configuration>',
  '      <Platform>x64</Platform>',
  '    </ProjectConfiguration>',
  '  </ItemGroup>',
  '  <PropertyGroup Label="Globals">',
  '    <VCProjectVersion>17.0</VCProjectVersion>',
  '    <ProjectGuid>{0B7C5F2A-8E3D-4A61-B9C4-5D2E7F1A3C88}</ProjectGuid>',
  '    <RootNamespace>NativeRes</RootNamespace>',
  '  </PropertyGroup>',
  '  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />',
  '  <PropertyGroup Label="Configuration">',
  '    <ConfigurationType>DynamicLibrary</ConfigurationType>',
  '    <CharacterSet>Unicode</CharacterSet>',
  '  </PropertyGroup>',
  '  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />',
  '  <ItemGroup>',
  '    <ClCompile Include="native.cpp" />',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <ClInclude Include="resource.h" />',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <ResourceCompile Include="NativeRes.rc" />',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <Image Include="app.ico" />',
  '  </ItemGroup>',
  '  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />',
  '</Project>'
]);

const header = crlf([
  '//{{NO_DEPENDENCIES}}',
  '// Microsoft Visual C++ generated include file.',
  '// Used by NativeRes.rc',
  '//',
  '#define IDS_APP_TITLE                   103',
  '#define IDS_HELLO                       104',
  '#define IDD_ABOUT                       105',
  '#define IDI_APP                         107',
  '#define IDR_MAIN                        109',
  '#define IDR_DATA                        110',
  '#define IDM_EXIT                        32771',
  '#ifndef IDC_STATIC',
  '#define IDC_STATIC                      -1',
  '#endif',
  '',
  '// Next default values for new objects',
  '//',
  '#ifdef APSTUDIO_INVOKED',
  '#ifndef APSTUDIO_READONLY_SYMBOLS',
  '#define _APS_NO_MFC                     1',
  '#define _APS_NEXT_RESOURCE_VALUE        130',
  '#define _APS_NEXT_COMMAND_VALUE         32772',
  '#define _APS_NEXT_CONTROL_VALUE         1000',
  '#define _APS_NEXT_SYMED_VALUE           111',
  '#endif',
  '#endif'
]);

const dialog = [
  'IDD_ABOUT DIALOGEX 0, 0, 170, 62',
  'STYLE DS_SETFONT | DS_MODALFRAME | DS_FIXEDSYS | WS_POPUP | WS_CAPTION | WS_SYSMENU',
  'CAPTION "About NativeRes"',
  'FONT 8, "MS Shell Dlg", 0, 0, 0x1',
  'BEGIN',
  '    ICON            IDI_APP,IDC_STATIC,14,14,20,20',
  '    LTEXT           "NativeRes, Version 1.0",IDC_STATIC,42,14,114,8,SS_NOPREFIX',
  '    DEFPUSHBUTTON   "OK",IDOK,113,41,50,14,WS_GROUP',
  'END'
];
const menu = [
  'IDR_MAIN MENU',
  'BEGIN',
  '    POPUP "&File"',
  '    BEGIN',
  '        MENUITEM "E&xit",                       IDM_EXIT',
  '    END',
  'END'
];
const textInclude = [
  '1 TEXTINCLUDE ',
  'BEGIN',
  '    "resource.h\\0"',
  'END',
  '',
  '2 TEXTINCLUDE ',
  'BEGIN',
  '    "#include ""winres.h""\\r\\n"',
  '    "\\0"',
  'END',
  '',
  '3 TEXTINCLUDE ',
  'BEGIN',
  '    "\\r\\n"',
  '    "\\0"',
  'END'
];
const script = crlf([
  '// Microsoft Visual C++ generated resource script.',
  '//',
  '#include "resource.h"',
  '',
  '#define APSTUDIO_READONLY_SYMBOLS',
  '/////////////////////////////////////////////////////////////////////////////',
  '//',
  '// Generated from the TEXTINCLUDE 2 resource.',
  '//',
  '#include "winres.h"',
  '',
  '/////////////////////////////////////////////////////////////////////////////',
  '#undef APSTUDIO_READONLY_SYMBOLS',
  '',
  '/////////////////////////////////////////////////////////////////////////////',
  '// English (United States) resources',
  '',
  '#if !defined(AFX_RESOURCE_DLL) || defined(AFX_TARG_ENU)',
  'LANGUAGE LANG_ENGLISH, SUBLANG_ENGLISH_US',
  '',
  '#ifdef APSTUDIO_INVOKED',
  ...textInclude,
  '',
  '#endif    // APSTUDIO_INVOKED',
  '',
  '// Icon with the lowest ID value placed first to ensure application icon',
  '// remains consistent on all systems.',
  'IDI_APP                 ICON                    "app.ico"',
  '',
  ...dialog,
  '',
  ...menu,
  '',
  'IDR_MAIN ACCELERATORS',
  'BEGIN',
  '    "X",            IDM_EXIT,               VIRTKEY, CONTROL, NOINVERT',
  'END',
  '',
  'IDR_DATA RCDATA',
  'BEGIN',
  '    "Données\\0"',
  'END',
  '',
  'VS_VERSION_INFO VERSIONINFO',
  ' FILEVERSION 1,0,0,1',
  ' PRODUCTVERSION 1,0,0,1',
  ' FILEFLAGSMASK 0x3fL',
  '#ifdef _DEBUG',
  ' FILEFLAGS 0x1L',
  '#else',
  ' FILEFLAGS 0x0L',
  '#endif',
  ' FILEOS 0x40004L',
  ' FILETYPE 0x2L',
  ' FILESUBTYPE 0x0L',
  'BEGIN',
  '    BLOCK "StringFileInfo"',
  '    BEGIN',
  '        BLOCK "040904b0"',
  '        BEGIN',
  '            VALUE "CompanyName", "Contoso"',
  '            VALUE "FileDescription", "Native resources"',
  '            VALUE "FileVersion", "1.0.0.1"',
  '            VALUE "InternalName", "NativeRes.dll"',
  '            VALUE "LegalCopyright", "Copyright (C) 2025"',
  '            VALUE "OriginalFilename", "NativeRes.dll"',
  '            VALUE "ProductName", "NativeRes"',
  '            VALUE "ProductVersion", "1.0.0.1"',
  '        END',
  '    END',
  '    BLOCK "VarFileInfo"',
  '    BEGIN',
  '        VALUE "Translation", 0x409, 1200',
  '    END',
  'END',
  '',
  'STRINGTABLE',
  'BEGIN',
  '    IDS_APP_TITLE           "NativeRes"',
  '    IDS_HELLO               "Hello, wörld €"',
  'END',
  '',
  '#endif    // English (United States) resources',
  '/////////////////////////////////////////////////////////////////////////////',
  '',
  '#ifndef APSTUDIO_INVOKED',
  '/////////////////////////////////////////////////////////////////////////////',
  '//',
  '// Generated from the TEXTINCLUDE 3 resource.',
  '//',
  '',
  '/////////////////////////////////////////////////////////////////////////////',
  '#endif    // not APSTUDIO_INVOKED'
]);

/** A 16×16 32 bpp icon (one image, BMP format). */
function icon() {
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < 256; i++) pixels.writeUInt32LE(0xff2266cc, i * 4);
  const info = Buffer.alloc(40);
  info.writeUInt32LE(40, 0);
  info.writeInt32LE(16, 4);
  info.writeInt32LE(32, 8);
  info.writeUInt16LE(1, 12);
  info.writeUInt16LE(32, 14);
  const image = Buffer.concat([info, pixels, Buffer.alloc(16 * 4)]);
  const directory = Buffer.alloc(22);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(1, 4);
  directory.writeUInt8(16, 6);
  directory.writeUInt8(16, 7);
  directory.writeUInt16LE(1, 10);
  directory.writeUInt16LE(32, 12);
  directory.writeUInt32LE(image.length, 14);
  directory.writeUInt32LE(22, 18);
  return Buffer.concat([directory, image]);
}

function msbuild() {
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!fs.existsSync(vswhere)) return undefined;
  try {
    return execFileSync(vswhere, ['-latest', '-prerelease', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-find', 'MSBuild\\**\\Bin\\MSBuild.exe'], { encoding: 'utf8' }).split(/\r?\n/).find(Boolean);
  } catch {
    return undefined;
  }
}

/** Newest platform toolset installed with this MSBuild (v145 for VS 2026), as Visual Studio sets it in new projects. */
function platformToolset(tool) {
  const numeric = names => names.filter(name => /^v\d+$/.test(name)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const vc = path.resolve(tool, '..', '..', '..', 'Microsoft', 'VC');
  const version = fs.existsSync(vc) ? numeric(fs.readdirSync(vc)).pop() : undefined;
  const toolsets = version && path.join(vc, version, 'Platforms', 'x64', 'PlatformToolsets');
  return toolsets && fs.existsSync(toolsets) ? numeric(fs.readdirSync(toolsets)).pop() : undefined;
}

module.exports = async ({ assert, vscode, explorer, Window, file, read, open, click, change, check, until, evaluate, solution }) => {
  const native = file('NativeRes', 'NativeRes.vcxproj');
  const rcFile = file('NativeRes', 'NativeRes.rc');
  const headerFile = file('NativeRes', 'resource.h');
  const directory = path.dirname(native);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(native, vcxproj);
  fs.writeFileSync(file('NativeRes', 'native.cpp'), 'int native() { return 42; }\r\n');
  fs.writeFileSync(rcFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(script, 'utf16le')]));
  fs.writeFileSync(headerFile, header);
  fs.writeFileSync(file('NativeRes', 'app.ico'), icon());
  const key = `editor:ms.resourceEditor:${rcFile.toLowerCase()}`;
  let added = false;
  try {
    await applyEdit(explorer, solution, { action: 'addProjects', files: [native] }, [native]);
    added = true;
    try {
      assert.equal((await evaluate(solution, native)).language, 'cpp');
    } catch (error) {
      console.log(`windows: resources-rc skipped (C++ projects cannot be evaluated here: ${error.message})`);
      return;
    }
    const target = { solution, project: native };

    // "Open With Resource Editor" on the project opens its resource script in the designer.
    await vscode.commands.executeCommand('ms.openResourceEditor', target);
    check('openResourceEditor');
    let editor;
    await until(() => (editor = Window.all.get(key)), 'resource designer not opened');
    await editor.idle();
    const document = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === rcFile.toLowerCase());
    assert.equal(editor.state.readonly, false, 'UTF-16 script decoded');
    assert.equal(editor.state.header.name, 'resource.h');
    assert.equal(editor.state.project, 'NativeRes.vcxproj');
    assert.deepEqual(editor.state.resources.map(r => `${r.type}:${r.id}`).sort(), [
      'ACCELERATORS:IDR_MAIN', 'DIALOG:IDD_ABOUT', 'ICON:IDI_APP', 'MENU:IDR_MAIN', 'RCDATA:IDR_DATA',
      'TEXTINCLUDE:1', 'TEXTINCLUDE:2', 'TEXTINCLUDE:3', 'VERSIONINFO:VS_VERSION_INFO'
    ]);
    const resource = type => editor.state.resources.find(r => r.type === type);
    assert.equal(resource('DIALOG').value, 105, 'ID value from resource.h');
    assert.equal(resource('DIALOG').dialog.controls.length, 3);
    assert.equal(editor.state.resources.find(r => r.type === 'TEXTINCLUDE' && r.id === '1').text, 'resource.h\\0');
    assert.ok(editor.state.resources.every(r => !r.conditional), 'the VS language section is not a user #if');
    const table = editor.state.stringTables[0];
    assert.equal(editor.state.stringTables.length, 1);
    assert.deepEqual(table.strings.map(s => [s.id, s.value, s.caption, s.editable]), [
      ['IDS_APP_TITLE', 103, 'NativeRes', true], ['IDS_HELLO', 104, 'Hello, wörld €', true]
    ]);
    for (const text of ['NativeRes.rc', 'Symbols: resource.h', 'String Table', 'Dialog', 'Version', 'Icon', 'Menu', 'Accelerator']) {
      assert.ok(editor.text.includes(text), `"${text}" rendered: ${editor.text}`);
    }

    // String Table: new string (ID from _APS_NEXT_RESOURCE_VALUE), caption, rename, symbol value, delete.
    await click(editor, `res-STRINGTABLE::${table.language}`);
    await click(editor, 'new-string');
    await until(() => editor.state.stringTables[0].strings.some(s => s.id === 'IDS_STRING130'), 'string not added');
    await change(editor, 'caption-IDS_STRING130', 'Bonjour à "tous"');
    await change(editor, 'id-IDS_STRING130', 'IDS_GREETING');
    await change(editor, 'value-IDS_GREETING', '200');
    await change(editor, 'caption-IDS_HELLO', 'Hello, designer');
    // Duplicate and invalid IDs are refused by the page.
    await change(editor, 'id-IDS_GREETING', 'IDS_HELLO');
    await change(editor, 'id-IDS_GREETING', '1st');
    await click(editor, 'string-IDS_APP_TITLE');
    await click(editor, 'remove-strings');
    assert.deepEqual(editor.state.stringTables[0].strings.map(s => [s.id, s.value, s.caption]), [
      ['IDS_HELLO', 104, 'Hello, designer'], ['IDS_GREETING', 200, 'Bonjour à "tous"']
    ]);
    await assert.rejects(editor.invoke('setSymbolValue', { language: table.language, id: 'IDS_GREETING', value: '104' }), /already used by IDS_HELLO/);
    assert.ok(document.isDirty, 'edits go through the .rc document');
    const headerDocument = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === headerFile.toLowerCase());
    assert.ok(headerDocument?.isDirty, 'resource.h edited through its document');

    // Version Info: fixed info, values, a new block (VarFileInfo Translation follows), then deleted.
    const version = resource('VERSIONINFO');
    await click(editor, `res-${version.key}`);
    for (const text of ['Fixed information', 'FILEVERSION', 'CompanyName', 'English (United States) (040904b0)']) assert.ok(editor.text.includes(text), `"${text}" rendered`);
    await change(editor, 'fixed-FILEVERSION', '2.1.0.7');
    await change(editor, 'version-FileDescription', 'Native resources (designer)');
    await change(editor, 'version-CompanyName', 'Fabrikam & Co');
    await click(editor, 'remove-value-InternalName');
    await click(editor, 'add-value');
    await change(editor, 'value-key', 'Comments');
    await change(editor, 'value-value', 'Edited by MS Solution Manager');
    await click(editor, 'value-ok');
    const blocks = () => resource('VERSIONINFO').version.blocks;
    await until(() => blocks()[0].values.some(v => v.key === 'Comments'), 'Comments not added');
    await click(editor, 'add-block');
    await change(editor, 'block-language', '040c');
    await click(editor, 'block-ok');
    await until(() => blocks().length === 2, 'version block not added');
    await editor.idle();
    assert.ok(document.getText().includes('VALUE "Translation", 0x409, 1200, 0x40c, 1200'), 'Translation updated');
    await change(editor, 'block', '040c04b0');
    await click(editor, 'remove-block');
    await until(() => blocks().length === 1, 'version block not removed');
    assert.deepEqual(resource('VERSIONINFO').version.fixed.find(f => f.name === 'FILEVERSION').value, '2,1,0,7');

    // Previews: icon image and sizes, dialog layout.
    await click(editor, `res-${resource('ICON').key}`);
    assert.equal(resource('ICON').image.format, 'ICO');
    assert.deepEqual(resource('ICON').image.sizes, ['16×16, 32 bpp']);
    assert.ok(editor.text.includes('Images: 16×16, 32 bpp'), 'icon sizes shown');
    await click(editor, `res-${resource('DIALOG').key}`);
    for (const text of ['About NativeRes', 'NativeRes, Version 1.0', 'DEFPUSHBUTTON', 'Font: MS Shell Dlg 8pt']) assert.ok(editor.text.includes(text), `"${text}" rendered`);
    check('designer edits');

    // Save: the .rc keeps UTF-16 LE with BOM, CRLF and every line not edited; resource.h is saved with it.
    await document.save();
    await until(() => !headerDocument.isDirty, 'resource.h not saved with the .rc');
    const bytes = fs.readFileSync(rcFile);
    assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe], 'UTF-16 LE BOM kept');
    const saved = bytes.subarray(2).toString('utf16le');
    assert.ok(!/[^\r]\n/.test(saved), 'CRLF line endings kept');
    for (const block of [dialog, menu, textInclude]) assert.ok(saved.includes(crlf(block)), `untouched block kept: ${block[0]}`);
    for (const line of ['    "Données\\0"', '#ifdef _DEBUG', ' FILEFLAGS 0x1L', '#endif    // not APSTUDIO_INVOKED', 'IDI_APP                 ICON                    "app.ico"']) {
      assert.ok(saved.includes(`${line}\r\n`), `line kept: ${line}`);
    }
    assert.ok(saved.includes('    IDS_HELLO               "Hello, designer"\r\n'));
    assert.match(saved, /\r\n {4}IDS_GREETING +"Bonjour à ""tous"""\r\nEND\r\n/);
    assert.ok(!saved.includes('IDS_APP_TITLE'), 'deleted string removed');
    assert.ok(saved.includes(' FILEVERSION 2,1,0,7\r\n'));
    assert.ok(saved.includes('            VALUE "FileVersion", "2.1.0.7"\r\n'), 'FileVersion string follows FILEVERSION');
    assert.ok(saved.includes('            VALUE "FileDescription", "Native resources (designer)"\r\n'));
    assert.ok(saved.includes('            VALUE "CompanyName", "Fabrikam & Co"\r\n'));
    assert.ok(saved.includes('            VALUE "Comments", "Edited by MS Solution Manager"\r\n'));
    assert.ok(!saved.includes('InternalName') && !saved.includes('040c04b0'));
    assert.ok(saved.includes('        VALUE "Translation", 0x409, 1200\r\n'));
    const savedHeader = read('NativeRes', 'resource.h');
    assert.ok(!/[^\r]\n/.test(savedHeader), 'resource.h keeps CRLF');
    assert.match(savedHeader, /^#define IDS_GREETING +200\r$/m);
    assert.ok(!savedHeader.includes('IDS_APP_TITLE') && !savedHeader.includes('IDS_STRING130'), 'unused symbols removed');
    assert.match(savedHeader, /#define _APS_NEXT_RESOURCE_VALUE +131\r\n/);
    assert.ok(savedHeader.startsWith('//{{NO_DEPENDENCIES}}\r\n// Microsoft Visual C++ generated include file.\r\n'));

    // Resource View: the project's resources by type; a resource opens in the designer.
    const view = await open('resourceView', `resourceView:${native.toLowerCase()}`, target);
    const types = view.state.files[0].types.map(t => t.type).sort();
    assert.deepEqual(types, ['ACCELERATORS', 'DIALOG', 'ICON', 'MENU', 'RCDATA', 'STRINGTABLE', 'TEXTINCLUDE', 'VERSIONINFO']);
    for (const text of ['Resource View', 'NativeRes.rc', 'IDD_ABOUT', 'VS_VERSION_INFO']) assert.ok(view.text.includes(text), `"${text}" in Resource View`);
    await click(view, `rv-${resource('MENU').key}`);
    await until(() => editor.text.includes('E&xit') || editor.text.includes('Exit'), 'menu not revealed in the designer');
    view.close();

    // Add > Application Manifest on a C++ project: app.manifest as a Manifest item, opened in the manifest designer.
    await vscode.commands.executeCommand('ms.addApplicationManifest', target);
    check('addApplicationManifest (C++)');
    const manifest = file('NativeRes', 'app.manifest');
    assert.ok(fs.existsSync(manifest));
    assert.match(read('NativeRes', 'NativeRes.vcxproj'), /<Manifest Include="app\.manifest" \/>/);
    let manifestEditor;
    await until(() => (manifestEditor = Window.all.get(`editor:ms.manifestEditor:${manifest.toLowerCase()}`)), 'manifest designer not opened');
    await manifestEditor.idle();
    assert.equal(manifestEditor.state.cpp, true);
    assert.equal(manifestEditor.state.used, true);
    manifestEditor.close();
    // Reopened once its tab is closed: while it closes, "Open With" reveals it instead of opening a new designer.
    const designerTab = () => vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputCustom &&
      tab.input.viewType === 'ms.manifestEditor' && tab.input.uri.fsPath.toLowerCase() === manifest.toLowerCase()));
    await until(() => !designerTab(), 'the manifest designer did not close');
    await vscode.commands.executeCommand('ms.openManifestEditor', { ...target, file: manifest });
    await until(() => Window.all.get(`editor:ms.manifestEditor:${manifest.toLowerCase()}`), '"Open With Manifest Editor" did not open the designer');
    check('openManifestEditor');

    // The project builds with rc.exe: the version resource carries the edits.
    const tool = msbuild();
    if (!tool) {
      console.log('windows: resources-rc build skipped (MSBuild with the C++ tools was not found)');
    } else {
      const toolset = platformToolset(tool);
      try {
        execFileSync(tool, [native, '-nologo', '-v:q', '-p:Configuration=Debug', '-p:Platform=x64', `-p:OutDir=${path.join(directory, 'bin')}\\`,
          ...(toolset ? [`-p:PlatformToolset=${toolset}`] : [])], { cwd: directory, stdio: 'pipe', timeout: 600000 });
      } catch (error) {
        throw new Error(`NativeRes build failed: ${error.stdout}`, { cause: error });
      }
      const dll = path.join(directory, 'bin', 'NativeRes.dll');
      const info = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command',
        `[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Item -LiteralPath '${dll}').VersionInfo | Select-Object FileDescription, CompanyName, FileVersion, Comments, InternalName | ConvertTo-Json`],
      { encoding: 'utf8' }));
      assert.deepEqual(info, { FileDescription: 'Native resources (designer)', CompanyName: 'Fabrikam & Co', FileVersion: '2.1.0.7', Comments: 'Edited by MS Solution Manager', InternalName: '' });
    }
    console.log('windows: resources-rc (designer, string table, version info, encoding, Resource View, build) verified');
  } finally {
    for (const document of vscode.workspace.textDocuments) {
      if (document.isDirty && document.uri.fsPath.toLowerCase().startsWith(directory.toLowerCase())) await document.save();
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    if (added) await applyEdit(explorer, solution, { action: 'removeProject', project: native });
    // A C++ evaluation started in the background (in the project folder) may still be running.
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    explorer.refresh();
  }
};
