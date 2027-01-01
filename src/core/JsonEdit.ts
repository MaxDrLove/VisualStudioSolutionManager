// Format-preserving JSON edits (launchSettings.json, appsettings.*.json, secrets.json, serviceDependencies.json):
// only the edited member changes; comments, indentation, line endings, BOM and the order of the other members are kept.
// Accepts JSON with comments and trailing commas, like Visual Studio and the .NET configuration providers.

export type JsonPath = (string | number)[];

interface Node {
  type: 'object' | 'array' | 'value';
  start: number;
  end: number;
  members: Member[];
  items: Node[];
}

interface Member {
  key: string;
  /** Offset of the key's opening quote. */
  start: number;
  value: Node;
}

class Parser {
  private index = 0;
  constructor(private readonly text: string) { }

  parse(): Node | undefined {
    this.skip();
    if (this.index >= this.text.length) return undefined;
    const node = this.value();
    this.skip();
    if (this.index < this.text.length) this.fail();
    return node;
  }

  private fail(): never {
    throw new SyntaxError(`Invalid JSON at offset ${this.index}.`);
  }

  // Whitespace and comments.
  private skip(): void {
    for (;;) {
      while (this.index < this.text.length && /[\s\uFEFF]/.test(this.text[this.index])) this.index++;
      if (this.text.startsWith('//', this.index)) {
        while (this.index < this.text.length && this.text[this.index] !== '\n') this.index++;
      } else if (this.text.startsWith('/*', this.index)) {
        const end = this.text.indexOf('*/', this.index + 2);
        if (end < 0) this.fail();
        this.index = end + 2;
      } else return;
    }
  }

  private string(): string {
    const start = this.index;
    if (this.text[this.index] !== '"') this.fail();
    for (this.index++; this.index < this.text.length; this.index++) {
      const char = this.text[this.index];
      if (char === '\\') this.index++;
      else if (char === '"') {
        this.index++;
        return JSON.parse(this.text.slice(start, this.index)) as string;
      }
    }
    return this.fail();
  }

  private value(): Node {
    const start = this.index;
    const char = this.text[this.index];
    if (char === '{') {
      const members: Member[] = [];
      this.index++;
      for (;;) {
        this.skip();
        if (this.text[this.index] === '}') break;
        const keyStart = this.index;
        const key = this.string();
        this.skip();
        if (this.text[this.index++] !== ':') this.fail();
        this.skip();
        members.push({ key, start: keyStart, value: this.value() });
        this.skip();
        if (this.text[this.index] === ',') this.index++;
        else if (this.text[this.index] !== '}') this.fail();
      }
      this.index++;
      return { type: 'object', start, end: this.index, members, items: [] };
    }
    if (char === '[') {
      const items: Node[] = [];
      this.index++;
      for (;;) {
        this.skip();
        if (this.text[this.index] === ']') break;
        items.push(this.value());
        this.skip();
        if (this.text[this.index] === ',') this.index++;
        else if (this.text[this.index] !== ']') this.fail();
      }
      this.index++;
      return { type: 'array', start, end: this.index, members: [], items };
    }
    if (char === '"') this.string();
    else {
      const match = /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(this.text.slice(this.index, this.index + 64));
      if (!match) this.fail();
      this.index += match[0].length;
    }
    return { type: 'value', start, end: this.index, members: [], items: [] };
  }
}

const eolOf = (text: string) => text.includes('\r\n') ? '\r\n' : '\n';

// Indentation unit of the document: a tab, or the smallest indentation of an indented line (2 spaces by default).
function unitOf(text: string): string {
  let smallest: string | undefined;
  for (const match of text.matchAll(/\n([ \t]+)\S/g)) {
    if (match[1].includes('\t')) return '\t';
    if (!smallest || match[1].length < smallest.length) smallest = match[1];
  }
  return smallest ?? '  ';
}

// Indentation of the line holding `offset`.
function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))![0];
}

// Offset of the line break before `offset` when only whitespace precedes it on its line, else `offset`.
function lineStart(text: string, offset: number): number {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*$/.test(text.slice(start, offset)) ? (start > 0 && text[start - 2] === '\r' ? start - 2 : start - 1) : offset;
}

function format(value: unknown, indent: string, unit: string, eol: string): string {
  return JSON.stringify(value, null, unit).split('\n').join(eol + indent);
}

