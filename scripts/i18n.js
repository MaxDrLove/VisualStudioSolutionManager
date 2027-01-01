// Internationalization (i18n) tooling.
// - Extracts every translatable message: l10n.t('...') calls (VS Code's API) in src/**/*.ts and L.T("...") calls in
//   core/*.cs.
// - Writes the English bundle i18n/bundle.l10n.json (message -> message) that VS Code and the .NET helper share. The
//   bundle file names are the ones VS Code requires; package.json points to the folder ("l10n": "./i18n").
// - Checks the translations (i18n/bundle.l10n.<language>.json and package.nls.<language>.json) for missing or
//   obsolete keys and for {0}-style placeholders that do not match the English text.
// Usage: npm run i18n            (export + check, exit code 1 when something is wrong)
//        node scripts/i18n.js --check   (check only, nothing is written)
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
// The G7 languages besides English (the source language): French, German, Italian, Japanese.
const languages = ['fr', 'de', 'it', 'ja'];
const bundleFile = path.join(root, 'i18n', 'bundle.l10n.json');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const relative = file => path.relative(root, file).replace(/\\/g, '/');

function files(directory, extension) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return ['bin', 'obj', 'node_modules'].includes(entry.name) ? [] : files(full, extension);
    return entry.name.endsWith(extension) ? [full] : [];
  });
}

// TypeScript: walks the AST so that escapes, quotes and template literals are handled exactly like the compiler does.
function extractTypeScript(file, messages, errors) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const visit = node => {
    if (ts.isCallExpression(node) && /^(vscode\.)?l10n\.t$/.test(node.expression.getText(source))) {
      const [first] = node.arguments;
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) messages.push({ message: first.text, where: `${relative(file)}:${line}` });
      else errors.push(`${relative(file)}:${line}: the first argument of l10n.t must be a string literal (use {0} placeholders).`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

// C#: L.T("...") with a regular string literal; interpolated, verbatim, raw and concatenated strings cannot be extracted.
function extractCSharp(file, messages, errors) {
  const text = fs.readFileSync(file, 'utf8');
  const lineOf = index => text.slice(0, index).split('\n').length;
  for (const match of text.matchAll(/\bL\.T\(\s*([@$]*)("(?:[^"\\\r\n]|\\.)*")(\s*\+)?/g)) {
    const where = `${relative(file)}:${lineOf(match.index)}`;
    if (match[1] || match[3] || match[2] === '""' && text.startsWith('"""', match.index + match[0].indexOf('"'))) {
      errors.push(`${where}: L.T needs one plain string literal (no $, @, raw string or concatenation; use {0} placeholders).`);
      continue;
    }
    const message = match[2].slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, escape) =>
      escape.length === 5 ? String.fromCharCode(parseInt(escape.slice(1), 16)) : ({ n: '\n', r: '\r', t: '\t', '0': '\0' })[escape] ?? escape);
    messages.push({ message, where });
  }
  for (const match of text.matchAll(/\bL\.T\(\s*(?!["@$])/g))
    errors.push(`${relative(file)}:${lineOf(match.index)}: the first argument of L.T must be a string literal.`);
}

function extract() {
  const messages = [];
  const errors = [];
  for (const file of files(path.join(root, 'src'), '.ts')) extractTypeScript(file, messages, errors);
  for (const file of files(path.join(root, 'core'), '.cs')) extractCSharp(file, messages, errors);
  const bundle = {};
  for (const { message } of messages) bundle[message] = message;
  return { bundle, messages, errors };
}

const placeholders = text => [...text.matchAll(/\{(\d+)\}/g)].map(m => m[1]).sort().join(',');

// Compares a translation with its English source: every key present, no obsolete key, same placeholders, not empty.
function compare(english, translated, label) {
  const problems = [];
  for (const key of Object.keys(english)) {
    if (!(key in translated)) problems.push(`${label}: missing "${key}"`);
    else if (typeof translated[key] !== 'string' || !translated[key].trim()) problems.push(`${label}: empty translation for "${key}"`);
    else if (placeholders(english[key]) !== placeholders(translated[key])) problems.push(`${label}: placeholders differ for "${key}"`);
  }
  for (const key of Object.keys(translated)) if (!(key in english)) problems.push(`${label}: obsolete key "${key}"`);
  return problems;
}

function check(bundle = extract().bundle) {
  const problems = [];
  const current = fs.existsSync(bundleFile) ? readJson(bundleFile) : {};
  if (JSON.stringify(Object.keys(current).sort()) !== JSON.stringify(Object.keys(bundle).sort()))
    problems.push('i18n/bundle.l10n.json is out of date: run npm run i18n.');
  const nls = readJson(path.join(root, 'package.nls.json'));
  const manifest = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  for (const [, key] of manifest.matchAll(/"%([^%"]+)%"/g)) if (!(key in nls)) problems.push(`package.json: %${key}% is not in package.nls.json`);
  for (const language of languages) {
    const messages = path.join(root, 'i18n', `bundle.l10n.${language}.json`);
    const contributions = path.join(root, `package.nls.${language}.json`);
    for (const [file, english] of [[messages, bundle], [contributions, nls]]) {
      if (!fs.existsSync(file)) problems.push(`${relative(file)} is missing`);
      else problems.push(...compare(english, readJson(file), relative(file)));
    }
  }
  return problems;
}

module.exports = { languages, extract, check, compare, placeholders };

if (require.main === module) {
  const { bundle, messages, errors } = extract();
  if (!process.argv.includes('--check')) {
    fs.mkdirSync(path.dirname(bundleFile), { recursive: true });
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + '\n');
  }
  const problems = [...errors, ...check(bundle)];
  console.log(`${Object.keys(bundle).length} messages (${messages.length} calls), ${languages.length} languages: ${languages.join(', ')}`);
  for (const problem of problems.slice(0, 50)) console.log(`  ${problem}`);
  if (problems.length > 50) console.log(`  ... and ${problems.length - 50} more`);
  process.exitCode = problems.length ? 1 : 0;
}
