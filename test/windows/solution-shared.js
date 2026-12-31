// Shared projects: New Project > Shared Project (C# .shproj + .projitems of Visual Studio's template), Add > Shared
// Project Reference... (Reference Manager "Shared Projects" tab), Dependencies > Shared Projects, and removing the
// reference from Dependencies or by clearing its check box; the consuming project keeps its format (BOM, CRLF, comment).
const fs = require('node:fs');
const { dialogs, snapshot, same } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, explorer, file, read, solution, solutionNode, project, children, labelText } = helpers;
  const appFile = file('App', 'App.csproj');
  const restore = snapshot([solution, appFile], [file('Common')]);
  const original = fs.readFileSync(appFile);
  const d = dialogs(helpers);
  // References under Dependencies > Shared Projects, with what the App node showed, for the failure messages.
  const sharedReferences = async () => {
    const app = await project('App');
    const nodes = await children(app);
    const dependencies = nodes.find(n => n.kind === 'dependencies');
    const groups = dependencies ? await children(dependencies) : [];
    const group = groups.find(n => labelText(n) === 'Shared Projects');
    const references = group ? await children(group) : [];
    // Not enumerable, so that deepEqual compares the nodes only.
    return Object.defineProperty(references, 'shown', {
      value: `App (${app.kind}${app.description ? `, ${app.description}` : ''}): ${nodes.map(labelText).join(', ')}; ` +
        `Dependencies: ${groups.map(labelText).join(', ')}; load failures: ${JSON.stringify([...explorer.failures ?? []])}`
    });
  };
  const formatKept = () => {
    const bytes = fs.readFileSync(appFile);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM kept');
    const text = bytes.toString('utf8');
    assert.ok(!/[^\r]\n/.test(text), 'CRLF line endings kept');
    assert.ok(text.includes('<!-- Keep this comment -->'), 'comment kept');
  };
  try {
    // ===== New Project > Shared Project =====
    d.pick(/^New Project$/, item => item.shared === true && item.description === 'shproj · C#');
    d.input(/^Project Name$/, 'Common');
    d.input(/^Project Location$/);
    await d.run('newProject', await solutionNode());
    const shproj = read('Common', 'Common.shproj');
    const projitems = read('Common', 'Common.projitems');
    const guid = /<ProjectGuid>([0-9a-f-]{36})<\/ProjectGuid>/.exec(shproj)?.[1];
    assert.ok(guid, 'project GUID written');
    assert.match(shproj, /<Import Project="Common\.projitems" Label="Shared" \/>/);
    assert.match(shproj, /CodeSharing\\Microsoft\.CodeSharing\.CSharp\.targets/);
    assert.match(projitems, new RegExp(`<SharedGUID>${guid}</SharedGUID>`));
    assert.match(projitems, /<Import_RootNamespace>Common<\/Import_RootNamespace>/);
    assert.match(projitems, /<HasSharedItems>true<\/HasSharedItems>/);
    const entry = (await explorer.info(solution)).projects.find(p => p.name === 'Common');
    assert.ok(entry && same(entry.path, file('Common', 'Common.shproj')), 'added to the solution');
    // Its items come from the .projitems file.
    fs.writeFileSync(file('Common', 'Helper.cs'), 'static class Helper {}');
    fs.writeFileSync(file('Common', 'Common.projitems'), projitems.replace('</Project>',
      '  <ItemGroup>\r\n    <Compile Include="$(MSBuildThisFileDirectory)Helper.cs" />\r\n  </ItemGroup>\r\n</Project>'));
    explorer.refresh();
    const common = await project('Common');
    assert.equal(common.kind, 'project');
    assert.ok((await children(common)).map(labelText).includes('Helper.cs'), 'shared items shown');

    // ===== Add > Shared Project Reference... =====
    d.pickMany(/^Reference Manager - App \(Shared Projects\)$/, [/^Common$/], offered => {
      assert.deepEqual(offered.map(i => i.label), ['Common']);
      assert.equal(offered[0].picked, false);
    });
    assert.equal(await d.run('addSharedReference', await project('App')), true);
    assert.match(read('App', 'App.csproj'), /<Import Project="\.\.\\Common\\Common\.projitems" Label="Shared" \/>/);
    formatKept();
    const references = await sharedReferences();
    assert.deepEqual(references.map(labelText), ['Common'], `Dependencies > Shared Projects\n${references.shown}`);
    assert.equal(references[0].reference.kind, 'SharedProject');

    // ===== Remove from Dependencies =====
    d.confirm(/^Remove 1 reference\(s\)\?$/, 'Remove');
    await d.run('removeReference', references[0]);
    assert.ok(!read('App', 'App.csproj').includes('Common.projitems'), 'import removed');
    assert.deepEqual(fs.readFileSync(appFile), original, 'the project is back to its original content');
    assert.deepEqual(await sharedReferences(), []);

    // ===== Clearing the check box in the Reference Manager removes it too =====
    d.pickMany(/Shared Projects/, [/^Common$/]);
    await d.run('addSharedReference', await project('App'));
    assert.ok(read('App', 'App.csproj').includes('Common.projitems'));
    d.pickMany(/Shared Projects/, [], offered => assert.equal(offered[0].picked, true, 'referenced project checked'));
    assert.equal(await d.run('addSharedReference', await project('App')), true);
    assert.deepEqual(fs.readFileSync(appFile), original);

    // A shared project cannot reference another one.
    await d.fails(/cannot reference another shared project/, 'addSharedReference', await project('Common'));
  } finally {
    d.restore();
    restore();
    explorer.refresh();
  }
};
