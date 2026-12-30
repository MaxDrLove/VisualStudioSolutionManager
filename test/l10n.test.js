const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { extract, check, languages } = require('../scripts/l10n');

// Localization: the UI follows the VS Code display language (English source + French, German, Italian, Japanese).

// Every message is extractable, l10n/bundle.l10n.json matches the sources, and every language has a complete
// runtime bundle and package.nls file with the same {n} placeholders as English.
test('translations are complete and consistent', () => {
  const { errors } = extract();
  assert.deepEqual(errors, []);
  assert.deepEqual(check(), []);
  assert.deepEqual(languages, ['fr', 'de', 'it', 'ja']);
});

// Outside VS Code (plain Node, as in these tests) l10n.t returns English and fills the placeholders.
test('l10n.t falls back to English outside VS Code', () => {
  const { l10n } = require('../out/core/l10n');
  assert.equal(l10n.t('Build interrupted: {0}', 'SIGTERM'), 'Build interrupted: SIGTERM');
  assert.equal(l10n.t('{1} before {0}', 'a', 'b'), 'b before a');
  assert.equal(l10n.bundleFile, undefined);
});

// The .NET helper translates its own messages with the bundle passed in DRLOVE_L10N (what the extension does
// for a non-English VS Code), including placeholders; without it, messages stay in English.
test('.NET helper messages follow the translation bundle', () => {
  const host = path.join(__dirname, '..', 'out', 'core', 'host', 'SolutionManager.dll');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'drlove-l10n-'));
  try {
    const filter = path.join(directory, 'Broken.slnf');
    fs.writeFileSync(filter, '{ "other": {} }');
    const bundle = path.join(directory, 'bundle.l10n.fr.json');
    const french = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'l10n', 'bundle.l10n.fr.json'), 'utf8'));
    fs.writeFileSync(bundle, JSON.stringify(french));
    const read = env => spawnSync('dotnet', [host], {
      input: JSON.stringify({ action: 'read', solution: filter }) + '\n', encoding: 'utf8', env: { ...process.env, ...env }
    });
    const message = 'Invalid solution filter: the "{0}" property is missing.';
    assert.ok(french[message] && french[message] !== message, 'the French bundle translates the message');
    const english = read({});
    assert.equal(english.status, 1);
    assert.match(english.stderr, /Invalid solution filter: the "solution" property is missing\./);
    const translated = read({ DRLOVE_L10N: bundle });
    assert.equal(translated.status, 1);
    assert.ok(translated.stderr.includes(french[message].replace('{0}', 'solution')), translated.stderr);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
