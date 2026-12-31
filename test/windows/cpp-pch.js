// Precompiled Headers manager (C++): on a temporary console project, "Set Up Precompiled Header" for all configurations
// (pch.h / pch.cpp created like the Visual Studio template, project = Use, pch.cpp = Create, #include "pch.h" added to
// the sources), build, a per-file override (Not Using, then back to inherit), a project setting for one configuration
// (output file, verified by building) and "Add the missing #include" for a new source. The project is removed at the end.
const fs = require('node:fs');
const path = require('node:path');
const { applyEdit } = require('../../out/ui');
const { withCppProject, buildProject, projectText } = require('./cpp/fixture');

const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
// First line that is not blank nor a // comment.
const firstCode = file => read(file).split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('//'));
// Metadata elements of an item (<ClCompile Include="file">...</ClCompile>), '' when the item has none.
const itemBody = (xml, include) => new RegExp(`<ClCompile Include="${include.replace(/\./g, '\\.')}"\\s*(?:/>|>([\\s\\S]*?)</ClCompile>)`).exec(xml)?.[1] ?? '';
// <ItemDefinitionGroup> of a configuration.
const definitions = (xml, configuration) => new RegExp(`<ItemDefinitionGroup Condition="'\\$\\(Configuration\\)\\|\\$\\(Platform\\)'=='${configuration.replace('|', '\\|')}'">([\\s\\S]*?)</ItemDefinitionGroup>`).exec(xml)?.[1] ?? '';
const findFile = (directory, name) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true, recursive: true }))
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return path.join(entry.parentPath ?? entry.path, entry.name);
  return undefined;
};

