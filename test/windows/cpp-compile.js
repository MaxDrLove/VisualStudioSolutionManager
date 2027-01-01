// Compile (Ctrl+F7) on a temporary C++ console project: from the active editor (the keybinding's "activeEditor" argument
// skips the Solution Explorer selection) and from a Solution Explorer file, only that file is compiled (its .obj is written,
// nothing is linked); a header is rejected; a compile error goes to the Problems panel and fails the command.
const fs = require('node:fs');
const path = require('node:path');
const { applyEdit } = require('../../out/ui');
const { withCppProject } = require('./cpp/fixture');

const objects = directory => fs.readdirSync(directory, { recursive: true }).filter(name => /\.obj$/i.test(name))
  .map(name => path.basename(name).toLowerCase()).sort();
const linked = directory => fs.readdirSync(directory, { recursive: true }).some(name => /\.(exe|ilk)$/i.test(name));

module.exports = async helpers => {
  const { assert, vscode, explorer, solution, errors, check, children, labelText } = helpers;
  // File node of a project, in any filter.
  const find = async (node, name) => {
    for (const entry of await children(node)) {
      if (entry.kind === 'file' && labelText(entry) === name) return entry;
      const found = entry.kind === 'folder' ? await find(entry, name) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  await withCppProject(helpers, 'CppCompile', async project => {
    const directory = path.dirname(project);
    const main = path.join(directory, 'main.cpp');
    const util = path.join(directory, 'util.cpp');
    const header = path.join(directory, 'util.h');
    fs.writeFileSync(util, 'int twice(int value)\r\n{\r\n    return value * 2;\r\n}\r\n');
    fs.writeFileSync(header, 'int twice(int value);\r\n');
    await applyEdit(explorer, solution, { action: 'includeFiles', project, files: [util, header] });
    explorer.refresh();
    const node = await helpers.project('CppCompile');
    const utilNode = await find(node, 'util.cpp');
    assert.ok(utilNode, 'util.cpp listed');
    assert.match(utilNode.contextValue, /\bClCompile\b/);

    // util.cpp is selected in Solution Explorer: the editor's Ctrl+F7 still compiles the active document.
    await explorer.view.reveal(utilNode, { select: true, focus: false });
    await helpers.until(() => explorer.selection[0]?.file === util, 'util.cpp not selected');
    await vscode.window.showTextDocument(vscode.Uri.file(main));
    await vscode.commands.executeCommand('ms.compileFile', 'activeEditor');
    check('compile the active document');
    assert.deepEqual(objects(directory), ['main.obj']);

    await vscode.commands.executeCommand('ms.compileFile', utilNode);
    check('compile a Solution Explorer file');
    assert.deepEqual(objects(directory), ['main.obj', 'util.obj']);
    assert.ok(!linked(directory), 'Compile does not link');

    await vscode.commands.executeCommand('ms.compileFile', await find(node, 'util.h'));
    assert.deepEqual(errors.splice(0), ['MS: Compile applies to the C++ source files (ClCompile items) of loaded projects.']);

    fs.writeFileSync(util, 'int twice(int value)\r\n{\r\n    return value * ;\r\n}\r\n');
    await vscode.commands.executeCommand('ms.compileFile', utilNode);
    const failures = errors.splice(0);
    assert.equal(failures.length, 1, failures.join(' | '));
    assert.match(failures[0], /^MS: Compile — util\.cpp · .+ failed\. See the Problems and Output panels\.$/);
    const problems = vscode.languages.getDiagnostics(vscode.Uri.file(util));
    assert.ok(problems.some(d => d.severity === vscode.DiagnosticSeverity.Error && /^C\d{4}$/.test(String(d.code)) && d.range.start.line === 2),
      JSON.stringify(problems.map(d => [d.code, d.message, d.range.start.line])));
  });
};
