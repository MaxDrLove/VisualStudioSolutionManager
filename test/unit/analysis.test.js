// Unit tests of the "analysis" feature area's pure modules: EditorConfig line model and edits, globs and analyzer
// severities, naming styles, the .editorconfig templates and rule set (.ruleset) edits.
const assert = require('node:assert/strict');
const test = require('node:test');
const ec = require('../../out/core/EditorConfig');
const { editorConfigTemplate, ownLineEndings, styleOptions } = require('../../out/core/CodeStyle');
const rs = require('../../out/core/RuleSet');

const sample = [
  '# Top comment',
  'root = true',
  '',
  '[*]',
  'indent_style = space # keep',
  'unknown_key = 42',
  '',
  '; C# files',
  '[*.cs]',
  'indent_size = 4',
  'dotnet_diagnostic.CA1822.severity = warning',
  '',
  '[*.{json,xml}]',
  'indent_size = 2',
  ''
].join('\r\n');

test('parses sections and properties, round-trips the text', () => {
  const document = ec.parseConfig(sample);
  assert.deepEqual(document.sections.map(s => s.name), [null, '*', '*.cs', '*.{json,xml}']);
  assert.equal(ec.sectionValue(document.sections[0], 'root'), 'true');
  assert.equal(ec.sectionValue(document.sections[1], 'indent_style'), 'space');
  assert.equal(ec.sectionValue(document.sections[2], 'DOTNET_DIAGNOSTIC.ca1822.severity'), 'warning');
  assert.equal(ec.serializeConfig(document), sample);
  assert.equal(ec.serializeConfig(ec.parseConfig('a = b')), 'a = b');
});

test('setConfigValue keeps comments, order, unknown keys and line endings', () => {
  let text = ec.setConfigValue(sample, 1, 'indent_style', 'tab');
  assert.ok(text.includes('indent_style = tab # keep\r\nunknown_key = 42\r\n'));
  text = ec.setConfigValue(text, 2, 'tab_width', '4');
  assert.ok(text.includes('dotnet_diagnostic.CA1822.severity = warning\r\ntab_width = 4\r\n\r\n[*.{json,xml}]'));
  text = ec.setConfigValue(text, 2, 'indent_size', null);
  assert.ok(!text.includes('indent_size = 4'));
  assert.ok(text.includes('; C# files\r\n[*.cs]\r\ndotnet_diagnostic'));
  // New key in an empty preamble goes before the first section, separated by a blank line.
  assert.equal(ec.setConfigValue('[*]\nx = 1\n', 0, 'root', 'true'), 'root = true\n\n[*]\nx = 1\n');
  assert.equal(ec.setConfigValue('', 0, 'is_global', 'true'), 'is_global = true\n');
});

test('adds, renames and removes sections with their comments', () => {
  const added = ec.addConfigSection(sample, '*.vb');
  assert.equal(added.index, 4);
  assert.ok(added.text.endsWith('indent_size = 2\r\n\r\n[*.vb]\r\n'));
  const renamed = ec.renameConfigSection(sample, 2, '*.{cs,vb}');
  assert.ok(renamed.includes('; C# files\r\n[*.{cs,vb}]\r\nindent_size = 4'));
  const removed = ec.removeConfigSection(sample, 2);
  assert.equal(removed, sample.replace('; C# files\r\n[*.cs]\r\nindent_size = 4\r\ndotnet_diagnostic.CA1822.severity = warning\r\n\r\n', ''));
});

test('globs match like EditorConfig', () => {
  assert.ok(ec.globMatches('*.cs', 'src/Program.cs'));
  assert.ok(ec.globMatches('*.{cs,vb}', 'Module.vb'));
  assert.ok(!ec.globMatches('*.{cs,vb}', 'readme.txt'));
  assert.ok(ec.globMatches('*', 'Program.cs'));
  assert.ok(ec.globMatches('src/**/*.cs', 'src/a/b/C.cs'));
  assert.ok(!ec.globMatches('src/*.cs', 'other/C.cs'));
  assert.ok(ec.globMatches('[Pp]rogram.cs', 'program.cs'));
  assert.ok(ec.globMatches('file{1..3}.cs', 'file2.cs'));
});