/** Parses JSON with comments and trailing commas; undefined for an empty document. */
export function parseJson(text: string): unknown {
  const root = new Parser(text).parse();
  if (!root) return undefined;
  // Comments and trailing commas are dropped by re-serializing from the tree.
  const emit = (node: Node): string => {
    if (node.type === 'object') return `{${node.members.map(m => `${JSON.stringify(m.key)}:${emit(m.value)}`).join(',')}}`;
    if (node.type === 'array') return `[${node.items.map(emit).join(',')}]`;
    return text.slice(node.start, node.end);
  };
  return JSON.parse(emit(root));
}

/** Returns `text` with the value at `path` replaced, added (missing parent objects are created) or removed (undefined). */
export function setJsonValue(text: string, path: JsonPath, value: unknown): string {
  if (!path.length) throw new Error('An empty JSON path cannot be edited.');
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  let body = bom ? text.slice(1) : text;
  const eol = eolOf(body);
  const unit = unitOf(body);
  let root = new Parser(body).parse();
  if (!root) {
    if (value === undefined) return text;
    body = `{}${body.trim() ? '' : eol}`;
    root = new Parser(body).parse()!;
  }
  if (root.type !== 'object') throw new Error('The JSON document is not an object.');
  const replace = (start: number, end: number, insert: string) => bom + body.slice(0, start) + insert + body.slice(end);
  // Value of the remaining path segments, nested in new objects.
  const nest = (rest: JsonPath) => rest.reduceRight<unknown>((inner, key) => ({ [String(key)]: inner }), value);

  let node: Node = root;
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    const last = i === path.length - 1;
    if (node.type === 'array' && typeof key === 'number') {
      const item = node.items[key];
      if (!item) {
        if (value === undefined) return text;
        throw new Error(`No item ${key} in the JSON array.`);
      }
      if (last) {
        if (value !== undefined) return replace(item.start, item.end, format(value, lineIndent(body, item.start), unit, eol));
        return removeEntry(body, node, key, replace);
      }
      node = item;
      continue;
    }
    if (node.type !== 'object') {
      if (value === undefined) return text;
      return replace(node.start, node.end, format(nest(path.slice(i)), lineIndent(body, node.start), unit, eol));
    }
    const index = findLast(node.members, m => m.key === String(key));
    if (index < 0) {
      if (value === undefined) return text;
      return insertMember(body, node, String(key), nest(path.slice(i + 1)), unit, eol, replace);
    }
    const member = node.members[index];
    if (last) {
      if (value === undefined) return removeEntry(body, node, index, replace);
      return replace(member.value.start, member.value.end, format(value, lineIndent(body, member.start), unit, eol));
    }
    node = member.value;
  }
  return text;
}

function findLast<T>(list: T[], test: (entry: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i;
  return -1;
}

/** Returns `text` with `value` appended to the array at `path`, formatted like its last item; a missing array is created. */
export function appendJsonItem(text: string, path: JsonPath, value: unknown): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  const eol = eolOf(body);
  const unit = unitOf(body);
  let node = new Parser(body).parse();
  for (const key of path) {
    const next: Node | undefined = !node ? undefined : node.type === 'array' && typeof key === 'number' ? node.items[key]
      : node.type === 'object' ? node.members[findLast(node.members, m => m.key === String(key))]?.value : undefined;
    if (!next) return setJsonValue(text, path, [value]);
    node = next;
  }
  if (!node || node.type !== 'array') throw new Error(`${path.join('.')} is not a JSON array.`);
  const replace = (start: number, end: number, insert: string) => bom + body.slice(0, start) + insert + body.slice(end);
  const items = node.items;
  if (!items.length) {
    const indent = lineIndent(body, node.start);
    const inner = body.slice(node.start + 1, node.end - 1);
    const entry = format(value, indent + unit, unit, eol);
    if (!inner.trim()) return replace(node.start + 1, node.end - 1, `${eol}${indent}${unit}${entry}${eol}${indent}`);
    return replace(node.start + 1, node.start + 1, `${eol}${indent}${unit}${entry}`);
  }
  const last = items[items.length - 1];
  const indent = lineIndent(body, last.start);
  const entry = format(value, indent, unit, eol);
  let after = last.end;
  while (/[ \t]/.test(body[after] ?? '')) after++;
  const hasComma = body[after] === ',';
  // Items on one line (["a", "b"]) stay on one line; otherwise the new item gets its own line after the last one.
  if (lineStart(body, last.start) === last.start) return replace(last.end, hasComma ? after + 1 : last.end, `, ${entry}${hasComma ? ',' : ''}`);
  let end = hasComma ? after + 1 : last.end;
  const lineEnd = body.indexOf('\n', end);
  const rest = body.slice(end, lineEnd < 0 ? body.length : lineEnd).replace(/\r$/, '');
  if (/^\s*(\/\/.*)?$/.test(rest)) end += rest.length;
  return replace(last.end, end, `${hasComma ? '' : ','}${body.slice(last.end, end)}${eol}${indent}${entry}${hasComma ? ',' : ''}`);
}

