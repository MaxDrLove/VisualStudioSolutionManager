const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const rc = require('../../out/core/ResourceScript');
const manifest = require('../../out/core/AppManifest');
const resx = require('../../out/core/Resx');
const settings = require('../../out/core/AppSettings');
const assemblyInfo = require('../../out/core/AssemblyInfo');
const strongName = require('../../out/core/StrongName');
const t4 = require('../../out/core/TextTemplating');
const { visualStudioInstallations } = require('../../out/core/BuildSystems');

// Resource feature tests without VS Code: resource scripts, manifests, .resx, .settings, AssemblyInfo, strong
// name keys and T4 text templates. Every edit must keep the untouched text byte for byte.

const crlf = lines => lines.join('\r\n') + '\r\n';

const script = crlf([
  '// Microsoft Visual C++ generated resource script.',
  '//',
  '#include "resource.h"',
  '',
  '#define APSTUDIO_READONLY_SYMBOLS',
  '#ifndef APSTUDIO_INVOKED',
  '#include "targetver.h"',
  '#endif',
  '#define APSTUDIO_HIDDEN_SYMBOLS',
  '#include "windows.h"',
  '#undef APSTUDIO_HIDDEN_SYMBOLS',
  '#undef APSTUDIO_READONLY_SYMBOLS',
  '',
  '#if !defined(AFX_RESOURCE_DLL) || defined(AFX_TARG_ENU)',
  'LANGUAGE LANG_ENGLISH, SUBLANG_ENGLISH_US',
  '',
  'IDI_DEMO                ICON                    "Demo.ico"',
  '',
  'IDC_DEMO MENU',
  'BEGIN',
  '    POPUP "&File"',
  '    BEGIN',
  '        MENUITEM "E&xit",                IDM_EXIT',
  '    END',
  '    POPUP "&Help"',
  '    BEGIN',
  '        MENUITEM "&About ...",           IDM_ABOUT',
  '        MENUITEM SEPARATOR',
  '    END',
  'END',
  '',
  'IDC_DEMO ACCELERATORS',
  'BEGIN',
  '    "?",            IDM_ABOUT,              ASCII,  ALT',
  '    VK_F1,          IDM_ABOUT,              VIRTKEY, CONTROL',
  'END',
  '',
  'IDD_ABOUTBOX DIALOGEX 0, 0, 170, 62',
  'STYLE DS_SETFONT | DS_MODALFRAME | DS_FIXEDSYS | WS_POPUP | WS_CAPTION | WS_SYSMENU',
  'CAPTION "About Demo"',
  'FONT 8, "MS Shell Dlg", 0, 0, 0x1',
  'BEGIN',
  '    ICON            IDI_DEMO,IDC_STATIC,14,14,21,20',
  '    LTEXT           "Demo, Version 1.0",IDC_STATIC,42,14,114,8,SS_NOPREFIX',
  '    DEFPUSHBUTTON   "OK",IDOK,113,41,50,14,WS_GROUP',
  '    CONTROL         "",IDC_CHECK,"Button",BS_AUTOCHECKBOX | WS_TABSTOP,7,41,50,10',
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
  ' FILETYPE 0x1L',
  ' FILESUBTYPE 0x0L',
  'BEGIN',
  '    BLOCK "StringFileInfo"',
  '    BEGIN',
  '        BLOCK "040904b0"',
  '        BEGIN',
  '            VALUE "CompanyName", "Contoso"',
  '            VALUE "FileDescription", "Demo"',
  '            VALUE "FileVersion", "1.0.0.1"',
  '            VALUE "ProductVersion", "1.0.0.1"',
  '        END',
  '    END',
  '    BLOCK "VarFileInfo"',
  '    BEGIN',
  '        VALUE "Translation", 0x409, 1200',
  '    END',
  'END',
  '',
  '1 RT_MANIFEST "Demo.manifest"',
  'IDR_DATA RCDATA',
  'BEGIN',
  '    0x1234, "abc\\0"',
  'END',
  'IDR_CUSTOM MYTYPE "custom.bin"',
  '',
  '#ifdef APSTUDIO_INVOKED',
  '1 TEXTINCLUDE',
  'BEGIN',
  '    "resource.h\\0"',
  'END',
  '#endif    // APSTUDIO_INVOKED',
  '',
  'STRINGTABLE',
  'BEGIN',
  '    IDS_APP_TITLE           "Demo"',
  '    IDC_DEMO                "DEMO ""quoted"""',
  'END',
  '',
  '#if 0',
  'IDS_HIDDEN BITMAP "hidden.bmp"',
  '#endif',
  '',
  '#endif    // English (United States) resources'
]);

