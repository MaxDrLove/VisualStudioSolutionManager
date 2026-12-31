// Code analysis rule sets (.ruleset): a small XML scanner that locates the elements of the file and minimal text
// edits (attributes, rules, includes) that keep the rest of the file (comments, formatting, unknown elements) as is.
// <RuleSet Name Description ToolsVersion> <Include Path Action/> <IncludeAll Action/>
//   <Rules AnalyzerId RuleNamespace> <Rule Id Action/> </Rules> </RuleSet>

export const ruleActions = ['None', 'Hidden', 'Info', 'Warning', 'Error', 'Default'];

/** EditorConfig severity of a rule set action (dotnet_diagnostic.<ID>.severity). */
export function actionSeverity(action: string): string {
  switch (action.toLowerCase()) {
    case 'error': return 'error';
    case 'warning': return 'warning';
    case 'info': return 'suggestion';
    case 'hidden': return 'silent';
    case 'none': return 'none';
    default: return 'default';
  }
}

interface XmlAttribute { name: string; value: string; start: number; end: number; valueStart: number; valueEnd: number }

export interface XmlElement {
  name: string;
  attributes: XmlAttribute[];
  /** Start of "<name" and end of the start tag (after ">"). */
  start: number;
  tagEnd: number;
  /** End of the element (after "/>" or the end tag) and start of its end tag (= tagEnd when self-closing). */
  end: number;
  closeStart: number;
  selfClosing: boolean;
  children: XmlElement[];
}

const tagPattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<(\/?)([\w:.\-]+)((?:\s+[\w:.\-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const attributePattern = /([\w:.\-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

export function unescapeXml(value: string): string {
  return value.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (match, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'amp': return '&';
      default: return String.fromCodePoint(entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10));
    }
  });
}

export const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Parses the elements of an XML document (no validation; throws on unbalanced tags). Returns the root element. */
export function parseXml(text: string): XmlElement {
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  for (const match of text.matchAll(tagPattern)) {
    if (match[2] === undefined) continue;
    const start = match.index!;
    const tagEnd = start + match[0].length;
    if (match[1]) {
      const open = stack.pop();
      if (!open || open.name !== match[2]) throw new Error(`Unexpected </${match[2]}> at offset ${start}.`);
      open.closeStart = start;
      open.end = tagEnd;
      continue;
    }
    const attributes: XmlAttribute[] = [];
    const offset = start + 1 + match[2].length;
    for (const attribute of match[3].matchAll(attributePattern)) {
      const raw = attribute[3] ?? attribute[4];
      const attributeStart = offset + attribute.index!;
      const valueStart = attributeStart + attribute[0].length - raw.length - 1;
      attributes.push({ name: attribute[1], value: unescapeXml(raw), start: attributeStart, end: attributeStart + attribute[0].length, valueStart, valueEnd: valueStart + raw.length });
    }
    const element: XmlElement = { name: match[2], attributes, start, tagEnd, end: tagEnd, closeStart: tagEnd, selfClosing: !!match[4], children: [] };
    if (stack.length) stack[stack.length - 1].children.push(element);
    else if (!root) root = element;
    if (!element.selfClosing) stack.push(element);
  }
  if (stack.length) throw new Error(`Missing </${stack[stack.length - 1].name}>.`);
  if (!root) throw new Error('The file has no root element.');
  return root;
}

export const attribute = (element: XmlElement, name: string) => element.attributes.find(a => a.name.toLowerCase() === name.toLowerCase())?.value;

export interface RuleSetRule { analyzerId: string; ruleNamespace: string; id: string; action: string }
export interface RuleSetInclude { path: string; action: string }

export interface RuleSetModel {
  name: string;
  description: string;
  toolsVersion: string;
  includeAll: string | null;
  includes: RuleSetInclude[];
  rules: RuleSetRule[];
}

export function parseRuleSet(text: string): RuleSetModel {
  const root = parseXml(text);
  if (root.name !== 'RuleSet') throw new Error('The root element of a rule set must be <RuleSet>.');
  const model: RuleSetModel = {
    name: attribute(root, 'Name') ?? '', description: attribute(root, 'Description') ?? '', toolsVersion: attribute(root, 'ToolsVersion') ?? '',
    includeAll: null, includes: [], rules: []
  };
  for (const child of root.children) {
    if (child.name === 'IncludeAll') model.includeAll = attribute(child, 'Action') ?? 'Default';
    else if (child.name === 'Include') model.includes.push({ path: attribute(child, 'Path') ?? '', action: attribute(child, 'Action') ?? 'Default' });
    else if (child.name === 'Rules') {
      const analyzerId = attribute(child, 'AnalyzerId') ?? '';
      const ruleNamespace = attribute(child, 'RuleNamespace') ?? analyzerId;
      for (const rule of child.children) {
        if (rule.name === 'Rule') model.rules.push({ analyzerId, ruleNamespace, id: attribute(rule, 'Id') ?? '', action: attribute(rule, 'Action') ?? 'Default' });
      }
    }
  }
  return model;
}

// ---- Text edits ----

const eolOf = (text: string) => text.includes('\r\n') ? '\r\n' : '\n';

/** Indentation of the line where `offset` is. */
function indentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

/** Indentation unit of the file (from the first indented child of the root), two spaces by default. */
function indentUnit(text: string, root: XmlElement): string {
  const child = root.children[0];
  if (!child) return '  ';
  const indent = indentAt(text, child.start).slice(indentAt(text, root.start).length);
  return indent || '  ';
}

function setAttributeText(text: string, element: XmlElement, name: string, value: string | null): string {
  const existing = element.attributes.find(a => a.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    if (value === null) {
      let start = existing.start;
      while (start > element.start && /\s/.test(text[start - 1])) start--;
      return text.slice(0, start) + text.slice(existing.end);
    }
    return text.slice(0, existing.valueStart) + escapeXml(value) + text.slice(existing.valueEnd);
  }
  if (value === null) return text;
  const last = element.attributes[element.attributes.length - 1];
  const at = last ? last.end : element.start + 1 + element.name.length;
  return text.slice(0, at) + ` ${name}="${escapeXml(value)}"` + text.slice(at);
}

/** Removes an element and, when it was alone on its lines, its indentation and line break. */
function removeElement(text: string, element: XmlElement): string {
  let start = element.start;
  let end = element.end;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, start))) {
    const after = /^[ \t]*(\r?\n)?/.exec(text.slice(end))!;
    if (after[1] || end + after[0].length === text.length) {
      start = lineStart;
      end += after[0].length;
    }
  }
  return text.slice(0, start) + text.slice(end);
}

