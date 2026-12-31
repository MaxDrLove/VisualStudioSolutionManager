const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planMove, moveDestination, isLoaded, withLoaded, filterTree, projectsUnder, freeSlot, websiteItemTemplates, defaultFileName } =
  require('../../out/core/SolutionTools');
const { findInFiles, decodeText } = require('../../out/core/ContentSearch');

// Search Within File Contents: UTF-8 (with BOM) and UTF-16 files are searched; binary, oversized and missing files are skipped.
test('findInFiles: case-insensitive line matches, encodings, limits and cancellation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-search-'));
  try {
    const write = (name, data) => {
      fs.writeFileSync(path.join(root, name), data);
      return path.join(root, name);
    };
    const cs = write('Program.cs', '\uFEFFclass Program\r\n{\r\n  // TODO: Connect\r\n  void connect() {}\r\n}\r\n');
    const rc = write('App.rc', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('STRINGTABLE\r\nIDS_CONNECT "Connect"\r\n', 'utf16le')]));
    const dll = write('App.dll', Buffer.concat([Buffer.from([0x4d, 0x5a, 0, 0]), Buffer.from('connect')]));
    const big = write('big.txt', `connect\n${'x'.repeat(2048)}`);
    const results = await findInFiles([cs, rc, dll, big, path.join(root, 'missing.cs')], 'CONNECT', { maxSize: 1024 });
    assert.deepEqual(results.map(r => [path.basename(r.file), r.line, r.column, r.text]), [
      ['Program.cs', 3, 11, '  // TODO: Connect'], ['Program.cs', 4, 7, '  void connect() {}'], ['App.rc', 2, 4, 'IDS_CONNECT "Connect"']]);
    assert.equal((await findInFiles([cs, rc], 'connect', { maxResults: 2 })).length, 2);
    assert.deepEqual(await findInFiles([cs], 'connect', { cancelled: () => true }), []);
    assert.equal(decodeText(Buffer.from([0xfe, 0xff, 0x00, 0x41, 0x00, 0x42])), 'AB');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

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
    { name: 'Lib', path: path.join(path.resolve('/s'), 'Lib', 'Lib.csproj'), folder: null },
    { name: 'App10', path: path.join(path.resolve('/s'), 'App10', 'App10.csproj'), folder: '/Src/Apps/' },
    { name: 'App9', path: path.join(path.resolve('/s'), 'App9', 'App9.csproj'), folder: '/Src/Apps/' }
  ], path.resolve('/s'));
  assert.deepEqual(tree.map(n => n.name), ['Src', 'Lib']);
  assert.deepEqual(tree[0].children[0].children.map(n => n.name), ['App9', 'App10']);
  assert.equal(tree[1].description, path.join('Lib', 'Lib.csproj'));
  assert.deepEqual(projectsUnder(tree[0]), [path.join(path.resolve('/s'), 'App9', 'App9.csproj'), path.join(path.resolve('/s'), 'App10', 'App10.csproj')]);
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
