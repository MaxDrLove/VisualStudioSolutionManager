const test = require('node:test');
const assert = require('node:assert/strict');
const { planMove, moveDestination, isLoaded, withLoaded, filterTree, projectsUnder, freeSlot, websiteItemTemplates, defaultFileName } =
  require('../../out/core/SolutionTools');

// Moves between solution folders: nodes inside a moved folder follow it, cycles are refused.
test('planMove keeps the topmost folders and refuses cycles', () => {
  const plan = planMove([
    { kind: 'solutionFolder', folder: '/A/' },
    { kind: 'solutionFolder', folder: '/A/B/' },
    { kind: 'project', project: 'C:\\s\\P1\\P1.csproj', parent: '/A/B/' },
    { kind: 'project', project: 'C:\\s\\P2\\P2.csproj', parent: '/C/' },
    { kind: 'unloaded', project: 'c:\\s\\p2\\p2.csproj', parent: '/C/' },
    { kind: 'solutionFile', folder: '/A/', file: 'C:\\s\\a.txt' },
    { kind: 'solutionFile', folder: '/D/', file: 'C:\\s\\d.txt' }
  ], '/E/');
  assert.deepEqual(plan, { projects: ['C:\\s\\P2\\P2.csproj'], folders: ['/A/'], items: [{ folder: '/D/', file: 'C:\\s\\d.txt' }], destination: '/E/' });
  assert.throws(() => planMove([{ kind: 'solutionFolder', folder: '/A/' }], '/A/B/'), /cannot be moved into itself/);
  assert.throws(() => planMove([{ kind: 'solutionFolder', folder: '/A/' }], '/A/'), /cannot be moved into itself/);
  assert.deepEqual(planMove([{ kind: 'solutionFolder', folder: '/A/B/' }], null).folders, ['/A/B/']);
  assert.throws(() => planMove([{ kind: 'file', file: 'x' }], null), /Nothing to move/);
});

test('moveDestination: drop targets of solution-level nodes', () => {
  assert.equal(moveDestination({ kind: 'solution' }), null);
  assert.equal(moveDestination({ kind: 'solutionFolder', folder: '/A/' }), '/A/');
  assert.equal(moveDestination({ kind: 'project', parent: '/B/' }), '/B/');
  assert.equal(moveDestination({ kind: 'unloaded', parent: null }), null);
  assert.equal(moveDestination({ kind: 'solutionFile', folder: '/Solution Items/' }), '/Solution Items/');
  assert.equal(moveDestination({ kind: 'folder' }), undefined);
});

// Solution filters: projects outside the filter are loaded on top of it, unloaded projects are reloaded.
test('withLoaded and isLoaded follow the solution filter', () => {
  const all = [{ path: 'C:\\s\\A.csproj', filtered: true }, { path: 'C:\\s\\B.csproj', filtered: false }, { path: 'C:\\s\\C.csproj', filtered: false }];
  const settings = { unloaded: ['c:\\s\\a.csproj'], loaded: [], startup: [] };
  assert.equal(isLoaded(settings, all[0]), false);
  assert.equal(isLoaded(settings, all[1]), false);
  const next = withLoaded(settings, all, ['C:\\s\\A.csproj', 'c:\\s\\b.csproj', 'C:\\s\\Unknown.csproj']);
  assert.deepEqual(next, { unloaded: [], loaded: ['C:\\s\\B.csproj'], startup: [] });
  assert.ok(all.slice(0, 2).every(p => isLoaded(next, p)));
  assert.equal(isLoaded(next, all[2]), false);
});

test('filterTree groups projects by solution folder and prunes empty folders', () => {
  const tree = filterTree([
    { name: 'Src', path: '/Src/', parent: null },
    { name: 'Apps', path: '/Src/Apps/', parent: '/Src/' },
    { name: 'Empty', path: '/Empty/', parent: null }
  ], [
    { name: 'Lib', path: 'C:\\s\\Lib\\Lib.csproj', folder: null },
    { name: 'App10', path: 'C:\\s\\App10\\App10.csproj', folder: '/Src/Apps/' },
    { name: 'App9', path: 'C:\\s\\App9\\App9.csproj', folder: '/Src/Apps/' }
  ], 'C:\\s');
  assert.deepEqual(tree.map(n => n.name), ['Src', 'Lib']);
  assert.deepEqual(tree[0].children[0].children.map(n => n.name), ['App9', 'App10']);
  assert.equal(tree[1].description, 'Lib\\Lib.csproj'.replace(/\\/g, require('node:path').sep));
  assert.deepEqual(projectsUnder(tree[0]), ['C:\\s\\App9\\App9.csproj', 'C:\\s\\App10\\App10.csproj']);
});

test('web site templates and view slots', () => {
  const form = websiteItemTemplates().find(t => t.extension === '.aspx');
  assert.equal(defaultFileName(form), 'WebForm1.aspx');
  assert.match(form.content('My Page'), /CodeFile="My Page\.aspx\.cs" Inherits="My_Page"/);
  assert.match(form.companion.content('1st'), /public partial class _1st : Page/);
  assert.equal(websiteItemTemplates().find(t => t.extension === '.cs').folder, 'App_Code');
  assert.equal(freeSlot([]), 1);
  assert.equal(freeSlot([1, 3]), 2);
  assert.equal(freeSlot([1, 2, 3]), undefined);
});