const header = crlf([
  '//{{NO_DEPENDENCIES}}',
  '// Microsoft Visual C++ generated include file.',
  '// Used by Demo.rc',
  '//',
  '#define IDS_APP_TITLE                   103',
  '#define IDD_ABOUTBOX                    103',
  '#define IDM_ABOUT                       104',
  '#define IDM_EXIT                        105',
  '#define IDI_DEMO                        107',
  '#define IDC_DEMO                        109',
  '#define IDR_DATA                        130',
  '#define IDC_CHECK                       1000',
  '#define IDC_STATIC                      -1',
  '',
  '// Next default values for new objects',
  '//',
  '#ifdef APSTUDIO_INVOKED',
  '#ifndef APSTUDIO_READONLY_SYMBOLS',
  '#define _APS_NO_MFC                     1',
  '#define _APS_NEXT_RESOURCE_VALUE        131',
  '#define _APS_NEXT_COMMAND_VALUE         32771',
  '#define _APS_NEXT_CONTROL_VALUE         1001',
  '#define _APS_NEXT_SYMED_VALUE           110',
  '#endif',
  '#endif'
]);

const english = String(0x0409);

test('resource script: parses every resource type of a VS script', () => {
  const parsed = rc.parseResourceScript(script);
  const types = parsed.resources.map(r => `${r.type}:${r.id}`);
  assert.deepEqual(types, ['ICON:IDI_DEMO', 'MENU:IDC_DEMO', 'ACCELERATORS:IDC_DEMO', 'DIALOG:IDD_ABOUTBOX', 'VERSIONINFO:VS_VERSION_INFO',
    'MANIFEST:1', 'RCDATA:IDR_DATA', 'MYTYPE:IDR_CUSTOM', 'TEXTINCLUDE:1', 'STRINGTABLE:']);
  // Visual Studio's language section and APSTUDIO_INVOKED blocks are not user conditions.
  assert.ok(parsed.resources.every(r => !rc.isConditional(r.conditions)), 'VS wrapper blocks are not conditional');
  assert.equal(rc.isConditional(['#if !defined(AFX_RESOURCE_DLL) || defined(AFX_TARG_ENU)', '#ifdef _DEBUG']), true);
  const icon = parsed.resources[0];
  assert.equal(icon.file, 'Demo.ico');
  assert.equal(rc.languageKey(icon.language), english);
  assert.equal(rc.rcLanguageName(icon.language), 'English (United States)');
  const menu = parsed.resources[1].menu;
  assert.equal(menu[0].text, '&File');
  assert.equal(menu[0].children[0].id, 'IDM_EXIT');
  assert.equal(menu[1].children[1].separator, true);
  const accelerators = parsed.resources[2].accelerators;
  assert.deepEqual(accelerators.map(a => [a.event, a.id, a.type, a.modifiers.join('+')]),
    [['?', 'IDM_ABOUT', 'ASCII', 'ALT'], ['VK_F1', 'IDM_ABOUT', 'VIRTKEY', 'CONTROL']]);
  const dialog = parsed.resources[3].dialog;
  assert.equal(dialog.ex, true);
  assert.equal(dialog.caption, 'About Demo');
  assert.deepEqual([dialog.cx, dialog.cy], [170, 62]);
  assert.deepEqual(dialog.font, { size: 8, face: 'MS Shell Dlg' });
  assert.deepEqual(dialog.controls.map(c => `${c.type}:${c.id}:${c.x},${c.y},${c.cx},${c.cy}`),
    ['ICON:IDC_STATIC:14,14,21,20', 'LTEXT:IDC_STATIC:42,14,114,8', 'DEFPUSHBUTTON:IDOK:113,41,50,14', 'CONTROL:IDC_CHECK:7,41,50,10']);
  assert.equal(dialog.controls[3].className, 'Button');
  const version = parsed.resources[4].version;
  assert.deepEqual(version.fixed.map(f => `${f.name}=${f.value}:${f.editable}`),
    ['FILEVERSION=1,0,0,1:true', 'PRODUCTVERSION=1,0,0,1:true', 'FILEFLAGSMASK=0x3fL:true', 'FILEFLAGS=0x1L:false', 'FILEFLAGS=0x0L:false',
      'FILEOS=0x40004L:true', 'FILETYPE=0x1L:true', 'FILESUBTYPE=0x0L:true']);
  const strings = version.blocks.find(b => b.name === 'StringFileInfo').blocks[0];
  assert.equal(strings.name, '040904b0');
  assert.equal(strings.values.find(v => v.key === 'CompanyName').value, 'Contoso');
  assert.equal(parsed.resources[8].text.replace(/\\0$/, ''), 'resource.h');
  assert.equal(rc.symbolHeader(parsed), 'resource.h');
  const table = parsed.resources[9].strings;
  assert.deepEqual(table.map(s => [s.id, s.value, s.editable]), [['IDS_APP_TITLE', 'Demo', true], ['IDC_DEMO', 'DEMO "quoted"', true]]);
  assert.ok(parsed.includes.includes('resource.h'));
});

