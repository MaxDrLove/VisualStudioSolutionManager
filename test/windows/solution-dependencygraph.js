// Dependency Graph: Demo.slnx has App (references Lib, package Example 2.0.0) and Lib. App is laid out above Lib with
// one reference edge; selecting App shows its details, Show packages adds the Example node, Left to right puts the
// layers side by side, a reference from Lib back to App appears after Refresh as a cycle, Export writes DGML (the root
// folder name contains '&': escaped) and Enter on a node opens its project file. Lib.csproj is restored at the end.
const fs = require('node:fs');

module.exports = async ({ assert, vscode, file, read, open, click, change, press, solutionNode, solution, until }) => {
  const key = `dependencyGraph:${solution.toLowerCase()}`;
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const dgml = file('Demo.dgml');
  try {
    const window = await open('dependencyGraph', key, await solutionNode());
    const nodes = () => window.state.layout.nodes;
    const index = label => nodes().findIndex(n => n.label === label);
    const node = label => nodes()[index(label)];
    assert.deepEqual(nodes().map(n => n.label).sort(), ['App', 'Lib']);
    assert.deepEqual(window.state.layout.edges.map(e => [e.from, e.to, e.kind, e.cycle]), [[node('App').id, node('Lib').id, 'reference', false]]);
    assert.ok(node('App').y < node('Lib').y, 'App above Lib');
    const center = n => n.x + n.width / 2;
    assert.ok(Math.abs(center(node('App')) - center(node('Lib'))) <= 1, 'layers centered');
    assert.match(window.text, /2 projects, 1 references, 1 packages/);
    assert.match(window.text, /Select a node/);

    // Selection: the footer shows the selected project and its file.
    await click(window, `node-${index('App')}`);
    assert.ok(window.text.includes(`App — Project — ${file('App', 'App.csproj')}`), window.text);
    await click(window, `node-${index('App')}`);
    assert.match(window.text, /Select a node/, 'a second click clears the selection');

    // Packages and layout direction are re-laid out by the extension.
    await change(window, 'show-packages', true);
    assert.equal(node('Example').kind, 'package');
    assert.equal(node('Example').detail, '2.0.0');
    assert.ok(window.state.layout.edges.some(e => e.from === node('App').id && e.to === node('Example').id && e.kind === 'package'));
    await change(window, 'direction', 'LR');
    assert.equal(window.state.direction, 'LR');
    assert.ok(node('App').x < node('Lib').x && node('App').x < node('Example').x, 'App left of its dependencies');

    // A reference from Lib back to App closes a cycle, shown after Refresh.
    fs.writeFileSync(libFile, original.replace('</Project>', '  <ItemGroup>\r\n    <ProjectReference Include="..\\App\\App.csproj" />\r\n  </ItemGroup>\r\n</Project>'));
    await click(window, 'refresh');
    assert.equal(window.state.layout.cycles.length, 1, JSON.stringify(window.state.layout));
    assert.deepEqual([...window.state.layout.cycles[0]].sort(), ['App', 'Lib']);
    assert.equal(window.state.layout.edges.filter(e => e.cycle).length, 1);
    assert.match(window.text, /Dependency cycles: (App → Lib|Lib → App)/);

    // Export: DGML with the links, the left-to-right direction and the escaped project paths.
    assert.equal(await window.invoke('export', { file: dgml }), dgml);
    const text = fs.readFileSync(dgml, 'utf8');
    assert.match(text, /GraphDirection="LeftToRight"/);
    assert.equal((text.match(/<Link /g) || []).length, 3);
    assert.match(text, /Cycle="True"/);
    assert.ok(text.includes(`FilePath="${file('Lib', 'Lib.csproj').replace(/&/g, '&amp;')}"`), 'escaped file path');
    assert.ok(!/&(?!amp;|quot;|lt;|gt;)/.test(text), 'no unescaped ampersand');

    // Keyboard: Enter on a node opens its project file.
    await press(window, `node-${index('Lib')}`, 'Enter');
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === libFile.toLowerCase(), 'Lib.csproj opened');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(dgml, { force: true });
  }
};