/** Returns `text` with the member at `path` renamed (its value, position and comments kept); throws when it is missing. */
export function renameJsonKey(text: string, path: JsonPath, name: string): string {
  if (!path.length) throw new Error('An empty JSON path cannot be renamed.');
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  let node = new Parser(body).parse();
  for (let i = 0; node && i < path.length; i++) {
    const key = path[i];
    if (node.type === 'array' && typeof key === 'number') {
      node = node.items[key];
      continue;
    }
    if (node.type !== 'object') break;
    const index = findLast(node.members, m => m.key === String(key));
    if (index < 0) break;
    const member = node.members[index];
    if (i < path.length - 1) {
      node = member.value;
      continue;
    }
    if (node.members.some(m => m !== member && m.key === name)) throw new Error(`"${name}" already exists.`);
    let end = member.start + 1;
    while (end < body.length && body[end] !== '"') end += body[end] === '\\' ? 2 : 1;
    return bom + body.slice(0, member.start) + JSON.stringify(name) + body.slice(end + 1);
  }
  throw new Error(`No member ${path.join('.')} in the JSON document.`);
}

function insertMember(body: string, node: Node, key: string, value: unknown, unit: string, eol: string,
  replace: (start: number, end: number, insert: string) => string): string {
  const members = node.members;
  if (members.length) {
    const lastMember = members[members.length - 1];
    const indent = lineIndent(body, lastMember.start);
    const entry = `${JSON.stringify(key)}: ${format(value, indent, unit, eol)}`;
    const sameLine = lineStart(body, lastMember.start) === lastMember.start;
    // A trailing comma may already follow the last member (JSONC).
    let after = lastMember.value.end;
    while (/[ \t]/.test(body[after] ?? '')) after++;
    const hasComma = body[after] === ',';
    if (sameLine) return replace(lastMember.value.end, hasComma ? after + 1 : lastMember.value.end, `, ${entry}${hasComma ? ',' : ''}`);
    // Insert after the rest of the last member's line (keeps an end-of-line comment with its member).
    let end = hasComma ? after + 1 : lastMember.value.end;
    const lineEnd = body.indexOf('\n', end);
    const rest = body.slice(end, lineEnd < 0 ? body.length : lineEnd).replace(/\r$/, '');
    if (/^\s*(\/\/.*)?$/.test(rest)) end += rest.length;
    const comma = hasComma ? '' : ',';
    return replace(lastMember.value.end, end, `${comma}${body.slice(lastMember.value.end, end)}${eol}${indent}${entry}${hasComma ? ',' : ''}`);
  }
  const indent = lineIndent(body, node.start);
  const inner = body.slice(node.start + 1, node.end - 1);
  const entry = `${JSON.stringify(key)}: ${format(value, indent + unit, unit, eol)}`;
  if (!inner.trim()) return replace(node.start + 1, node.end - 1, `${eol}${indent}${unit}${entry}${eol}${indent}`);
  return replace(node.start + 1, node.start + 1, `${eol}${indent}${unit}${entry}`);
}

// Removes member (object) or item (array) `index` with its separator and line.
function removeEntry(body: string, node: Node, index: number, replace: (start: number, end: number, insert: string) => string): string {
  const entries = node.type === 'object' ? node.members.map(m => ({ start: m.start, end: m.value.end })) : node.items.map(i => ({ start: i.start, end: i.end }));
  const entry = entries[index];
  if (entries.length === 1) return replace(node.start + 1, node.end - 1, '');
  if (index < entries.length - 1) return replace(lineStart(body, entry.start), lineStart(body, entries[index + 1].start), '');
  // Last entry: remove from the end of the previous one (its comma) to the end of this one and its trailing comma.
  let end = entry.end;
  let after = end;
  while (/[ \t]/.test(body[after] ?? '')) after++;
  if (body[after] === ',') end = after + 1;
  return replace(entries[index - 1].end, end, '');
}
