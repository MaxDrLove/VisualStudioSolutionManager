// EditorConfig and global analyzer config files (.editorconfig, .globalconfig): a line model that keeps comments,
// unknown keys, their order and the line endings, and minimal edits (one line changed, inserted or removed).
// Parsing follows Roslyn's AnalyzerConfig: "[glob]" section headers, "key = value" or "key: value" properties,
// "#" and ";" comments. The preamble before the first header is section 0 (the global section of global configs).
import * as path from 'node:path';

export interface ConfigProperty {
  key: string;
  value: string;
  line: number;
}

export interface ConfigSection {
  /** Glob between the brackets; null for the preamble. */
  name: string | null;
  /** Line of the header, -1 for the preamble. */
  header: number;
  /** Last line of the section (inclusive); header - 1... for an empty preamble. */
  end: number;
  properties: ConfigProperty[];
}

export interface ConfigDocument {
  lines: string[];
  eol: string;
  finalNewline: boolean;
  sections: ConfigSection[];
}

const headerPattern = /^\s*\[((?:[^#;]|\\#|\\;)+)\]\s*(?:[#;].*)?$/;
const propertyPattern = /^(\s*([\w.\-]+)\s*[=:]\s*)(.*?)(\s*(?:[#;].*)?)$/;
const commentPattern = /^\s*[#;]/;

export function parseConfig(text: string): ConfigDocument {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const finalNewline = lines.length > 1 && lines[lines.length - 1] === '';
  if (finalNewline || lines.length === 1 && lines[0] === '') lines.pop();
  const sections: ConfigSection[] = [{ name: null, header: -1, end: -1, properties: [] }];
  lines.forEach((line, index) => {
    const current = sections[sections.length - 1];
    if (commentPattern.test(line) || !line.trim()) {
      current.end = index;
      return;
    }
    const header = headerPattern.exec(line);
    if (header) {
      sections.push({ name: header[1].trim(), header: index, end: index, properties: [] });
      return;
    }
    const property = propertyPattern.exec(line);
    if (property) current.properties.push({ key: property[2], value: property[3], line: index });
    current.end = index;
  });
  return { lines, eol, finalNewline, sections };
}

export function serializeConfig(document: ConfigDocument): string {
  return document.lines.join(document.eol) + (document.finalNewline && document.lines.length ? document.eol : '');
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Last value of a key in a section (later definitions win), or undefined. */
export function sectionValue(section: ConfigSection, key: string): string | undefined {
  for (let i = section.properties.length - 1; i >= 0; i--) if (same(section.properties[i].key, key)) return section.properties[i].value;
  return undefined;
}

/**
 * Sets (value) or removes (null) a key in section `index`: an existing line keeps its spelling, separator and trailing
 * comment; a new line goes after the section's last property (or its header).
 */
export function setConfigValue(text: string, index: number, key: string, value: string | null): string {
  const document = parseConfig(text);
  const section = document.sections[index];
  if (!section) throw new Error(`Section ${index} does not exist.`);
  const matches = section.properties.filter(p => same(p.key, key));
  if (value === null) {
    for (const property of matches.reverse()) document.lines.splice(property.line, 1);
    return serializeConfig(document);
  }
  const last = matches[matches.length - 1];
  if (last) {
    const parts = propertyPattern.exec(document.lines[last.line])!;
    document.lines[last.line] = parts[1] + value + parts[4];
    return serializeConfig(document);
  }
  let at: number;
  if (section.properties.length) at = section.properties[section.properties.length - 1].line + 1;
  else if (section.header >= 0) at = section.header + 1;
  else {
    // Empty preamble: after its leading comments, before the blank lines that precede the first section.
    at = section.end + 1;
    while (at > 0 && !document.lines[at - 1].trim()) at--;
  }
  const insert = [`${key} = ${value}`];
  if (index === 0 && document.lines[at] !== undefined && headerPattern.test(document.lines[at])) insert.push('');
  document.lines.splice(at, 0, ...insert);
  document.finalNewline = document.finalNewline || document.lines.length === insert.length;
  return serializeConfig(document);
}

/** Applies several setConfigValue changes to one section. */
export function setConfigValues(text: string, index: number, values: [string, string | null][]): string {
  return values.reduce((current, [key, value]) => setConfigValue(current, index, key, value), text);
}

/** Removes every key of a section accepted by `predicate` (e.g. all the keys of a naming rule). */
export function removeConfigKeys(text: string, index: number, predicate: (key: string) => boolean): string {
  const document = parseConfig(text);
  const section = document.sections[index];
  if (!section) throw new Error(`Section ${index} does not exist.`);
  for (const property of [...section.properties].reverse()) if (predicate(property.key)) document.lines.splice(property.line, 1);
  return serializeConfig(document);
}

/** Appends a "[glob]" section, separated by a blank line. Returns the text and the new section index. */
export function addConfigSection(text: string, name: string): { text: string; index: number } {
  const document = parseConfig(text);
  if (document.lines.length && document.lines[document.lines.length - 1].trim()) document.lines.push('');
  document.lines.push(`[${name}]`);
  document.finalNewline = true;
  return { text: serializeConfig(document), index: document.sections.length };
}

/** Renames section `index` (header glob only: indentation and trailing comment are kept). */
export function renameConfigSection(text: string, index: number, name: string): string {
  const document = parseConfig(text);
  const section = document.sections[index];
  if (!section || section.header < 0) throw new Error(`Section ${index} cannot be renamed.`);
  const line = document.lines[section.header];
  const open = line.indexOf('[');
  const close = line.lastIndexOf(']');
  document.lines[section.header] = line.slice(0, open + 1) + name + line.slice(close);
  return serializeConfig(document);
}

/** Removes section `index` with the comment lines right above its header and one surrounding blank line. */
export function removeConfigSection(text: string, index: number): string {
  const document = parseConfig(text);
  const section = document.sections[index];
  if (!section || section.header < 0) throw new Error(`Section ${index} cannot be removed.`);
  let start = section.header;
  while (start > 0 && commentPattern.test(document.lines[start - 1])) start--;
  let end = section.end;
  while (end > section.header && !document.lines[end].trim()) end--;
  if (start > 0 && !document.lines[start - 1].trim() && (end + 1 >= document.lines.length || !document.lines[end + 1].trim())) start--;
  document.lines.splice(start, end - start + 1);
  return serializeConfig(document);
}

// ---- Globs and analyzer severities ---------------------------------------------------------------------------------

/** Regular expression of an EditorConfig glob (`*`, `**`, `?`, `[...]`, `[!...]`, `{a,b}`, `{1..9}`). */
export function globToRegExp(glob: string): RegExp {
  let pattern = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '\\' && i + 1 < glob.length) pattern += escape(glob[++i]);
    else if (c === '*') {
      if (glob[i + 1] === '*') {
        pattern += '.*';
        i++;
      } else pattern += '[^/]*';
    } else if (c === '?') pattern += '[^/]';
    else if (c === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close < 0) pattern += '\\[';
      else {
        const body = glob.slice(i + 1, close);
        pattern += body.startsWith('!') ? `[^${body.slice(1).replace(/[\\\]]/g, '\\$&')}]` : `[${body.replace(/[\\\]]/g, '\\$&')}]`;
        i = close;
      }
    } else if (c === '{') {
      const close = glob.indexOf('}', i + 1);
      const range = close > 0 ? /^(-?\d+)\.\.(-?\d+)$/.exec(glob.slice(i + 1, close)) : null;
      if (range) {
        pattern += '(-?\\d+)';
        i = close;
      } else if (close > 0) {
        pattern += '(?:';
        depth++;
      } else pattern += '\\{';
    } else if (c === ',' && depth) pattern += '|';
    else if (c === '}' && depth) {
      pattern += ')';
      depth--;
    } else pattern += escape(c);
  }
  pattern += ')'.repeat(depth);
  // Globs without "/" match the file name in any folder.
  return new RegExp(glob.includes('/') ? `^/?${pattern.replace(/^\\\//, '')}$` : `(^|/)${pattern}$`);
}

const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Whether a section glob applies to `relative` (path from the config file's folder, "/" separators). */
export function globMatches(glob: string, relative: string): boolean {
  try {
    return globToRegExp(glob).test(relative.replace(/\\/g, '/'));
  } catch {
    return false;
  }
}

/** Global analyzer configs: files named .globalconfig, or any config whose preamble sets is_global = true. */
export function isGlobalConfig(text: string, file: string): boolean {
  if (path.basename(file).toLowerCase() === '.globalconfig') return true;
  return sectionValue(parseConfig(text).sections[0], 'is_global')?.toLowerCase() === 'true';
}

export const severityKey = (id: string) => `dotnet_diagnostic.${id}.severity`;
export const severities = ['error', 'warning', 'suggestion', 'silent', 'none', 'default'];

const sample = (language: string) => language === 'vb' ? 'Class1.vb' : 'Class1.cs';

/** Sections (indexes) of an .editorconfig that apply to the source files of a language. */
function sourceSections(document: ConfigDocument, language: string): number[] {
  return document.sections.map((s, i) => i).filter(i => i > 0 && globMatches(document.sections[i].name!, sample(language)));
}

/**
 * Value of a key for the source files of a language: the global section of a global config, otherwise the last value
 * among the .editorconfig sections matching a source file (later sections win).
 */
export function configuredValue(text: string, file: string, language: string, key: string): string | undefined {
  const document = parseConfig(text);
  if (isGlobalConfig(text, file)) return sectionValue(document.sections[0], key);
  let value: string | undefined;
  for (const index of sourceSections(document, language)) value = sectionValue(document.sections[index], key) ?? value;
  return value;
}

/**
 * Section where a key for the source files of a language is written: the global section of a global config;
 * otherwise the last matching section that defines it, else the last section specific to source files (not matching
 * other files such as "[*]"). Undefined when a section must be added.
 */
export function targetSection(text: string, file: string, language: string, key: string): number | undefined {
  const document = parseConfig(text);
  if (isGlobalConfig(text, file)) return 0;
  const matching = sourceSections(document, language);
  const defining = matching.filter(i => sectionValue(document.sections[i], key) !== undefined);
  if (defining.length) return defining[defining.length - 1];
  const specific = matching.filter(i => !globMatches(document.sections[i].name!, 'readme.txt'));
  return specific.length ? specific[specific.length - 1] : undefined;
}

/**
 * Writes `key = value` (null removes it) for the source files of a language, like Visual Studio's "Set severity":
 * global configs get it in their global section, .editorconfig files in the section chosen by targetSection
 * (a "[*.cs]" / "[*.vb]" section is added when none applies). Removing clears every matching section.
 */
export function setSourceValue(text: string, file: string, language: string, key: string, value: string | null): string {
  if (value === null) {
    if (isGlobalConfig(text, file)) return setConfigValue(text, 0, key, null);
    let current = text;
    for (const index of sourceSections(parseConfig(text), language).reverse()) current = setConfigValue(current, index, key, null);
    return current;
  }
  let index = targetSection(text, file, language, key);
  let current = text;
  if (index === undefined) ({ text: current, index } = addConfigSection(text, language === 'vb' ? '*.vb' : '*.cs'));
  return setConfigValue(current, index, key, value);
}

/** Configured severities of diagnostic IDs (dotnet_diagnostic.<ID>.severity) for the source files of a language. */
export function configuredSeverities(text: string, file: string, language: string): Record<string, string> {
  const document = parseConfig(text);
  const indexes = isGlobalConfig(text, file) ? [0] : sourceSections(document, language);
  const result: Record<string, string> = {};
  for (const index of indexes) {
    for (const property of document.sections[index].properties) {
      const match = /^dotnet_diagnostic\.(.+)\.severity$/i.exec(property.key);
      if (match) result[match[1].toUpperCase()] = property.value.toLowerCase();
    }
  }
  return result;
}

/** Splits a code style value "true:warning" into its value and optional severity. */
export function splitOption(value: string | undefined): { value: string | null; severity: string | null } {
  if (value === undefined) return { value: null, severity: null };
  const index = value.lastIndexOf(':');
  if (index > 0 && severities.includes(value.slice(index + 1).trim().toLowerCase()))
    return { value: value.slice(0, index).trim(), severity: value.slice(index + 1).trim().toLowerCase() };
  return { value: value.trim(), severity: null };
}

export function joinOption(value: string | null, severity: string | null): string | null {
  if (value === null || value === '') return null;
  return severity ? `${value}:${severity}` : value;
}

// ---- Naming styles -------------------------------------------------------------------------------------------------

export interface NamingRule { name: string; symbols: string | null; style: string | null; severity: string | null; priority: string | null }
export interface NamingSymbols { name: string; kinds: string | null; accessibilities: string | null; modifiers: string | null }
export interface NamingStyle { name: string; capitalization: string | null; prefix: string | null; suffix: string | null; separator: string | null }
export interface NamingModel { rules: NamingRule[]; symbols: NamingSymbols[]; styles: NamingStyle[] }

export const namingRuleFields: Record<string, keyof NamingRule> = { symbols: 'symbols', style: 'style', severity: 'severity', priority: 'priority' };
export const namingSymbolsFields: Record<string, keyof NamingSymbols> = {
  applicable_kinds: 'kinds', applicable_accessibilities: 'accessibilities', required_modifiers: 'modifiers'
};
export const namingStyleFields: Record<string, keyof NamingStyle> = {
  capitalization: 'capitalization', required_prefix: 'prefix', required_suffix: 'suffix', word_separator: 'separator'
};

/** Naming rules, symbol specifications and naming styles of a section, in the order of their first key. */
export function namingModel(section: ConfigSection): NamingModel {
  const model: NamingModel = { rules: [], symbols: [], styles: [] };
  const entry = <T extends { name: string }>(list: T[], name: string, create: () => T) => {
    let found = list.find(e => e.name === name);
    if (!found) list.push(found = create());
    return found;
  };
  for (const { key, value } of section.properties) {
    let match = /^dotnet_naming_rule\.(.+)\.(symbols|style|severity|priority)$/i.exec(key);
    if (match) {
      const rule = entry(model.rules, match[1], () => ({ name: match![1], symbols: null, style: null, severity: null, priority: null }));
      (rule as unknown as Record<string, string>)[namingRuleFields[match[2].toLowerCase()]] = value;
      continue;
    }
    match = /^dotnet_naming_symbols\.(.+)\.(applicable_kinds|applicable_accessibilities|required_modifiers)$/i.exec(key);
    if (match) {
      const symbols = entry(model.symbols, match[1], () => ({ name: match![1], kinds: null, accessibilities: null, modifiers: null }));
      (symbols as unknown as Record<string, string>)[namingSymbolsFields[match[2].toLowerCase()]] = value;
      continue;
    }
    match = /^dotnet_naming_style\.(.+)\.(capitalization|required_prefix|required_suffix|word_separator)$/i.exec(key);
    if (match) {
      const style = entry(model.styles, match[1], () => ({ name: match![1], capitalization: null, prefix: null, suffix: null, separator: null }));
      (style as unknown as Record<string, string>)[namingStyleFields[match[2].toLowerCase()]] = value;
    }
  }
  return model;
}

/** Key prefix of a naming element: dotnet_naming_rule.<name>. / dotnet_naming_symbols.<name>. / dotnet_naming_style.<name>. */
export function namingPrefix(kind: 'rule' | 'symbols' | 'style', name: string): string {
  return `dotnet_naming_${kind}.${name}.`;
}