test('resource script: string table edits keep the rest of the script and update resource.h like VS', () => {
  const edited = rc.setString(script, english, 'IDS_APP_TITLE', 'Démo "2"\nline');
  assert.equal(edited, script.replace('"Demo"\r\n    IDC_DEMO', '"Démo ""2""\\nline"\r\n    IDC_DEMO'));
  assert.equal(rc.parseResourceScript(edited).resources[9].strings[0].value, 'Démo "2"\\nline');

  const added = rc.addString(script, header, english, 'Hello');
  assert.equal(added.id, 'IDS_STRING131');
  assert.ok(added.rc.includes('    IDC_DEMO                "DEMO ""quoted"""\r\n    IDS_STRING131           "Hello"\r\nEND'), added.rc);
  assert.ok(added.header.includes('#define IDR_DATA                        130\r\n#define IDS_STRING131                   131\r\n'), added.header);
  assert.ok(added.header.includes('#define _APS_NEXT_RESOURCE_VALUE        132'));
  assert.equal(added.rc.length, script.length + '    IDS_STRING131           "Hello"\r\n'.length);

  const named = rc.addString(added.rc, added.header, english, 'Named', undefined, 'IDS_GREETING');
  assert.equal(named.id, 'IDS_GREETING');
  assert.ok(named.header.includes('#define IDS_GREETING                    132\r\n'));
  assert.throws(() => rc.addString(named.rc, named.header, english, 'x', undefined, 'IDS_GREETING'), /already contains/);

  const renamed = rc.renameString(named.rc, named.header, english, 'IDS_STRING131', 'IDS_HELLO');
  assert.ok(renamed.rc.includes('    IDS_HELLO           "Hello"'));
  assert.ok(renamed.header.includes('#define IDS_HELLO'));
  assert.ok(!renamed.header.includes('IDS_STRING131'));

  const removed = rc.removeString(renamed.rc, renamed.header, english, 'IDS_HELLO');
  assert.ok(!removed.rc.includes('IDS_HELLO'));
  assert.ok(!removed.header.includes('IDS_HELLO'));
  // IDC_DEMO is also the menu id: its symbol stays.
  const removedDemo = rc.removeString(script, header, english, 'IDC_DEMO');
  assert.equal(removedDemo.header, header);
  assert.ok(!removedDemo.rc.includes('"DEMO'));

  const valued = rc.setSymbolValue(script, header, english, 'IDS_APP_TITLE', 140);
  assert.ok(valued.includes('#define IDS_APP_TITLE                   140\r\n'));
  assert.throws(() => rc.setSymbolValue(script, header, english, 'IDS_APP_TITLE', 109), /already used by IDC_DEMO/);
});

test('resource script: a new language gets its own string table', () => {
  const french = rc.languageKey({ primary: 'LANG_FRENCH', sub: 'SUBLANG_FRENCH' });
  const added = rc.addString(script, undefined, french, 'Bonjour', { primary: 'LANG_FRENCH', sub: 'SUBLANG_FRENCH' });
  const parsed = rc.parseResourceScript(added.rc);
  assert.equal(parsed.resources.filter(r => r.type === 'STRINGTABLE').length, 2);
  const table = rc.stringTables(parsed, french)[0];
  assert.equal(table.strings[0].value, 'Bonjour');
});

test('resource script: version information edits', () => {
  const parsed = rc.parseResourceScript(script);
  const index = parsed.resources.findIndex(r => r.type === 'VERSIONINFO');
  let edited = rc.setVersionFixed(script, index, 'FILEVERSION', '2.3.4.5');
  assert.ok(edited.includes(' FILEVERSION 2,3,4,5\r\n'));
  assert.ok(edited.includes('VALUE "FileVersion", "2.3.4.5"'));
  assert.ok(edited.includes('VALUE "ProductVersion", "1.0.0.1"'));
  assert.throws(() => rc.setVersionFixed(script, index, 'FILEVERSION', '1.2.3.70000'), /not a valid version/);
  assert.throws(() => rc.setVersionFixed(script, index, 'FILEFLAGS', '0x2L'), /conditional/);
  edited = rc.setVersionValue(edited, index, '040904b0', 'CompanyName', 'Fabrikam & Co');
  assert.ok(edited.includes('VALUE "CompanyName", "Fabrikam & Co"'));
  edited = rc.setVersionValue(edited, index, '040904b0', 'LegalCopyright', 'Copyright (C) 2025');
  assert.ok(edited.includes('            VALUE "ProductVersion", "1.0.0.1"\r\n            VALUE "LegalCopyright", "Copyright (C) 2025"\r\n        END'));
  edited = rc.setVersionValue(edited, index, '040904b0', 'FileDescription', undefined);
  assert.ok(!edited.includes('FileDescription'));
  edited = rc.addVersionBlock(edited, index, '040c04b0');
  const version = rc.parseResourceScript(edited).resources[index].version;
  const blocks = version.blocks.find(b => b.name === 'StringFileInfo').blocks;
  assert.deepEqual(blocks.map(b => b.name), ['040904b0', '040c04b0']);
  assert.equal(blocks[1].values.find(v => v.key === 'CompanyName').value, 'Fabrikam & Co');
  assert.ok(edited.includes('VALUE "Translation", 0x409, 1200, 0x40c, 1200'));
  edited = rc.removeVersionBlock(edited, index, '040c04b0');
  assert.ok(edited.includes('VALUE "Translation", 0x409, 1200\r\n'));
  assert.equal(rc.parseResourceScript(edited).resources[index].version.blocks[0].blocks.length, 1);
});

