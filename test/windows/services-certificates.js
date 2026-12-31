// Certificate Manager on Lib: development certificate status (dotnet dev-certs https --check, never trusted or cleaned
// here), export to .pfx with a password and to PEM without one inside the temporary fixture, then the project
// certificates: the exported .pfx found in the project folder (opened with its password) and a Kestrel certificate
// configured in appsettings.json, whose password never reaches the page.
const fs = require('node:fs');

module.exports = async ({ assert, file, read, project, open, click, change, until }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const original = read('Lib', 'Lib.csproj');
  const certs = file('Lib', 'certs');
  const exports = file('exports');
  const settings = file('Lib', 'appsettings.json');
  try {
    const window = await open('certificates', `certificates:${libFile.toLowerCase()}`, await project('Lib'));
    const dev = window.state.dev;
    assert.ok(['trusted', 'untrusted', 'missing'].includes(dev.status), `status ${dev.status}: ${dev.message}`);
    assert.ok(window.text.includes('HTTPS development certificate'));
    assert.equal(window.state.files.length, 0);
    if (dev.status === 'missing') {
      console.log('windows: services-certificates export steps skipped (no development certificate on this machine)');
    } else {
      assert.ok(dev.certificates.length, 'certificate details listed');
      assert.match(dev.certificates[0].subject, /CN=localhost/);
      assert.ok(dev.certificates[0].names.includes('localhost'));

      // Export to .pfx with a password, into the project folder of the fixture.
      const pfx = file('Lib', 'certs', 'dev.pfx');
      fs.mkdirSync(certs, { recursive: true });
      await click(window, 'dev-export');
      await change(window, 'export-path', pfx);
      await change(window, 'export-password', 'P@ss-123');
      await change(window, 'export-confirm', 'P@ss-123');
      await click(window, 'export-ok');
      await until(() => fs.existsSync(pfx), 'dev.pfx not exported');
      assert.ok(window.text.includes(pfx), 'export result shown');
      assert.ok(!window.text.includes('P@ss-123'));

      // PEM without a password: certificate and key.
      fs.mkdirSync(exports, { recursive: true });
      await click(window, 'dev-export');
      await change(window, 'export-format', 'Pem');
      await change(window, 'export-path', file('exports', 'dev.pem'));
      await click(window, 'export-ok');
      await until(() => fs.existsSync(file('exports', 'dev.pem')) && fs.existsSync(file('exports', 'dev.key')), 'dev.pem / dev.key not exported');
      assert.match(fs.readFileSync(file('exports', 'dev.pem'), 'utf8'), /-----BEGIN CERTIFICATE-----/);

      // The protected .pfx is listed in the project; the password opens it.
      await click(window, 'dev-refresh');
      const index = window.state.files.findIndex(f => f.relative === 'certs\\dev.pfx' || f.relative === 'certs/dev.pfx');
      assert.ok(index >= 0, `dev.pfx listed: ${JSON.stringify(window.state.files)}`);
      assert.ok(window.state.files[index].error && window.state.files[index].protected, 'password needed');
      await click(window, `unlock-${index}`);
      await change(window, 'unlock-password', 'P@ss-123');
      await click(window, 'unlock-ok');
      // The action starts once the password dialog resolved.
      await until(() => window.state.files[index]?.info, 'dev.pfx not opened with the password');
      await window.idle();
      const unlocked = window.state.files[index];
      assert.ok(unlocked.info, `opened: ${unlocked.error}`);
      assert.match(unlocked.info.subject, /CN=localhost/);
      assert.equal(unlocked.info.hasPrivateKey, true);
      assert.equal(unlocked.info.development, true);
      assert.equal(unlocked.info.thumbprint, dev.certificates[0].thumbprint);

      // Kestrel configuration: opened with the configured password, which is not sent to the page.
      fs.writeFileSync(settings, JSON.stringify({ Kestrel: { Certificates: { Default: { Path: 'certs/dev.pfx', Password: 'P@ss-123' } },
        Endpoints: { Https: { Url: 'https://localhost:5001', Certificate: { Subject: 'localhost', Store: 'My' } } } } }, null, 2));
      await click(window, 'dev-refresh');
      const configured = window.state.files.find(f => f.key === 'Kestrel:Certificates:Default');
      assert.ok(configured?.info, `Kestrel certificate opened: ${configured?.error}`);
      assert.equal(configured.source, 'appsettings.json');
      assert.equal(configured.protected, true);
      assert.ok(window.state.files.some(f => f.store === 'My' && f.key === 'Kestrel:Endpoints:Https:Certificate'));
      assert.equal(window.state.files.filter(f => /dev\.pfx$/.test(f.file)).length, 1, 'configured file listed once');
      assert.ok(!JSON.stringify(window.state).includes('P@ss-123'), 'no password in the state');
      assert.ok(window.text.includes('Configured in appsettings.json'));
    }
    window.close();
    console.log('windows: services-certificates (status, export pfx/pem, project files, Kestrel) verified');
  } finally {
    fs.writeFileSync(libFile, original);
    fs.rmSync(certs, { recursive: true, force: true });
    fs.rmSync(exports, { recursive: true, force: true });
    fs.rmSync(settings, { force: true });
  }
};
