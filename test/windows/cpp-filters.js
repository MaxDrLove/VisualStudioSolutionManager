// Filters editor (C++): on a temporary console project with files outside any filter, "Sort Files by Extension Masks",
// New Filter (nested, with Extensions), Rename, Move To (root), Extensions / UniqueIdentifier in the property grid,
// moving files between filters, Delete (files go back to the root), opening the editor from a filter of the tree, and
// the format of the .vcxproj.filters file (untouched parts kept byte for byte, CRLF, indentation).
const fs = require('node:fs');
const path = require('node:path');
const { applyEdit } = require('../../out/ui');
const { withCppProject } = require('./cpp/fixture');

const text = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
// Filter of an item in the .filters XML (undefined when the item has no Filter).
function filterOf(xml, type, include) {
  const element = new RegExp(`<${type} Include="${include.replace(/[.\\]/g, '\\$&')}"\\s*(/>|>([\\s\\S]*?)</${type}>)`).exec(xml);
  if (!element) return null;
  return /<Filter>([^<]*)<\/Filter>/.exec(element[2] || '')?.[1] ?? null;
}
// <Filter Include="name"> block of the .filters XML.
const filterBlock = (xml, name) => new RegExp(`<Filter Include="${name.replace(/\\/g, '\\\\')}">[\\s\\S]*?</Filter>`).exec(xml)?.[0];