/** Inserts `lines` (already indented, without line breaks) as the last children of `parent`. */
function appendChildren(text: string, parent: XmlElement, lines: string[], before?: XmlElement): string {
  const eol = eolOf(text);
  if (before) {
    const indent = indentAt(text, before.start);
    const lineStart = text.lastIndexOf('\n', before.start - 1) + 1;
    return text.slice(0, lineStart) + lines.map(l => indent + l + eol).join('') + text.slice(lineStart);
  }
  const parentIndent = indentAt(text, parent.start);
  if (parent.selfClosing) {
    const open = text.slice(parent.start, parent.tagEnd).replace(/\s*\/>$/, '>');
    return text.slice(0, parent.start) + open + eol + lines.map(l => parentIndent + l + eol).join('') + parentIndent + `</${parent.name}>` + text.slice(parent.end);
  }
  const content = text.slice(parent.tagEnd, parent.closeStart);
  if (!content.trim()) {
    return text.slice(0, parent.tagEnd) + eol + lines.map(l => parentIndent + l + eol).join('') + parentIndent + text.slice(parent.closeStart);
  }
  // After the last child's line.
  const lineStart = text.lastIndexOf('\n', parent.closeStart - 1) + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, parent.closeStart))) {
    return text.slice(0, lineStart) + lines.map(l => parentIndent + l + eol).join('') + text.slice(lineStart);
  }
  return text.slice(0, parent.closeStart) + eol + lines.map(l => parentIndent + l + eol).join('') + parentIndent + text.slice(parent.closeStart);
}

function rootOf(text: string): XmlElement {
  const root = parseXml(text);
  if (root.name !== 'RuleSet') throw new Error('The root element of a rule set must be <RuleSet>.');
  return root;
}

/** Sets (or removes, with null) an attribute of <RuleSet> (Name, Description, ToolsVersion). */
export function setRuleSetAttribute(text: string, name: string, value: string | null): string {
  return setAttributeText(text, rootOf(text), name, value);
}

