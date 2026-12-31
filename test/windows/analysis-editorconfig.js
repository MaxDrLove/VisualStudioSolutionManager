// EditorConfig designer: sections, preamble, Whitespace grid, Code Style values and severities, Naming Style rules,
// symbols and styles, Analyzers severities with the catalog of Lib, Other keys; comments, unknown keys and order are
// kept. Also a global analyzer config (is_global, global_level) and Add > New EditorConfig (.NET template and empty).
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, vscode, explorer, Window, file, errors, until, click, change, designer, solution, check }) => {
  // Prompt buttons: the page runs the action once the dialog promise resolves, after the click is acknowledged.
  const submit = async (window, id, done) => {
    await click(window, id);
    await until(done, `#${id} in ${window.key} not applied`);
    await window.idle();
    check(`#${id}`);
  };
  const libFile = file('Lib', 'Lib.csproj');
  const folder = file('Lib', 'EditorConfigTest');
  const config = path.join(folder, '.editorconfig');
  const globalConfig = path.join(folder, 'test.globalconfig');
  const newFolder = file('Lib', 'NewEditorConfig');
  const emptyFolder = file('Lib', 'NewEmptyEditorConfig');
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const documentOf = name => vscode.workspace.textDocuments.find(d => same(d.uri.fsPath, name));
  const lines = name => documentOf(name).getText().split(/\r?\n/);
  // Lines of a section ("" for the preamble), without the header.
  const section = (name, header) => {
    const all = lines(name);
    const start = header ? all.indexOf(`[${header}]`) : -1;
    assert.ok(!header || start >= 0, `section [${header}] in:\n${all.join('\n')}`);
    const rest = all.slice(start + 1);
    const end = rest.findIndex(line => /^\[/.test(line));
    return end < 0 ? rest : rest.slice(0, end);
  };

  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(config, [
    '# Team settings', 'root = true', '', '[*]', '# indentation', 'indent_style = space', 'my_tool.option = keep', 'end_of_line = crlf', '',
    '[*.cs]', 'csharp_style_var_for_built_in_types = true:suggestion', '# analyzers', 'dotnet_diagnostic.CA1822.severity = warning', ''
  ].join('\r\n'));
  fs.writeFileSync(globalConfig, 'is_global = true\r\ndotnet_diagnostic.CA1822.severity = warning\r\n');
  try {
    let window = await designer(config, 'drlove.editorConfig');
    assert.equal(window.state.root, true);
    assert.deepEqual(window.state.sections.map(s => s.name), ['*', '*.cs']);
    assert.equal(window.state.selected, 1, '[*] selected first (applies to C# files)');
    assert.equal(window.state.whitespace.find(r => r.key === 'indent_style').value, 'space');
    assert.deepEqual(window.state.other, [{ key: 'my_tool.option', value: 'keep' }], 'unknown keys on the Other tab');

    // ===== Whitespace =====
    await change(window, 'whitespace-edit-indent_size', '2');
    await change(window, 'whitespace-edit-end_of_line', null);
    assert.deepEqual(section(config, '*'), ['# indentation', 'indent_style = space', 'my_tool.option = keep', 'indent_size = 2', '']);

    // ===== Code Style: value and severity =====
    await click(window, 'section-2');
    assert.equal(window.state.sectionName, '*.cs');
    await click(window, 'tab-codeStyle');
    const option = window.state.codeStyle.find(r => r.key === 'csharp_style_var_for_built_in_types');
    assert.deepEqual([option.value, option.severity], ['true', 'suggestion']);
    await change(window, 'severity-csharp_style_var_for_built_in_types', 'warning');
    await change(window, 'value-csharp_style_var_elsewhere', 'false');
    await change(window, 'severity-csharp_style_var_elsewhere', 'error');
    assert.deepEqual(section(config, '*.cs').slice(0, 4), ['csharp_style_var_for_built_in_types = true:warning', '# analyzers',
      'dotnet_diagnostic.CA1822.severity = warning', 'csharp_style_var_elsewhere = false:error']);
    await change(window, 'value-csharp_style_var_elsewhere', null);
    assert.ok(!section(config, '*.cs').some(line => line.startsWith('csharp_style_var_elsewhere')));

    // ===== Naming Style: specification, style, rule =====
    await click(window, 'tab-naming');
    await click(window, 'add-symbols');
    await change(window, 'naming-name', 'types');
    await submit(window, 'naming-ok', () => window.state.naming.symbols.length === 1);
    await click(window, 'add-style');
    await change(window, 'naming-name', 'prefixed');
    await submit(window, 'naming-ok', () => window.state.naming.styles.length === 1);
    await click(window, 'add-rule');
    await change(window, 'naming-name', 'types_prefixed');
    await change(window, 'naming-severity', 'warning');
    await submit(window, 'naming-ok', () => window.state.naming.rules.length === 1);
    await change(window, 'symbols-types-applicable_kinds', 'class, struct');
    await change(window, 'style-prefixed-required_prefix', 'T');
    await change(window, 'style-prefixed-capitalization', 'camel_case');
    let cs = section(config, '*.cs');
    for (const line of ['dotnet_naming_symbols.types.applicable_kinds = class, struct', 'dotnet_naming_symbols.types.applicable_accessibilities = *',
      'dotnet_naming_style.prefixed.required_prefix = T', 'dotnet_naming_style.prefixed.capitalization = camel_case',
      'dotnet_naming_rule.types_prefixed.severity = warning', 'dotnet_naming_rule.types_prefixed.symbols = types',
      'dotnet_naming_rule.types_prefixed.style = prefixed']) assert.ok(cs.includes(line), `${line} in:\n${cs.join('\n')}`);
    assert.deepEqual(window.state.naming.rules.map(r => [r.name, r.symbols, r.style, r.severity]), [['types_prefixed', 'types', 'prefixed', 'warning']]);
    await click(window, 'rule-types_prefixed-remove');
    assert.ok(!section(config, '*.cs').some(line => line.startsWith('dotnet_naming_rule.')), 'rule removed');
    assert.equal(window.state.naming.symbols.length, 1);

    // ===== Analyzers: severities with the catalog of Lib =====
    await click(window, 'tab-analyzers');
    await until(() => window.state.rulesLoaded || window.state.rulesError, 'analyzer rules loaded', 240000);
    await window.idle();
    check('load rules');
    assert.equal(window.state.rulesError, null);
    assert.ok(same(window.state.project, libFile));
    const ca1822 = window.state.rules.find(r => r.id === 'CA1822');
    assert.ok(ca1822 && ca1822.category === 'Performance' && ca1822.configured === 'warning', 'CA1822 from the catalog, configured');
    await change(window, 'rule-search', 'CA1822');
    await change(window, 'severity-CA1822', 'error');
    await change(window, 'bulk', 'suggestion');
    cs = section(config, '*.cs');
    assert.equal(cs[2], 'dotnet_diagnostic.CA1822.severity = error', 'severity replaced in place');
    assert.ok(cs.includes('dotnet_analyzer_diagnostic.severity = suggestion'));
    await change(window, 'severity-CA1822', null);
    await change(window, 'bulk', null);
    assert.ok(!section(config, '*.cs').some(line => /^dotnet_(diagnostic|analyzer_diagnostic)\./.test(line)));
    assert.ok(section(config, '*.cs').includes('# analyzers'), 'comment kept');

    // ===== Other keys =====
    await click(window, 'section-1');
    await click(window, 'tab-other');
    await change(window, 'other-my_tool.option', 'changed');
    await click(window, 'add-key');
    await change(window, 'key-key', 'another_tool.level');
    await change(window, 'key-value', '3');
    await submit(window, 'key-ok', () => window.state.other.length === 2);
    assert.deepEqual(section(config, '*'), ['# indentation', 'indent_style = space', 'my_tool.option = changed', 'indent_size = 2',
      'another_tool.level = 3', '']);
    await click(window, 'other-remove-another_tool.level');
    assert.ok(!section(config, '*').includes('another_tool.level = 3'));

    // ===== Sections: add, rename, remove =====
    await click(window, 'add-section');
    await change(window, 'section-name', '*.json');
    await submit(window, 'section-ok', () => window.state.sections.length === 3);
    assert.equal(window.state.sectionName, '*.json');
    await click(window, 'tab-whitespace');
    await change(window, 'whitespace-edit-indent_size', '2');
    await click(window, 'rename-section');
    await change(window, 'section-name', '*.{json,xml}');
    await submit(window, 'section-ok', () => window.state.sectionName === '*.{json,xml}');
    assert.deepEqual(section(config, '*.{json,xml}'), ['indent_size = 2', '']);
    await click(window, 'remove-section');
    await submit(window, 'confirm-ok', () => window.state.sections.length === 2);
    assert.deepEqual(window.state.sections.map(s => s.name), ['*', '*.cs']);

    // ===== Preamble: root =====
    await change(window, 'root', false);
    assert.deepEqual(section(config, ''), ['# Team settings', '']);
    await change(window, 'root', true);
    assert.deepEqual(section(config, ''), ['# Team settings', 'root = true', '']);
    const saved = documentOf(config);
    assert.ok(await saved.save());
    assert.equal(fs.readFileSync(config, 'utf8'), saved.getText());
    assert.match(saved.getText(), /^# Team settings\r\nroot = true\r\n\r\n\[\*\]\r\n# indentation\r\n/);
    await click(window, 'open-text');
    await until(() => vscode.window.activeTextEditor && same(vscode.window.activeTextEditor.document.uri.fsPath, config), 'opened in the text editor');

    // ===== Global analyzer config (Open With EditorConfig designer command) =====
    await vscode.commands.executeCommand('drlove.openEditorConfigDesigner', { solution, file: globalConfig });
    const globalKey = `editor:drlove.editorConfig:${globalConfig.toLowerCase()}`;
    await until(() => (window = Window.all.get(globalKey)), 'designer of the global config');
    await window.idle();
    check('open global config');
    assert.equal(window.state.global, true);
    assert.equal(window.state.isGlobalKey, true);
    assert.equal(window.state.selected, 0, 'global section');
    await change(window, 'global-level', '5');
    await click(window, 'tab-analyzers');
    await until(() => window.state.rulesLoaded || window.state.rulesError, 'analyzer rules loaded', 240000);
    await window.idle();
    await change(window, 'severity-CA1822', 'none');
    assert.deepEqual(section(globalConfig, ''), ['is_global = true', 'dotnet_diagnostic.CA1822.severity = none', 'global_level = 5', '']);
    assert.ok(await documentOf(globalConfig).save());

    // ===== Add > New EditorConfig: .NET template, empty =====
    fs.mkdirSync(newFolder, { recursive: true });
    fs.mkdirSync(emptyFolder, { recursive: true });
    const created = path.join(newFolder, '.editorconfig');
    await vscode.commands.executeCommand('drlove.newEditorConfig', { solution, project: libFile, file: newFolder });
    check('new EditorConfig');
    await until(() => (window = Window.all.get(`editor:drlove.editorConfig:${created.toLowerCase()}`)), 'designer of the new file');
    await window.idle();
    const template = fs.readFileSync(created, 'utf8');
    assert.match(template, /^# Remove the line below[^\r\n]*\r?\nroot = true\r?\n/);
    for (const line of ['[*.cs]', 'indent_style = space', 'csharp_style_var_for_built_in_types = false:silent', 'dotnet_naming_rule.types_should_be_pascal_case.severity = suggestion'])
      assert.ok(template.split(/\r?\n/).includes(line), `${line} in the .NET template`);
    assert.equal(window.state.sectionName, '*.cs');
    assert.ok(window.state.codeStyle.length > 50 && window.state.naming.rules.length >= 3);
    await vscode.commands.executeCommand('drlove.newEditorConfig', { solution, project: libFile, file: newFolder });
    assert.ok(errors.splice(0).some(e => e.includes('already exists')), 'existing file not replaced');
    assert.equal(fs.readFileSync(created, 'utf8'), template);
    await vscode.commands.executeCommand('drlove.newEmptyEditorConfig', { solution, project: libFile, file: emptyFolder });
    check('new empty EditorConfig');
    assert.match(fs.readFileSync(path.join(emptyFolder, '.editorconfig'), 'utf8'), /^# Remove the line below[^\r\n]*\r?\nroot = true\r?\n\r?\n\[\*\]\r?\n$/);
  } finally {
    for (const window of [...Window.all.values()]) if (window.panel) window.close();
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.uri.scheme === 'file') await document.save();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const entry of [folder, newFolder, emptyFolder]) fs.rmSync(entry, { recursive: true, force: true });
    explorer.refresh();
  }
};
