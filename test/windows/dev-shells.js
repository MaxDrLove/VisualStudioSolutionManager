// Developer Command Prompt and Developer PowerShell (Windows, Visual Studio or Build Tools with MSVC): the terminal opens
// in the folder of the selected project with the developer environment of the installation. The same command lines, run
// outside the terminal, put the MSVC compiler on the PATH and stay in that folder.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { visualStudioInstallations } = require('../../out/core/BuildSystems');

module.exports = async helpers => {
  const { assert, vscode, check, until, project } = helpers;
  if (!(await visualStudioInstallations()).some(vs => vs.vcvars)) {
    console.log('windows: developer shells skipped (no Visual Studio installation with MSVC).');
    return;
  }
  const lib = await project('Lib');
  const folder = path.dirname(lib.project.path);
  // Several installations: the first one offered (the one used last, else the newest).
  const showQuickPick = vscode.window.showQuickPick;
  vscode.window.showQuickPick = async items => (await items)[0];
  // VsDevCmd.bat sends Visual Studio telemetry from a background process started in the current folder, which would keep
  // the fixture folder in use after the test: the shells of this test skip it.
  const noTelemetry = { VSCMD_SKIP_SENDTELEMETRY: '1' };
  const createTerminal = vscode.window.createTerminal;
  vscode.window.createTerminal = options => createTerminal({ ...options, env: { ...options.env, ...noTelemetry } });
  const terminals = [];
  const opened = async command => {
    const before = new Set(vscode.window.terminals);
    await vscode.commands.executeCommand(command, lib);
    check(command);
    let terminal;
    await until(() => (terminal = vscode.window.terminals.find(t => !before.has(t))), `${command} opened no terminal`);
    terminals.push(terminal);
    return terminal;
  };
  const lines = result => `${result.stdout}`.trim().split(/\r?\n/).map(line => line.trim());
  // PowerShell reports the drive letter in upper case.
  const sameFolder = (actual, message) => assert.equal(actual?.toLowerCase(), folder.toLowerCase(), message);
  try {
    const cmd = await opened('ms.openDeveloperCommandPrompt');
    const prompt = cmd.creationOptions;
    assert.match(cmd.name, /^Developer Command Prompt - /);
    assert.equal(prompt.cwd, folder);
    assert.equal(prompt.env.VSCMD_START_DIR, '.');
    const inner = /^\/s \/k "(.*)"$/.exec(prompt.shellArgs)?.[1];
    assert.ok(inner, prompt.shellArgs);
    const fromCmd = spawnSync(prompt.shellPath, ['/s', '/c', `"${inner} >nul && where cl && cd"`],
      { cwd: folder, env: { ...process.env, ...prompt.env }, encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true });
    assert.match(lines(fromCmd)[0], /\\cl\.exe$/i, `${fromCmd.stdout}${fromCmd.stderr}`);
    sameFolder(lines(fromCmd).at(-1));

    const ps = await opened('ms.openDeveloperPowerShell');
    const shell = ps.creationOptions;
    assert.match(ps.name, /^Developer PowerShell - /);
    assert.equal(shell.cwd, folder);
    assert.deepEqual(shell.shellArgs.slice(0, 2), ['-NoExit', '-Command']);
    const fromPowerShell = spawnSync(shell.shellPath, ['-NoProfile', '-Command', `${shell.shellArgs[2]}; (Get-Command cl).Source; (Get-Location).Path`],
      { cwd: folder, env: { ...process.env, ...noTelemetry }, encoding: 'utf8', windowsHide: true });
    assert.match(lines(fromPowerShell).at(-2), /\\cl\.exe$/i, `${fromPowerShell.stdout}${fromPowerShell.stderr}`);
    sameFolder(lines(fromPowerShell).at(-1));
  } finally {
    vscode.window.showQuickPick = showQuickPick;
    vscode.window.createTerminal = createTerminal;
    // Terminals keep their folder in use: close them before the fixture is deleted.
    for (const terminal of terminals) terminal.dispose();
    await until(() => terminals.every(t => !vscode.window.terminals.includes(t)), 'terminals not closed');
  }
};
