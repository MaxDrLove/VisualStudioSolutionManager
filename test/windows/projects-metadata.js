// Item Metadata editor on two Lib items (data.json from the None glob, Class1.cs from the Compile glob): a custom metadata
// is added to both, edited on one, renamed and removed (Update elements, as Visual Studio writes them); the well-known
// metadata are shown read-only, reserved names are refused, and the project file ends byte-identical.
const fs = require('node:fs');

module.exports = async ({ assert, explorer, file, read, project, item, open, click, change, check, until }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const lib = await project('Lib');
  const data = await item('Lib', 'data.json');
  const class1 = await item('Lib', 'Class1.cs');
  try {
    const window = await open('itemMetadata', `itemMetadata:${lib.project.path.toLowerCase()}`, data, [data, class1]);
    const settled = async (condition, message) => {
      await until(condition, message);
      await window.idle();
      check(message);
    };
    const metadata = (name, relative) => window.state.items.find(i => i.relative === relative)?.evaluated[name];
    for (const text of ['Item Metadata', 'data.json', 'Class1.cs', 'Add Metadata...', 'Well-known metadata (read-only)', 'FullPath', 'Filename', 'Extension'])
      assert.ok(window.text.includes(text), `"${text}" rendered`);
    assert.deepEqual(window.state.items.map(i => `${i.relative}:${i.type}`).sort(), ['Class1.cs:Compile', 'data.json:None']);
    assert.equal(window.state.items.find(i => i.relative === 'data.json').wellKnown.Extension, '.json');

    // Add to both checked items.
    await click(window, 'add-metadata');
    await change(window, 'metadata-dialog-name', 'FullPath');
    await change(window, 'metadata-dialog-value', 'x');
    await click(window, 'metadata-dialog-ok');
    // The dialog refuses the reserved name and stays open (the next fields are still there); nothing is written.
    assert.equal(read('Lib', 'Lib.csproj'), original, 'reserved name refused by the dialog');
    await change(window, 'metadata-dialog-name', 'Custom');
    await change(window, 'metadata-dialog-value', 'Value1');
    await click(window, 'metadata-dialog-ok');
    await settled(() => metadata('Custom', 'data.json') === 'Value1' && metadata('Custom', 'Class1.cs') === 'Value1', 'Custom added to both items');
    let text = read('Lib', 'Lib.csproj');
    assert.match(text, /<None Update="data.json">\s*<Custom>Value1<\/Custom>\s*<\/None>/, text);
    assert.match(text, /<Compile Update="Class1.cs">\s*<Custom>Value1<\/Custom>\s*<\/Compile>/, text);
    assert.ok(window.text.includes('Project file, line'), 'definition location shown');

    // Edit on data.json only.
    await change(window, 'item-Class1.cs', false);
    await click(window, 'metadata-Custom-edit');
    await change(window, 'metadata-dialog-value', 'Value2');
    await click(window, 'metadata-dialog-ok');
    await settled(() => metadata('Custom', 'data.json') === 'Value2', 'Custom edited on data.json');
    assert.equal(metadata('Custom', 'Class1.cs'), 'Value1', 'unchecked item unchanged');
    await change(window, 'item-Class1.cs', true);
    assert.ok(window.text.includes('(different values)'), 'different values shown');

    // Rename on both, then remove (with confirmation).
    await click(window, 'metadata-Custom-edit');
    await change(window, 'metadata-dialog-name', 'Renamed');
    await change(window, 'metadata-dialog-value', 'Same');
    await click(window, 'metadata-dialog-ok');
    await settled(() => metadata('Renamed', 'data.json') === 'Same' && metadata('Renamed', 'Class1.cs') === 'Same', 'Custom renamed');
    assert.equal(metadata('Custom', 'data.json'), undefined, 'previous name removed');
    text = read('Lib', 'Lib.csproj');
    assert.ok(!text.includes('<Custom>') && text.includes('<Renamed>Same</Renamed>'), text);
    await assert.rejects(window.invoke('set', { items: [{ file: file('Lib', 'data.json'), type: 'None' }], name: 'Identity', value: 'x' }), /reserved|well-known/);
    window.errors.splice(0);
    await click(window, 'metadata-Renamed-remove');
    await click(window, 'confirm-ok');
    await settled(() => metadata('Renamed', 'data.json') === undefined && metadata('Renamed', 'Class1.cs') === undefined, 'Renamed removed');
    assert.equal(read('Lib', 'Lib.csproj'), original, 'Lib.csproj restored byte for byte');
    assert.ok(window.text.includes('No custom metadata.'), 'no custom metadata left');

    // Running the command on another selection reuses the window.
    const same = await open('itemMetadata', `itemMetadata:${lib.project.path.toLowerCase()}`, class1, [class1]);
    assert.equal(same, window, 'one window per project');
    await until(() => window.state.items.length === 1 && window.state.items[0].relative === 'Class1.cs', 'selection replaced');
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    if (read('Lib', 'Lib.csproj') !== original) {
      fs.writeFileSync(libFile, original);
      explorer.refresh();
    }
  }
};
