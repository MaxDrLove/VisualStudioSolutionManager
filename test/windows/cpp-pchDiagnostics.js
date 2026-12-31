// PCH Diagnostics (C++): a temporary project set up with pch.h / pch.cpp gets broken sources (no #include, an #include
// before the PCH header, a C file using the C++ PCH, a source using it through Forced Include File). The report window
// lists the problems merged across configurations, publishes them to the Problems view, filters by severity, opens a
// problem at its line, and once fixed from the Precompiled Headers manager reports nothing and the project builds.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { applyEdit } = require('../../out/ui');
const { withCppProject, buildProject } = require('./cpp/fixture');

const problems = file => vscode.languages.getDiagnostics(vscode.Uri.file(file)).filter(d => d.source === 'Dr.Love PCH');

module.exports = async helpers => {
  const { assert, explorer, solution, open, click, change, until, check } = helpers;
  await withCppProject(helpers, 'CppPchDiag', async (project, node) => {
    const directory = path.dirname(project);
    const configurations = ['Debug|x64', 'Release|x64'];
    const at = name => path.join(directory, name);

    // Precompiled header set up like Visual Studio (main.cpp gets the #include).
    const manager = await open('cppPrecompiledHeaders', `cppPch:${project.toLowerCase()}`, node);
    await manager.invoke('setup', { header: 'pch.h', source: 'pch.cpp', includes: true, configurations });
    await manager.idle();
    check('set up');

    // Broken sources added afterwards (they inherit Use from the project).
    fs.writeFileSync(at('nopch.cpp'), 'int nothing() { return 0; }\r\n');
    fs.writeFileSync(at('late.cpp'), '#include <vector>\r\n#include "pch.h"\r\nint size() { return static_cast<int>(std::vector<int>(3).size()); }\r\n');
    fs.writeFileSync(at('legacy.c'), 'int legacy(void) { return 1; }\r\n');
    fs.writeFileSync(at('forced.cpp'), 'int forced() { return 2; }\r\n');
    await applyEdit(explorer, solution, { action: 'includeFiles', project, files: ['nopch.cpp', 'late.cpp', 'legacy.c', 'forced.cpp'].map(at) });
    // forced.cpp includes the header through C/C++ > Advanced > Forced Include File: no problem expected.
    await manager.invoke('edit', { scope: 'file', file: at('forced.cpp'), configurations, values: { ForcedIncludeFiles: 'pch.h' } });
    await manager.idle();
    check('broken sources');

    const key = `cppPchDiagnostics:${project.toLowerCase()}`;
    const report = await open('cppPchDiagnostics', key, node);
    check('open diagnostics');
    const find = (code, file) => report.state.diagnostics.find(d => d.code === code && path.basename(d.file) === file);
    await until(() => find('C1010', 'nopch.cpp'), `missing include not reported: ${JSON.stringify(report.state.diagnostics)}`);
    for (const text of ['PCH Diagnostics - CppPchDiag', '2 configuration(s) analyzed.', 'nopch.cpp', 'late.cpp', 'legacy.c'])
      assert.ok(report.text.includes(text), `"${text}" rendered in: ${report.text}`);
    const nopch = find('C1010', 'nopch.cpp');
    assert.equal(nopch.severity, 'error');
    assert.equal(nopch.line, 1);
    assert.deepEqual(nopch.configurations, configurations, 'merged across configurations');
    const late = find('C4627', 'late.cpp');
    assert.ok(late && late.severity === 'warning' && late.line === 1 && late.message.includes('vector'), 'include before the PCH header reported');
    assert.ok(find('C1853', 'legacy.c'), 'C file using the C++ PCH reported');
    for (const file of ['forced.cpp', 'main.cpp', 'pch.cpp'])
      assert.ok(!report.state.diagnostics.some(d => path.basename(d.file) === file), `no problem reported for ${file}`);

    // Problems view.
    await until(() => problems(at('nopch.cpp')).some(d => d.code === 'C1010' && d.severity === vscode.DiagnosticSeverity.Error), 'C1010 not in the Problems view');
    assert.ok(problems(at('late.cpp')).some(d => d.code === 'C4627' && d.range.start.line === 0), 'C4627 in the Problems view');

    // Severity filter like the Error List.
    await change(report, 'show-warning', false);
    assert.ok(!report.text.includes('late.cpp') && report.text.includes('nopch.cpp'), 'warnings hidden');
    await change(report, 'show-warning', true);
    assert.ok(report.text.includes('late.cpp'), 'warnings shown again');

    // Navigation: a problem opens its file at its line (what double-click / Enter on a row does).
    await report.invoke('open', { file: late.file, line: 2 });
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === late.file.toLowerCase(), 'late.cpp not opened');
    assert.equal(vscode.window.activeTextEditor.selection.active.line, 1, 'opened at the line');

    // Fixes from the Precompiled Headers manager (reached from the report): legacy.c Not Using, missing #include added.
    await click(report, 'manager');
    await manager.idle();
    const index = manager.state.configurations[0].files.findIndex(f => path.basename(f.path) === 'legacy.c');
    await change(manager, 'configuration', '*');
    await change(manager, `file-mode-${index}`, 'NotUsing');
    await until(() => manager.text.includes('Add the missing #include (2)'), `missing includes not detected: ${manager.text}`);
    await click(manager, 'fix-includes');
    await until(() => fs.readFileSync(at('nopch.cpp'), 'utf8').startsWith('#include "pch.h"') && fs.readFileSync(at('late.cpp'), 'utf8').startsWith('#include "pch.h"'), 'includes not added');
    await manager.idle();
    check('fixes');

    await click(report, 'refresh');
    await until(() => report.state.diagnostics.length === 0, `problems left: ${JSON.stringify(report.state.diagnostics)}`);
    await until(() => report.text.includes('No precompiled header problem found.'), 'empty report not shown');
    await until(() => problems(at('nopch.cpp')).length === 0 && problems(at('legacy.c')).length === 0, 'Problems view not cleared');
    const build = await buildProject(helpers, project);
    assert.equal(build.code, 0, `build of the fixed project failed:\n${build.output}`);
    report.close();
    manager.close();
    console.log('windows: PCH Diagnostics (C1010, C4627, C1853, forced include, Problems view, filters, navigation, fixes, build) verified');
  });
};
