// Localization Manager: a neutral Texts.resx with a French file (one translated, one empty and one missing value),
// opened from the .resx node; translations and neutral values edited in the grid, a German culture added (file with
// the keys) and removed again, with the completion counts. Lib is restored at the end.
const fs = require('node:fs');
const { addEntry, emptyResx, readResx } = require('../../out/core/Resx');

const resx = entries => entries.reduce((text, [name, value, comment]) => addEntry(text, { name, value, comment }), emptyResx());

module.exports = async ({ assert, vscode, explorer, file, read, item, open, click, change, check, until }) => {
  const base = file('Lib', 'Texts.resx');
  const french = file('Lib', 'Texts.fr.resx');
  const german = file('Lib', 'Texts.de-DE.resx');
  const csproj = read('Lib', 'Lib.csproj');
  fs.writeFileSync(base, resx([['Greeting', 'Hello', 'Shown at startup'], ['Farewell', 'Bye'], ['Title', 'Demo']]));
  fs.writeFileSync(french, resx([['Greeting', 'Bonjour'], ['Farewell', '']]));
  const values = target => Object.fromEntries(readResx(fs.readFileSync(target, 'utf8')).map(e => [e.name, e.value]));
  try {
    explorer.refresh();
    const node = await item('Lib', 'Texts.resx');
    assert.match(node.contextValue, /\bEmbeddedResource\b/, 'the .resx node gets the Localization Manager menu');
    const manager = await open('localizationManager', `localization:${base.toLowerCase()}`, node);
    assert.deepEqual(manager.state.keys.map(k => k.name), ['Greeting', 'Farewell', 'Title']);
    const fr = () => manager.state.cultures.find(c => c.culture === 'fr');
    assert.ok(fr(), 'French column');
    assert.deepEqual([fr().translated, fr().empty, fr().missing], [1, 1, 1]);
    for (const text of ['Localization Manager', 'Neutral (default)', '1 of 3 translated (33%)', 'Add Culture...'])
      assert.ok(manager.text.includes(text), `"${text}" rendered`);

    // Cells are written to the culture file (missing keys are added) and to the neutral file.
    await change(manager, 'cell-fr-Title', 'Démo');
    await change(manager, 'cell-fr-Farewell', 'Au revoir');
    assert.deepEqual(values(french), { Greeting: 'Bonjour', Farewell: 'Au revoir', Title: 'Démo' });
    await until(() => fr().translated === 3, 'completion not refreshed');
    await change(manager, 'cell-default-Greeting', 'Hello!');
    assert.equal(values(base).Greeting, 'Hello!');
    assert.equal(readResx(read('Lib', 'Texts.resx')).find(e => e.name === 'Greeting').comment, 'Shown at startup', 'comment kept');
    await manager.idle();
    assert.ok(manager.text.includes('3 of 3 translated (100%)'), 'French complete');

    // Add Culture: de-de is normalized to de-DE and the file gets every key, to be translated.
    await click(manager, 'add-culture');
    await change(manager, 'culture-culture', 'de-de');
    await click(manager, 'culture-ok');
    await until(() => fs.existsSync(german), 'Texts.de-DE.resx not created');
    assert.deepEqual(values(german), { Greeting: '', Farewell: '', Title: '' });
    await until(() => manager.state.cultures.some(c => c.culture === 'de-DE'), 'German column not shown');
    const de = manager.state.cultures.find(c => c.culture === 'de-DE');
    assert.deepEqual([de.translated, de.empty, de.missing], [0, 3, 0]);
    // An existing culture is refused by the page.
    await click(manager, 'add-culture');
    await change(manager, 'culture-culture', 'FR');
    await click(manager, 'culture-ok');
    assert.equal(manager.state.cultures.length, 2, 'existing culture refused');
    await click(manager, 'culture-cancel');
    await change(manager, 'cell-de-DE-Greeting', 'Hallo');
    assert.equal(values(german).Greeting, 'Hallo');

    // Remove Culture (confirmed): the file is deleted.
    await click(manager, 'remove-de-DE');
    await click(manager, 'confirm-ok');
    await until(() => !fs.existsSync(german), 'Texts.de-DE.resx not deleted');
    await until(() => !manager.state.cultures.some(c => c.culture === 'de-DE'), 'German column not removed');
    check('remove culture');
    manager.close();
    console.log('windows: resources-localization (grid edits, Add Culture, Remove Culture, completion) verified');
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.writeFileSync(file('Lib', 'Lib.csproj'), csproj);
    for (const leftover of [base, french, german]) fs.rmSync(leftover, { force: true });
    explorer.refresh();
  }
};