test('resource script: encodings, string literals and images', () => {
  const text = '// é\r\nSTRINGTABLE\r\nBEGIN\r\n 1 "x"\r\nEND\r\n';
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  assert.deepEqual(rc.decodeResourceFile(utf16), { text, encoding: 'utf16le', bom: true });
  assert.equal(rc.decodeResourceFile(Buffer.from(text, 'utf8')).encoding, 'utf8');
  assert.equal(rc.decodeResourceFile(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)])).encoding, 'utf8bom');
  const ansi = Buffer.from('#pragma code_page(1252)\r\n// \xe9\r\n', 'latin1');
  assert.deepEqual(rc.decodeResourceFile(ansi), { text: '#pragma code_page(1252)\r\n// é\r\n', encoding: 'windows1252', bom: false });
  assert.equal(rc.encodeRcString('a"b\tc'), '"a""b\\tc"');
  assert.equal(rc.decodeRcString('L"a""b"'), 'a"b');
  const ico = Buffer.alloc(6 + 16 + 40);
  ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4);
  ico[6] = 32; ico[7] = 32; ico.writeUInt16LE(32, 12); ico.writeUInt32LE(22, 18); ico.writeUInt16LE(32, 22 + 14);
  assert.deepEqual(rc.imageInfo(ico), { format: 'ico', mime: 'image/x-icon', images: [{ width: 32, height: 32, bits: 32 }] });
  const cursor = Buffer.from(ico); cursor.writeUInt16LE(2, 2);
  assert.equal(rc.imageInfo(cursor).format, 'cur');
  assert.equal(Buffer.from(rc.displayableImage(cursor)).readUInt16LE(2), 1);
});

test('manifest: VS template settings are read and edited in place', () => {
  const text = manifest.newManifest('Demo');
  let read = manifest.readManifest(text);
  assert.equal(read.executionLevel, 'asInvoker');
  assert.deepEqual(read.supportedOs, []);
  assert.equal(read.identity.name, 'Demo.app');
  let edited = manifest.editManifest(text, { setting: 'executionLevel', value: 'requireAdministrator' });
  assert.equal(edited, text.replace('level="asInvoker"', 'level="requireAdministrator"'));
  edited = manifest.editManifest(edited, { setting: 'supportedOs', id: '8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a', value: true });
  assert.ok(edited.includes('      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" />\r\n'));
  edited = manifest.editManifest(edited, { setting: 'dpi', value: 'PerMonitorV2' });
  edited = manifest.editManifest(edited, { setting: 'longPathAware', value: true });
  edited = manifest.editManifest(edited, { setting: 'utf8', value: true });
  edited = manifest.editManifest(edited, { setting: 'segmentHeap', value: true });
  edited = manifest.editManifest(edited, { setting: 'commonControls', value: true });
  edited = manifest.editManifest(edited, { setting: 'uiAccess', value: true });
  read = manifest.readManifest(edited);
  assert.deepEqual(read, {
    identity: { name: 'Demo.app', version: '1.0.0.0', type: '', processorArchitecture: '' }, executionLevel: 'requireAdministrator', uiAccess: true,
    supportedOs: ['8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a'], dpi: 'PerMonitorV2', longPathAware: true, utf8: true, segmentHeap: true, commonControls: true
  });
  assert.ok(edited.includes('<dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2, PerMonitor</dpiAwareness>'));
  assert.ok(edited.includes('<activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>'));
  let back = manifest.editManifest(edited, { setting: 'supportedOs', id: '8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a', value: false });
  back = manifest.editManifest(back, { setting: 'dpi', value: '' });
  back = manifest.editManifest(back, { setting: 'commonControls', value: false });
  const restored = manifest.readManifest(back);
  assert.deepEqual([restored.supportedOs, restored.dpi, restored.commonControls], [[], '', false]);
  // A manifest without trustInfo (C++) gets one.
  const cpp = manifest.editManifest(manifest.newManifest('Demo', false), { setting: 'executionLevel', value: 'highestAvailable' });
  assert.equal(manifest.readManifest(cpp).executionLevel, 'highestAvailable');
  assert.throws(() => manifest.editManifest(text, { setting: 'executionLevel', value: 'root' }), /Unknown execution level/);
});

