// Web.config transforms (commands without window): Add Config Transform creates Web.<Configuration>.config for the
// configurations of Lib (Debug, Release, Staging), nested under Web.config; Preview Transform applies one with the .NET
// SDK's TransformXml task and shows the result next to Web.config, the transform's warnings and errors in the Problems
// panel. Lib is restored at the end.
const fs = require('node:fs');

const xdt = 'xmlns:xdt="http://schemas.microsoft.com/XML-Document-Transform"';

module.exports = async ({ assert, vscode, explorer, file, read, item, errors, solution }) => {
  const csproj = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const web = file('Lib', 'Web.config');
  const configurations = ['Debug', 'Release', 'Staging'];
  const transforms = configurations.map(c => file('Lib', `Web.${c}.config`));
  const problems = () => vscode.languages.getDiagnostics(vscode.Uri.file(transforms[1])).filter(d => d.source === 'MS');
  fs.writeFileSync(web, '<?xml version="1.0" encoding="utf-8"?>\r\n<configuration>\r\n  <appSettings>\r\n    <add key="Mode" value="Debug" />\r\n  </appSettings>\r\n</configuration>\r\n');
  try {
    explorer.refresh();
    const node = await item('Lib', 'Web.config');
    assert.match(node.contextValue, /\bwebConfig\b/);

    // Add Config Transform: one file per configuration of the project, nested under Web.config.
    const created = await vscode.commands.executeCommand('ms.addConfigTransforms', node);
    assert.deepEqual(created, transforms);
    assert.match(fs.readFileSync(transforms[1], 'utf8'), new RegExp(`<configuration ${xdt}>`));
    const project = read('Lib', 'Lib.csproj');
    for (const c of configurations) assert.match(project, new RegExp(`<None Update="Web\\.${c}\\.config">\\s*<DependentUpon>Web\\.config</DependentUpon>`));
    const release = await item('Lib', 'Web.config', 'Web.Release.config');
    assert.match(release.contextValue, /\bconfigTransform\b/);
    // Nothing left to add.
    assert.equal(await vscode.commands.executeCommand('ms.addConfigTransforms', { solution, project: csproj, file: web }), undefined);
    assert.match(errors.splice(0).join('\n'), /already has a transform file/);

    // Preview Transform: the transformed Web.config in a diff editor; a locator that matches nothing is a warning.
    fs.writeFileSync(transforms[1], `<?xml version="1.0" encoding="utf-8"?>\r\n<configuration ${xdt}>\r\n  <appSettings>\r\n` +
      '    <add key="Mode" value="Release" xdt:Transform="SetAttributes" xdt:Locator="Match(key)" />\r\n' +
      '    <add key="Missing" xdt:Transform="Remove" xdt:Locator="Match(key)" />\r\n  </appSettings>\r\n</configuration>\r\n');
    const preview = await vscode.commands.executeCommand('ms.previewTransform', release);
    assert.match(preview.text, /<add key="Mode" value="Release" \/>/);
    assert.doesNotMatch(preview.text, /xdt:|Missing/);
    assert.equal((await vscode.workspace.openTextDocument(preview.uri)).getText(), preview.text);
    const diff = vscode.window.tabGroups.all.flatMap(g => g.tabs).find(t => t.input instanceof vscode.TabInputTextDiff);
    assert.equal(diff?.input.original.fsPath.toLowerCase(), web.toLowerCase(), 'Web.config on the left');
    assert.equal(diff?.input.modified.toString(), preview.uri.toString(), 'the preview on the right');
    assert.ok(problems().some(d => d.severity === vscode.DiagnosticSeverity.Warning && d.range.start.line === 4), 'warning on the Remove line');
    assert.equal(fs.readFileSync(web, 'utf8').includes('value="Debug"'), true, 'Web.config unchanged');

    // An invalid transform: the error is shown and reported, no preview.
    fs.writeFileSync(transforms[1], `<?xml version="1.0" encoding="utf-8"?>\r\n<configuration ${xdt}>\r\n  <appSettings xdt:Transform="Bogus" />\r\n</configuration>\r\n`);
    assert.equal(await vscode.commands.executeCommand('ms.previewTransform', release), undefined);
    assert.match(errors.splice(0).join('\n'), /Web\.Release\.config\(3\)/);
    assert.ok(problems().some(d => d.severity === vscode.DiagnosticSeverity.Error && d.range.start.line === 2), 'error in the Problems panel');
  } finally {
    fs.writeFileSync(csproj, original);
    for (const name of [web, ...transforms]) fs.rmSync(name, { force: true });
    explorer.refresh();
  }
};
