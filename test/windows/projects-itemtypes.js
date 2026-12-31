// Item Types editor and Custom Build Actions on Lib: a custom build action (<AvailableItemName>) is declared, two items
// are moved to it in one bulk change and back, an item is excluded then included again ("Show all files"), and the build
// action is removed: the project file ends byte-identical.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, explorer, file, read, project, open, click, change, check, until, evaluate, solution }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const lib = await project('Lib');
  const key = `itemTypes:${lib.project.path.toLowerCase()}`;
  const kinds = async name => (await evaluate(solution, libFile)).files.filter(f => path.basename(f.path) === name).map(f => f.kind);
  try {
    // "Custom Build Actions..." opens the editor on its Build Actions tab.
    const window = await open('customBuildActions', key, lib);
    const settled = async (condition, message) => {
      await until(condition, message);
      await window.idle();
      check(message);
    };
    for (const text of ['Item Types', 'Custom Build Actions', 'AvailableItemName', 'Compile', 'EmbeddedResource', 'Content'])
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    assert.ok(window.state.types.some(t => t.name === 'Compile' && t.source === 'known' && t.count >= 1), 'Compile listed with its count');
    await change(window, 'new-type-name', 'MyAsset');
    await click(window, 'add-type');
    const declaredXml = read('Lib', 'Lib.csproj');
    assert.match(declaredXml, /<ItemGroup>\n\s*<AvailableItemName Include="MyAsset" \/>\n\s*<\/ItemGroup>\n\s*<\/Project>$/, 'AvailableItemName declared at the end of the project');
    assert.equal(declaredXml.replace(/\s*<ItemGroup>\s*<AvailableItemName Include="MyAsset" \/>\s*<\/ItemGroup>/, ''), original, 'nothing else changed');
    await settled(() => window.state.types.some(t => t.name === 'MyAsset' && t.source === 'custom'), 'MyAsset listed as a custom build action');
    assert.ok(window.state.available.includes('MyAsset'), 'MyAsset offered as an item type');
    assert.ok((await evaluate(solution, libFile)).itemTypes.includes('MyAsset'), 'declared item types evaluated');
    await assert.rejects(window.invoke('addType', { name: '1st' }), /not a valid MSBuild name/);
    await assert.rejects(window.invoke('addType', { name: 'compile' }), /already/);
    await assert.rejects(window.invoke('addType', { name: 'myasset' }), /already/);
    window.errors.splice(0);

    // Bulk change: data.json (None) and Class1.cs (Compile) become MyAsset, then go back to their default types.
    await click(window, 'tab-items');
    assert.ok(window.text.includes('data.json') && window.text.includes('Class1.cs'), 'items listed');
    await change(window, 'item-data.json', true);
    await change(window, 'item-Class1.cs', true);
    assert.ok(window.text.includes('2 item(s) selected'), 'two items selected');
    await change(window, 'new-type', 'MyAsset');
    await click(window, 'change-type');
    await settled(() => window.state.items.filter(i => i.type === 'MyAsset').length === 2, 'both items retyped');
    assert.deepEqual(await kinds('data.json'), ['MyAsset']);
    assert.deepEqual(await kinds('Class1.cs'), ['MyAsset']);
    assert.ok(/<MyAsset Include="data.json" \/>/.test(read('Lib', 'Lib.csproj')) && /<None Remove="data.json" \/>/.test(read('Lib', 'Lib.csproj')));
    // The custom build action is used: it cannot be removed.
    await click(window, 'tab-buildActions');
    assert.ok(window.state.types.find(t => t.name === 'MyAsset').count === 2);
    await assert.rejects(window.invoke('removeType', { name: 'MyAsset' }), /still used/);
    window.errors.splice(0);
    await click(window, 'tab-items');
    await change(window, 'item-Class1.cs', false);
    await change(window, 'new-type', 'None');
    await click(window, 'change-type');
    await settled(() => window.state.items.some(i => i.logical === 'data.json' && i.type === 'None'), 'data.json back to None');
    await change(window, 'item-data.json', false);
    await change(window, 'item-Class1.cs', true);
    await change(window, 'new-type', 'Compile');
    await click(window, 'change-type');
    await settled(() => window.state.items.some(i => i.logical === 'Class1.cs' && i.type === 'Compile'), 'Class1.cs back to Compile');
    assert.deepEqual(await kinds('Class1.cs'), ['Compile']);
    assert.deepEqual(await kinds('data.json'), ['None']);
    await change(window, 'item-Class1.cs', false);

    // Exclude (with confirmation), then include again from the files that are not in the project.
    await change(window, 'item-data.json', true);
    await click(window, 'exclude');
    await click(window, 'confirm-ok');
    await settled(() => !window.state.items.some(i => i.logical === 'data.json'), 'data.json excluded');
    assert.deepEqual(await kinds('data.json'), []);
    assert.ok(fs.existsSync(file('Lib', 'data.json')), 'file kept on disk');
    await change(window, 'show-all', true);
    await settled(() => window.state.showAll && window.state.extra.some(f => path.basename(f) === 'data.json'), 'data.json listed as not in the project');
    await change(window, 'extra-data.json', true);
    await click(window, 'include');
    await settled(() => window.state.items.some(i => i.logical === 'data.json'), 'data.json included');
    assert.deepEqual(await kinds('data.json'), ['None']);
    await change(window, 'show-all', false);

    // Remove the custom build action: the project is back to its original content.
    await click(window, 'tab-buildActions');
    await click(window, 'remove-type-MyAsset');
    await settled(() => !window.state.types.some(t => t.name === 'MyAsset'), 'MyAsset removed');
    assert.equal(read('Lib', 'Lib.csproj'), original, 'Lib.csproj restored byte for byte');

    // "Item Types..." reuses the window and shows the items tab.
    const same = await open('itemTypes', key, lib);
    assert.equal(same, window, 'one window per project');
    await until(() => window.text.includes('Show all files'), 'items tab selected');
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    if (read('Lib', 'Lib.csproj') !== original) {
      fs.writeFileSync(libFile, original);
      explorer.refresh();
    }
  }
};
