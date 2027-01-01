// C++ Modules manager: on a temporary console project, module settings for all configurations and for one
// configuration, "New Module Interface Unit" from the window and from the command (a primary interface and a
// partition), the module dependency view (partitions, imports, importers, build order), Compile As per source, problems
// in the window and in the Problems view, and a build of the module project. The project is removed at the end.
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { withCppProject, buildProject, projectText } = require('./cpp/fixture');

const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const problems = file => vscode.languages.getDiagnostics(vscode.Uri.file(file)).filter(d => d.source === 'MS C++ modules');
// <ItemDefinitionGroup> of a configuration.
const definitions = (xml, configuration) => new RegExp(`<ItemDefinitionGroup Condition="'\\$\\(Configuration\\)\\|\\$\\(Platform\\)'=='${configuration.replace('|', '\\|')}'">([\\s\\S]*?)</ItemDefinitionGroup>`).exec(xml)?.[1] ?? '';
const itemBody = (xml, include) => new RegExp(`<ClCompile Include="${include.replace(/\./g, '\\.')}"\\s*(?:/>|>([\\s\\S]*?)</ClCompile>)`).exec(xml)?.[1] ?? '';
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

module.exports = async helpers => {
  const { assert, open, click, change, press, until, check, project: projectNode } = helpers;
  await withCppProject(helpers, 'CppModules', async (project, node) => {
    const directory = path.dirname(project);
    const main = path.join(directory, 'main.cpp');
    const math = path.join(directory, 'math.ixx');
    const ops = path.join(directory, 'math-ops.ixx');
    const geometry = path.join(directory, 'geometry.cppm');

    const key = `cppModules:${project.toLowerCase()}`;
    const modules = await open('cppModules', key, node);
    check('open modules');
    await until(() => modules.text.includes('No module declared in this project.'), `empty project not shown: ${modules.text}`);
    for (const text of ['C++ Modules - CppModules', 'New Module Interface Unit...', 'Modules', 'Sources', 'Settings', 'Problems'])
      assert.ok(modules.text.includes(text), `"${text}" rendered in: ${modules.text}`);

    // Settings for all configurations, then for Debug only.
    await change(modules, 'configuration', '*');
    await click(modules, 'tab-settings');
    await until(() => modules.text.includes('Scan Sources for Module Dependencies') && modules.text.includes('Build ISO C++23 Standard Library Modules'), `settings not shown: ${modules.text}`);
    await change(modules, 'settings-edit-LanguageStandard', 'stdcpplatest');
    await until(() => ['Debug|x64', 'Release|x64'].every(c => definitions(projectText(project), c).includes('<LanguageStandard>stdcpplatest</LanguageStandard>')), 'language standard not saved');
    await modules.idle();
    await until(() => modules.state.configurations.every(c => c.literal.LanguageStandard === 'stdcpplatest'), 'language standard not reloaded');
    await change(modules, 'settings-edit-LanguageStandard', 'stdcpp20');
    await until(() => ['Debug|x64', 'Release|x64'].every(c => definitions(projectText(project), c).includes('<LanguageStandard>stdcpp20</LanguageStandard>')), 'language standard not restored');
    await modules.idle();
    await change(modules, 'configuration', 'Debug|x64');
    await change(modules, 'settings-edit-ScanSourceForModuleDependencies', 'true');
    await until(() => definitions(projectText(project), 'Debug|x64').includes('<ScanSourceForModuleDependencies>true</ScanSourceForModuleDependencies>'), 'scan setting not saved');
    assert.ok(!definitions(projectText(project), 'Release|x64').includes('ScanSourceForModuleDependencies'), 'Release unchanged');
    await modules.idle();
    await until(() => modules.state.configurations.find(c => c.name === 'Debug|x64').evaluated?.ScanSourceForModuleDependencies === 'true', 'scan setting not evaluated');
    await change(modules, 'settings-edit-ScanSourceForModuleDependencies', null);
    await until(() => !projectText(project).includes('ScanSourceForModuleDependencies'), 'scan setting not removed');
    await modules.idle();
    check('module settings');

    // New Module Interface Unit from the window: math.ixx.
    await change(modules, 'configuration', '*');
    await click(modules, 'tab-modules');
    await click(modules, 'new-module');
    await change(modules, 'new-module-dialog-name', 'not a module');
    await click(modules, 'new-module-dialog-ok');
    assert.ok(!fs.readdirSync(directory).some(f => f.endsWith('.ixx')), 'invalid module name refused');
    await change(modules, 'new-module-dialog-name', 'math');
    await click(modules, 'new-module-dialog-ok');
    await until(() => fs.existsSync(math) && projectText(project).includes('<ClCompile Include="math.ixx" />'), 'math.ixx not created');
    await modules.idle();
    assert.match(read(math), /^export module math;/, 'module declaration from the template');
    assert.match(read(`${project}.filters`), /<ClCompile Include="math\.ixx">\s*<Filter>Source Files<\/Filter>/, 'math.ixx in Source Files');
    await until(() => modules.state.configurations.every(c => c.graph.modules.some(m => m.name === 'math' && same(m.interface, math))), 'math module not listed');
    check('new module from the window');

    // New Module Interface Unit from the command: the partition math:ops (math-ops.ixx).
    await vscode.commands.executeCommand('ms.cppNewModule', await projectNode('CppModules'));
    await change(modules, 'new-module-dialog-name', 'math:ops');
    await click(modules, 'new-module-dialog-ok');
    await until(() => fs.existsSync(ops) && projectText(project).includes('<ClCompile Include="math-ops.ixx" />'), 'math-ops.ixx not created');
    await modules.idle();
    assert.match(read(ops), /^export module math:ops;/, 'partition declaration');
    check('new module from the command');

    // A .cppm interface unit gets Compile As = C++ Module Code.
    await click(modules, 'new-module');
    await change(modules, 'new-module-dialog-name', 'geometry');
    await change(modules, 'new-module-dialog-file', 'geometry.cppm');
    await click(modules, 'new-module-dialog-ok');
    await until(() => fs.existsSync(geometry) && itemBody(projectText(project), 'geometry.cppm').includes('<CompileAs>CompileAsCppModule</CompileAs>'), 'geometry.cppm not created as a module');
    await modules.idle();
    check('new .cppm module');

    // Module sources: the dependency view.
    fs.writeFileSync(math, 'export module math;\r\nexport import :ops;\r\n\r\nexport int square(int value) { return value * value; }\r\n');
    fs.writeFileSync(ops, 'export module math:ops;\r\n\r\nexport int add(int a, int b) { return a + b; }\r\n');
    fs.writeFileSync(geometry, 'export module geometry;\r\nimport math;\r\n\r\nexport int area(int side) { return square(side); }\r\n');
    fs.writeFileSync(main, 'import math;\r\nimport geometry;\r\n\r\nint main()\r\n{\r\n    return square(add(1, 2)) == 9 && area(3) == 9 ? 0 : 1;\r\n}\r\n');
    await click(modules, 'refresh');
    const graph = () => modules.state.configurations[0].graph;
    await until(() => graph().modules.some(m => m.name === 'geometry' && m.imports.includes('math')), `module graph not reloaded: ${JSON.stringify(graph())}`);
    await modules.idle();
    const mathModule = graph().modules.find(m => m.name === 'math');
    assert.ok(same(mathModule.interface, math), 'math primary interface');
    assert.deepEqual(mathModule.partitions.map(p => [p.name, path.basename(p.path), p.kind]), [[':ops', 'math-ops.ixx', 'interfacePartition']], 'math partitions');
    assert.deepEqual(mathModule.importedBy, ['geometry'], 'math imported by geometry');
    assert.deepEqual(graph().order, ['math', 'geometry'], 'build order');
    assert.deepEqual(modules.state.diagnostics, [], 'no problem');
    await until(() => modules.text.includes('Build order: math → geometry'), `build order not shown: ${modules.text}`);
    await click(modules, 'module-math');
    await until(() => modules.text.includes('math:ops') && modules.text.includes('Interface partition') && modules.text.includes('Imported by'), `math details not shown: ${modules.text}`);
    await click(modules, 'module-geometry');
    await until(() => modules.text.includes('geometry.cppm'), `geometry details not shown: ${modules.text}`);
    check('dependency view');

    // Sources: Compile As of geometry.cppm back to Default reports MOD001, then C++ Module Code again.
    await click(modules, 'tab-sources');
    const index = modules.state.configurations[0].sources.filter(s => s.type === 'ClCompile').findIndex(s => same(s.path, geometry));
    assert.ok(index >= 0, 'geometry.cppm row');
    await until(() => modules.text.includes('Interface') && modules.text.includes('geometry.cppm'), `sources not shown: ${modules.text}`);
    // Keyboard: Enter on a source row opens the file, as a double-click does.
    await press(modules, `source-${index}`, 'Enter');
    await until(() => same(vscode.window.activeTextEditor?.document.uri.fsPath, geometry), 'Enter did not open geometry.cppm');
    await change(modules, `compile-as-${index}`, null);
    await until(() => !itemBody(projectText(project), 'geometry.cppm').includes('CompileAs'), 'Compile As not removed').catch(error => {
      throw new Error(`${error.message}: ${itemBody(projectText(project), 'geometry.cppm')}\n${modules.text}\n${helpers.errors.join('\n')}`);
    });
    await modules.idle();
    await until(() => modules.state.diagnostics.some(d => d.code === 'MOD001' && same(d.file, geometry)), `MOD001 not reported: ${JSON.stringify(modules.state.diagnostics)}`);
    await until(() => problems(geometry).some(d => d.code === 'MOD001'), 'MOD001 not in the Problems view');
    await change(modules, `compile-as-${index}`, 'CompileAsCppModule');
    await until(() => (itemBody(projectText(project), 'geometry.cppm').match(/<CompileAs Condition="[^"]+">CompileAsCppModule<\/CompileAs>/g) || []).length === 2, 'Compile As not set for both configurations');
    await modules.idle();
    await until(() => !modules.state.diagnostics.length && !problems(geometry).length, 'MOD001 not cleared');
    check('compile as');

    // Problems: a partition not exported by the primary interface and an unknown module.
    fs.writeFileSync(math, 'export module math;\r\nimport :ops;\r\n\r\nexport int square(int value) { return value * value; }\r\n');
    fs.writeFileSync(main, 'import math;\r\nimport geometry;\r\nimport missing;\r\n\r\nint main()\r\n{\r\n    return 0;\r\n}\r\n');
    await click(modules, 'refresh');
    await until(() => ['MOD006', 'MOD005'].every(code => modules.state.diagnostics.some(d => d.code === code)), `problems not reported: ${JSON.stringify(modules.state.diagnostics)}`);
    await modules.idle();
    const unknown = modules.state.diagnostics.find(d => d.code === 'MOD005');
    assert.ok(same(unknown.file, main) && unknown.line === 3, 'MOD005 on main.cpp line 3');
    assert.deepEqual(unknown.configurations, ['Debug|x64', 'Release|x64'], 'both configurations');
    await click(modules, 'tab-problems');
    await until(() => modules.text.includes('MOD006') && modules.text.includes('MOD005') && modules.text.includes('The module "missing" is not built by this project'), `problems not shown: ${modules.text}`);
    await until(() => problems(main).some(d => d.code === 'MOD005' && d.range.start.line === 2) && problems(math).some(d => d.code === 'MOD006'), 'problems not in the Problems view');
    await modules.invoke('open', { file: unknown.file, line: unknown.line });
    await until(() => same(vscode.window.activeTextEditor?.document.uri.fsPath, main), 'main.cpp not opened');
    assert.equal(vscode.window.activeTextEditor.selection.active.line, 2, 'opened at the line');
    check('problems');

    // Fixed sources: build the module project.
    fs.writeFileSync(math, 'export module math;\r\nexport import :ops;\r\n\r\nexport int square(int value) { return value * value; }\r\n');
    fs.writeFileSync(main, 'import math;\r\nimport geometry;\r\n\r\nint main()\r\n{\r\n    return square(add(1, 2)) == 9 && area(3) == 9 ? 0 : 1;\r\n}\r\n');
    await click(modules, 'refresh');
    await until(() => !modules.state.diagnostics.length, `problems not cleared: ${JSON.stringify(modules.state.diagnostics)}`);
    await until(() => modules.text.includes('No problem found.'), `no problem not shown: ${modules.text}`);
    await until(() => !problems(main).length && !problems(math).length, 'Problems view not cleared');
    await modules.idle();
    const build = await buildProject(helpers, project);
    assert.equal(build.code, 0, `build of the module project failed:\n${build.output}`);
    const ifc = fs.readdirSync(directory, { recursive: true }).map(String).filter(f => /\.ifc$/i.test(f));
    assert.ok(ifc.some(f => /(^|\\)math(\.ixx)?\.ifc$/i.test(f)) && ifc.some(f => /(^|\\)geometry(\.cppm)?\.ifc$/i.test(f)), `module interfaces built: ${ifc.join(', ')}`);
    modules.close();
    console.log('windows: C++ Modules (settings, new module from the window and the command, dependency view, Compile As, problems, build) verified');
  });
};
