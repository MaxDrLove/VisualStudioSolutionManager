// CMake Presets editor: "Edit CMake Presets..." on a CMake folder project creates CMakePresets.json and opens it;
// CMakeUserPresets.json (4-space indentation, CRLF, vendor fields) inherits from it: inherited fields and variables
// with their preset, read-only presets of CMakePresets.json, field edits, variables (add, override, boolean, remove),
// Add / Rename / Duplicate / Remove with the references that follow, build and workflow presets, version and problems.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, vscode, explorer, Window, root, infos, until, click, change, designer, check }) => {
  // Prompt buttons: the page runs the action once the dialog promise resolves, after the click is acknowledged.
  const submit = async (window, id, done) => {
    await click(window, id);
    await until(done, `#${id} in ${window.key} not applied`);
    await window.idle();
    check(`#${id}`);
  };
  const folder = path.join(root, 'PresetsTest');
  const presetsFile = path.join(folder, 'CMakePresets.json');
  const userFile = path.join(folder, 'CMakeUserPresets.json');
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const documentOf = file => vscode.workspace.textDocuments.find(d => same(d.uri.fsPath, file));
  const json = file => JSON.parse(documentOf(file).getText());
  const kind = (window, name) => window.state.kinds.find(k => k.kind === name);
  const preset = (window, type, name) => kind(window, type).presets.find(p => p.name === name);

  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.21)\nproject(PresetsTest C)\n');
  try {
    // ===== Edit CMake Presets... creates CMakePresets.json =====
    explorer.folderProjects.rescan();
    let node;
    await until(async () => (node = (await explorer.folderProjects.getChildren()).find(n => n.project && same(n.project.directory, folder))),
      'PresetsTest not found in Folder Projects');
    assert.match(node.contextValue, /^folderProject cmake\b/);
    await vscode.commands.executeCommand('ms.folderEditPresets', node);
    check('ms.folderEditPresets');
    assert.ok(fs.existsSync(presetsFile), 'CMakePresets.json created');
    assert.ok(infos.some(message => message.includes(presetsFile)), `creation reported: ${infos.join(' | ')}`);
    const mainKey = `editor:ms.cmakePresets:${presetsFile.toLowerCase()}`;
    let main;
    await until(() => (main = Window.all.get(mainKey)), 'the CMake Presets editor did not open');
    await main.idle();
    assert.equal(main.state.version, 6);
    assert.deepEqual(kind(main, 'configurePresets').presets.map(p => p.name), ['default']);
    assert.deepEqual(main.state.problems, []);
    assert.equal((await explorer.folderProjects.getChildren()).find(n => n.project && same(n.project.directory, folder)).contextValue,
      'folderProject cmake configurable presets', 'the project lists its presets');
    main.close();

    // ===== CMakeUserPresets.json inherits from CMakePresets.json =====
    const vendor = ['            "vendor": {', '                "example.com/settings": { "keep": 1 }', '            }'];
    fs.writeFileSync(userFile, ['{', '    "version": 6,', '    "configurePresets": [', '        {', '            "name": "dev-base",',
      '            "hidden": true,', '            "inherits": "default",', '            "cacheVariables": {', '                "ENABLE_TESTS": true',
      '            },', ...vendor, '        },', '        {', '            "name": "dev",',
      '            "inherits": "dev-base"', '        }', '    ],', '    "buildPresets": [', '        {', '            "name": "dev-build",',
      '            "configurePreset": "dev"', '        }', '    ]', '}', ''].join('\r\n'));
    let window = await designer(userFile, 'ms.cmakePresets');
    assert.deepEqual(window.state.others, ['CMakePresets.json']);
    assert.deepEqual(kind(window, 'configurePresets').presets.map(p => [p.name, p.local]), [['dev-base', true], ['dev', true], ['default', false]]);
    assert.deepEqual(preset(window, 'configurePresets', 'dev').inherited.generator, { value: 'Ninja', source: 'default' });
    assert.deepEqual(preset(window, 'configurePresets', 'dev').variables.cacheVariables,
      [{ name: 'ENABLE_TESTS', value: 'true', type: '', source: 'dev-base', own: false }]);
    assert.equal(window.state.count, 0, window.text);

    // Read-only presets of CMakePresets.json.
    await click(window, 'preset-default');
    assert.match(window.text, /from CMakePresets\.json \(read-only\)/);
    await click(window, 'open-source');
    assert.ok(same(vscode.window.activeTextEditor.document.uri.fsPath, presetsFile), 'Open CMakePresets.json');
    // The designer's tab may have been a preview replaced by the text editor: open it again.
    window = await designer(userFile, 'ms.cmakePresets');

    // ===== Fields: inherited values shown, own values written =====
    await click(window, 'preset-dev');
    assert.match(window.text, /Ninja \(inherited from default\)/);
    await change(window, 'fields-edit-binaryDir', '${sourceDir}/out/dev');
    await change(window, 'fields-edit-generator', 'Ninja Multi-Config');
    await change(window, 'fields-edit-architecture.strategy', 'external');
    let dev = json(userFile).configurePresets[1];
    assert.deepEqual([dev.binaryDir, dev.generator, dev.architecture], ['${sourceDir}/out/dev', 'Ninja Multi-Config', { strategy: 'external' }]);
    await change(window, 'fields-edit-architecture.strategy', null);
    assert.equal(json(userFile).configurePresets[1].architecture, undefined, 'inherit again');
    assert.ok(documentOf(userFile).getText().includes('            "inherits": "dev-base",\r\n            "binaryDir": "${sourceDir}/out/dev",\r\n'),
      'own line, indentation and CRLF of the document');

    // ===== Variables: override keeps the boolean, edit, remove; new typed variable =====
    await click(window, 'var-cacheVariables-ENABLE_TESTS-override');
    assert.deepEqual(json(userFile).configurePresets[1].cacheVariables, { ENABLE_TESTS: true });
    await change(window, 'var-cacheVariables-ENABLE_TESTS-value', 'false');
    assert.deepEqual(json(userFile).configurePresets[1].cacheVariables, { ENABLE_TESTS: false });
    await click(window, 'add-cacheVariables');
    await change(window, 'new-cacheVariables-name', 'CMAKE_INSTALL_PREFIX');
    await change(window, 'new-cacheVariables-type', 'PATH');
    await change(window, 'new-cacheVariables-value', 'C:/install');
    await submit(window, 'new-cacheVariables-save', () => json(userFile).configurePresets[1].cacheVariables.CMAKE_INSTALL_PREFIX);
    assert.deepEqual(json(userFile).configurePresets[1].cacheVariables.CMAKE_INSTALL_PREFIX, { type: 'PATH', value: 'C:/install' });
    await click(window, 'var-cacheVariables-ENABLE_TESTS-remove');
    await click(window, 'var-cacheVariables-CMAKE_INSTALL_PREFIX-remove');
    assert.equal(json(userFile).configurePresets[1].cacheVariables, undefined, 'the emptied map is removed');
    assert.equal(preset(window, 'configurePresets', 'dev').variables.cacheVariables[0].source, 'dev-base', 'the inherited value shows again');
    await click(window, 'add-environment');
    await change(window, 'new-environment-name', 'VCPKG_ROOT');
    await change(window, 'new-environment-value', 'C:/vcpkg');
    await submit(window, 'new-environment-save', () => json(userFile).configurePresets[1].environment);
    assert.deepEqual(json(userFile).configurePresets[1].environment, { VCPKG_ROOT: 'C:/vcpkg' });

    // ===== Presets: Add, Rename (references follow), Duplicate, Remove =====
    await click(window, 'add-preset');
    await submit(window, 'name-dialog-ok', () => preset(window, 'configurePresets', 'x64-debug'));
    assert.deepEqual(json(userFile).configurePresets[2], { name: 'x64-debug', displayName: 'x64-debug', generator: 'Ninja',
      binaryDir: '${sourceDir}/out/build/${presetName}', installDir: '${sourceDir}/out/install/${presetName}' });
    await click(window, 'preset-dev');
    await click(window, 'rename-preset');
    await change(window, 'name-dialog-name', 'dev-x64');
    await submit(window, 'name-dialog-ok', () => preset(window, 'configurePresets', 'dev-x64'));
    assert.equal(json(userFile).buildPresets[0].configurePreset, 'dev-x64', 'the build preset follows the rename');
    await click(window, 'duplicate-preset');
    await until(() => preset(window, 'configurePresets', 'dev-x64-copy'), 'duplicate not added');
    assert.deepEqual(json(userFile).configurePresets.map(p => p.name), ['dev-base', 'dev-x64', 'x64-debug', 'dev-x64-copy']);
    await click(window, 'remove-preset');
    await submit(window, 'confirm-ok', () => !preset(window, 'configurePresets', 'dev-x64-copy'));

    // ===== Build presets: associated configure preset, numbers and booleans, problems =====
    await click(window, 'tab-buildPresets');
    await change(window, 'fields-edit-jobs', '4');
    await change(window, 'fields-edit-cleanFirst', 'true');
    await change(window, 'fields-edit-configurePreset', null);
    assert.equal(window.state.count, 1);
    assert.match(window.text, /dev-build has no configure preset/);
    await change(window, 'fields-edit-configurePreset', 'x64-debug');
    assert.deepEqual(json(userFile).buildPresets[0], { name: 'dev-build', configurePreset: 'x64-debug', jobs: 4, cleanFirst: true });
    assert.equal(window.state.count, 0);

    // ===== Workflow: steps =====
    await click(window, 'tab-workflowPresets');
    await click(window, 'add-preset');
    await submit(window, 'name-dialog-ok', () => preset(window, 'workflowPresets', 'workflow'));
    await click(window, 'add-step');
    await until(() => json(userFile).workflowPresets[0].steps.length === 2, 'step not added');
    assert.deepEqual(json(userFile).workflowPresets[0].steps, [{ type: 'configure', name: 'dev-x64' }, { type: 'build', name: 'dev-build' }]);
    assert.match(window.text, /Step 2 of the workflow workflow uses dev-build, whose configure preset is not dev-x64/);
    await change(window, 'step-0-name', 'x64-debug');
    assert.equal(json(userFile).workflowPresets[0].steps[0].name, 'x64-debug');
    assert.equal(window.state.count, 0, window.text);
    await click(window, 'step-1-up');
    assert.match(window.text, /The first step of the workflow workflow must be a configure step/);
    await click(window, 'step-0-down');
    assert.equal(window.state.count, 0, window.text);

    // ===== Version, text editor, formatting kept =====
    await change(window, 'version', '7');
    assert.equal(json(userFile).version, 7);
    const text = documentOf(userFile).getText();
    assert.ok(text.includes(vendor.join('\r\n')), `vendor field kept:\n${text}`);
    assert.ok(!/[^\r]\n/.test(text), 'CRLF kept');
    await click(window, 'open-text');
    await until(() => vscode.window.activeTextEditor && same(vscode.window.activeTextEditor.document.uri.fsPath, userFile), 'Open in Text Editor');
  } finally {
    // Saved and closed before the folder is deleted, so that nothing writes the files again.
    for (const document of vscode.workspace.textDocuments)
      if (document.isDirty && document.uri.scheme === 'file' && document.uri.fsPath.toLowerCase().startsWith(folder.toLowerCase())) await document.save();
    for (const window of [...Window.all.values()]) if (window.panel) window.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(folder, { recursive: true, force: true });
    explorer.folderProjects.rescan();
  }
};
