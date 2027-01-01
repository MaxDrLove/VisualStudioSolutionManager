// Class View and Object Browser on Lib (C#, top-level statements only): Shapes.cs declares documented types in
// Lib.Shapes. Class View (shown by ms.classView) lists Lib > Lib.Shapes > types with their base and derived types and
// members; a member and a base type go to their definition, Copy Full Name copies the member's name; Project References
// lists the referenced assemblies (System.Runtime > System > String and its documented members). A saved edit and a file
// created by a workspace edit (Square.cs) show up without Refresh. The Object Browser opens from Solution Explorer on
// Lib, then Browse Definition selects Shape in the same window: members, description, Go To Definition, Copy Full Name,
// base type link, search (StringBuilder in the framework, Enter in the search box), assembly toggle, update after a saved
// edit, Refresh and Close. The source files are removed at the end.
const fs = require('node:fs');

module.exports = async ({ assert, vscode, file, until, sleep, labelText, open, click, change, press, project }) => {
  const { classViewState } = require('../../out/features/analysis/ClassView');
  const provider = classViewState.provider;
  const shapes = file('Lib', 'Shapes.cs');
  const square = file('Lib', 'Square.cs');
  fs.writeFileSync(shapes, [
    'namespace Lib.Shapes',
    '{',
    '    /// <summary>A shape with an area.</summary>',
    '    public interface IShape',
    '    {',
    '        /// <summary>Surface of the shape.</summary>',
    '        /// <returns>The area in square units.</returns>',
    '        double Area();',
    '    }',
    '',
    '    /// <summary>Base class of the shapes.</summary>',
    '    public abstract class Shape : IShape',
    '    {',
    '        /// <summary>Surface of the shape.</summary>',
    '        public abstract double Area();',
    '',
    '        /// <summary>Display name.</summary>',
    '        public string Name { get; set; } = "";',
    '    }',
    '',
    '    public sealed class Circle(double radius) : Shape',
    '    {',
    '        public override double Area() => System.Math.PI * radius * radius;',
    '        public double Radius => radius;',
    '    }',
    '}',
    ''].join('\r\n'));

  const describe = node => node.contextValue === 'classMessage' ? `${labelText(node)} (${node.tooltip})` : labelText(node);
  // Node at a path of labels from the Class View root, looked up again on each attempt: the tree follows the sources.
  const at = async (labels, timeout = 180000) => {
    let problem = '';
    for (const started = Date.now(); Date.now() - started < timeout; await sleep(250)) {
      let node;
      for (const label of labels) {
        const list = await provider.getChildren(node);
        const next = list.find(n => labelText(n) === label);
        if (!next) {
          problem = `${label} not found under ${node ? labelText(node) : 'Class View'}: ${list.map(describe).join(', ')}`;
          node = undefined;
          break;
        }
        node = next;
      }
      if (node) return node;
    }
    throw new Error(problem);
  };
  const labels = async node => (await provider.getChildren(node)).map(labelText);
  // Tooltip text without the Markdown escapes of the documentation.
  const tooltip = node => node.tooltip.value.replace(/\\(.)/g, '$1');
  const editorAt = (path, line) => until(() => {
    const editor = vscode.window.activeTextEditor;
    return editor && editor.document.uri.fsPath.toLowerCase() === path.toLowerCase() && editor.selection.active.line === line;
  }, `no editor at ${path}:${line + 1} (active: ${vscode.window.activeTextEditor?.document.uri.fsPath})`);
  const insert = async (line, text) => {
    const document = await vscode.workspace.openTextDocument(shapes);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(line, 0), `${text}\r\n`);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());
  };

  try {
    // Class View: shown by its command; project > namespace > types, base and derived types, members.
    await vscode.commands.executeCommand('ms.classView');
    await until(() => classViewState.view.visible, 'Class View not shown');
    const shape = await at(['Lib', 'Lib.Shapes', 'Shape']);
    assert.deepEqual(await labels(await at(['Lib', 'Lib.Shapes'])), ['Circle', 'IShape', 'Shape']);
    assert.equal(shape.contextValue, 'classType located');
    assert.match(tooltip(shape), /public abstract class Shape : IShape\n```\nBase class of the shapes\.$/);
    assert.deepEqual(await labels(shape), ['Base Types', 'Derived Types', 'Area()', 'Name']);
    const base = await at(['Lib', 'Lib.Shapes', 'Shape', 'Base Types', 'Lib.Shapes.IShape']);
    assert.equal(base.contextValue, 'classLink located browsable');
    assert.deepEqual(await labels(await at(['Lib', 'Lib.Shapes', 'Shape', 'Derived Types'])), ['Lib.Shapes.Circle']);
    const name = await at(['Lib', 'Lib.Shapes', 'Shape', 'Name']);
    assert.equal(name.description, 'string');
    assert.match(tooltip(name), /public string Name \{ get; set; \}\n```\nDisplay name\.$/);
    const area = await at(['Lib', 'Lib.Shapes', 'IShape', 'Area()']);
    assert.match(tooltip(area), /Surface of the shape\.\n\nReturns: The area in square units\.$/);

    // A member goes to its definition (its click command), Copy Full Name; a base type goes to its definition too.
    await vscode.commands.executeCommand(name.command.command, ...name.command.arguments);
    await editorAt(shapes, 17);
    await vscode.commands.executeCommand('ms.classViewCopyName', name);
    assert.equal(await vscode.env.clipboard.readText(), 'Lib.Shapes.Shape.Name');
    await vscode.commands.executeCommand(base.command.command, ...base.command.arguments);
    await editorAt(shapes, 3);

    // Project References: framework assemblies, their namespaces, types and documented members.
    const string = await at(['Lib', 'Project References', 'System.Runtime', 'System', 'String']);
    assert.match(tooltip(string), /public sealed class String/);
    const empty = await at(['Lib', 'Project References', 'System.Runtime', 'System', 'String', 'IsNullOrEmpty(string)']);
    assert.deepEqual([empty.description, empty.contextValue], ['bool', 'classMember']);
    assert.match(tooltip(empty), /null or an empty string/);
    assert.doesNotMatch(empty.tooltip.value, /&nbsp;/, 'spaces kept: the documentation wraps between words');

    // A saved edit and a file created by a workspace edit show up without Refresh; Refresh keeps them.
    await insert(23, '        public double Diameter => 2 * radius;');
    await at(['Lib', 'Lib.Shapes', 'Circle', 'Diameter']);
    const create = new vscode.WorkspaceEdit();
    create.createFile(vscode.Uri.file(square), {
      contents: Buffer.from('namespace Lib.Shapes\r\n{\r\n    public class Square : Shape\r\n    {\r\n        public override double Area() => 1;\r\n    }\r\n}\r\n')
    });
    assert.ok(await vscode.workspace.applyEdit(create));
    await at(['Lib', 'Lib.Shapes', 'Shape', 'Derived Types', 'Lib.Shapes.Square']);
    await vscode.commands.executeCommand('ms.refreshClassView');
    assert.deepEqual(await labels(await at(['Lib', 'Lib.Shapes'])), ['Circle', 'IShape', 'Shape', 'Square']);

    // Object Browser from Solution Explorer: Lib's own assembly expanded, then the assemblies it references.
    let window = await open('objectBrowser', 'objectBrowser', await project('Lib'));
    assert.equal(window.state.project.toLowerCase(), file('Lib', 'Lib.csproj').toLowerCase());
    assert.deepEqual([window.state.errors, window.state.open, window.state.assemblies[0].name], [[], ['source'], 'Lib']);
    assert.ok(window.state.assemblies.some(a => a.name === 'System.Runtime'), 'framework assemblies listed');
    const namespace = window.state.namespaces.source.findIndex(n => n.name === 'Lib.Shapes');
    assert.ok(namespace >= 0, `Lib.Shapes listed: ${window.state.namespaces.source.map(n => n.name)}`);
    assert.match(window.text, /Select a type to see its members\./);

    // Browse Definition in Class View selects the type in the same window: members and description.
    window = await open('classViewBrowseDefinition', 'objectBrowser', await at(['Lib', 'Lib.Shapes', 'Shape']));
    assert.deepEqual(window.state.selected, { assembly: 'source', type: 'T:Lib.Shapes.Shape' });
    assert.ok(window.state.open.includes('source\0Lib.Shapes'), 'namespace expanded');
    assert.deepEqual(window.state.type.members.map(m => m.name), ['Area()', 'Name']);
    for (const text of ['public abstract class Shape : IShape', 'Member of Lib.Shapes', 'Base class of the shapes.', 'Lib.Shapes.IShape',
      'Lib.Shapes.Circle', 'Lib.Shapes.Square'])
      assert.ok(window.text.includes(text), `${text} not shown: ${window.text}`);
    await click(window, 'member-1');
    assert.equal(window.state.member, 'P:Lib.Shapes.Shape.Name');
    for (const text of ['public string Name { get; set; }', 'Member of Lib.Shapes.Shape', 'Display name.'])
      assert.ok(window.text.includes(text), `${text} not shown: ${window.text}`);
    await click(window, 'go-to-definition');
    await editorAt(shapes, 17);
    await vscode.env.clipboard.writeText('');
    await click(window, 'copy-name');
    assert.equal(await vscode.env.clipboard.readText(), 'Lib.Shapes.Shape.Name');

    // The type row selects the type alone again; its base type link selects IShape.
    await click(window, `type-0-${namespace}-${window.state.namespaces.source[namespace].types.findIndex(t => t.name === 'Shape')}`);
    assert.equal(window.state.member, null);
    await click(window, 'base-0');
    assert.deepEqual(window.state.selected, { assembly: 'source', type: 'T:Lib.Shapes.IShape' });
    assert.ok(window.text.includes('A shape with an area.'), window.text);
    assert.deepEqual(window.state.type.derived.map(link => link.name), ['Lib.Shapes.Shape']);

    // Search: exact names first (a framework type), Enter in the search box, then Clear Search.
    await change(window, 'search', 'StringBuilder');
    await click(window, 'search-go');
    assert.equal(window.state.search.hits[0].type, 'T:System.Text.StringBuilder', JSON.stringify(window.state.search.hits.slice(0, 3)));
    await click(window, 'hit-0');
    assert.equal(window.state.selected.type, 'T:System.Text.StringBuilder');
    assert.match(window.state.type.summary, /mutable string of characters/);
    await change(window, 'search', 'Diameter');
    await press(window, 'search', 'Enter');
    assert.equal(window.state.search.hits[0].member, 'P:Lib.Shapes.Circle.Diameter', JSON.stringify(window.state.search.hits.slice(0, 3)));
    await click(window, 'hit-0');
    assert.deepEqual([window.state.selected.type, window.state.member], ['T:Lib.Shapes.Circle', 'P:Lib.Shapes.Circle.Diameter']);
    await click(window, 'search-clear');
    assert.equal(window.state.search, null);
    assert.ok(window.text.includes('System.Runtime'), 'assemblies shown again');

    // Collapsing and expanding Lib's assembly.
    await click(window, 'assembly-0');
    assert.ok(!window.state.open.includes('source'), 'collapsed');
    await click(window, 'assembly-0');
    assert.ok(window.state.open.includes('source'), 'expanded');

    // A saved edit updates the selected type; Refresh (design-time build) keeps the selection.
    await insert(24, '        public int Corners => 0;');
    await until(() => window.state.type?.members.some(m => m.name === 'Corners'), 'Corners not shown after the save');
    await click(window, 'refresh');
    assert.deepEqual([window.state.selected.type, window.state.member], ['T:Lib.Shapes.Circle', 'P:Lib.Shapes.Circle.Diameter']);
    assert.ok(window.state.type.members.some(m => m.name === 'Corners'));
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(shapes, { force: true });
    fs.rmSync(square, { force: true });
  }
};