test('resx: entries are edited in place and validated', () => {
  let text = resx.emptyResx();
  text = resx.addEntry(text, { name: 'Greeting', value: 'Hello <world> & co', comment: 'Shown at startup' });
  text = resx.addEntry(text, { name: 'Farewell', value: 'Bye' });
  assert.throws(() => resx.addEntry(text, { name: 'greeting', value: 'x' }), /already exists/);
  assert.equal(resx.validateName(resx.readResx(text), ''), 'The resource name cannot be empty.');
  assert.match(resx.nameWarning('my name'), /my_name/);
  const before = text;
  text = resx.setEntry(text, 'Farewell', 'value', 'Goodbye');
  assert.equal(text, before.replace('<value>Bye</value>', '<value>Goodbye</value>'));
  text = resx.renameEntry(text, 'Farewell', 'Bye');
  text = resx.setEntry(text, 'Bye', 'comment', 'later');
  const type = resx.fileRefTypeFor('.png');
  text = resx.addEntry(text, { name: 'Logo', value: `Resources\\logo.png;${type.type}`, type: `${resx.fileRefType}, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089` });
  const entries = resx.readResx(text);
  assert.deepEqual(entries.map(e => [e.name, e.kind, e.value, e.comment]), [
    ['Greeting', 'string', 'Hello <world> & co', 'Shown at startup'], ['Bye', 'string', 'Goodbye', 'later'],
    ['Logo', 'file', `Resources\\logo.png;${type.type}`, '']]);
  assert.equal(entries[2].fileRef.path, 'Resources\\logo.png');
  assert.ok(text.includes('<assembly alias="System.Windows.Forms"'));
  text = resx.removeEntry(text, 'Logo');
  assert.equal(resx.readResx(text).length, 2);
  const culture = resx.cultureResx(text);
  assert.deepEqual(resx.readResx(culture).map(e => [e.name, e.value, e.comment]), [['Greeting', '', 'Shown at startup'], ['Bye', '', 'later']]);
  assert.equal(resx.readResx(resx.setOrAddString(culture, 'New', 'Neu')).pop().value, 'Neu');
  assert.equal(resx.cultureOf('Strings.fr-FR.resx'), 'fr-FR');
  assert.equal(resx.cultureOf('Strings.de.resx'), 'de');
  assert.equal(resx.cultureOf('Strings.resx'), undefined);
  assert.equal(resx.cultureOf('Form1.Designer.resx'), undefined);
  assert.equal(resx.accessOf('PublicResXFileCodeGenerator'), 'public');
  assert.equal(resx.accessOf(undefined), 'none');
});