test('analyzer severities go to the right section or file kind', () => {
  assert.equal(ec.configuredValue(sample, 'C:/s/.editorconfig', 'cs', 'indent_size'), '4');
  assert.equal(ec.configuredSeverities(sample, 'C:/s/.editorconfig', 'cs').CA1822, 'warning');
  // Existing key: changed in place.
  let text = ec.setSourceValue(sample, 'C:/s/.editorconfig', 'cs', ec.severityKey('CA1822'), 'error');
  assert.ok(text.includes('dotnet_diagnostic.CA1822.severity = error'));
  // New key: the C# section (not [*]).
  text = ec.setSourceValue(sample, 'C:/s/.editorconfig', 'cs', ec.severityKey('CA2000'), 'none');
  assert.ok(text.includes('dotnet_diagnostic.CA1822.severity = warning\r\ndotnet_diagnostic.CA2000.severity = none'));
  // Visual Basic: no specific section, one is added.
  text = ec.setSourceValue(sample, 'C:/s/.editorconfig', 'vb', ec.severityKey('CA2000'), 'error');
  assert.ok(text.endsWith('[*.vb]\r\ndotnet_diagnostic.CA2000.severity = error\r\n'));
  // Removal clears every matching section.
  text = ec.setSourceValue(sample, 'C:/s/.editorconfig', 'cs', ec.severityKey('CA1822'), null);
  assert.ok(!text.includes('CA1822'));
  // Global configs use their global section.
  const global = 'is_global = true\n\n[*.cs]\nfoo = bar\n';
  assert.ok(ec.isGlobalConfig(global, 'C:/s/team.globalconfig'));
  assert.ok(ec.isGlobalConfig('', 'C:/s/.globalconfig'));
  assert.equal(ec.setSourceValue(global, 'C:/s/team.globalconfig', 'cs', ec.severityKey('CA1822'), 'error'),
    'is_global = true\ndotnet_diagnostic.CA1822.severity = error\n\n[*.cs]\nfoo = bar\n');
});

test('code style values and naming styles', () => {
  assert.deepEqual(ec.splitOption('true:warning'), { value: 'true', severity: 'warning' });
  assert.deepEqual(ec.splitOption('public,private'), { value: 'public,private', severity: null });
  assert.equal(ec.joinOption('false', 'silent'), 'false:silent');
  assert.equal(ec.joinOption('', 'silent'), null);
  const template = editorConfigTemplate('dotnet', 'cs', true, '\n');
  const document = ec.parseConfig(template);
  assert.equal(document.sections[1].name, '*.cs');
  assert.equal(ec.sectionValue(document.sections[0], 'root'), 'true');
  assert.equal(ec.sectionValue(document.sections[1], 'csharp_style_var_elsewhere'), 'false:silent');
  const naming = ec.namingModel(document.sections[1]);
  assert.deepEqual(naming.rules.map(r => r.name), ['interface_should_be_begins_with_i', 'types_should_be_pascal_case', 'non_field_members_should_be_pascal_case']);
  assert.deepEqual(naming.rules[0], { name: 'interface_should_be_begins_with_i', severity: 'suggestion', symbols: 'interface', style: 'begins_with_i', priority: null });
  assert.equal(naming.symbols.find(s => s.name === 'types').kinds, 'class, struct, interface, enum');
  assert.equal(naming.styles.find(s => s.name === 'begins_with_i').prefix, 'I');
  // Every catalog option of the language is written once.
  const keys = document.sections[1].properties.map(p => p.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(styleOptions().filter(o => o.language !== 'vb').every(o => keys.includes(o.key)));
  assert.ok(!keys.includes('visual_basic_style_prefer_isnot_expression'));
  assert.equal(editorConfigTemplate('empty', 'cs', false, '\n'), '[*]\n');
  const vb = ec.parseConfig(editorConfigTemplate('dotnet', 'vb', false, '\n'));
  assert.equal(vb.sections[1].name, '*.vb');
  assert.equal(ec.sectionValue(vb.sections[1], 'visual_basic_style_prefer_isnot_expression'), 'true:suggestion');
  const removed = ec.removeConfigKeys(template, 1, key => key.startsWith(ec.namingPrefix('rule', 'types_should_be_pascal_case')));
  assert.equal(ec.namingModel(ec.parseConfig(removed).sections[1]).rules.length, 2);
});

test('Code Cleanup: the lines dotnet format rewrites with the system line ending get the one of their file back', () => {
  // A CRLF file formatted on Linux or macOS (the rewritten lines end with LF); UTF-8 bytes and the BOM are kept.
  const crlf = Buffer.from('\uFEFFnamespace Données\r\n{\n  class A { }\n}\r\n', 'utf8');
  assert.equal(ownLineEndings(crlf, '\n').toString('utf8'), '\uFEFFnamespace Données\r\n{\r\n  class A { }\r\n}\r\n');
  // An LF file formatted on Windows.
  assert.equal(ownLineEndings(Buffer.from('a\nb\r\nc\n'), '\r\n').toString(), 'a\nb\nc\n');
  // Uniform line endings (end_of_line set, or nothing rewritten) and UTF-16 files are left alone.
  assert.equal(ownLineEndings(Buffer.from('a\r\nb\r\n'), '\n'), undefined);
  assert.equal(ownLineEndings(Buffer.from('a\nb\n'), '\r\n'), undefined);
  assert.equal(ownLineEndings(Buffer.from('\uFEFFa\r\nb\n', 'utf16le'), '\n'), undefined);
});

const ruleSet = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<RuleSet Name="Team &amp; rules" Description="Old" ToolsVersion="17.0">',
  '  <!-- comment kept -->',
  '  <Include Path="base.ruleset" Action="Default" />',
  '  <Rules AnalyzerId="Microsoft.CodeAnalysis.NetAnalyzers" RuleNamespace="Microsoft.CodeAnalysis.NetAnalyzers">',
  '    <Rule Id="CA1822" Action="Warning" />',
  '    <Rule Id="CA2000" Action="None" />',
  '  </Rules>',
  '</RuleSet>',
  ''
].join('\r\n');

