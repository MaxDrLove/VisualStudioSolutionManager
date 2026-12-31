// C/C++ IntelliSense with the C/C++ extension (ms-vscode.cpptools), Dr.Love being its configuration provider:
// - a Visual C++ project: include folder, define and C++20 standard evaluated by MSBuild for Debug|x64, cl.exe and the
//   Windows SDK of the toolset; a header of the project folder gets the project configuration;
// - a CMake project after Configure: include folder, define and standard of its target (File API compile group).
// The C/C++ extension's own diagnostics prove that it uses these configurations: static assertions on the provided
// defines and on values of the included headers fail with their messages, and no include, undefined identifier or
// standard error appears.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { createCppProject, editSolution } = require('../out/core/SolutionParser');
const { discoverTools, visualStudioInstallations } = require('../out/core/BuildSystems');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];
vscode.window.showErrorMessage = async message => { errors.push(message); return undefined; };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Opens a file and waits until the C/C++ extension reports all the expected messages; returns its diagnostics.
async function cppDiagnostics(file, expected, timeout = 300000) {
  const uri = vscode.Uri.file(file);
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  let messages = [];
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(500)) {
    messages = vscode.languages.getDiagnostics(uri).filter(d => d.source === 'C/C++').map(d => d.message);
    if (expected.every(text => messages.some(message => message.includes(text)))) return messages;
  }
  throw new Error(`${path.basename(file)}: expected ${expected.join(', ')}; C/C++ diagnostics: ${messages.join(' | ') || 'none'}`);
}
const unexpected = /cannot open source file|is undefined|drlove-standard/;

exports.run = async () => {
  const explorer = await vscode.extensions.getExtension('drlove.drlove-solution-manager').activate();
  const { intelliSense, folderProjects } = explorer;
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const file = (...parts) => path.join(root, ...parts);
  if (process.platform !== 'win32' || !(await visualStudioInstallations()).some(vs => vs.vcvars)) {
    console.log('Dr.Love IntelliSense: the Visual Studio C++ tools are not installed, suite skipped.');
    return;
  }

  // ===== Visual C++ project (MSBuild evaluation) =====
  const solution = file('Native.slnx');
  const project = file('Native', 'Native.vcxproj');
  await createCppProject(solution, project, 'console', ['x64']);
  await editSolution(solution, { action: 'addProjects', files: [project] });
  const debug = { configurationName: 'Debug', platform: 'x64' };
  const set = (property, value) => editSolution(solution, { project, action: 'setProperty', kind: 'ClCompile', property, value, scope: debug });
  await set('AdditionalIncludeDirectories', 'include;%(AdditionalIncludeDirectories)');
  await set('PreprocessorDefinitions', 'VC_FEATURE=1;_DEBUG;_CONSOLE;%(PreprocessorDefinitions)');
  await set('LanguageStandard', 'stdcpp20');
  fs.mkdirSync(file('Native', 'include'), { recursive: true });
  fs.writeFileSync(file('Native', 'include', 'vc.h'), '#define VC_VALUE 2\n');
  const main = file('Native', 'main.cpp');
  fs.writeFileSync(main, '#include "vc.h"\nstatic_assert(VC_FEATURE == 2, "drlove-msbuild-define");\nstatic_assert(VC_VALUE == 3, "drlove-msbuild-include");\n' +
    '#if _MSVC_LANG < 202002L\n#error drlove-standard\n#endif\nint main() { return 0; }\n');
  explorer.refresh();

  const [item] = await intelliSense.provideConfigurations([vscode.Uri.file(main)]);
  assert.ok(item, 'no configuration for the Visual C++ project');
  const vc = item.configuration;
  assert.ok(same(vc.includePath[0], file('Native', 'include')), vc.includePath.join('\n'));
  assert.ok(vc.includePath.some(folder => /\\VC\\Tools\\MSVC\\[\d.]+\\include$/i.test(folder)), 'toolset include folder');
  assert.ok(vc.defines.includes('VC_FEATURE=1') && vc.defines.includes('_DEBUG') && vc.defines.includes('_DLL'), vc.defines.join(';'));
  assert.equal(vc.standard, 'c++20');
  assert.equal(vc.intelliSenseMode, 'windows-msvc-x64');
  assert.ok(vc.compilerPath && /\\cl\.exe$/i.test(vc.compilerPath) && fs.existsSync(vc.compilerPath), vc.compilerPath);
  assert.match(vc.windowsSdkVersion, /^10\.0\.\d+\.0$/);
  assert.ok(await intelliSense.canProvideConfiguration(vscode.Uri.file(file('Native', 'include', 'vc.h'))));
  const [header] = await intelliSense.provideConfigurations([vscode.Uri.file(file('Native', 'include', 'vc.h'))]);
  assert.deepEqual(header.configuration, vc, 'a header of the project folder gets the project configuration');
  assert.ok(!await intelliSense.canProvideConfiguration(vscode.Uri.file(file('App', 'Program.cs'))));
  let messages = await cppDiagnostics(main, ['drlove-msbuild-define', 'drlove-msbuild-include']);
  assert.ok(!messages.some(message => unexpected.test(message)), messages.join(' | '));
  console.log('Dr.Love IntelliSense: Visual C++ configuration (MSBuild evaluation) provided and used by the C/C++ extension.');

  // ===== CMake project (File API) =====
  if (!(await discoverTools()).cmake) {
    console.log('Dr.Love IntelliSense: CMake is not installed, CMake part skipped.');
    return;
  }
  const node = (await folderProjects.getChildren()).find(child => child.label === 'Cm');
  assert.ok(node, 'CMake project not found');
  await vscode.commands.executeCommand('drlove.folderConfigure', node);
  assert.deepEqual(errors, []);
  const cmake = file('Cm', 'main.cpp');
  const [entry] = await intelliSense.provideConfigurations([vscode.Uri.file(cmake)]);
  assert.ok(entry, 'no configuration for the CMake project');
  assert.ok(entry.configuration.includePath.some(folder => same(folder, file('Cm', 'include'))), entry.configuration.includePath.join('\n'));
  assert.ok(entry.configuration.defines.includes('CM_FEATURE=1'));
  assert.equal(entry.configuration.standard, 'c++20');
  assert.ok(/cl\.exe$/i.test(entry.configuration.compilerPath), entry.configuration.compilerPath);
  messages = await cppDiagnostics(cmake, ['drlove-cmake-define', 'drlove-cmake-include']);
  assert.ok(!messages.some(message => unexpected.test(message)), messages.join(' | '));
  assert.deepEqual(errors, []);
  console.log('Dr.Love IntelliSense: CMake configuration (File API) provided and used by the C/C++ extension.');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
};