test('resx: strongly typed class like ResXFileCodeGenerator', () => {
  const entries = resx.readResx(resx.addEntry(resx.addEntry(resx.emptyResx(), { name: 'Greeting', value: 'Hello & "you"' }), { name: 'class', value: 'x' }));
  const cs = resx.generateResourceClass(entries, { language: 'cs', namespace: 'Lib.Properties', className: 'Resources', baseName: 'Lib.Properties.Resources', isPublic: false });
  assert.match(cs, /namespace Lib\.Properties \{/);
  assert.match(cs, /internal class Resources \{/);
  assert.match(cs, /new global::System\.Resources\.ResourceManager\("Lib\.Properties\.Resources", typeof\(Resources\)\.Assembly\)/);
  assert.match(cs, /Looks up a localized string similar to Hello &amp; "you"\./);
  assert.match(cs, /internal static string Greeting \{\r\n\s+get \{\r\n\s+return ResourceManager\.GetString\("Greeting", resourceCulture\);/);
  assert.match(cs, /internal static string _class \{/);
  const vb = resx.generateResourceClass(entries, { language: 'vb', namespace: '', className: 'Strings', baseName: 'Demo.Strings', isPublic: true });
  assert.match(vb, /Public Class Strings/);
  assert.match(vb, /Public Shared ReadOnly Property Greeting\(\) As String/);
  const my = resx.generateResourceClass(entries, { language: 'vb', namespace: 'My.Resources', className: 'Resources', baseName: 'Demo.Resources', isPublic: false, myResources: true });
  assert.match(my, /Namespace My\.Resources/);
  assert.match(my, /Friend Module Resources/);
  assert.match(my, /HideModuleNameAttribute/);
});

test('settings: designer edits, generated class and App.config', () => {
  let text = settings.emptySettings('Lib.Properties');
  text = settings.editSettings(text, { action: 'add', setting: { name: 'Greeting', type: 'System.String', scope: 'User', value: 'Hi' } });
  text = settings.editSettings(text, { action: 'add', setting: { name: 'Retries', type: 'System.Int32', scope: 'Application', value: '3' } });
  text = settings.editSettings(text, { action: 'add', setting: { name: 'Db', type: settings.connectionStringType, scope: 'User', value: 'Server=.;Database=x' } });
  assert.throws(() => settings.editSettings(text, { action: 'add', setting: { name: 'greeting' } }), /already exists/);
  assert.throws(() => settings.editSettings(text, { action: 'set', name: 'Retries', field: 'value', value: 'many' }), /not a valid int/);
  text = settings.editSettings(text, { action: 'set', name: 'Retries', field: 'value', value: '5' });
  text = settings.editSettings(text, { action: 'rename', name: 'Greeting', newName: 'Welcome' });
  text = settings.editSettings(text, { action: 'set', name: 'Welcome', field: 'type', value: 'System.Boolean' });
  assert.throws(() => settings.editSettings(text, { action: 'set', name: 'Welcome', field: 'value', value: 'maybe' }), /not a valid bool/);
  text = settings.editSettings(text, { action: 'set', name: 'Welcome', field: 'value', value: 'True' });
  const file = settings.readSettings(text);
  assert.deepEqual(file.settings.map(s => [s.name, s.type, s.scope, s.value]), [
    ['Welcome', 'System.Boolean', 'User', 'True'], ['Retries', 'System.Int32', 'Application', '5'], ['Db', settings.connectionStringType, 'Application', 'Server=.;Database=x']]);
  const cs = settings.generateSettingsClass(file, { language: 'cs', namespace: 'Lib.Properties', isPublic: false });
  assert.match(cs, /internal sealed partial class Settings : global::System\.Configuration\.ApplicationSettingsBase/);
  assert.match(cs, /\[global::System\.Configuration\.UserScopedSettingAttribute\(\)\]\r\n\s+\[global::System\.Diagnostics\.DebuggerNonUserCodeAttribute\(\)\]\r\n\s+\[global::System\.Configuration\.DefaultSettingValueAttribute\("True"\)\]\r\n\s+public bool Welcome \{/);
  assert.match(cs, /set \{\r\n\s+this\["Welcome"\] = value;/);
  assert.match(cs, /public int Retries \{\r\n\s+get \{\r\n\s+return \(\(int\)\(this\["Retries"\]\)\);\r\n\s+\}\r\n\s+\}/);
  assert.match(cs, /SpecialSettingAttribute\(global::System\.Configuration\.SpecialSetting\.ConnectionString\)/);
  const vb = settings.generateSettingsClass({ ...file, namespace: 'My', className: 'MySettings', useMySettingsClassName: true },
    { language: 'vb', namespace: 'My', isPublic: false, rootNamespace: 'Demo' });
  assert.match(vb, /Partial Friend NotInheritable Class MySettings/);
  assert.match(vb, /Friend ReadOnly Property Settings\(\) As Global\.Demo\.My\.MySettings/);

  const config = crlf(['<?xml version="1.0" encoding="utf-8" ?>', '<configuration>', '  <startup>', '    <supportedRuntime version="v4.0" sku=".NETFramework,Version=v4.8" />', '  </startup>', '</configuration>']);
  const synced = settings.syncAppConfig(config, 'Lib.Properties.Settings', file.settings);
  assert.ok(synced.includes('<section name="Lib.Properties.Settings" type="System.Configuration.ClientSettingsSection, System, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089" allowExeDefinition="MachineToLocalUser" requirePermission="false" />'), synced);
  assert.ok(synced.includes('<setting name="Welcome" serializeAs="String">'));
  assert.ok(synced.includes('<setting name="Retries" serializeAs="String">'));
  assert.ok(synced.includes('<add name="Lib.Properties.Settings.Db"'));
  assert.ok(synced.includes('  <startup>\r\n    <supportedRuntime version="v4.0" sku=".NETFramework,Version=v4.8" />\r\n  </startup>'));
  const removed = settings.syncAppConfig(synced, 'Lib.Properties.Settings', file.settings.filter(s => s.name !== 'Retries'));
  assert.ok(!removed.includes('name="Retries"'));
  assert.equal(settings.syncAppConfig(synced, 'Lib.Properties.Settings', file.settings), synced);
});

test('assembly info: attributes are edited in place', () => {
  const cs = crlf(['using System.Reflection;', 'using System.Runtime.InteropServices;', '', '[assembly: AssemblyTitle("Demo")]',
    '[assembly: AssemblyCompany("")]', '[assembly: ComVisible(false)]', '[assembly: Guid("6e2b1b1e-6c8c-4a43-a8a4-9a0d1f1b5e33")]',
    '[assembly: AssemblyVersion("1.0.0.0")]   // comment', '[assembly: AssemblyFileVersion("1.0.0.0")]']);
  assert.deepEqual(assemblyInfo.readAssemblyInfo(cs, 'cs'), {
    title: 'Demo', company: '', comVisible: 'false', guid: '6e2b1b1e-6c8c-4a43-a8a4-9a0d1f1b5e33', assemblyVersion: '1.0.0.0', fileVersion: '1.0.0.0'
  });
  let edited = assemblyInfo.editAssemblyInfo(cs, 'cs', 'company', 'Contoso "Ltd"');
  assert.equal(edited, cs.replace('AssemblyCompany("")', 'AssemblyCompany("Contoso \\"Ltd\\"")'));
  edited = assemblyInfo.editAssemblyInfo(edited, 'cs', 'assemblyVersion', '2.1.*');
  assert.ok(edited.includes('[assembly: AssemblyVersion("2.1.*")]   // comment'));
  edited = assemblyInfo.editAssemblyInfo(edited, 'cs', 'comVisible', 'true');
  assert.ok(edited.includes('[assembly: ComVisible(true)]'));
  edited = assemblyInfo.editAssemblyInfo(edited, 'cs', 'neutralLanguage', 'fr-FR');
  assert.ok(edited.endsWith('[assembly: AssemblyFileVersion("1.0.0.0")]\r\n[assembly: System.Resources.NeutralResourcesLanguage("fr-FR")]\r\n'));
  edited = assemblyInfo.editAssemblyInfo(edited, 'cs', 'guid', '');
  assert.ok(!edited.includes('Guid('));
  assert.throws(() => assemblyInfo.editAssemblyInfo(cs, 'cs', 'fileVersion', '1.2.3.*'), /not a valid version/);
  for (const version of ['1', '1.2.3.4', '1.*', '1.2.*', '1.2.3.*']) assert.equal(assemblyInfo.validateAssemblyField('assemblyVersion', version), undefined, version);
  for (const version of ['1.2.3.4.5', '1.2.3.4.*', '1.x', '65535.0']) assert.match(assemblyInfo.validateAssemblyField('assemblyVersion', version), /not a valid version/, version);
  const vb = crlf(['Imports System.Reflection', '', '<Assembly: AssemblyTitle("Demo")>', '<Assembly: AssemblyProduct("Demo")>']);
  const vbEdited = assemblyInfo.editAssemblyInfo(assemblyInfo.editAssemblyInfo(vb, 'vb', 'product', 'Big "Demo"'), 'vb', 'trademark', 'TM');
  assert.equal(vbEdited, vb.replace('AssemblyProduct("Demo")', 'AssemblyProduct("Big ""Demo""")') + '<Assembly: AssemblyTrademark("TM")>\r\n');
  assert.equal(assemblyInfo.readAssemblyInfo(vbEdited, 'vb').product, 'Big "Demo"');
});

test('strong name: .snk key pairs, public keys and tokens', () => {
  const key = strongName.createStrongNameKey();
  assert.equal(key.length, 20 + 128 * 2 + 64 * 5);
  assert.deepEqual([...key.subarray(0, 12)], [0x07, 0x02, 0, 0, 0x00, 0x24, 0, 0, 0x52, 0x53, 0x41, 0x32]);
  const read = strongName.readStrongNameKey(key);
  assert.equal(read.hasPrivateKey, true);
  assert.equal(read.bits, 1024);
  assert.equal(read.publicKey.length, 160);
  assert.equal(read.publicKey.readUInt32LE(0), 0x2400);
  assert.equal(read.publicKey.readUInt32LE(4), 0x8004);
  assert.equal(read.token.length, 8);
  // The public key blob (sn -p) gives the same token.
  const fromPublic = strongName.readStrongNameKey(read.publicKey);
  assert.equal(fromPublic.hasPrivateKey, false);
  assert.equal(strongName.hex(fromPublic.token), strongName.hex(read.token));
  // Known value: the ECMA standard public key has the token b77a5c561934e089.
  assert.equal(strongName.hex(strongName.publicKeyToken(Buffer.from('00000000000000000400000000000000', 'hex'))), 'b77a5c561934e089');
  assert.throws(() => strongName.readStrongNameKey(Buffer.from('not a key at all, really')), /not a valid strong name key/);
});

test('T4: output names, tool discovery and the messages of TextTransform.exe and dotnet-t4', () => {
  const template = path.join(os.tmpdir(), 'Gen.tt');
  assert.equal(t4.templateOutput(template, '<#@ template language="C#" #>\n<#@ output extension=".xml" encoding="utf-8" #>', 'cs'), path.join(os.tmpdir(), 'Gen.xml'));
  assert.equal(t4.templateOutput(template, "<#@output extension='txt'#>", 'cs'), path.join(os.tmpdir(), 'Gen.txt'));
  // Without output directive the project's language decides (like VS); preprocessed templates always produce code.
  assert.equal(t4.templateOutput(template, 'Hello', 'vb'), path.join(os.tmpdir(), 'Gen.vb'));
  assert.equal(t4.templateOutput(template, '<#@ output extension=".txt" #>', 'cs', true), path.join(os.tmpdir(), 'Gen.cs'));

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-t4-unit-'));
  try {
    const tt = path.join(folder, 'Bad.tt');
    fs.writeFileSync(tt, '<#= x #>');
    fs.writeFileSync(path.join(folder, 'Common.ttinclude'), '');
    const messages = t4.parseTemplateMessages([
      `Error: ${tt}(1,101) : error CS0103: Compilation de la transformation : CS0103: Le nom 'x' n'existe pas`,
      `C:\\Temp\\t4-abc.r2z\\Bad.tt(2,7): ERROR: Le nom 'x' n'existe pas`,
      'C:\\Temp\\t4-abc.r2z\\Common.ttinclude(3,1): WARNING: Obsolete',
      'Processing \'Bad.tt\' failed.',
      'Error: Failed to resolve include text for file: Missing.ttinclude.'
    ].join('\r\n'), tt);
    assert.deepEqual(messages, [
      { file: tt, line: 0, column: 100, severity: 'error', code: 'CS0103', message: "Compilation de la transformation : CS0103: Le nom 'x' n'existe pas" },
      { file: tt, line: 1, column: 6, severity: 'error', code: undefined, message: "Le nom 'x' n'existe pas" },
      { file: path.join(folder, 'Common.ttinclude'), line: 2, column: 0, severity: 'warning', code: undefined, message: 'Obsolete' },
      { file: tt, line: 0, column: 0, severity: 'error', message: 'Failed to resolve include text for file: Missing.ttinclude.' }
    ]);

    // TextTransform.exe of Visual Studio first (Windows, not for preprocessing), then dotnet-t4 (global tools, PATH),
    // with the executable names of this platform.
    const exe = name => process.platform === 'win32' ? `${name}.exe` : name;
    const vs = path.join(folder, 'VS');
    const textTransform = path.join(vs, 'Common7', 'IDE', 'TextTransform.exe');
    const home = path.join(folder, 'home');
    const global = path.join(home, '.dotnet', 'tools', exe('t4'));
    const onPath = path.join(folder, 'bin', exe('t4'));
    for (const file of [textTransform, global, onPath]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '');
    }
    const env = { DOTNET_CLI_HOME: home, PATH: path.dirname(onPath) };
    assert.deepEqual(t4.findTemplateTool([path.join(folder, 'none'), vs], { env, platform: 'win32' }), { file: textTransform, kind: 'TextTransform' });
    assert.deepEqual(t4.findTemplateTool([vs], { env, preprocess: true }), { file: global, kind: 'dotnet-t4' });
    fs.rmSync(global);
    assert.deepEqual(t4.findTemplateTool([], { env }), { file: onPath, kind: 'dotnet-t4' });
    assert.equal(t4.findTemplateTool([], { env: { DOTNET_CLI_HOME: home, PATH: '' } }), undefined);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('T4: TextTransform.exe output is returned only when the template succeeds', { skip: process.platform !== 'win32' }, async t => {
  const tool = t4.findTemplateTool((await visualStudioInstallations()).map(v => v.path));
  if (tool?.kind !== 'TextTransform') return t.skip('TextTransform.exe is not installed');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-t4-run-'));
  try {
    const template = path.join(folder, 'Gen.tt');
    fs.writeFileSync(template, '<#@ template language="C#" #>\r\n<#@ output extension=".cs" #>\r\npublic static class Gen { public const int Count = <#= 6 * 7 #>; }\r\n');
    const good = await t4.transformTemplate({ tool, template });
    assert.equal(good.success, true, good.log);
    assert.match(good.output.toString('utf8'), /public static class Gen \{ public const int Count = 42; \}/);
    assert.deepEqual(good.messages, []);
    fs.writeFileSync(template, '<#@ template language="C#" #>\r\n<#= undefinedThing #>\r\n');
    const bad = await t4.transformTemplate({ tool, template });
    assert.equal(bad.success, false);
    assert.equal(bad.output, undefined);
    assert.ok(bad.messages.some(m => m.severity === 'error' && m.file === template && m.code === 'CS0103'), JSON.stringify(bad.messages));
    // Nothing is written next to the template (TextTransform.exe writes "ErrorGeneratingOutput" into its output).
    assert.deepEqual(fs.readdirSync(folder), ['Gen.tt']);
    await assert.rejects(t4.transformTemplate({ tool, template, className: 'Lib.Gen' }), /dotnet-t4/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
