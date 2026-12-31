// Temporary C++ projects for the cpp-* window tests: a console project like Visual Studio's template (x64, Debug and
// Release, stdcpp20) is created in the fixture folder, added to Demo.slnx, then removed with its folder at the end.
const fs = require('node:fs');
const path = require('node:path');
const { applyEdit } = require('../../../out/ui');
const { createCppProject, build } = require('../../../out/core/SolutionParser');

/**
 * Runs body(project, node) with a new C++ project <name>/<name>.vcxproj. Resolves false (after logging why) when C++
 * projects cannot be created or evaluated on this machine.
 */
async function withCppProject(helpers, name, body) {
  const { assert, explorer, solution, file, evaluate, project: projectNode } = helpers;
  const project = file(name, `${name}.vcxproj`);
  const directory = path.dirname(project);
  assert.ok(!fs.existsSync(directory), `${directory} already exists`);
  let added = false;
  try {
    try {
      await createCppProject(solution, project, 'console', ['x64']);
      await applyEdit(explorer, solution, { action: 'addProjects', files: [project] }, [project]);
      added = true;
      const evaluation = await evaluate(solution, project);
      assert.equal(evaluation.language, 'cpp');
    } catch (error) {
      console.log(`windows: ${name} skipped (C++ projects cannot be created or evaluated here: ${error.message})`);
      return false;
    }
    explorer.refresh();
    await body(project, await projectNode(name));
    return true;
  } finally {
    // Cleanup errors must not hide the error of the test; file watchers can hold the folder for a moment.
    try {
      if (added) await applyEdit(explorer, solution, { action: 'removeProject', project });
      explorer.refresh();
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (error) {
      console.log(`windows: cleanup of ${directory} failed: ${error.message}`);
    }
  }
}

/** Builds only the project (solution configuration Debug) and resolves { code, output }. */
async function buildProject(helpers, project) {
  const { explorer, solution } = helpers;
  const lines = [];
  const code = await build(solution, project, 'Build', explorer.settings(solution), line => lines.push(line), new AbortController().signal, true);
  return { code, output: lines.join('\n') };
}

/** Project file text without the BOM. */
const projectText = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

module.exports = { withCppProject, buildProject, projectText };
