// NuGet Package Manager window: project mode (Installed tab, Uninstall of App's offline "Example" package, then one
// network round on Lib: search, install and uninstall Newtonsoft.Json) and solution mode (tabs, project checklist, updates,
// vulnerability audit). Network steps are skipped with a log line when the package sources cannot be reached.
const fs = require('node:fs');

module.exports = async ({ assert, explorer, Window, file, read, project, solutionNode, open, click, change, check, until, solution }) => {
  const appFile = file('App', 'App.csproj');
  const original = read('App', 'App.csproj');
  const libFile = file('Lib', 'Lib.csproj');
  const libOriginal = read('Lib', 'Lib.csproj');
  // Network operations can outlast the 60 s idle timeout of click(): send the input, then wait for the state.
  const press = async (window, id) => {
    await window.send({ click: id });
    check(`click #${id} in ${window.key}`);
  };
  const settle = async window => {
    await until(async () => {
      try {
        await window.idle(5000);
        return true;
      } catch { return false; }
    }, `${window.key} did not settle`, 240000);
    check(window.key);
  };

  try {
    // ===== Project mode =====
    const nuget = await open('manageNuGet', `nuget:${appFile.toLowerCase()}`, await project('App'));
    assert.equal(nuget.state.mode, 'project');
    for (const text of ['Browse', 'Installed', 'Updates', 'Include prerelease', 'Vulnerabilities', 'Example', 'NuGet Package Manager: App'])
      assert.ok(nuget.text.includes(text), `"${text}" rendered`);
    assert.ok(!nuget.text.includes('Consolidate'), 'no Consolidate tab for a project');
    const example = nuget.state.installed.find(g => g.id === 'Example');
    assert.ok(example, 'Example listed in the Installed tab');
    assert.equal(example.entries[0].version, '2.0.0');
    await click(nuget, 'package-Example');
    await settle(nuget);
    assert.ok(nuget.text.includes('Installed: 2.0.0'), 'details pane shows the installed version');
    // Uninstall asks for confirmation, then runs dotnet remove package (offline).
    await click(nuget, 'uninstall');
    await click(nuget, 'confirm-ok');
    await until(() => !/Include="Example"/.test(read('App', 'App.csproj')), 'Example not removed from App.csproj', 120000);
    await until(() => !nuget.state.installed.some(g => g.id === 'Example'), 'Installed tab not refreshed', 60000);
    await settle(nuget);
    console.log('windows: nuget project mode (Installed, Uninstall) verified');
    nuget.close();

    // One network round on Lib (App cannot restore: it targets an older framework than Lib): search, install, uninstall.
    const lib = await open('manageNuGet', `nuget:${libFile.toLowerCase()}`, await project('Lib'));
    assert.ok(lib.text.includes('NuGet Package Manager: Lib'));
    await click(lib, 'tab-browse');
    assert.ok(lib.text.includes('Type a search term'), 'Browse tab hint');
    await change(lib, 'search', 'Newtonsoft.Json');
    await press(lib, 'refresh');
    await until(() => lib.state.browse && lib.state.browse.term === 'Newtonsoft.Json', 'search did not complete', 240000);
    await settle(lib);
    if (lib.state.browse.error || !lib.state.browse.results.some(r => r.id === 'Newtonsoft.Json')) {
      console.log(`windows: nuget network steps skipped (search failed: ${lib.state.browse.error ?? 'no results'})`);
    } else {
      await click(lib, 'package-Newtonsoft.Json');
      await settle(lib);
      assert.ok(lib.text.includes('downloads'), 'download counts shown');
      await change(lib, 'version', '13.0.1');
      await press(lib, 'install');
      await until(() => check('install') ?? /Include="Newtonsoft.Json" Version="13.0.1"/.test(read('Lib', 'Lib.csproj')), 'Newtonsoft.Json not installed', 300000);
      await until(() => lib.state.installed.some(g => g.id === 'Newtonsoft.Json'), 'installed package not listed', 60000);
      await settle(lib);
      await click(lib, 'tab-installed');
      await click(lib, 'package-Newtonsoft.Json');
      await settle(lib);
      assert.ok(lib.text.includes('Installed: 13.0.1'));
      await click(lib, 'uninstall');
      await press(lib, 'confirm-ok');
      await until(() => check('uninstall') ?? !/Newtonsoft/.test(read('Lib', 'Lib.csproj')), 'Newtonsoft.Json not uninstalled', 300000);
      await settle(lib);
      console.log('windows: nuget network round (search, install 13.0.1, uninstall) verified');
    }
    lib.close();
  } finally {
    fs.writeFileSync(appFile, original);
    fs.writeFileSync(libFile, libOriginal);
    explorer.refresh();
  }

  // ===== Solution mode =====
  const all = await open('manageSolutionNuGet', `nuget:${solution.toLowerCase()}`, await solutionNode());
  await until(() => all.state.installed.some(g => g.id === 'Example'), 'restored Example package listed for the solution', 60000);
  await settle(all);
  assert.equal(all.state.mode, 'solution');
  assert.deepEqual(all.state.projects.map(p => p.name).sort(), ['App', 'Lib']);
  for (const text of ['Browse', 'Installed', 'Updates', 'Consolidate', 'Manage Packages for Solution'])
    assert.ok(all.text.includes(text), `"${text}" rendered in solution mode`);
  await click(all, 'package-Example');
  await settle(all);
  assert.ok(/App\s+2\.0\.0/.test(all.text) && /Lib\s+not installed/.test(all.text), `project checklist rendered: ${all.text}`);
  assert.ok(Window.all.get(`nuget:${solution.toLowerCase()}`) === all);
  // Updates are loaded when the tab is opened; failures (no network, unrestorable package) are reported in the tab.
  await press(all, 'tab-updates');
  await until(() => all.state.updates && all.state.updates.status === 'loaded', 'updates not loaded', 300000);
  await settle(all);
  // The audit writes to the Packages output and shows its summary in the window.
  await press(all, 'vulnerabilities');
  await until(() => all.state.vulnerabilities && all.state.vulnerabilities.status === 'done', 'audit not finished', 300000);
  await settle(all);
  assert.ok(/vulnerable package\(s\)|No known vulnerabilities/.test(all.text), 'audit summary shown');
  console.log('windows: nuget solution mode (tabs, projects, updates, audit) verified');
};