const sameId = (a: string | undefined, b: string) => (a ?? '').toLowerCase() === b.toLowerCase();

function findGroup(root: XmlElement, analyzerId: string, ruleNamespace: string): XmlElement | undefined {
  return root.children.find(c => c.name === 'Rules' && sameId(attribute(c, 'AnalyzerId'), analyzerId)
    && sameId(attribute(c, 'RuleNamespace') ?? attribute(c, 'AnalyzerId'), ruleNamespace));
}

/**
 * Sets the action of a rule (null removes the rule, and its <Rules> group when it becomes empty). A new rule is
 * inserted in its analyzer's group in ID order; a new group is added after the last one.
 */
export function setRuleAction(text: string, analyzerId: string, ruleNamespace: string, id: string, action: string | null): string {
  const root = rootOf(text);
  const unit = indentUnit(text, root);
  // The rule may be in any group: an ID is unique in a rule set.
  for (const group of root.children.filter(c => c.name === 'Rules')) {
    const rule = group.children.find(r => r.name === 'Rule' && sameId(attribute(r, 'Id'), id));
    if (!rule) continue;
    if (action !== null) return setAttributeText(text, rule, 'Action', action);
    const others = group.children.filter(r => r !== rule);
    return others.length ? removeElement(text, rule) : removeElement(text, group);
  }
  if (action === null) return text;
  const line = `<Rule Id="${escapeXml(id)}" Action="${escapeXml(action)}" />`;
  const group = findGroup(root, analyzerId, ruleNamespace);
  if (group) {
    const next = group.children.find(r => r.name === 'Rule' && (attribute(r, 'Id') ?? '').localeCompare(id, 'en', { numeric: true }) > 0);
    return appendChildren(text, group, [next ? line : unit + line], next);
  }
  const lines = [`<Rules AnalyzerId="${escapeXml(analyzerId)}" RuleNamespace="${escapeXml(ruleNamespace)}">`, unit + line, '</Rules>'];
  const groups = root.children.filter(c => c.name === 'Rules');
  const after = groups[groups.length - 1];
  if (after) {
    const eol = eolOf(text);
    const indent = indentAt(text, after.start);
    return text.slice(0, after.end) + eol + lines.map(l => indent + l).join(eol) + text.slice(after.end);
  }
  return appendChildren(text, root, lines.map(l => unit + l));
}

/** Adds an <Include Path Action/> (after the other includes), changes its action, or removes it (null). */
export function setInclude(text: string, includePath: string, action: string | null): string {
  const root = rootOf(text);
  const unit = indentUnit(text, root);
  const includes = root.children.filter(c => c.name === 'Include');
  const existing = includes.find(c => sameId(attribute(c, 'Path'), includePath));
  if (existing) return action === null ? removeElement(text, existing) : setAttributeText(text, existing, 'Action', action);
  if (action === null) return text;
  const line = `<Include Path="${escapeXml(includePath)}" Action="${escapeXml(action)}" />`;
  const last = includes[includes.length - 1];
  if (last) {
    const eol = eolOf(text);
    return text.slice(0, last.end) + eol + indentAt(text, last.start) + line + text.slice(last.end);
  }
  const first = root.children.find(c => c.name !== 'IncludeAll' && c.name !== 'Localization');
  return appendChildren(text, root, [first ? line : unit + line], first);
}

/** Sets the <IncludeAll Action/> element (null removes it). */
export function setIncludeAll(text: string, action: string | null): string {
  const root = rootOf(text);
  const existing = root.children.find(c => c.name === 'IncludeAll');
  if (existing) return action === null ? removeElement(text, existing) : setAttributeText(text, existing, 'Action', action);
  if (action === null) return text;
  const unit = indentUnit(text, root);
  const line = `<IncludeAll Action="${escapeXml(action)}" />`;
  const first = root.children[0];
  return appendChildren(text, root, [first ? line : unit + line], first);
}

/** Text of a new rule set file. */
export function newRuleSet(name: string, description = '', eol = '\r\n'): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<RuleSet Name="${escapeXml(name)}" Description="${escapeXml(description)}" ToolsVersion="17.0">`,
    '</RuleSet>', ''
  ].join(eol);
}