test('parses a rule set', () => {
  const model = rs.parseRuleSet(ruleSet);
  assert.equal(model.name, 'Team & rules');
  assert.deepEqual(model.includes, [{ path: 'base.ruleset', action: 'Default' }]);
  assert.deepEqual(model.rules.map(r => `${r.analyzerId}:${r.id}:${r.action}`),
    ['Microsoft.CodeAnalysis.NetAnalyzers:CA1822:Warning', 'Microsoft.CodeAnalysis.NetAnalyzers:CA2000:None']);
  assert.equal(rs.actionSeverity('Info'), 'suggestion');
  assert.equal(rs.actionSeverity('Hidden'), 'silent');
});

test('edits rule actions, groups, includes and attributes in place', () => {
  const id = 'Microsoft.CodeAnalysis.NetAnalyzers';
  let text = rs.setRuleAction(ruleSet, id, id, 'CA1822', 'Error');
  assert.equal(text, ruleSet.replace('"CA1822" Action="Warning"', '"CA1822" Action="Error"'));
  text = rs.setRuleAction(ruleSet, id, id, 'CA1825', 'Info');
  assert.ok(text.includes('    <Rule Id="CA1822" Action="Warning" />\r\n    <Rule Id="CA1825" Action="Info" />\r\n    <Rule Id="CA2000" Action="None" />'));
  text = rs.setRuleAction(ruleSet, id, id, 'CA2000', null);
  assert.ok(!text.includes('CA2000') && text.includes('<Rule Id="CA1822" Action="Warning" />\r\n  </Rules>'));
  text = rs.setRuleAction(text, id, id, 'CA1822', null);
  assert.ok(!text.includes('<Rules'), text);
  assert.ok(text.includes('<!-- comment kept -->'));
  text = rs.setRuleAction(ruleSet, 'Other.Analyzers', 'Other.Analyzers', 'OA0001', 'Error');
  assert.ok(text.includes('  </Rules>\r\n  <Rules AnalyzerId="Other.Analyzers" RuleNamespace="Other.Analyzers">\r\n    <Rule Id="OA0001" Action="Error" />\r\n  </Rules>\r\n</RuleSet>'));
  assert.equal(rs.parseRuleSet(text).rules.length, 3);
  text = rs.setRuleSetAttribute(ruleSet, 'Description', 'New <one>');
  assert.equal(rs.parseRuleSet(text).description, 'New <one>');
  assert.ok(text.includes('Description="New &lt;one&gt;"'));
  text = rs.setInclude(ruleSet, 'other.ruleset', 'Warning');
  assert.ok(text.includes('<Include Path="base.ruleset" Action="Default" />\r\n  <Include Path="other.ruleset" Action="Warning" />'));
  text = rs.setInclude(text, 'base.ruleset', null);
  assert.deepEqual(rs.parseRuleSet(text).includes, [{ path: 'other.ruleset', action: 'Warning' }]);
  text = rs.setIncludeAll(ruleSet, 'Warning');
  assert.equal(rs.parseRuleSet(text).includeAll, 'Warning');
  // A new rule set gets its first group inside the root element.
  text = rs.setRuleAction(rs.newRuleSet('New', '', '\n'), id, id, 'CA1822', 'Error');
  assert.equal(text, `<?xml version="1.0" encoding="utf-8"?>\n<RuleSet Name="New" Description="" ToolsVersion="17.0">\n  <Rules AnalyzerId="${id}" RuleNamespace="${id}">\n    <Rule Id="CA1822" Action="Error" />\n  </Rules>\n</RuleSet>\n`);
  assert.throws(() => rs.parseRuleSet('<RuleSet><Rules></RuleSet>'));
});
