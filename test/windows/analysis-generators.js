// Source Generators explorer: a [GeneratedRegex] method added to Lib makes the SDK's RegexGenerator produce
// RegexGenerator.g.cs; the window lists it under System.Text.RegularExpressions.Generator > RegexGenerator and opens
// it read-only (drlove-generated: scheme); Refresh runs the generators again.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, vscode, file, project, open, click, change, until }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const source = file('Lib', 'AnalysisPatterns.cs');
  fs.writeFileSync(source, [
    'using System.Text.RegularExpressions;',
    'namespace Lib;',
    'static partial class AnalysisPatterns',
    '{',
    '    [GeneratedRegex("\\\\d+")]',
    '    public static partial Regex Digits();',
    '}',
    ''
  ].join('\r\n'));
  try {
    const key = `sourceGenerators:${libFile.toLowerCase()}`;
    const window = await open('sourceGenerators', key, await project('Lib'));
    const state = () => window.state;
    assert.ok(state().assemblies.length, `generators listed; errors: ${state().errors.join(' | ')}`);
    const a = state().assemblies.findIndex(x => x.name === 'System.Text.RegularExpressions.Generator');
    assert.ok(a >= 0, `regex generator assembly listed: ${state().assemblies.map(x => x.name).join(', ')}`);
    const g = state().assemblies[a].generators.findIndex(x => /RegexGenerator$/.test(x.type));
    assert.ok(g >= 0, 'RegexGenerator listed');
    const generated = state().assemblies[a].generators[g].files;
    const f = generated.findIndex(x => /RegexGenerator\.g\.cs$/.test(x.hintName));
    assert.ok(f >= 0, `RegexGenerator.g.cs produced: ${generated.map(x => x.hintName).join(', ')}`);
    assert.ok(state().files >= 1 && window.text.includes('RegexGenerator.g.cs'), 'generated file shown in the tree');
    // The System.Text.Json generator of the shared framework is listed too (without files: Lib has no JsonSerializerContext).
    assert.ok(state().assemblies.some(x => x.name === 'System.Text.Json.SourceGeneration'), 'System.Text.Json generator listed');

    // Search filters the tree; select the file, then Open shows it read-only.
    await change(window, 'search', 'RegexGenerator.g');
    await click(window, `file-${a}-${g}-${f}`);
    await click(window, 'open');
    await until(() => vscode.window.activeTextEditor?.document.uri.scheme === 'drlove-generated', 'generated file opened');
    const document = vscode.window.activeTextEditor.document;
    assert.match(document.uri.path, /\/Lib\/System\.Text\.RegularExpressions\.Generator\/.*RegexGenerator\/RegexGenerator\.g\.cs$/);
    assert.match(document.getText(), /Digits/, 'generated code of the Digits method');
    assert.equal(document.languageId, 'csharp', 'opened as C#');

    // A new partial method changes the output after Refresh.
    fs.appendFileSync(source, 'static partial class AnalysisPatterns { [GeneratedRegex("[a-z]+")] public static partial Regex Letters(); }\r\n');
    await click(window, 'refresh');
    const after = state().assemblies.find(x => x.name === 'System.Text.RegularExpressions.Generator').generators.find(x => /RegexGenerator$/.test(x.type));
    assert.ok(after.files.some(x => /RegexGenerator\.g\.cs$/.test(x.hintName)), 'file still produced after refresh');
    await until(() => document.getText().includes('Letters'), 'open generated document updated after refresh', 30000);

    // Also available as a Property Pages tool.
    const { projectTools } = require(path.join(__dirname, '..', '..', 'out', 'features', 'registry'));
    assert.ok(projectTools.some(t => t.command === 'sourceGenerators') && projectTools.some(t => t.command === 'manageAnalyzers'), 'project tools registered');

    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    fs.rmSync(source, { force: true });
  }
};
