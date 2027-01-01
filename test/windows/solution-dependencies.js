// Dependencies of a multi-targeted project, like Visual Studio: one node per target framework with its own groups.
// Lib targets two frameworks and references Newtonsoft.Json for net8.0 only: the package is listed under net8.0 (the
// framework that is not displayed, evaluated when its node is expanded) and not under the displayed one. The framework
// nodes have the Dependencies menus. Lib.csproj is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async ({ assert, explorer, file, read, project, children, child, labelText }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const framework = /<TargetFramework>([^<]+)</.exec(original)[1];
  assert.notEqual(framework, 'net8.0', 'the fixture targets the installed SDK');
  fs.writeFileSync(libFile, original
    .replace(`<TargetFramework>${framework}</TargetFramework>`, `<TargetFrameworks>${framework};net8.0</TargetFrameworks>`)
    .replace('</Project>', `  <ItemGroup Condition="'$(TargetFramework)' == 'net8.0'">\r\n    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />\r\n  </ItemGroup>\r\n</Project>`));
  try {
    explorer.refresh();
    const dependencies = await child(await project('Lib'), 'Dependencies');
    const frameworks = await children(dependencies);
    assert.deepEqual(frameworks.map(labelText), [framework, 'net8.0'].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    for (const node of frameworks) {
      assert.equal(node.contextValue, 'dependencies cs targetFramework');
      assert.equal(node.iconPath.id, 'target');
    }
    const groupsOf = async name => {
      const result = {};
      for (const group of await children(frameworks.find(n => labelText(n) === name))) result[labelText(group)] = (await children(group)).map(labelText);
      return result;
    };
    const displayed = await groupsOf(framework);
    const other = await groupsOf('net8.0');
    assert.equal(displayed.Packages, undefined, `no package for ${framework}: ${JSON.stringify(displayed)}`);
    assert.deepEqual(other.Packages, ['Newtonsoft.Json'], JSON.stringify(other));
    assert.ok(displayed.Frameworks?.includes('Microsoft.NETCore.App') && other.Frameworks?.includes('Microsoft.NETCore.App'));
    // Reference nodes keep the evaluation of their framework (Properties window, Remove...).
    const json = (await children((await children(frameworks.find(n => labelText(n) === 'net8.0'))).find(g => labelText(g) === 'Packages')))[0];
    assert.equal(json.evaluation.targetFramework, 'net8.0');
    assert.equal(json.contextValue.split(' ')[0], 'package');
  } finally {
    fs.writeFileSync(libFile, original);
    explorer.refresh();
    execFileSync('dotnet', ['restore', libFile, '--nologo'], { cwd: path.dirname(libFile), windowsHide: true });
  }
  const restored = await children(await child(await project('Lib'), 'Dependencies'));
  assert.ok(!restored.some(n => n.contextValue.includes('targetFramework')), 'single target: groups directly under Dependencies');
};
