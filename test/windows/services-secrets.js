// Manage User Secrets: the command initializes the UserSecretsId of Lib (like dotnet user-secrets init), then the grid
// edits secrets.json in the user profile: nested sections flattened with ':', values masked until shown and never in the
// window state, add / edit (in place in nested sections) / remove, Open secrets.json. The throwaway secrets folder is
// deleted at the end.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, vscode, file, read, project, open, click, change, until }) => {
  // Page text after the page handled pending results (actions requested after a prompt or a result finish later).
  const text = async window => {
    await window.send({});
    return window.text;
  };
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  let folder;
  try {
    const window = await open('manageUserSecrets', `userSecrets:${libFile.toLowerCase()}`, await project('Lib'));
    const id = /<UserSecretsId>([0-9a-f-]{36})<\/UserSecretsId>/.exec(read('Lib', 'Lib.csproj'))?.[1];
    assert.ok(id, 'UserSecretsId added to Lib.csproj');
    assert.equal(window.state.id, id);
    const secrets = path.join(process.env.APPDATA, 'Microsoft', 'UserSecrets', id, 'secrets.json');
    folder = path.dirname(secrets);
    assert.equal(window.state.file, secrets);
    assert.equal(window.state.exists, false);
    assert.ok(window.text.includes('Manage User Secrets: Lib'));

    // Add a secret from the grid: stored flat like dotnet user-secrets set.
    await click(window, 'add-secret');
    await change(window, 'new-key', 'ConnectionStrings:Default');
    await change(window, 'new-value', 'Server=db;Password=hunter2');
    await click(window, 'new-save');
    let json = JSON.parse(fs.readFileSync(secrets, 'utf8'));
    assert.equal(json['ConnectionStrings:Default'], 'Server=db;Password=hunter2');
    assert.ok(!window.text.includes('hunter2'), 'value masked');
    assert.ok(window.text.includes('••••••••'));

    // Nested sections written by hand are flattened with ':'; values never travel in the state.
    fs.writeFileSync(secrets, '{\n  // edited by hand\n  "Api": {\n    "Key": "abc123",\n    "Region": "west"\n  },\n  "Flat": "1"\n}\n');
    await click(window, 'refresh');
    assert.deepEqual(window.state.secrets.map(e => [e.key, e.nested]), [['Api:Key', true], ['Api:Region', true], ['Flat', false]]);
    assert.ok(!JSON.stringify(window.state).includes('abc123'), 'no value in the state');
    await click(window, 'reveal-Api:Key');
    assert.ok((await text(window)).includes('abc123'), 'Show reveals the value');
    await click(window, 'reveal-Api:Key');
    assert.ok(!(await text(window)).includes('abc123'), 'Hide masks it again');

    // Edit in place keeps the nested structure and the comment.
    await click(window, 'edit-Api:Key');
    await change(window, 'edit-value', 'xyz789');
    await click(window, 'edit-save');
    let content = fs.readFileSync(secrets, 'utf8');
    assert.ok(content.includes('// edited by hand'), 'comment kept');
    json = JSON.parse(content.replace(/\/\/.*$/gm, ''));
    assert.equal(json.Api.Key, 'xyz789');
    assert.equal(json.Api.Region, 'west');

    // Remove asks for confirmation; empty sections are removed with their last key.
    // The action starts once the confirmation resolved: wait for it before the next step.
    await click(window, 'remove-Api:Key');
    await click(window, 'confirm-ok');
    await until(() => !fs.readFileSync(secrets, 'utf8').includes('xyz789'), 'Api:Key not removed');
    await window.idle();
    await click(window, 'remove-Api:Region');
    await click(window, 'confirm-ok');
    await until(() => !fs.readFileSync(secrets, 'utf8').includes('west'), 'Api:Region not removed');
    await window.idle();
    content = fs.readFileSync(secrets, 'utf8');
    json = JSON.parse(content.replace(/\/\/.*$/gm, ''));
    assert.deepEqual(Object.keys(json), ['Flat']);
    assert.deepEqual(window.state.secrets.map(e => e.key), ['Flat']);

    // A second open reveals the same window and keeps the id.
    assert.equal(await vscode.commands.executeCommand('drlove.manageUserSecrets', { solution: file('Demo.slnx'), project: libFile }), undefined);
    assert.equal((read('Lib', 'Lib.csproj').match(/<UserSecretsId>/g) || []).length, 1);

    await click(window, 'open-file');
    await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase() === secrets.toLowerCase(), 'secrets.json not opened');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    window.close();
    console.log('windows: services-secrets (init, add, nested edit, reveal, remove, open) verified');
  } finally {
    fs.writeFileSync(libFile, original);
    if (folder && /UserSecrets/.test(folder)) fs.rmSync(folder, { recursive: true, force: true });
  }
};
