// Signing on Lib: Sign the assembly, <New...> .snk key (1024-bit RSA key pair generated without tools) with its public
// key and token, a signed build whose public key token matches, Delay sign only, a password-protected .pfx (<New...>
// with password, public key shown after unlocking), <Browse...> copying an outside key into the project, and turning
// signing off. Lib is restored at the end.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async ({ assert, vscode, explorer, Window, root, file, read, open, click, change, check, until, solution }) => {
  const csproj = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const key = `signing:${csproj.toLowerCase()}`;
  const target = { solution, project: csproj };
  const external = path.join(root, 'External.snk');
  const showOpenDialog = vscode.window.showOpenDialog;
  const property = name => new RegExp(`<${name}>([^<]*)</${name}>`).exec(read('Lib', 'Lib.csproj'))?.[1];
  const prompt = async (window, values) => {
    for (const [name, value] of Object.entries(values)) await change(window, `newkey-${name}`, value);
    await click(window, 'newkey-ok');
  };
  try {
    let window = await open('signing', key, target);
    assert.equal(window.state.sign, false);
    assert.equal(window.state.keyFile, '');
    for (const text of ['Signing', 'Sign the assembly', 'Choose a strong name key file:', 'Delay sign only']) assert.ok(window.text.includes(text), `"${text}" rendered`);

    await change(window, 'sign', true);
    assert.equal(property('SignAssembly'), 'true', read('Lib', 'Lib.csproj'));
    // <New...>: invalid names are refused by the dialog, then Lib.snk is created and selected.
    await change(window, 'key-file', '\u0000new');
    await prompt(window, { name: 'bad/name' });
    assert.ok(!fs.readdirSync(file('Lib')).some(f => /\.snk$/.test(f)), 'invalid name refused: the dialog stays open');
    await prompt(window, { name: 'Lib' });
    const snk = file('Lib', 'Lib.snk');
    // The dialog's OK starts the action after the click is handled: wait for its result.
    await until(() => window.state.keyFile === 'Lib.snk', 'Lib.snk not created and selected');
    await window.idle();
    assert.equal(property('AssemblyOriginatorKeyFile'), 'Lib.snk');
    assert.equal(fs.statSync(snk).size, 596, '1024-bit PRIVATEKEYBLOB');
    const { token, publicKey, bits, hasPrivateKey } = window.state.key;
    assert.equal(bits, 1024);
    assert.equal(hasPrivateKey, true);
    assert.match(token, /^[0-9a-f]{16}$/);
    assert.ok(window.text.includes(token) && window.text.includes(publicKey), 'public key and token shown');

    // A signed build: the assembly carries the key's public key and token.
    try {
      execFileSync('dotnet', ['build', csproj, '-nologo', '-v:q'], { cwd: path.dirname(csproj), stdio: 'pipe', timeout: 600000 });
    } catch (error) {
      throw new Error(`signed Lib build failed: ${error.stdout}`, { cause: error });
    }
    const dll = fs.readdirSync(file('Lib', 'bin', 'Debug')).map(tfm => file('Lib', 'bin', 'Debug', tfm, 'Lib.dll')).find(f => fs.existsSync(f));
    const [builtToken, builtKey] = execFileSync('powershell', ['-NoProfile', '-Command',
      `$n = [Reflection.AssemblyName]::GetAssemblyName('${dll}'); -join ($n.GetPublicKeyToken() | % { $_.ToString('x2') }); -join ($n.GetPublicKey() | % { $_.ToString('x2') })`],
    { encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.equal(builtToken, token, 'public key token of the signed assembly');
    assert.equal(builtKey, publicKey, 'public key of the signed assembly');

    await change(window, 'delay-sign', true);
    assert.equal(property('DelaySign'), 'true');
    await change(window, 'delay-sign', false);
    assert.equal(property('DelaySign'), undefined);

    // <New...> with a password: a .pfx (self-signed certificate) whose public key is shown.
    await change(window, 'key-file', '\u0000new');
    await prompt(window, { name: 'LibCert', protect: true, password: 'secret12', confirm: 'other123' });
    assert.ok(!fs.existsSync(file('Lib', 'LibCert.pfx')), 'password mismatch refused: the dialog stays open');
    await prompt(window, { confirm: 'secret12' });
    const pfx = file('Lib', 'LibCert.pfx');
    await until(() => window.state.keyFile === 'LibCert.pfx', 'LibCert.pfx not created and selected');
    await window.idle();
    assert.ok(fs.existsSync(pfx));
    assert.equal(property('AssemblyOriginatorKeyFile'), 'LibCert.pfx');
    assert.equal(window.state.key.subject, 'CN=LibCert');
    assert.equal(window.state.key.bits, 2048);
    const pfxToken = window.state.key.token;
    assert.ok(window.text.includes('dotnet build cannot read password-protected .pfx files'), '.pfx build hint shown');
    // A new window does not know the password: the key is locked until the password is entered.
    window.close();
    window = await open('signing', key, target);
    assert.equal(window.state.key.locked, true);
    await click(window, 'unlock');
    await change(window, 'unlock-password', 'secret12');
    await click(window, 'unlock-ok');
    await until(() => window.state.key?.token === pfxToken, 'unlocked key not shown');
    assert.deepEqual(window.state.keyFiles, ['Lib.snk', 'LibCert.pfx']);

    // Existing key file from the list, then <Browse...> copies a key from outside the project folder.
    await change(window, 'key-file', 'Lib.snk');
    assert.equal(property('AssemblyOriginatorKeyFile'), 'Lib.snk');
    assert.equal(window.state.key.token, token);
    fs.copyFileSync(snk, external);
    vscode.window.showOpenDialog = async () => [vscode.Uri.file(external)];
    await change(window, 'key-file', '\u0000browse');
    await until(() => property('AssemblyOriginatorKeyFile') === 'External.snk', 'browsed key not selected');
    assert.ok(fs.readFileSync(file('Lib', 'External.snk')).equals(fs.readFileSync(external)), 'key copied into the project folder');

    // Turning signing off removes SignAssembly.
    await change(window, 'sign', false);
    assert.equal(property('SignAssembly'), undefined);
    check('signing');
    console.log('windows: resources-signing (new .snk, signed build, delay sign, .pfx, browse) verified');
  } finally {
    vscode.window.showOpenDialog = showOpenDialog;
    for (const window of [...Window.all.values()]) if (window.key === key) window.close();
    fs.writeFileSync(csproj, original);
    for (const name of ['Lib.snk', 'LibCert.pfx', 'External.snk']) fs.rmSync(file('Lib', name), { force: true });
    fs.rmSync(external, { force: true });
    explorer.refresh();
  }
};