module.exports = async helpers => {
  const { assert, open, click, change, until, check, item } = helpers;
  await withCppProject(helpers, 'CppFilters', async project => {
    const directory = path.dirname(project);
    const filters = `${project}.filters`;
    // Files added without a filter, as another tool would: a header, a source and a text file.
    fs.writeFileSync(path.join(directory, 'util.h'), '#pragma once\r\nint twice(int value);\r\n');
    fs.writeFileSync(path.join(directory, 'util.cpp'), '#include "util.h"\r\nint twice(int value) { return value * 2; }\r\n');
    fs.writeFileSync(path.join(directory, 'notes.txt'), 'notes\r\n');
    await applyEdit(helpers.explorer, helpers.solution, { action: 'includeFiles', project, files: ['util.h', 'util.cpp', 'notes.txt'].map(f => path.join(directory, f)) });
    const projectXml = text(project);
    for (const part of ['<ClInclude Include="util.h" />', '<ClCompile Include="util.cpp" />', '<Text Include="notes.txt" />'])
      assert.ok(projectXml.includes(part), `${part} added`);
    const original = text(filters);
    const sourceBlock = filterBlock(original, 'Source Files');
    assert.ok(sourceBlock && sourceBlock.includes('<Extensions>cpp;c;cc;'), 'default Source Files filter');

    const key = `cppFilters:${project.toLowerCase()}`;
    const editor = await open('cppFilters', key, await helpers.project('CppFilters'));
    check('open filters');
    for (const part of ['Filters - CppFilters', 'Source Files', 'Header Files', 'Resource Files', 'main.cpp', 'util.h', 'notes.txt', 'Sort Files by Extension Masks'])
      assert.ok(editor.text.includes(part), `"${part}" rendered in: ${editor.text}`);
    assert.equal(editor.state.files.find(f => f.path.endsWith('util.h')).filter, null, 'util.h outside any filter');

    // Sort files by extension masks: util.h -> Header Files, util.cpp -> Source Files, notes.txt stays at the root.
    await click(editor, 'sort');
    await until(() => filterOf(text(filters), 'ClInclude', 'util.h') === 'Header Files', 'util.h not sorted');
    await editor.idle();
    check('sort');
    let xml = text(filters);
    assert.equal(filterOf(xml, 'ClCompile', 'util.cpp'), 'Source Files');
    assert.equal(filterOf(xml, 'Text', 'notes.txt'), null, 'notes.txt matches no filter');

    // New Filter under Source Files with Extensions (invalid name rejected by the dialog).
    await click(editor, 'filter-Source Files');
    await click(editor, 'new-filter');
    await change(editor, 'new-filter-dialog-name', 'Bad|Name');
    await click(editor, 'new-filter-dialog-ok');
    // The dialog stays open (its fields are still there) and nothing is written.
    assert.ok(!text(filters).includes('Bad|Name'), 'invalid name not saved');
    await change(editor, 'new-filter-dialog-name', 'Utilities');
    await change(editor, 'new-filter-dialog-extensions', 'txt');
    await click(editor, 'new-filter-dialog-ok');
    await until(() => filterBlock(text(filters), 'Source Files\\Utilities'), 'Source Files\\Utilities not created');
    await editor.idle();
    check('new filter');
    let block = filterBlock(text(filters), 'Source Files\\Utilities');
    assert.match(block, /<UniqueIdentifier>\{[0-9a-f-]{36}\}<\/UniqueIdentifier>/i, 'GUID generated');
    assert.match(block, /<Extensions>txt<\/Extensions>/);

    // Rename (selection follows the filter) then Move To the root.
    await click(editor, 'rename');
    await change(editor, 'rename-filter-name', 'Tools');
    await click(editor, 'rename-filter-ok');
    await until(() => filterBlock(text(filters), 'Source Files\\Tools'), 'filter not renamed');
    await editor.idle();
    assert.ok(!filterBlock(text(filters), 'Source Files\\Utilities'), 'old name removed');
    await click(editor, 'move');
    await change(editor, 'move-filter-parent', '');
    await click(editor, 'move-filter-ok');
    await until(() => filterBlock(text(filters), 'Tools'), 'filter not moved to the root');
    await editor.idle();
    check('rename and move');
    assert.ok(!filterBlock(text(filters), 'Source Files\\Tools'), 'filter left Source Files');

    // Property grid of the selected filter (Tools): Extensions and UniqueIdentifier (an invalid GUID is refused).
    await until(() => editor.text.includes('Unique Identifier'), `filter properties not shown: ${editor.text}`);
    await change(editor, 'properties-edit-Extensions', 'txt;md');
    await until(() => /<Extensions>txt;md<\/Extensions>/.test(filterBlock(text(filters), 'Tools')), 'Extensions not saved');
    await editor.idle();
    const before = text(filters);
    await change(editor, 'properties-edit-UniqueIdentifier', 'not a guid');
    assert.equal(text(filters), before, 'invalid GUID not saved');
    const guid = '{0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0}';
    await change(editor, 'properties-edit-UniqueIdentifier', guid);
    await until(() => filterBlock(text(filters), 'Tools').includes(`<UniqueIdentifier>${guid}</UniqueIdentifier>`), 'UniqueIdentifier not saved');
    await editor.idle();
    check('filter properties');

    // Move files between filters: notes.txt and util.cpp to Tools, then util.cpp back to Source Files.
    const notes = editor.state.files.find(f => f.path.endsWith('notes.txt')).path;
    const util = editor.state.files.find(f => f.path.endsWith('util.cpp')).path;
    await editor.send({ selectFiles: [notes, util] });
    await editor.idle();
    assert.ok(editor.text.includes('2 files selected'), 'files selected');
    await change(editor, 'move-files', 'Tools');
    await until(() => filterOf(text(filters), 'Text', 'notes.txt') === 'Tools' && filterOf(text(filters), 'ClCompile', 'util.cpp') === 'Tools', 'files not moved');
    await editor.idle();
    await editor.send({ selectFiles: [util] });
    await editor.idle();
    await change(editor, 'move-files', 'Source Files');
    await until(() => filterOf(text(filters), 'ClCompile', 'util.cpp') === 'Source Files', 'util.cpp not moved back');
    await editor.idle();
    check('move files');
    assert.equal(await editor.invoke('sort'), 0, 'nothing left to sort');

    // Delete Tools (confirmation): notes.txt goes back to the project root.
    await click(editor, 'filter-Tools');
    await click(editor, 'delete');
    await click(editor, 'confirm-ok');
    await until(() => !filterBlock(text(filters), 'Tools'), 'Tools not deleted');
    await editor.idle();
    check('delete filter');
    assert.equal(filterOf(text(filters), 'Text', 'notes.txt'), null, 'notes.txt back at the root');
    editor.close();

    // Opening from a filter of the tree selects it (Header Files holds util.h).
    const header = await item('CppFilters', 'Header Files');
    assert.ok(header.flags?.includes('filter'), 'Header Files is a filter node');
    const reopened = await open('cppFilters', key, header);
    await until(() => reopened.text.includes('Unique Identifier') && reopened.text.includes('Files (1)'), 'Header Files not selected');

    // Format kept: CRLF only, two-space indentation, the untouched default filters byte for byte.
    xml = text(filters);
    assert.ok(!/[^\r]\n/.test(xml), 'CRLF line endings kept');
    assert.equal(filterBlock(xml, 'Source Files'), sourceBlock, 'Source Files block unchanged');
    assert.equal(filterBlock(xml, 'Resource Files'), filterBlock(original, 'Resource Files'), 'Resource Files block unchanged');
    assert.ok(xml.startsWith(original.slice(0, original.indexOf('<ItemGroup>'))), 'XML declaration and Project element unchanged');
    assert.ok(/\r\n  <ItemGroup>\r\n    <Filter Include=/.test(xml), 'indentation kept');
    reopened.close();
    console.log('windows: Filters editor (sort by masks, new/rename/move/delete filters, properties, move files, tree node, format) verified');
  });
};
