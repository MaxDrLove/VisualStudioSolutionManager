// Remove Unused References: Lib (console project, prints "OK") gets an unused NuGet package (Newtonsoft.Json, from the
// local package cache) and an unused project reference (Helper, never built: the analysis builds it). Both are listed
// as unused and checked; with Helper unchecked, Remove Selected removes only the package (dotnet remove package) and
// closes the window. Once Lib uses Helper, Refresh no longer lists it. The project file is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async ({ assert, file, read, project, open, click, until, infos }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const helperDirectory = file('Helper');
  const usage = file('Lib', 'UsesHelper.cs');
  fs.mkdirSync(helperDirectory, { recursive: true });
  const framework = /<TargetFramework>([^<]+)</.exec(original)[1];
  fs.writeFileSync(path.join(helperDirectory, 'Helper.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${framework}</TargetFramework><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>`);
  fs.writeFileSync(path.join(helperDirectory, 'Tool.cs'), 'namespace Helper;\r\npublic static class Tool { public static int Value => 42; }\r\n');
  fs.writeFileSync(libFile, original.replace('</Project>',
    '  <ItemGroup>\r\n    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />\r\n    <ProjectReference Include="..\\Helper\\Helper.csproj" />\r\n  </ItemGroup>\r\n</Project>'));
  try {
    const key = `unusedReferences:${libFile.toLowerCase()}`;
    let window = await open('removeUnusedReferences', key, await project('Lib'));
    const entry = name => window.state.references.find(r => r.label === name);
    assert.deepEqual(window.state.errors, [], 'Lib compiles');
    const json = entry('Newtonsoft.Json');
    const helper = entry('Helper');
    assert.ok(json && helper, `references listed: ${window.state.references.map(r => `${r.label}=${r.status}`).join(', ')}; notes: ${window.state.notes.join(' | ')}`);
    assert.equal(json.status, 'unused', json.reason);
    assert.equal(json.kind, 'PackageReference');
    assert.ok(json.safe && json.removable, 'package removable and checked by default');
    assert.equal(helper.status, 'unused', helper.reason);
    assert.equal(helper.kind, 'ProjectReference');
    assert.ok(fs.existsSync(path.join(helperDirectory, 'bin', 'Debug', framework, 'Helper.dll')), 'the never-built referenced project was built for the analysis');
    assert.match(window.text, /Newtonsoft\.Json/);
    assert.match(window.text, /2 unused references found/);

    // Keep Helper: only the package is removed, then the window closes.
    await click(window, `remove-${helper.index}`);
    assert.match(window.text, /1 of 2 selected/);
    await click(window, 'apply');
    await until(() => window.closed, 'window closed after Remove Selected');
    const updated = fs.readFileSync(libFile, 'utf8');
    assert.doesNotMatch(updated, /Newtonsoft\.Json/, 'package reference removed');
    assert.match(updated, /Helper\.csproj/, 'unchecked project reference kept');
    assert.ok(infos.some(m => /1 unused references removed from Lib/.test(m)), `information message: ${infos.join(' | ')}`);

    // Lib now uses Helper: Refresh shows it used (hidden unless all references are shown).
    window = await open('removeUnusedReferences', key, await project('Lib'));
    assert.equal(entry('Helper').status, 'unused');
    fs.writeFileSync(usage, 'static class UsesHelper { public static int Value => Helper.Tool.Value; }\r\n');
    await click(window, 'refresh');
    assert.equal(entry('Helper').status, 'used', entry('Helper').reason);
    assert.match(window.text, /No unused references were found/);
    assert.doesNotMatch(window.text, /Helper\.dll/);
    await click(window, 'show-all');
    assert.match(window.text, /Used: Helper\.dll/);
    await click(window, 'close');
    assert.ok(window.closed, 'Close closes the window');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(usage, { force: true });
    fs.rmSync(helperDirectory, { recursive: true, force: true });
    execFileSync('dotnet', ['restore', libFile, '--nologo'], { cwd: path.dirname(libFile), windowsHide: true });
  }
};