module.exports = async helpers => {
  const { assert, explorer, solution, open, click, change, until, check } = helpers;
  await withCppProject(helpers, 'CppPch', async (project, node) => {
    const directory = path.dirname(project);
    const main = path.join(directory, 'main.cpp');
    const util = path.join(directory, 'util.cpp');
    const header = path.join(directory, 'pch.h');
    const source = path.join(directory, 'pch.cpp');
    fs.writeFileSync(util, '// Helper.\r\nint twice(int value)\r\n{\r\n    return value * 2;\r\n}\r\n');
    await applyEdit(explorer, solution, { action: 'includeFiles', project, files: [util] });

    const key = `cppPch:${project.toLowerCase()}`;
    const manager = await open('cppPrecompiledHeaders', key, node);
    check('open precompiled headers');
    await until(() => manager.text.includes('util.cpp') && manager.text.includes('main.cpp'), `sources not listed: ${manager.text}`);
    for (const text of ['Precompiled Headers - CppPch', 'Set Up Precompiled Header...', 'Precompiled Header File', 'Created by: (none)'])
      assert.ok(manager.text.includes(text), `"${text}" rendered in: ${manager.text}`);
    assert.ok(manager.state.configurations.every(c => c.evaluated && c.evaluated.PrecompiledHeader !== 'Use'), 'no precompiled header at first');

    // Set Up Precompiled Header for all configurations (an invalid header name keeps the dialog open).
    await change(manager, 'configuration', '*');
    await click(manager, 'setup');
    await change(manager, 'pch-setup-header', 'pch.txt');
    await click(manager, 'pch-setup-ok');
    assert.ok(!fs.existsSync(path.join(directory, 'pch.txt')) && !fs.existsSync(source), 'invalid header refused');
    await change(manager, 'pch-setup-header', 'pch.h');
    await change(manager, 'pch-setup-includes', true);
    await click(manager, 'pch-setup-ok');
    await until(() => fs.existsSync(header) && fs.existsSync(source) && firstCode(main) === '#include "pch.h"', 'precompiled header not set up');
    await manager.idle();
    check('set up precompiled header');
    assert.match(read(header), /#ifndef PCH_H\r\n#define PCH_H/, 'pch.h guard like the template');
    assert.equal(firstCode(source), '#include "pch.h"', 'pch.cpp includes pch.h');
    assert.equal(firstCode(util), '#include "pch.h"', 'util.cpp includes pch.h');
    let xml = projectText(project);
    for (const configuration of ['Debug|x64', 'Release|x64']) {
      assert.match(definitions(xml, configuration), /<PrecompiledHeader>Use<\/PrecompiledHeader>/, `${configuration} uses the PCH`);
      assert.match(definitions(xml, configuration), /<PrecompiledHeaderFile>pch\.h<\/PrecompiledHeaderFile>/, `${configuration} header file`);
      assert.ok(itemBody(xml, 'pch.cpp').includes(`<PrecompiledHeader Condition="'$(Configuration)|$(Platform)'=='${configuration}'">Create</PrecompiledHeader>`), `pch.cpp creates the PCH in ${configuration}`);
    }
    assert.ok(xml.includes('<ClInclude Include="pch.h" />'), 'pch.h added to the project');
    const filters = read(`${project}.filters`);
    assert.match(filters, /<ClInclude Include="pch\.h">\s*<Filter>Header Files<\/Filter>/, 'pch.h in Header Files');
    assert.match(filters, /<ClCompile Include="pch\.cpp">\s*<Filter>Source Files<\/Filter>/, 'pch.cpp in Source Files');
    await until(() => manager.state.configurations.every(c => c.evaluated?.PrecompiledHeader === 'Use' &&
      c.files.find(f => f.path.toLowerCase() === source.toLowerCase())?.evaluated?.PrecompiledHeader === 'Create'), 'evaluated settings not reloaded');
    await until(() => manager.text.includes('Created by: pch.cpp'), `creator not shown: ${manager.text}`);

    let build = await buildProject(helpers, project);
    assert.equal(build.code, 0, `build with the precompiled header failed:\n${build.output}`);
    assert.ok(findFile(directory, 'CppPch.pch'), 'CppPch.pch generated');

    // Per-file override for all configurations: util.cpp Not Using, then back to inherit.
    const index = manager.state.configurations[0].files.findIndex(f => f.path.toLowerCase() === util.toLowerCase());
    assert.ok(index >= 0, 'util.cpp row');
    await change(manager, `file-mode-${index}`, 'NotUsing');
    await until(() => (itemBody(projectText(project), 'util.cpp').match(/>NotUsing</g) || []).length === 2, 'util.cpp not set to Not Using');
    await manager.idle();
    await until(() => manager.text.includes('Not Using Precompiled Headers'), 'override not shown');
    await change(manager, `file-mode-${index}`, null);
    await until(() => !itemBody(projectText(project), 'util.cpp').includes('PrecompiledHeader'), 'util.cpp override not removed');
    await manager.idle();
    check('per-file override');

    // Project setting for Debug only: the PCH output file, verified by building.
    await change(manager, 'configuration', 'Debug|x64');
    await change(manager, 'project-edit-PrecompiledHeaderOutputFile', '$(IntDir)Custom.pch');
    await until(() => definitions(projectText(project), 'Debug|x64').includes('<PrecompiledHeaderOutputFile>$(IntDir)Custom.pch</PrecompiledHeaderOutputFile>'), 'output file not saved');
    await manager.idle();
    check('project setting');
    assert.ok(!definitions(projectText(project), 'Release|x64').includes('Custom.pch'), 'Release unchanged');

    // A new source without the #include: "Add the missing #include" fixes it.
    const extra = path.join(directory, 'extra.cpp');
    fs.writeFileSync(extra, 'int thrice(int value) { return value * 3; }\r\n');
    await applyEdit(explorer, solution, { action: 'includeFiles', project, files: [extra] });
    await click(manager, 'refresh');
    await until(() => manager.text.includes('Add the missing #include (1)'), `missing include not detected: ${manager.text}`);
    await click(manager, 'fix-includes');
    await until(() => firstCode(extra) === '#include "pch.h"', 'include not added to extra.cpp');
    await manager.idle();
    check('fix includes');

    build = await buildProject(helpers, project);
    assert.equal(build.code, 0, `build after the changes failed:\n${build.output}`);
    assert.ok(findFile(directory, 'Custom.pch'), 'Custom.pch generated for Debug');
    manager.close();
    console.log('windows: Precompiled Headers (set up, build, per-file override, per-configuration output, missing include) verified');
  });
};
