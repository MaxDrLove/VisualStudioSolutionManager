const fs = require('node:fs');

// Whether languagepacks.json (written by VS Code in the user data folder) has an installed language pack for `language`:
// VS Code needs its main translation file to start in that language.
function ready(file, language) {
  try {
    const translation = JSON.parse(fs.readFileSync(file, 'utf8'))[language]?.translations?.vscode;
    return typeof translation === 'string' && fs.existsSync(translation);
  } catch {
    return false;
  }
}

// First start of a new l10n profile (see test/run.js): waits until VS Code has listed the French language pack.
exports.run = async () => {
  const file = process.env.DRLOVE_LANGUAGE_PACKS;
  for (const started = Date.now(); Date.now() - started < 120000; await new Promise(resolve => setTimeout(resolve, 200)))
    if (ready(file, 'fr')) return;
  throw new Error(`VS Code did not list the French language pack in ${file}`);
};
exports.ready = ready;
