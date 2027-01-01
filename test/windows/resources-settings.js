// Settings designer (Properties\Settings.settings): settings added in the grid (renamed, typed, scoped, connection
// string, Boolean drop-down, invalid values refused), removed; the Access Modifier writes the generator metadata,
// Settings.Designer.cs and the App.config sections; saving regenerates them; Lib builds and reads the settings at run
// time (System.Configuration.ConfigurationManager). Lib is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { emptySettings, readSettings } = require('../../out/core/AppSettings');

module.exports = async ({ assert, vscode, explorer, file, read, designer, click, change, check, until }) => {
  const settings = file('Lib', 'Properties', 'Settings.settings');
  const generated = file('Lib', 'Properties', 'Settings.Designer.cs');
  const config = file('Lib', 'App.config');
  const csproj = file('Lib', 'Lib.csproj');
  const program = file('Lib', 'Class1.cs');
  const original = { csproj: read('Lib', 'Lib.csproj'), program: read('Lib', 'Class1.cs') };
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, emptySettings('Lib.Properties'));
  fs.writeFileSync(config, '<?xml version="1.0" encoding="utf-8" ?>\r\n<configuration>\r\n</configuration>\r\n');
  const names = editor => editor.state.settings.map(s => s.name);
  const add = async (editor, name) => {
    await click(editor, 'add-setting');
    await until(() => names(editor).includes('Setting'), 'setting not added');
    await change(editor, 'name-Setting', name);
    await until(() => names(editor).includes(name), `${name} not renamed`);
  };
  try {
    explorer.refresh();
    const editor = await designer(settings, 'ms.settingsEditor');
    const document = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === settings.toLowerCase());
    assert.equal(editor.state.access, 'none');
    assert.ok(editor.state.generation, 'C# project: code generation available');
    assert.equal(editor.state.config, 'App.config');
    for (const text of ['Settings.settings', 'Add Setting', 'Access Modifier:', 'No settings yet']) assert.ok(editor.text.includes(text), `"${text}" rendered`);

    await add(editor, 'Greeting');
    await change(editor, 'value-Greeting', 'Hello');
    await add(editor, 'MaxItems');
    await change(editor, 'type-MaxItems', 'System.Int32');
    await change(editor, 'scope-MaxItems', 'Application');
    await change(editor, 'value-MaxItems', '5');
    await assert.rejects(editor.invoke('set', { name: 'MaxItems', field: 'value', value: 'many' }), /not a valid value/);
    // Duplicate and invalid names are refused by the page.
    await change(editor, 'name-MaxItems', 'greeting');
    await change(editor, 'name-MaxItems', '1st');
    assert.deepEqual(names(editor), ['Greeting', 'MaxItems']);
    // Connection strings are application-scoped; Booleans use a True/False drop-down.
    await add(editor, 'Db');
    await change(editor, 'type-Db', '(Connection string)');
    await change(editor, 'value-Db', 'Server=.;Database=Demo');
    await add(editor, 'Enabled');
    await change(editor, 'type-Enabled', 'System.Boolean');
    await change(editor, 'value-Enabled', 'True');
    await add(editor, 'Temp');
    await click(editor, 'row-Temp');
    await click(editor, 'remove');
    assert.deepEqual(editor.state.settings.map(s => [s.name, s.type, s.scope, s.value]), [
      ['Greeting', 'System.String', 'User', 'Hello'], ['MaxItems', 'System.Int32', 'Application', '5'],
      ['Db', '(Connection string)', 'Application', 'Server=.;Database=Demo'], ['Enabled', 'System.Boolean', 'User', 'True']
    ]);
    assert.ok(document.isDirty, 'edits go through the document');
    assert.equal(readSettings(document.getText()).settings.length, 4);

    // Access Modifier: Internal selects SettingsSingleFileGenerator, writes the class and the App.config sections.
    await change(editor, 'access', 'internal');
    await until(() => /SettingsSingleFileGenerator/.test(read('Lib', 'Lib.csproj')), 'generator not written');
    assert.match(read('Lib', 'Lib.csproj'), /<None Update="Properties\\Settings\.settings">\s*<Generator>SettingsSingleFileGenerator<\/Generator>\s*<LastGenOutput>Settings\.Designer\.cs<\/LastGenOutput>/);
    assert.match(read('Lib', 'Lib.csproj'), /<Compile Update="Properties\\Settings\.Designer\.cs">[\s\S]*?<DependentUpon>Settings\.settings<\/DependentUpon>/);
    const code = read('Lib', 'Properties', 'Settings.Designer.cs');
    assert.match(code, /namespace Lib\.Properties \{/);
    assert.match(code, /internal sealed partial class Settings : global::System\.Configuration\.ApplicationSettingsBase \{/);
    assert.match(code, /\[global::System\.Configuration\.UserScopedSettingAttribute\(\)\][\s\S]*?public string Greeting \{/);
    assert.match(code, /\[global::System\.Configuration\.ApplicationScopedSettingAttribute\(\)\][\s\S]*?public int MaxItems \{/);
    assert.match(code, /SpecialSettingAttribute\(global::System\.Configuration\.SpecialSetting\.ConnectionString\)\][\s\S]*?public string Db \{/);
    let appConfig = read('Lib', 'App.config');
    assert.match(appConfig, /<section name="Lib\.Properties\.Settings" type="System\.Configuration\.ClientSettingsSection/);
    assert.match(appConfig, /<userSettings>\s*<Lib\.Properties\.Settings>\s*<setting name="Greeting" serializeAs="String">\s*<value>Hello<\/value>/);
    assert.match(appConfig, /<applicationSettings>\s*<Lib\.Properties\.Settings>\s*<setting name="MaxItems" serializeAs="String">\s*<value>5<\/value>/);
    assert.match(appConfig, /<add name="Lib\.Properties\.Settings\.Db"\s+connectionString="Server=\.;Database=Demo"/);
    await until(() => editor.state.access === 'internal', 'access not reloaded');

    // Saving regenerates the class and App.config.
    await change(editor, 'value-Greeting', 'Hello settings');
    await document.save();
    await until(() => read('Lib', 'Properties', 'Settings.Designer.cs').includes('DefaultSettingValueAttribute("Hello settings")'), 'class not regenerated on save');
    await until(() => read('Lib', 'App.config').includes('<value>Hello settings</value>'), 'App.config not updated on save');
    check('save');

    // Lib builds and reads the settings through the generated class at run time.
    fs.writeFileSync(csproj, original.csproj.replace('</Project>',
      '  <ItemGroup><PackageReference Include="System.Configuration.ConfigurationManager" Version="9.0.0" /></ItemGroup>\n</Project>'));
    fs.writeFileSync(program, 'var s = Lib.Properties.Settings.Default;\nSystem.Console.WriteLine($"{s.Greeting}|{s.MaxItems}|{s.Db}|{s.Enabled}");\n');
    try {
      execFileSync('dotnet', ['build', csproj, '-nologo', '-v:q', '-c', 'Debug'], { cwd: path.dirname(csproj), stdio: 'pipe', timeout: 600000 });
    } catch (error) {
      throw new Error(`Lib build failed: ${error.stdout}`, { cause: error });
    }
    const output = fs.readdirSync(file('Lib', 'bin', 'Debug')).map(tfm => file('Lib', 'bin', 'Debug', tfm, 'Lib.dll')).find(f => fs.existsSync(f));
    assert.equal(execFileSync('dotnet', [output], { encoding: 'utf8' }).trim(), 'Hello settings|5|Server=.;Database=Demo|True');

    // View Code opens the generated class.
    await click(editor, 'view-code');
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === generated.toLowerCase(), 'View Code did not open Settings.Designer.cs');
    appConfig = read('Lib', 'App.config');
    assert.ok(appConfig.startsWith('<?xml version="1.0" encoding="utf-8" ?>\r\n<configuration>'), 'App.config header kept');
    console.log('windows: resources-settings (grid, access modifier, generated class, App.config, build) verified');
  } finally {
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.uri.fsPath.toLowerCase() === settings.toLowerCase()) await document.save();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.writeFileSync(csproj, original.csproj);
    fs.writeFileSync(program, original.program);
    for (const leftover of [file('Lib', 'Properties'), config]) fs.rmSync(leftover, { recursive: true, force: true });
    explorer.refresh();
  }
};
