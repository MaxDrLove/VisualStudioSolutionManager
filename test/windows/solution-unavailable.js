// Unavailable projects: a missing project file shows "(unavailable)" with the reason, the Properties window shows
// its path and error, Reload reports it is still missing, Locate Project File... points the solution entry to another
// file (keeping its solution folder and build dependencies) and Remove removes it. An invalid project file shows
// "(load failed)" with the MSBuild error until it is fixed and reloaded; an evaluation of the invalid file completing
// after the reload is ignored.
const fs = require('node:fs');
const { dialogs, snapshot, same } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, explorer, file, read, solution, project, children, labelText, open, until } = helpers;
  const restore = snapshot([solution], [file('Found'), file('Bad')]);
  const d = dialogs(helpers);
  const valid = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>';
  const info = () => explorer.info(solution);
  let badPath;
  try {
    const text = read('Demo.slnx');
    const edited = text.replace(/(<Project Path="App[\\/]App\.csproj"\s*\/>)/,
      '$1\n    <Project Path="Ghost/Ghost.csproj">\n      <BuildDependency Project="Lib/Lib.csproj" />\n    </Project>')
      .replace('</Solution>', '  <Project Path="Lost/Lost.csproj" />\n  <Project Path="Bad/Bad.csproj" />\n</Solution>');
    assert.ok(edited.includes('Ghost/Ghost.csproj'), `App entry not found in: ${text}`);
    fs.mkdirSync(file('Bad'));
    fs.writeFileSync(file('Bad', 'Bad.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>');
    fs.writeFileSync(solution, edited);
    explorer.refresh();

    // ===== Project file not found =====
    const ghost = await project('Ghost');
    assert.equal(ghost.kind, 'unloaded');
    assert.equal(ghost.description, '(unavailable)');
    assert.ok(['missing', 'unavailable'].every(flag => ghost.flags.includes(flag)), `flags: ${ghost.flags}`);
    assert.equal(ghost.parent.folder, '/Sources/Applications/');
    const reason = await children(ghost);
    assert.ok(reason.length === 1 && reason[0].kind === 'error' && /project file was not found: .*Ghost\.csproj/.test(labelText(reason[0])), 'reason shown');

    const properties = await open('showProperties', 'properties', ghost);
    await until(() => properties.state?.name === 'Ghost', 'Properties window shows Ghost');
    await properties.idle();
    let rows = properties.state.categories.flatMap(c => c.rows);
    assert.ok(same(rows.find(r => r.key === 'path')?.value, file('Ghost', 'Ghost.csproj')), 'path shown');
    assert.equal(rows.find(r => r.key === 'status')?.value, 'Project not found');
    assert.match(rows.find(r => r.key === 'error')?.value ?? '', /project file was not found/);

    // Reload: still missing.
    await d.fails(/project file was not found: .*Ghost\.csproj/, 'retryProjectLoad', ghost);

    // ===== Locate Project File... =====
    fs.mkdirSync(file('Found'));
    fs.writeFileSync(file('Found', 'Ghost.csproj'), valid);
    d.open(/^Locate Ghost\.csproj$/, [file('Found', 'Ghost.csproj')]);
    assert.ok(same(await d.run('locateProject', await project('Ghost')), file('Found', 'Ghost.csproj')));
    const located = (await info()).projects.find(p => p.name === 'Ghost');
    assert.ok(located.exists && same(located.path, file('Found', 'Ghost.csproj')), 'solution entry updated');
    assert.equal(located.folder, '/Sources/Applications/', 'solution folder kept');
    assert.match(read('Demo.slnx'), /<Project Path="Found[\\/]Ghost\.csproj">\s*<BuildDependency Project="Lib[\\/]Lib\.csproj" \/>/, 'dependencies kept');
    assert.ok(!read('Demo.slnx').includes('Ghost/Ghost.csproj'), 'old path removed');
    assert.equal((await project('Ghost')).kind, 'project', 'located project loaded');
    // A file already in the solution cannot be used.
    d.open(/^Locate Lost\.csproj$/, [file('App', 'App.csproj')]);
    await d.fails(/already part of the solution/, 'locateProject', await project('Lost'));

    // ===== Remove an unavailable project =====
    d.confirm(/^Remove "Lost" from the solution\?$/, 'Remove');
    await d.run('delete', await project('Lost'));
    assert.ok(!(await info()).projects.some(p => p.name === 'Lost'), 'removed from the solution');

    // ===== Load failure =====
    badPath = (await project('Bad')).project.path;
    await children(await project('Bad'));
    await until(async () => (await project('Bad')).description === '(load failed)', 'Bad shows (load failed)');
    const bad = await project('Bad');
    assert.equal(bad.kind, 'unloaded');
    assert.ok(['loadFailed', 'unavailable'].every(flag => bad.flags.includes(flag)) && !bad.flags.includes('missing'), `flags: ${bad.flags}`);
    const failure = await children(bad);
    assert.ok(failure.length === 1 && failure[0].kind === 'error' && labelText(failure[0]).length > 0, 'load error shown');
    const reopened = await open('showProperties', 'properties', bad);
    await until(() => reopened.state?.name === 'Bad', 'Properties window shows Bad');
    rows = reopened.state.categories.flatMap(c => c.rows);
    assert.equal(rows.find(r => r.key === 'status')?.value, 'Load failed');
    assert.ok((rows.find(r => r.key === 'error')?.value ?? '').length > 0, 'MSBuild error shown');
    // Fixed, then reloaded. An evaluation of the invalid file still running at that time (held here) must not mark the
    // project as failed again when it completes.
    const parser = require('../../out/core/SolutionParser');
    const evaluate = parser.evaluateProject;
    let fail;
    parser.evaluateProject = (...args) => fail || !same(args[1], badPath) ? evaluate(...args) : new Promise((_, reject) => fail = reject);
    try {
      explorer.refresh();
      const stale = explorer.evaluation(solution, badPath).catch(error => error);
      assert.ok(fail, 'evaluation of Bad held');
      fs.writeFileSync(file('Bad', 'Bad.csproj'), valid);
      assert.equal(await d.run('retryProjectLoad', bad), 1);
      await until(async () => (await project('Bad')).kind === 'project', 'Bad reloaded');
      fail(new Error('Stale evaluation of the invalid project file'));
      await stale;
      assert.equal(explorer.failure(solution, badPath), undefined, 'stale evaluation ignored');
      const errors = (await children(await project('Bad'))).filter(n => n.kind === 'error');
      assert.ok(!errors.length, `no error after reload: ${errors.map(labelText).join(' | ')}`);
    } finally {
      parser.evaluateProject = evaluate;
    }
  } finally {
    d.restore();
    restore();
    if (badPath) explorer.retry(solution, badPath);
    explorer.refresh();
  }
};
