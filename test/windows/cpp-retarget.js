// Retarget Projects and C++ Toolsets: with two temporary C++ projects, the solution-level Retarget Projects window
// lists both with their current Windows SDK / Platform Toolset and retargets only the checked one (Apply); the
// project-level window changes the toolset (Apply) then goes back to the original toolset with "10.0 (latest installed
// version)" (OK), and the project builds. The C++ Toolsets overview lists the instances, toolsets and SDKs, and every
// C++ window is a Project Tool of C++ projects only. The projects are removed at the end.
const { Window } = require('../../out/windows/Window');
const { projectTools } = require('../../out/features/registry');
const { withCppProject, buildProject, projectText } = require('./cpp/fixture');

const values = (xml, name) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map(m => m[1]);

module.exports = async helpers => {
  const { assert, solution, open, click, change, until, check, solutionNode } = helpers;

  // Project Tools (context menu "Project Tools" and the Tools group of the Property Pages).
  const commands = ['cppPropertyManager', 'cppFilters', 'cppPrecompiledHeaders', 'cppPchDiagnostics', 'cppModules', 'cppBuildCustomizations',
    'cppCustomBuildTool', 'cppRetarget', 'cppToolsets'];
  for (const command of commands) {
    const tool = projectTools.find(t => t.command === command);
    assert.ok(tool, `${command} is a project tool`);
    assert.ok(tool.applies({ language: 'cpp' }) && !tool.applies({ language: 'csharp' }), `${command} applies to C++ projects only`);
  }

  await withCppProject(helpers, 'CppRetarget', async (project, node) => {
    await withCppProject(helpers, 'CppRetargetOther', async other => {
      const otherText = projectText(other);
      const original = values(projectText(project), 'PlatformToolset');
      assert.ok(original.length >= 2 && new Set(original).size === 1, `one toolset per configuration: ${original}`);
      const toolset = original[0];

      // Solution: both projects listed; only CppRetarget checked; newest installed SDK, toolset No Upgrade.
      const lowerSolution = solution.toLowerCase();
      const all = await open('cppRetarget', `cppRetarget:${lowerSolution}|*`, await solutionNode());
      check('open retarget (solution)');
      await until(() => all.state.tools && all.state.projects.length >= 2, 'projects or toolsets not loaded');
      await all.idle();
      const index = name => all.state.projects.findIndex(p => p.name === name);
      const mine = index('CppRetarget');
      const theirs = index('CppRetargetOther');
      assert.ok(mine >= 0 && theirs >= 0, `projects listed: ${all.state.projects.map(p => p.name)}`);
      assert.deepEqual(all.state.projects[mine].toolsets, { 'Debug|x64': toolset, 'Release|x64': toolset }, 'current toolsets');
      assert.ok(all.state.sdks.length > 0 && all.state.sdks.every(v => /^10\.0\.\d+\.\d+$|^8\.1$/.test(v)), `installed SDKs: ${all.state.sdks}`);
      const sdk = all.state.sdks[0];
      for (const text of ['Retarget Projects', 'Windows SDK Version', 'Platform Toolset', '10.0 (latest installed version)', 'No Upgrade', 'CppRetargetOther', toolset])
        assert.ok(all.text.includes(text), `"${text}" rendered in: ${all.text}`);
      await click(all, 'select-none');
      await change(all, `project-${mine}`, true);
      await change(all, 'sdk', sdk);
      await change(all, 'toolset', null);
      await click(all, 'apply');
      await until(() => values(projectText(project), 'WindowsTargetPlatformVersion').join() === sdk, `SDK not applied: ${values(projectText(project), 'WindowsTargetPlatformVersion')}`);
      await all.idle();
      assert.deepEqual(values(projectText(project), 'PlatformToolset'), original, 'toolset not upgraded');
      assert.equal(projectText(other), otherText, 'unchecked project unchanged');
      await until(() => all.state.projects[index('CppRetarget')].windowsTargetPlatformVersion.join() === sdk, 'current SDK not reloaded');
      await click(all, 'cancel');
      await until(() => !Window.all.has(`cppRetarget:${lowerSolution}|*`), 'Cancel did not close the window');
      check('retarget the checked project');

      // Project: another installed x64 toolset (Apply), then the original toolset and the latest SDK (OK).
      const key = `cppRetarget:${lowerSolution}|${project.toLowerCase()}`;
      let single = await open('cppRetarget', key, node);
      await until(() => single.state.tools && single.state.projects.length === 1, 'project window not loaded');
      await single.idle();
      assert.ok(single.text.includes('Retarget Projects') && single.text.includes('CppRetarget') && !single.text.includes('CppRetargetOther'), `project window: ${single.text}`);
      const installed = single.state.tools.toolsets.filter(t => /^v\d+$/.test(t.name) && t.platforms.includes('x64'));
      assert.ok(installed.some(t => t.name === toolset), `${toolset} installed: ${installed.map(t => t.name)}`);
      const next = installed.find(t => t.name !== toolset);
      if (next) {
        await change(single, 'sdk', null);
        await change(single, 'toolset', next.name);
        await click(single, 'apply');
        await until(() => values(projectText(project), 'PlatformToolset').every(v => v === next.name), `toolset ${next.name} not applied`);
        await single.idle();
        assert.equal(values(projectText(project), 'WindowsTargetPlatformVersion').join(), sdk, 'SDK unchanged');
        await until(() => single.text.includes(next.name), `new toolset not shown: ${single.text}`);
      } else {
        console.log(`windows: only ${toolset} is installed for x64, toolset change skipped`);
      }
      await change(single, 'sdk', '10.0');
      await change(single, 'toolset', toolset);
      await click(single, 'ok');
      await until(() => !Window.all.has(key), 'OK did not close the window');
      const xml = projectText(project);
      assert.equal(values(xml, 'WindowsTargetPlatformVersion').join(), '10.0', 'latest installed SDK');
      assert.deepEqual(values(xml, 'PlatformToolset'), original, 'original toolset');
      check('retarget the project');
      const build = await buildProject(helpers, project);
      assert.equal(build.code, 0, `build after retargeting failed:\n${build.output}`);

      // C++ Toolsets from Retarget Projects, then from its command.
      single = await open('cppRetarget', key, node);
      await click(single, 'toolsets');
      let toolsets;
      await until(() => (toolsets = Window.all.get('cppToolsets')), 'C++ Toolsets not opened');
      await toolsets.idle();
      const tools = toolsets.state.tools;
      assert.ok(tools.instances.length > 0, 'Visual Studio instances');
      for (const text of ['C++ Toolsets', 'Visual Studio Instances', 'MSVC Compilers', 'Clang (ClangCL)', tools.instances[0].name, tools.instances[0].path])
        assert.ok(toolsets.text.includes(text), `"${text}" rendered in: ${toolsets.text}`);
      assert.ok(tools.instances.some(i => i.msvc.some(m => /^14\.\d+\.\d+$/.test(m.version) && m.targets.includes('x64'))), 'MSVC x64 compilers listed');
      assert.ok(tools.instances.some(i => i.vc.some(vc => Object.values(vc.platforms).some(list => list.includes(toolset)))), `${toolset} listed per platform`);
      await click(toolsets, 'tab-toolsets');
      const label = tools.toolsets.find(t => t.name === toolset).label;
      await until(() => toolsets.text.includes(label) && toolsets.text.includes('x64'), `toolsets tab: ${toolsets.text}`);
      await click(toolsets, 'tab-sdks');
      await until(() => toolsets.text.includes(sdk), `SDKs tab: ${toolsets.text}`);
      await click(toolsets, 'refresh-tools');
      await toolsets.idle();
      assert.ok(toolsets.state.tools.sdks.includes(sdk), 'scan again');
      toolsets.close();
      single.close();
      const again = await open('cppToolsets', 'cppToolsets', node);
      assert.ok(again.text.includes('Visual Studio Instances'), 'opened from its command');
      again.close();
      check('toolsets');
      console.log(`windows: Retarget Projects (solution and project, SDK ${sdk}, toolsets ${toolset}${next ? `/${next.name}` : ''}, build) and C++ Toolsets verified`);
    });
  });
};
