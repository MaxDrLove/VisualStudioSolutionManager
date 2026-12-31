// Resource scripts (.rc) and their symbol headers (resource.h), like Visual Studio's Resource View and resource
// editors: a tolerant parser that keeps the offset of every token, so edits replace only the changed text and the
// rest of the script (comments, formatting, preprocessor lines, other resources) is kept byte for byte.
// Also: file encoding detection (.rc files are often UTF-16 LE with a BOM, or ANSI with #pragma code_page), and the
// headers of .ico/.cur/.bmp files for previews. No vscode import: unit tested.

export interface RcToken {
  kind: 'word' | 'string' | 'number' | 'punct';
  text: string;
  start: number;
  end: number;
  line: number;
  /** Enclosing #if/#ifdef/#else lines. */
  conditions: string[];
}

export interface RcDirective {
  name: string;
  args: string;
  start: number;
  end: number;
  line: number;
}

export interface RcLanguage {
  primary: string;
  sub: string;
}

export interface RcString {
  id: string;
  value: string;
  /** Raw string literal(s) as written. */
  raw: string;
  start: number;
  end: number;
  idStart: number;
  idEnd: number;
  valueStart: number;
  valueEnd: number;
  line: number;
  editable: boolean;
}

export interface RcControl {
  type: string;
  text?: string;
  id: string;
  className?: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
  style: string;
  line: number;
}

export interface RcDialog {
  ex: boolean;
  x: number;
  y: number;
  cx: number;
  cy: number;
  caption?: string;
  style: string;
  exStyle: string;
  font?: { size: number; face: string };
  menu?: string;
  controls: RcControl[];
}

export interface RcMenuItem {
  text?: string;
  id?: string;
  separator?: boolean;
  options: string[];
  children?: RcMenuItem[];
  line: number;
}

export interface RcAccelerator {
  event: string;
  id: string;
  type: string;
  modifiers: string[];
  line: number;
}

export interface RcVersionFixed {
  name: string;
  value: string;
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
  line: number;
  editable: boolean;
}

export interface RcVersionValue {
  key: string;
  value: string;
  /** Raw value tokens as written (e.g. `0x409, 1200`). */
  raw: string;
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
  line: number;
  editable: boolean;
}

export interface RcVersionBlock {
  name: string;
  start: number;
  end: number;
  /** Offset of the END token. */
  close: number;
  values: RcVersionValue[];
  blocks: RcVersionBlock[];
  line: number;
  editable: boolean;
}

export interface RcVersion {
  fixed: RcVersionFixed[];
  blocks: RcVersionBlock[];
  /** Offset of the final END token. */
  close: number;
}

export interface RcResource {
  /** Normalized type: ICON, BITMAP, CURSOR, DIALOG, MENU, STRINGTABLE, ACCELERATORS, VERSIONINFO, RCDATA, MANIFEST, TEXTINCLUDE... */
  type: string;
  /** Type as written (keyword, number, identifier or string). */
  typeText: string;
  id: string;
  language?: RcLanguage;
  start: number;
  end: number;
  line: number;
  conditions: string[];
  file?: string;
  strings?: RcString[];
  dialog?: RcDialog;
  menu?: RcMenuItem[];
  accelerators?: RcAccelerator[];
  version?: RcVersion;
  text?: string;
  /** Offset of the END token of a BEGIN/END body. */
  close?: number;
}

export interface ResourceScript {
  text: string;
  eol: string;
  tokens: RcToken[];
  directives: RcDirective[];
  resources: RcResource[];
  includes: string[];
  codePage?: number;
}

const memoryFlags = new Set(['PRELOAD', 'LOADONCALL', 'FIXED', 'MOVEABLE', 'DISCARDABLE', 'PURE', 'IMPURE', 'SHARED', 'NONSHARED']);
const optionStatements = new Set(['LANGUAGE', 'CHARACTERISTICS', 'VERSION']);
const numericTypes: Record<string, string> = {
  1: 'CURSOR', 2: 'BITMAP', 3: 'ICON', 4: 'MENU', 5: 'DIALOG', 6: 'STRINGTABLE', 8: 'FONT', 9: 'ACCELERATORS', 10: 'RCDATA',
  11: 'MESSAGETABLE', 16: 'VERSIONINFO', 23: 'HTML', 24: 'MANIFEST'
};
const typeAliases: Record<string, string> = {
  DIALOGEX: 'DIALOG', MENUEX: 'MENU', RT_MANIFEST: 'MANIFEST', RT_RCDATA: 'RCDATA', RT_HTML: 'HTML', RT_ICON: 'ICON',
  RT_BITMAP: 'BITMAP', RT_CURSOR: 'CURSOR'
};
/** Resource View folder names, like Visual Studio. */
export const typeLabels: Record<string, string> = {
  ACCELERATORS: 'Accelerator', BITMAP: 'Bitmap', CURSOR: 'Cursor', DIALOG: 'Dialog', ICON: 'Icon', MENU: 'Menu',
  STRINGTABLE: 'String Table', VERSIONINFO: 'Version', TOOLBAR: 'Toolbar', MANIFEST: 'RT_MANIFEST', HTML: 'HTML',
  RCDATA: 'RCDATA', FONT: 'Font', MESSAGETABLE: 'Message Table', TEXTINCLUDE: 'TEXTINCLUDE', DESIGNINFO: 'DESIGNINFO',
  DLGINIT: 'Dlginit', AFX_DIALOG_LAYOUT: 'AFX_DIALOG_LAYOUT'
};
const headerTypes = new Set(['DIALOG', 'MENU', 'STRINGTABLE', 'ACCELERATORS', 'VERSIONINFO', 'TOOLBAR', 'DESIGNINFO', 'DLGINIT',
  'TEXTINCLUDE', 'AFX_DIALOG_LAYOUT']);

// ---- Tokenizer ----

/** Decodes a resource string literal: "" is a quote; other escapes (\n, \t, \\, \0) are shown as written, like VS. */
export function decodeRcString(literal: string): string {
  let body = literal;
  if (/^[lL]"/.test(body)) body = body.slice(1);
  return body.slice(1, -1).replace(/""/g, '"');
}

/** Encodes text as a resource string literal (quotes doubled, line breaks and tabs escaped). */
export function encodeRcString(value: string): string {
  return `"${value.replace(/"/g, '""').replace(/\r\n|\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

export function tokenize(text: string): { tokens: RcToken[]; directives: RcDirective[] } {
  const tokens: RcToken[] = [];
  const directives: RcDirective[] = [];
  let stack: string[] = [];
  let skipFrom = -1;
  let i = 0;
  let line = 1;
  let lineStart = true;
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') { line++; i++; lineStart = true; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '\uFEFF') { i++; continue; }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      for (let k = i; k < end; k++) if (text[k] === '\n') line++;
      i = end;
      continue;
    }
    if (c === '#' && lineStart) {
      const start = i;
      const startLine = line;
      let end = i;
      for (;;) {
        while (end < text.length && text[end] !== '\n') end++;
        const content = text.slice(start, end).replace(/\r$/, '');
        if (content.endsWith('\\') && end < text.length) { end++; line++; continue; }
        break;
      }
      const source = text.slice(start + 1, end).replace(/\\\r?\n/g, ' ').replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
      const match = /^(\w+)\s*([\s\S]*)$/.exec(source);
      const name = match?.[1] ?? '';
      const args = (match?.[2] ?? '').trim();
      directives.push({ name, args, start, end, line: startLine });
      if (name === 'if' || name === 'ifdef' || name === 'ifndef') {
        stack = [...stack, `#${name} ${args}`];
        if (skipFrom < 0 && name === 'if' && /^0\b/.test(args)) skipFrom = stack.length;
      } else if (name === 'elif' || name === 'else') {
        stack = [...stack.slice(0, -1), `#${name} ${args}`.trim()];
        if (skipFrom === stack.length) skipFrom = -1;
      } else if (name === 'endif') {
        stack = stack.slice(0, -1);
        if (skipFrom > stack.length) skipFrom = -1;
      }
      i = end;
      continue;
    }
    lineStart = false;
    if (skipFrom >= 0) {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    const start = i;
    let kind: RcToken['kind'];
    if (c === '"' || ((c === 'L' || c === 'l') && text[i + 1] === '"')) {
      i += c === '"' ? 1 : 2;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '"') {
          if (text[i + 1] === '"') { i += 2; continue; }
          i++;
          break;
        }
        if (text[i] === '\n') break;
        i++;
      }
      kind = 'string';
    } else if (/[0-9]/.test(c)) {
      const m = /^(0[xX][0-9a-fA-F]*|\d+)[lLuU]*/.exec(text.slice(i, i + 40))!;
      i += m[0].length;
      kind = 'number';
    } else if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][\w$.\\]*/.exec(text.slice(i, i + 400))!;
      i += m[0].length;
      kind = 'word';
    } else {
      i++;
      kind = 'punct';
    }
    tokens.push({ kind, text: text.slice(start, i), start, end: i, line, conditions: stack });
  }
  return { tokens, directives };
}

// ---- Parser ----

const isWord = (token: RcToken | undefined, ...words: string[]) => token?.kind === 'word' && words.includes(token.text.toUpperCase());
const isBegin = (token: RcToken | undefined) => isWord(token, 'BEGIN') || token?.text === '{';
const isEnd = (token: RcToken | undefined) => isWord(token, 'END') || token?.text === '}';
const isOperator = (token: RcToken | undefined) => token?.kind === 'punct' && '|+-&*/'.includes(token.text);

export function numberValue(text: string): number | undefined {
  const m = /^(-)?(0[xX][0-9a-fA-F]+|\d+)[lLuU]*$/.exec(text.trim());
  if (!m) return undefined;
  const value = m[2].toLowerCase().startsWith('0x') ? parseInt(m[2].slice(2), 16) : parseInt(m[2], 10);
  return m[1] ? -value : value;
}

class Parser {
  position = 0;
  constructor(readonly text: string, readonly tokens: RcToken[]) {}

  peek(offset = 0): RcToken | undefined { return this.tokens[this.position + offset]; }
  next(): RcToken | undefined { return this.tokens[this.position++]; }

  /** One expression: terms joined by operators (`WS_CHILD | NOT WS_VISIBLE`, `(IDC_X + 1)`, `"a" "b"`). */
  expression(): RcToken[] {
    const result: RcToken[] = [];
    for (;;) {
      let token = this.peek();
      while (token && (isWord(token, 'NOT') || (token.kind === 'punct' && '~-!'.includes(token.text)))) {
        result.push(this.next()!);
        token = this.peek();
      }
      if (!token || isBegin(token) || isEnd(token) || token.text === ',') return result;
      if (token.text === '(') {
        let depth = 0;
        do {
          const t = this.next()!;
          result.push(t);
          if (t.text === '(') depth++;
          else if (t.text === ')') depth--;
        } while (depth > 0 && this.peek());
      } else {
        result.push(this.next()!);
        if (token.kind === 'string') while (this.peek()?.kind === 'string') result.push(this.next()!);
      }
      if (!isOperator(this.peek())) return result;
      result.push(this.next()!);
    }
  }

  /** Comma-separated arguments. */
  args(): RcToken[][] {
    const args = [this.expression()];
    while (this.peek()?.text === ',') {
      this.next();
      args.push(this.expression());
    }
    return args;
  }

  source(tokens: RcToken[]): string {
    return tokens.length ? this.text.slice(tokens[0].start, tokens[tokens.length - 1].end) : '';
  }

  /** Skips a BEGIN ... END body (nested blocks included); returns the END token. */
  skipBlock(): RcToken | undefined {
    let depth = 0;
    while (this.peek()) {
      const token = this.next()!;
      if (isBegin(token)) depth++;
      else if (isEnd(token) && --depth <= 0) return token;
    }
    return undefined;
  }
}

const stringOf = (parser: Parser, tokens: RcToken[]) =>
  tokens.every(t => t.kind === 'string') && tokens.length ? tokens.map(t => decodeRcString(t.text)).join('') : parser.source(tokens);

const intOf = (parser: Parser, tokens: RcToken[] | undefined) => numberValue(tokens ? parser.source(tokens) : '') ?? 0;

export function parseResourceScript(text: string): ResourceScript {
  const { tokens, directives } = tokenize(text);
  const parser = new Parser(text, tokens);
  const resources: RcResource[] = [];
  let language: RcLanguage | undefined;
  const readLanguage = (): RcLanguage => {
    const args = parser.args();
    return { primary: parser.source(args[0] ?? []), sub: parser.source(args[1] ?? []) };
  };
  // Resource options before BEGIN: memory flags, LANGUAGE, CHARACTERISTICS, VERSION.
  const options = (resource: RcResource) => {
    for (;;) {
      const token = parser.peek();
      if (token && token.kind === 'word' && memoryFlags.has(token.text.toUpperCase())) { parser.next(); continue; }
      if (isWord(token, 'LANGUAGE')) { parser.next(); resource.language = readLanguage(); continue; }
      if (isWord(token, 'CHARACTERISTICS', 'VERSION')) { parser.next(); parser.args(); continue; }
      return;
    }
  };
  const finish = (resource: RcResource) => {
    const last = tokens[parser.position - 1];
    resource.end = last ? Math.max(last.end, resource.start) : resource.start;
    resources.push(resource);
  };

  while (parser.peek()) {
    const token = parser.peek()!;
    if (isWord(token, 'LANGUAGE')) {
      parser.next();
      language = readLanguage();
      continue;
    }
    if (isWord(token, 'STRINGTABLE')) {
      parser.next();
      const resource: RcResource = { type: 'STRINGTABLE', typeText: token.text, id: '', language, start: token.start, end: token.end,
        line: token.line, conditions: token.conditions, strings: [] };
      options(resource);
      if (isBegin(parser.peek())) parseStrings(parser, resource);
      finish(resource);
      continue;
    }
    if (isWord(token, 'CHARACTERISTICS', 'VERSION') || token.kind === 'punct') {
      parser.next();
      continue;
    }
    const typeToken = parser.peek(1);
    if (!typeToken || typeToken.kind === 'punct') {
      parser.next();
      continue;
    }
    parser.position += 2;
    const typeText = typeToken.kind === 'string' ? decodeRcString(typeToken.text) : typeToken.text;
    const upper = typeText.toUpperCase();
    const type = typeToken.kind === 'number' ? numericTypes[String(numberValue(typeText))] ?? typeText
      : typeAliases[upper] ?? (typeToken.kind === 'word' ? upper : typeText);
    const resource: RcResource = {
      type, typeText, id: token.kind === 'string' ? decodeRcString(token.text) : token.text, language,
      start: token.start, end: typeToken.end, line: token.line, conditions: token.conditions
    };
    if (type === 'DIALOG') parseDialog(parser, resource, upper === 'DIALOGEX');
    else if (type === 'VERSIONINFO') parseVersion(parser, resource);
    else {
      options(resource);
      // Header values before the body (e.g. TOOLBAR 16, 15).
      if (headerTypes.has(type)) while (parser.peek() && !isBegin(parser.peek()) && (parser.peek()!.kind === 'number' || parser.peek()!.text === ',')) parser.next();
      const next = parser.peek();
      if (isBegin(next)) {
        const begin = parser.position;
        if (type === 'MENU') resource.menu = parseMenu(parser);
        else if (type === 'ACCELERATORS') resource.accelerators = parseAccelerators(parser);
        else {
          const end = parser.skipBlock();
          resource.close = end?.start;
          if (type === 'TEXTINCLUDE') {
            const strings = tokens.slice(begin + 1, parser.position - 1).filter(t => t.kind === 'string');
            resource.text = strings.map(t => decodeRcString(t.text)).join('');
          }
        }
      } else if (next && (next.kind === 'string' || (next.kind === 'word' && next.line === typeToken.line && !headerTypes.has(type)))) {
        parser.next();
        resource.file = next.kind === 'string' ? decodeRcString(next.text).replace(/\\\\/g, '\\') : next.text;
      }
    }
    finish(resource);
  }

  const includes = directives.filter(d => d.name === 'include').map(d => d.args.replace(/^["<]|[">]$/g, '').replace(/\\\\/g, '\\'));
  const pragma = directives.map(d => d.name === 'pragma' ? /code_page\s*\(\s*(\d+)\s*\)/.exec(d.args) : null).find(Boolean);
  return {
    text, eol: text.includes('\r\n') ? '\r\n' : '\n', tokens, directives, resources, includes,
    codePage: pragma ? Number(pragma[1]) : undefined
  };
}

function parseStrings(parser: Parser, resource: RcResource): void {
  const begin = parser.next()!;
  const depth = begin.conditions.length;
  while (parser.peek() && !isEnd(parser.peek())) {
    const id = parser.expression();
    if (!id.length) { parser.next(); continue; }
    if (parser.peek()?.text === ',') parser.next();
    const value: RcToken[] = [];
    while (parser.peek()?.kind === 'string') value.push(parser.next()!);
    if (!value.length) continue;
    const literal = parser.source(value);
    resource.strings!.push({
      id: parser.source(id), value: value.map(t => decodeRcString(t.text)).join(''), raw: literal,
      start: id[0].start, end: value[value.length - 1].end, idStart: id[0].start, idEnd: id[id.length - 1].end,
      valueStart: value[0].start, valueEnd: value[value.length - 1].end, line: id[0].line,
      editable: id[0].conditions.length <= depth && value.length === 1
    });
  }
  const end = parser.next();
  resource.close = end?.start;
}

const controlsWithText = new Set(['LTEXT', 'RTEXT', 'CTEXT', 'PUSHBUTTON', 'DEFPUSHBUTTON', 'GROUPBOX', 'CHECKBOX', 'AUTOCHECKBOX',
  'STATE3', 'AUTO3STATE', 'RADIOBUTTON', 'AUTORADIOBUTTON', 'PUSHBOX', 'ICON', 'SPLITBUTTON', 'DEFSPLITBUTTON', 'COMMANDLINK', 'DEFCOMMANDLINK']);
const controlsWithoutText = new Set(['EDITTEXT', 'COMBOBOX', 'LISTBOX', 'SCROLLBAR', 'BEDIT', 'HEDIT', 'IEDIT']);
const dialogStatements = new Set(['STYLE', 'EXSTYLE', 'CAPTION', 'FONT', 'MENU', 'CLASS', 'LANGUAGE', 'CHARACTERISTICS', 'VERSION']);

function parseDialog(parser: Parser, resource: RcResource, ex: boolean): void {
  while (parser.peek()?.kind === 'word' && memoryFlags.has(parser.peek()!.text.toUpperCase())) parser.next();
  const header = parser.args();
  const dialog: RcDialog = {
    ex, x: intOf(parser, header[0]), y: intOf(parser, header[1]), cx: intOf(parser, header[2]), cy: intOf(parser, header[3]),
    style: '', exStyle: '', controls: []
  };
  resource.dialog = dialog;
  while (parser.peek() && !isBegin(parser.peek()) && isWord(parser.peek(), ...dialogStatements)) {
    const statement = parser.next()!.text.toUpperCase();
    const args = parser.args();
    if (statement === 'STYLE') dialog.style = parser.source(args[0]);
    else if (statement === 'EXSTYLE') dialog.exStyle = parser.source(args[0]);
    else if (statement === 'CAPTION') dialog.caption = stringOf(parser, args[0]);
    else if (statement === 'FONT') dialog.font = { size: intOf(parser, args[0]), face: stringOf(parser, args[1] ?? []) };
    else if (statement === 'MENU') dialog.menu = stringOf(parser, args[0]);
    else if (statement === 'LANGUAGE') resource.language = { primary: parser.source(args[0]), sub: parser.source(args[1] ?? []) };
  }
  if (!isBegin(parser.peek())) return;
  parser.next();
  while (parser.peek() && !isEnd(parser.peek())) {
    const keyword = parser.next()!;
    const type = keyword.text.toUpperCase();
    if (keyword.kind !== 'word') continue;
    const args = parser.args();
    const at = (index: number) => intOf(parser, args[index]);
    let control: RcControl;
    if (type === 'CONTROL') {
      control = {
        type, text: stringOf(parser, args[0] ?? []), id: parser.source(args[1] ?? []), className: stringOf(parser, args[2] ?? []),
        style: parser.source(args[3] ?? []), x: at(4), y: at(5), cx: at(6), cy: at(7), line: keyword.line
      };
    } else if (controlsWithoutText.has(type)) {
      control = { type, id: parser.source(args[0] ?? []), x: at(1), y: at(2), cx: at(3), cy: at(4), style: parser.source(args[5] ?? []), line: keyword.line };
    } else {
      control = {
        type, text: stringOf(parser, args[0] ?? []), id: parser.source(args[1] ?? []), x: at(2), y: at(3), cx: at(4), cy: at(5),
        style: parser.source(args[6] ?? []), line: keyword.line
      };
    }
    dialog.controls.push(control);
    if (isBegin(parser.peek())) parser.skipBlock();
  }
  const end = parser.next();
  resource.close = end?.start;
}

function parseMenu(parser: Parser): RcMenuItem[] {
  parser.next();
  const items: RcMenuItem[] = [];
  while (parser.peek() && !isEnd(parser.peek())) {
    const keyword = parser.next()!;
    if (isWord(keyword, 'MENUITEM')) {
      if (isWord(parser.peek(), 'SEPARATOR')) {
        parser.next();
        items.push({ separator: true, options: [], line: keyword.line });
        continue;
      }
      const args = parser.args();
      const options = args.slice(2).map(a => parser.source(a)).filter(Boolean);
      // Options can also follow without commas (MENUITEM "x", ID_X, CHECKED GRAYED).
      while (isWord(parser.peek(), 'CHECKED', 'GRAYED', 'HELP', 'INACTIVE', 'MENUBARBREAK', 'MENUBREAK')) options.push(parser.next()!.text);
      const separator = options.some(o => /MFT_SEPARATOR/.test(o));
      items.push({ text: stringOf(parser, args[0] ?? []), id: parser.source(args[1] ?? []) || undefined, separator, options, line: keyword.line });
    } else if (isWord(keyword, 'POPUP')) {
      const args = parser.args();
      const options = args.slice(1).map(a => parser.source(a)).filter(Boolean);
      while (isWord(parser.peek(), 'CHECKED', 'GRAYED', 'HELP', 'INACTIVE', 'MENUBARBREAK', 'MENUBREAK')) options.push(parser.next()!.text);
      const item: RcMenuItem = { text: stringOf(parser, args[0] ?? []), options, line: keyword.line, children: [] };
      if (isBegin(parser.peek())) item.children = parseMenu(parser);
      items.push(item);
    } else if (isBegin(keyword)) {
      parser.position--;
      parser.skipBlock();
    }
  }
  parser.next();
  return items;
}

function parseAccelerators(parser: Parser): RcAccelerator[] {
  parser.next();
  const result: RcAccelerator[] = [];
  while (parser.peek() && !isEnd(parser.peek())) {
    const line = parser.peek()!.line;
    const args = parser.args();
    if (!args[0]?.length) { parser.next(); continue; }
    const flags = args.slice(2).map(a => parser.source(a).toUpperCase()).filter(Boolean);
    const event = args[0][0].kind === 'string' ? decodeRcString(args[0][0].text) : parser.source(args[0]);
    result.push({
      event, id: parser.source(args[1] ?? []), type: flags.includes('VIRTKEY') ? 'VIRTKEY' : 'ASCII',
      modifiers: flags.filter(f => f !== 'VIRTKEY' && f !== 'ASCII'), line
    });
  }
  parser.next();
  return result;
}

const fixedStatements = new Set(['FILEVERSION', 'PRODUCTVERSION', 'FILEFLAGSMASK', 'FILEFLAGS', 'FILEOS', 'FILETYPE', 'FILESUBTYPE']);

function parseVersion(parser: Parser, resource: RcResource): void {
  const depth = resource.conditions.length;
  const version: RcVersion = { fixed: [], blocks: [], close: -1 };
  resource.version = version;
  while (parser.peek() && !isBegin(parser.peek())) {
    const token = parser.next()!;
    const name = token.text.toUpperCase();
    if (token.kind !== 'word' || (!fixedStatements.has(name) && !optionStatements.has(name) && !memoryFlags.has(name))) continue;
    if (memoryFlags.has(name)) continue;
    const args = parser.args();
    const all = args.flat();
    if (optionStatements.has(name)) {
      if (name === 'LANGUAGE') resource.language = { primary: parser.source(args[0]), sub: parser.source(args[1] ?? []) };
      continue;
    }
    version.fixed.push({
      name, value: parser.source(all), start: token.start, end: all.length ? all[all.length - 1].end : token.end,
      valueStart: all[0]?.start ?? token.end, valueEnd: all.length ? all[all.length - 1].end : token.end, line: token.line,
      editable: token.conditions.length <= depth && all.length > 0
    });
  }
  if (!isBegin(parser.peek())) return;
  const block = (): { values: RcVersionValue[]; blocks: RcVersionBlock[]; close: number } => {
    parser.next();
    const values: RcVersionValue[] = [];
    const blocks: RcVersionBlock[] = [];
    while (parser.peek() && !isEnd(parser.peek())) {
      const keyword = parser.next()!;
      if (isWord(keyword, 'BLOCK')) {
        const nameToken = parser.next();
        const name = nameToken?.kind === 'string' ? decodeRcString(nameToken.text) : nameToken?.text ?? '';
        if (!isBegin(parser.peek())) continue;
        const inner = block();
        const end = parser.tokens[parser.position - 1];
        blocks.push({ name, start: keyword.start, end: end.end, close: inner.close, values: inner.values, blocks: inner.blocks,
          line: keyword.line, editable: keyword.conditions.length <= depth });
      } else if (isWord(keyword, 'VALUE')) {
        const args = parser.args();
        const valueTokens = args.slice(1).flat();
        const rest = args.slice(1);
        const first = rest[0]?.[0];
        const lastArg = rest[rest.length - 1];
        const last = lastArg?.[lastArg.length - 1];
        const value = rest.length === 1 && rest[0].every(t => t.kind === 'string') ? stringOf(parser, rest[0])
          : rest.map(a => parser.source(a)).join(', ');
        values.push({
          key: stringOf(parser, args[0] ?? []), value, raw: first && last ? parser.text.slice(first.start, last.end) : '',
          start: keyword.start, end: last?.end ?? keyword.end, valueStart: first?.start ?? keyword.end, valueEnd: last?.end ?? keyword.end,
          line: keyword.line, editable: keyword.conditions.length <= depth && valueTokens.every(t => t.conditions.length <= depth)
        });
      } else if (isBegin(keyword)) {
        parser.position--;
        parser.skipBlock();
      }
    }
    const end = parser.next();
    return { values, blocks, close: end?.start ?? -1 };
  };
  const body = block();
  version.blocks = body.blocks;
  version.close = body.close;
  resource.close = body.close;
}

// ---- Languages ----

const primaryLanguages: Record<string, [number, string]> = {
  LANG_NEUTRAL: [0x00, ''], LANG_ARABIC: [0x01, 'ar'], LANG_BULGARIAN: [0x02, 'bg'], LANG_CATALAN: [0x03, 'ca'], LANG_CHINESE: [0x04, 'zh'],
  LANG_CZECH: [0x05, 'cs'], LANG_DANISH: [0x06, 'da'], LANG_GERMAN: [0x07, 'de'], LANG_GREEK: [0x08, 'el'], LANG_ENGLISH: [0x09, 'en'],
  LANG_SPANISH: [0x0a, 'es'], LANG_FINNISH: [0x0b, 'fi'], LANG_FRENCH: [0x0c, 'fr'], LANG_HEBREW: [0x0d, 'he'], LANG_HUNGARIAN: [0x0e, 'hu'],
  LANG_ICELANDIC: [0x0f, 'is'], LANG_ITALIAN: [0x10, 'it'], LANG_JAPANESE: [0x11, 'ja'], LANG_KOREAN: [0x12, 'ko'], LANG_DUTCH: [0x13, 'nl'],
  LANG_NORWEGIAN: [0x14, 'nb'], LANG_POLISH: [0x15, 'pl'], LANG_PORTUGUESE: [0x16, 'pt'], LANG_ROMANIAN: [0x18, 'ro'], LANG_RUSSIAN: [0x19, 'ru'],
  LANG_CROATIAN: [0x1a, 'hr'], LANG_SLOVAK: [0x1b, 'sk'], LANG_SWEDISH: [0x1d, 'sv'], LANG_THAI: [0x1e, 'th'], LANG_TURKISH: [0x1f, 'tr'],
  LANG_UKRAINIAN: [0x22, 'uk'], LANG_VIETNAMESE: [0x2a, 'vi']
};
// Sub-languages whose tag is not simply the default region of the primary language.
const subLanguages: Record<string, [number, string]> = {
  SUBLANG_NEUTRAL: [0x00, ''], SUBLANG_DEFAULT: [0x01, ''], SUBLANG_SYS_DEFAULT: [0x02, ''],
  SUBLANG_ENGLISH_US: [0x01, 'en-US'], SUBLANG_ENGLISH_UK: [0x02, 'en-GB'], SUBLANG_ENGLISH_AUS: [0x03, 'en-AU'], SUBLANG_ENGLISH_CAN: [0x04, 'en-CA'],
  SUBLANG_FRENCH: [0x01, 'fr-FR'], SUBLANG_FRENCH_BELGIAN: [0x02, 'fr-BE'], SUBLANG_FRENCH_CANADIAN: [0x03, 'fr-CA'], SUBLANG_FRENCH_SWISS: [0x04, 'fr-CH'],
  SUBLANG_GERMAN: [0x01, 'de-DE'], SUBLANG_GERMAN_SWISS: [0x02, 'de-CH'], SUBLANG_GERMAN_AUSTRIAN: [0x03, 'de-AT'],
  SUBLANG_SPANISH: [0x01, 'es-ES'], SUBLANG_SPANISH_MEXICAN: [0x02, 'es-MX'], SUBLANG_SPANISH_MODERN: [0x03, 'es-ES'],
  SUBLANG_ITALIAN: [0x01, 'it-IT'], SUBLANG_PORTUGUESE: [0x02, 'pt-PT'], SUBLANG_PORTUGUESE_BRAZILIAN: [0x01, 'pt-BR'],
  SUBLANG_CHINESE_TRADITIONAL: [0x01, 'zh-TW'], SUBLANG_CHINESE_SIMPLIFIED: [0x02, 'zh-CN'], SUBLANG_JAPANESE_JAPAN: [0x01, 'ja-JP'],
  SUBLANG_KOREAN: [0x01, 'ko-KR'], SUBLANG_DUTCH: [0x01, 'nl-NL'], SUBLANG_RUSSIAN_RUSSIA: [0x01, 'ru-RU'], SUBLANG_POLISH_POLAND: [0x01, 'pl-PL']
};

/** LANGID of a LANGUAGE statement (names or numbers), or undefined when it cannot be resolved. */
export function languageId(language: RcLanguage | undefined): number | undefined {
  if (!language) return undefined;
  const primary = primaryLanguages[language.primary.toUpperCase()]?.[0] ?? numberValue(language.primary);
  const sub = subLanguages[language.sub.toUpperCase()]?.[0] ?? numberValue(language.sub);
  return primary === undefined || sub === undefined ? undefined : (sub << 10) | primary;
}

/** BCP 47 tags of common Windows LANGIDs (version blocks, LANGUAGE statements). */
export const languageTags: Record<number, string> = {
  0x0000: '', 0x0401: 'ar-SA', 0x0402: 'bg-BG', 0x0403: 'ca-ES', 0x0404: 'zh-TW', 0x0405: 'cs-CZ', 0x0406: 'da-DK', 0x0407: 'de-DE',
  0x0408: 'el-GR', 0x0409: 'en-US', 0x040a: 'es-ES', 0x040b: 'fi-FI', 0x040c: 'fr-FR', 0x040d: 'he-IL', 0x040e: 'hu-HU', 0x040f: 'is-IS',
  0x0410: 'it-IT', 0x0411: 'ja-JP', 0x0412: 'ko-KR', 0x0413: 'nl-NL', 0x0414: 'nb-NO', 0x0415: 'pl-PL', 0x0416: 'pt-BR', 0x0418: 'ro-RO',
  0x0419: 'ru-RU', 0x041a: 'hr-HR', 0x041b: 'sk-SK', 0x041d: 'sv-SE', 0x041e: 'th-TH', 0x041f: 'tr-TR', 0x0422: 'uk-UA', 0x042a: 'vi-VN',
  0x0804: 'zh-CN', 0x0807: 'de-CH', 0x0809: 'en-GB', 0x080a: 'es-MX', 0x080c: 'fr-BE', 0x0816: 'pt-PT', 0x0c07: 'de-AT', 0x0c09: 'en-AU',
  0x0c0a: 'es-ES', 0x0c0c: 'fr-CA', 0x1009: 'en-CA', 0x100c: 'fr-CH'
};

/** Display name of a LANGID, e.g. 0x0409 -> "English (United States)". */
export function languageName(id: number | undefined, locale = 'en'): string {
  if (id === undefined) return '';
  if ((id & 0x3ff) === 0) return 'Neutral';
  const tag = languageTags[id] ?? Object.entries(primaryLanguages).find(([, v]) => v[0] === (id & 0x3ff))?.[1][1];
  if (!tag) return `0x${id.toString(16).padStart(4, '0')}`;
  try {
    return new Intl.DisplayNames([locale], { type: 'language', languageDisplay: 'standard' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/**
 * Whether a resource (or string table) is inside a user #if block. Visual Studio's own blocks do not count: the language
 * section (#if !defined(AFX_RESOURCE_DLL) || defined(AFX_TARG_ENU)) and the designer blocks (APSTUDIO_INVOKED).
 */
export function isConditional(conditions: string[]): boolean {
  return conditions.some(condition => !/\b(AFX_RESOURCE_DLL|AFX_TARG_\w+|APSTUDIO_INVOKED)\b/.test(condition));
}

/** Stable key of a resource language (LANGID when known, else the statement as written). */
export function languageKey(language: RcLanguage | undefined): string {
  if (!language) return '';
  const id = languageId(language);
  return id === undefined ? `${language.primary},${language.sub}`.toUpperCase() : String(id);
}

export function rcLanguageName(language: RcLanguage | undefined): string {
  if (!language) return '';
  const id = languageId(language);
  return id === undefined ? `${language.primary}, ${language.sub}` : languageName(id);
}

// ---- Symbols (resource.h) ----

export interface RcDefine {
  name: string;
  value: string;
  number?: number;
  start: number;
  end: number;
  line: number;
  nameStart: number;
  nameEnd: number;
  valueStart: number;
  valueEnd: number;
}

export interface ResourceHeader {
  text: string;
  eol: string;
  defines: RcDefine[];
}

export function parseResourceHeader(text: string): ResourceHeader {
  const defines: RcDefine[] = [];
  const pattern = /^([ \t]*#[ \t]*define[ \t]+)([A-Za-z_]\w*)([ \t]+)([^\r\n]*?)[ \t]*(\/\/[^\r\n]*)?(\r?\n|$)/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (!match[0]) { pattern.lastIndex++; continue; }
    const nameStart = match.index + match[1].length;
    const valueStart = nameStart + match[2].length + match[3].length;
    const value = match[4];
    defines.push({
      name: match[2], value, number: numberValue(value.replace(/^\((.*)\)$/, '$1')), start: match.index,
      end: match.index + match[0].length, line: text.slice(0, match.index).split('\n').length,
      nameStart, nameEnd: nameStart + match[2].length, valueStart, valueEnd: valueStart + value.length
    });
  }
  return { text, eol: text.includes('\r\n') ? '\r\n' : '\n', defines };
}

/** Numeric value of a symbol or literal id; undefined when unknown. */
export function symbolValue(id: string, header: ResourceHeader | undefined): number | undefined {
  const literal = numberValue(id);
  if (literal !== undefined) return literal;
  return header?.defines.find(d => d.name === id)?.number;
}

/** The header of the symbols (`#include "resource.h"`), like VS: TEXTINCLUDE 1, else an include named *resource*. */
export function symbolHeader(script: ResourceScript): string | undefined {
  const textInclude = script.resources.find(r => r.type === 'TEXTINCLUDE' && r.id === '1')?.text?.replace(/\\0$|\0$/g, '').replace(/\\\\/g, '\\').trim();
  if (textInclude) return textInclude;
  const system = /^(afxres|winres|windows|winresrc|verrsrc|targetver|commctrl|richedit|dlgs|winver)\.h$/i;
  return script.includes.find(i => /\.h$/i.test(i) && /resource/i.test(i))
    ?? script.includes.find(i => /\.h$/i.test(i) && !system.test(i.split(/[\\/]/).pop()!));
}

// ---- Edits (pure: text in, text out) ----

export interface RcEdit {
  rc: string;
  header?: string;
}

const splice = (text: string, start: number, end: number, value: string) => text.slice(0, start) + value + text.slice(end);

function lineBounds(text: string, start: number, end: number): [number, number] {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = text.indexOf('\n', end);
  lineEnd = lineEnd < 0 ? text.length : lineEnd + 1;
  return [lineStart, lineEnd];
}

const indentAt = (text: string, offset: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))![0];

export function stringTables(script: ResourceScript, language: string): RcResource[] {
  return script.resources.filter(r => r.type === 'STRINGTABLE' && languageKey(r.language) === language);
}

function findString(script: ResourceScript, language: string, id: string): RcString {
  for (const table of stringTables(script, language)) {
    const entry = table.strings!.find(s => s.id === id);
    if (entry) return entry;
  }
  throw new Error(`The string ${id} was not found.`);
}

function assertEditable(editable: boolean, what: string): void {
  if (!editable) throw new Error(`${what} is inside a conditional block (#if) and can only be edited in the code editor.`);
}

export function setString(text: string, language: string, id: string, value: string): string {
  const script = parseResourceScript(text);
  const entry = findString(script, language, id);
  assertEditable(entry.editable, id);
  return splice(text, entry.valueStart, entry.valueEnd, encodeRcString(value));
}

export function isIdentifier(name: string): boolean {
  return /^[A-Za-z_]\w*$/.test(name);
}

/** Inserts or renames #define lines in resource.h, keeping its column layout and ordering by value. */
export function defineSymbol(header: string, name: string, value: number): string {
  const parsed = parseResourceHeader(header);
  const defines = parsed.defines.filter(d => !d.name.startsWith('_APS_') && d.number !== undefined);
  const column = mostCommon(defines.map(d => d.valueStart - d.start)) ?? 40;
  const prefix = '#define ';
  const line = `${prefix}${name}`.padEnd(column - 1) + ` ${value}`;
  const below = defines.filter(d => d.number! <= value);
  const highest = Math.max(...below.map(d => d.number!));
  const after = below.filter(d => d.number === highest).pop();
  if (after) return splice(header, after.end, after.end, ensureEol(header, after.end, parsed.eol) + line + parsed.eol);
  if (defines.length) return splice(header, defines[0].start, defines[0].start, line + parsed.eol);
  // No symbol yet: before the "next default values" section, else at the end.
  const marker = /^[ \t]*\/\/ Next default values|^[ \t]*#ifdef APSTUDIO_INVOKED/m.exec(header);
  if (marker) return splice(header, marker.index, marker.index, line + parsed.eol + parsed.eol);
  return header + (header && !header.endsWith('\n') ? parsed.eol : '') + line + parsed.eol;
}

const ensureEol = (text: string, at: number, eol: string) => at > 0 && text[at - 1] !== '\n' ? eol : '';

function mostCommon(values: number[]): number | undefined {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function setNextValue(header: string, name: string, value: number): string {
  const parsed = parseResourceHeader(header);
  const define = parsed.defines.find(d => d.name === name);
  return define ? splice(header, define.valueStart, define.valueEnd, String(value)) : header;
}

/** Ids of all symbols and literal ids used by the string tables of the script. */
function usedValues(script: ResourceScript, header: ResourceHeader | undefined): Set<number> {
  const used = new Set<number>();
  for (const define of header?.defines ?? []) if (define.number !== undefined && !define.name.startsWith('_APS_')) used.add(define.number);
  for (const table of script.resources) for (const s of table.strings ?? []) {
    const value = symbolValue(s.id, header);
    if (value !== undefined) used.add(value);
  }
  return used;
}

/**
 * Adds a string like VS "New String": the symbol IDS_STRING<n> takes the next resource value of resource.h
 * (_APS_NEXT_RESOURCE_VALUE, which is then incremented), or the next free number when there is no header.
 */
export function addString(text: string, header: string | undefined, language: string, value: string, languageStatement?: RcLanguage,
  requestedId?: string): RcEdit & { id: string } {
  const script = parseResourceScript(text);
  const symbols = header !== undefined ? parseResourceHeader(header) : undefined;
  const used = usedValues(script, symbols);
  let id: string;
  let newHeader = header;
  if (symbols && header !== undefined) {
    const next = symbols.defines.find(d => d.name === '_APS_NEXT_RESOURCE_VALUE')?.number;
    let number = next ?? Math.max(100, ...used) + 1;
    while (used.has(number)) number++;
    let name = requestedId || `IDS_STRING${number}`;
    if (!isIdentifier(name)) throw new Error(`"${name}" is not a valid symbol name.`);
    const existing = symbols.defines.find(d => d.name === name);
    if (existing && requestedId) {
      if (existing.number === undefined) throw new Error(`The symbol ${name} has no numeric value.`);
      number = existing.number;
    } else {
      while (symbols.defines.some(d => d.name === name)) name = `IDS_STRING${++number}`;
      newHeader = defineSymbol(header, name, number);
      if (next !== undefined && number >= next) newHeader = setNextValue(newHeader, '_APS_NEXT_RESOURCE_VALUE', number + 1);
    }
    id = name;
    if (stringTables(script, language).some(t => t.strings!.some(s => symbolValue(s.id, symbols) === number || s.id === name))) {
      throw new Error(`The string table already contains the ID ${name}.`);
    }
  } else {
    if (requestedId && numberValue(requestedId) === undefined) throw new Error('New symbols need a resource header (resource.h).');
    let number = requestedId ? numberValue(requestedId)! : Math.max(100, ...used) + 1;
    if (!requestedId) while (used.has(number)) number++;
    else if (used.has(number)) throw new Error(`The string table already contains the ID ${number}.`);
    id = String(number);
  }
  const resolve = (s: RcString) => symbolValue(s.id, newHeader !== undefined ? parseResourceHeader(newHeader) : undefined) ?? Number.MAX_SAFE_INTEGER;
  const numberOf = resolve({ id } as RcString);
  const tables = stringTables(script, language).filter(t => t.close !== undefined);
  const table = tables[tables.length - 1];
  if (table) {
    const entries = table.strings!;
    const before = entries.find(s => resolve(s) > numberOf);
    const sample = entries[0];
    const indent = sample ? indentAt(text, sample.start) : '    ';
    const column = sample ? sample.valueStart - sample.start : 24;
    const line = (indent + id).padEnd(indent.length + column - 1) + ' ' + encodeRcString(value);
    if (before) {
      const [lineStart] = lineBounds(text, before.start, before.end);
      return { rc: splice(text, lineStart, lineStart, line + script.eol), header: newHeader, id };
    }
    const [closeLine] = lineBounds(text, table.close!, table.close!);
    return { rc: splice(text, closeLine, closeLine, line + script.eol), header: newHeader, id };
  }
  // No string table for this language yet: after the last resource of that language, else (a new language, like VS)
  // a new language section at the end of the script, before the TEXTINCLUDE 3 part (#ifndef APSTUDIO_INVOKED).
  const eol = script.eol;
  const entry = '    ' + id.padEnd(23) + ' ' + encodeRcString(value);
  const sameLanguage = script.resources.filter(r => languageKey(r.language) === language && r.type !== 'TEXTINCLUDE');
  const anchor = sameLanguage[sameLanguage.length - 1];
  const tableBlock = `/////////////////////////////////////////////////////////////////////////////${eol}//${eol}// String Table${eol}//${eol}${eol}`
    + `STRINGTABLE${eol}BEGIN${eol}${entry}${eol}END${eol}`;
  if (anchor) {
    const [, lineEnd] = lineBounds(text, anchor.end, anchor.end);
    const prefix = lineEnd === text.length && !text.endsWith('\n') ? eol : '';
    return { rc: splice(text, lineEnd, lineEnd, prefix + eol + tableBlock), header: newHeader, id };
  }
  const name = languageStatement ? rcLanguageName(languageStatement) : '';
  const section = `/////////////////////////////////////////////////////////////////////////////${eol}// ${name || 'Neutral'} resources${eol}${eol}`
    + (languageStatement ? `LANGUAGE ${languageStatement.primary}, ${languageStatement.sub}${eol}${eol}` : '') + tableBlock + eol
    + `// ${name || 'Neutral'} resources${eol}/////////////////////////////////////////////////////////////////////////////${eol}${eol}`;
  const lastEnd = Math.max(0, ...script.resources.map(r => r.end));
  const tail = script.directives.find(d => d.start >= lastEnd && d.name === 'ifndef' && d.args === 'APSTUDIO_INVOKED');
  if (tail) {
    // Keep the comment banner of the TEXTINCLUDE 3 part after the new section.
    let at = tail.start;
    for (;;) {
      const previousEnd = at - 1;
      if (previousEnd <= 0) break;
      const previousStart = text.lastIndexOf('\n', previousEnd - 1) + 1;
      if (!/^[ \t]*\/\/[^\n]*\r?$/.test(text.slice(previousStart, previousEnd))) break;
      at = previousStart;
    }
    return { rc: splice(text, at, at, section), header: newHeader, id };
  }
  return { rc: text + (text && !text.endsWith('\n') ? eol : '') + eol + section, header: newHeader, id };
}

/** Removes a string; its symbol is removed from resource.h when nothing else in the script uses it (like VS on save). */
export function removeString(text: string, header: string | undefined, language: string, id: string): RcEdit {
  const script = parseResourceScript(text);
  const entry = findString(script, language, id);
  assertEditable(entry.editable, id);
  const [start, end] = lineBounds(text, entry.start, entry.end);
  const before = text.slice(start, entry.start);
  const after = text.slice(entry.end, end);
  const rc = /^[ \t]*$/.test(before) && /^[ \t]*(\/\/[^\n]*)?\r?\n?$/.test(after) ? splice(text, start, end, '') : splice(text, entry.start, entry.end, '');
  let newHeader = header;
  if (header !== undefined && isIdentifier(id)) {
    const stillUsed = parseResourceScript(rc).tokens.some(t => t.kind === 'word' && t.text === id);
    const define = parseResourceHeader(header).defines.find(d => d.name === id);
    if (define && !stillUsed) newHeader = splice(header, define.start, define.end, '');
  }
  return { rc, header: newHeader };
}

/** Renames the ID of a string: in the script and, for symbols, in resource.h (a new symbol keeps the old value). */
export function renameString(text: string, header: string | undefined, language: string, id: string, newId: string): RcEdit {
  newId = newId.trim();
  if (newId === id) return { rc: text, header };
  const script = parseResourceScript(text);
  const entry = findString(script, language, id);
  assertEditable(entry.editable, id);
  const literal = numberValue(newId) !== undefined;
  if (!literal && !isIdentifier(newId)) throw new Error(`"${newId}" is not a valid symbol name.`);
  const symbols = header !== undefined ? parseResourceHeader(header) : undefined;
  if (stringTables(script, language).some(t => t.strings!.some(s => s.id === newId))) throw new Error(`The string table already contains the ID ${newId}.`);
  let newHeader = header;
  if (!literal) {
    if (!symbols || header === undefined) throw new Error('New symbols need a resource header (resource.h).');
    const existing = symbols.defines.find(d => d.name === newId);
    const old = symbols.defines.find(d => d.name === id);
    if (existing) {
      const value = existing.number;
      if (stringTables(script, language).some(t => t.strings!.some(s => s !== entry && symbolValue(s.id, symbols) === value))) {
        throw new Error(`The value of ${newId} is already used by another string.`);
      }
    } else if (old) {
      const usedElsewhere = script.tokens.some(t => t.kind === 'word' && t.text === id && (t.start < entry.idStart || t.start >= entry.idEnd));
      newHeader = usedElsewhere ? defineSymbol(header, newId, old.number ?? 0) : splice(header, old.nameStart, old.nameEnd, newId);
    } else {
      const value = numberValue(id);
      if (value === undefined) throw new Error(`The symbol ${id} has no value.`);
      newHeader = defineSymbol(header, newId, value);
    }
  }
  return { rc: splice(text, entry.idStart, entry.idEnd, newId), header: newHeader };
}

/** Changes the numeric value of a string symbol in resource.h. */
export function setSymbolValue(text: string, header: string, language: string, id: string, value: number): string {
  const script = parseResourceScript(text);
  const symbols = parseResourceHeader(header);
  const define = symbols.defines.find(d => d.name === id);
  if (!define) throw new Error(`The symbol ${id} is not defined in the resource header.`);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error('The value must be a number between 0 and 65535.');
  const conflict = symbols.defines.find(d => d.name !== id && d.number === value && !d.name.startsWith('_APS_')
    && stringTables(script, language).some(t => t.strings!.some(s => s.id === d.name)));
  if (conflict) throw new Error(`The value ${value} is already used by ${conflict.name}.`);
  return splice(header, define.valueStart, define.valueEnd, String(value));
}

// ---- Version information ----

function versionOf(script: ResourceScript, index: number): RcVersion {
  const resource = script.resources[index];
  if (!resource?.version) throw new Error('The version resource was not found.');
  return resource.version;
}

const stringFileInfo = (version: RcVersion) => version.blocks.find(b => b.name.toLowerCase() === 'stringfileinfo');
const varFileInfo = (version: RcVersion) => version.blocks.find(b => b.name.toLowerCase() === 'varfileinfo');

export function versionParts(value: string): number[] | undefined {
  const parts = value.split(/\s*[.,]\s*/).map(p => p.trim());
  if (!parts.length || parts.length > 4 || parts.some(p => !/^\d+$/.test(p) || Number(p) > 65535)) return undefined;
  while (parts.length < 4) parts.push('0');
  return parts.map(Number);
}

/**
 * Sets a fixed-info statement (FILEVERSION, PRODUCTVERSION, FILEFLAGS...). Like VS, changing FILEVERSION or
 * PRODUCTVERSION also updates the FileVersion/ProductVersion strings that held the previous version.
 */
export function setVersionFixed(text: string, index: number, name: string, value: string): string {
  const script = parseResourceScript(text);
  const version = versionOf(script, index);
  const statement = version.fixed.find(f => f.name === name.toUpperCase());
  if (!statement) throw new Error(`${name} was not found.`);
  assertEditable(statement.editable, name);
  const isVersion = statement.name === 'FILEVERSION' || statement.name === 'PRODUCTVERSION';
  let written = value.trim();
  const edits: [number, number, string][] = [];
  if (isVersion) {
    const parts = versionParts(written);
    if (!parts) throw new Error(`"${value}" is not a valid version (up to four numbers between 0 and 65535).`);
    const old = versionParts(statement.value);
    const separator = /,\s/.test(statement.value) ? ', ' : ',';
    written = parts.join(separator);
    const key = statement.name === 'FILEVERSION' ? 'FileVersion' : 'ProductVersion';
    for (const block of stringFileInfo(version)?.blocks ?? []) {
      const entry = block.values.find(v => v.key === key);
      const current = entry && versionParts(entry.value.replace(/\\0$/, ''));
      if (!entry || !entry.editable || !old || !current || current.join('.') !== old.join('.')) continue;
      const dotted = !/,/.test(entry.value);
      const formatted = dotted ? parts.join('.') : parts.join(/,\s/.test(entry.value) ? ', ' : ',');
      edits.push([entry.valueStart, entry.valueEnd, encodeRcString(formatted + (entry.value.endsWith('\\0') ? '\\0' : ''))]);
    }
  } else if (!/^[\w\s|()~+\-x]+$/i.test(written)) throw new Error(`"${value}" is not a valid value.`);
  edits.push([statement.valueStart, statement.valueEnd, written]);
  edits.sort((a, b) => b[0] - a[0]);
  let result = text;
  for (const [start, end, replacement] of edits) result = splice(result, start, end, replacement);
  return result;
}

/** Sets (or adds) a VALUE of a StringFileInfo block; undefined removes it. */
export function setVersionValue(text: string, index: number, blockName: string, key: string, value: string | undefined): string {
  const script = parseResourceScript(text);
  const version = versionOf(script, index);
  const block = stringFileInfo(version)?.blocks.find(b => b.name.toLowerCase() === blockName.toLowerCase());
  if (!block) throw new Error(`The block ${blockName} was not found.`);
  assertEditable(block.editable, blockName);
  const entry = block.values.find(v => v.key === key);
  if (value === undefined) {
    if (!entry) return text;
    assertEditable(entry.editable, key);
    const [start, end] = lineBounds(text, entry.start, entry.end);
    return splice(text, start, end, '');
  }
  if (entry) {
    assertEditable(entry.editable, key);
    return splice(text, entry.valueStart, entry.valueEnd, encodeRcString(value));
  }
  if (!key.trim()) throw new Error('The name of the value is empty.');
  const sample = block.values[0];
  const indent = sample ? indentAt(text, sample.start) : indentAt(text, block.start) + '    ';
  const [closeLine] = lineBounds(text, block.close, block.close);
  return splice(text, closeLine, closeLine, `${indent}VALUE ${encodeRcString(key)}, ${encodeRcString(value)}${script.eol}`);
}

/** Adds a StringFileInfo block for another language (a copy of the first block) and its VarFileInfo translation. */
export function addVersionBlock(text: string, index: number, blockName: string): string {
  if (!/^[0-9a-f]{8}$/i.test(blockName)) throw new Error(`"${blockName}" is not a valid block name (language and code page, e.g. 040904b0).`);
  const script = parseResourceScript(text);
  const version = versionOf(script, index);
  const info = stringFileInfo(version);
  if (!info) throw new Error('The version resource has no StringFileInfo block.');
  if (info.blocks.some(b => b.name.toLowerCase() === blockName.toLowerCase())) throw new Error(`The block ${blockName} already exists.`);
  const template = info.blocks[0];
  const indent = template ? indentAt(text, template.start) : indentAt(text, info.start) + '    ';
  let copy: string;
  if (template) {
    const [start, end] = lineBounds(text, template.start, template.end);
    const nameToken = script.tokens.find(t => t.start > template.start && t.kind === 'string')!;
    copy = text.slice(start, nameToken.start) + `"${blockName}"` + text.slice(nameToken.end, end);
    if (!copy.endsWith('\n')) copy += script.eol;
  } else copy = `${indent}BLOCK "${blockName}"${script.eol}${indent}BEGIN${script.eol}${indent}END${script.eol}`;
  const edits: [number, number, string][] = [];
  const [infoClose] = lineBounds(text, info.close, info.close);
  edits.push([infoClose, infoClose, copy]);
  const translation = varFileInfo(version)?.values.find(v => v.key === 'Translation');
  if (translation) {
    assertEditable(translation.editable, 'Translation');
    const language = parseInt(blockName.slice(0, 4), 16);
    const codePage = parseInt(blockName.slice(4), 16);
    edits.push([translation.valueEnd, translation.valueEnd, `, 0x${language.toString(16)}, ${codePage}`]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  let result = text;
  for (const [start, end, replacement] of edits) result = splice(result, start, end, replacement);
  return result;
}

/** Removes a StringFileInfo block and its VarFileInfo translation. */
export function removeVersionBlock(text: string, index: number, blockName: string): string {
  const script = parseResourceScript(text);
  const version = versionOf(script, index);
  const block = stringFileInfo(version)?.blocks.find(b => b.name.toLowerCase() === blockName.toLowerCase());
  if (!block) throw new Error(`The block ${blockName} was not found.`);
  assertEditable(block.editable, blockName);
  const edits: [number, number, string][] = [];
  const [start, end] = lineBounds(text, block.start, block.end);
  edits.push([start, end, '']);
  const translation = varFileInfo(version)?.values.find(v => v.key === 'Translation');
  if (translation?.editable) {
    const numbers = translation.raw.split(',').map(p => numberValue(p.trim()));
    const pairs: string[] = [];
    const language = parseInt(blockName.slice(0, 4), 16);
    const codePage = parseInt(blockName.slice(4), 16);
    const raw = translation.raw.split(',').map(p => p.trim());
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      if (numbers[i] === language && numbers[i + 1] === codePage) continue;
      pairs.push(`${raw[i]}, ${raw[i + 1]}`);
    }
    if (pairs.length) edits.push([translation.valueStart, translation.valueEnd, pairs.join(', ')]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  let result = text;
  for (const [s, e, replacement] of edits) result = splice(result, s, e, replacement);
  return result;
}

// ---- Encodings ----

export interface DecodedText {
  text: string;
  /** VS Code encoding id: utf8, utf8bom, utf16le, utf16be, windows1252... */
  encoding: string;
  bom: boolean;
}

const codePageEncodings: Record<number, [string, string]> = {
  874: ['windows-874', 'windows874'], 932: ['shift_jis', 'shiftjis'], 936: ['gbk', 'gbk'], 949: ['euc-kr', 'euckr'], 950: ['big5', 'cp950'],
  1250: ['windows-1250', 'windows1250'], 1251: ['windows-1251', 'windows1251'], 1252: ['windows-1252', 'windows1252'],
  1253: ['windows-1253', 'windows1253'], 1254: ['windows-1254', 'windows1254'], 1255: ['windows-1255', 'windows1255'],
  1256: ['windows-1256', 'windows1256'], 1257: ['windows-1257', 'windows1257'], 1258: ['windows-1258', 'windows1258'], 65001: ['utf-8', 'utf8']
};

/**
 * Decodes a resource script like rc.exe: a BOM (UTF-16 LE/BE, UTF-8), else UTF-8 when the bytes are valid UTF-8,
 * else the ANSI code page of `#pragma code_page(n)` (default 1252).
 */
export function decodeResourceFile(bytes: Uint8Array, defaultCodePage = 1252): DecodedText {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf16le', bom: true };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf16be', bom: true };
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf8bom', bom: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf8', bom: false };
  } catch {
    const ascii = new TextDecoder('latin1').decode(bytes);
    const pragma = /#\s*pragma\s+code_page\s*\(\s*(\d+)\s*\)/.exec(ascii);
    const codePage = pragma ? Number(pragma[1]) : defaultCodePage;
    const [label, id] = codePageEncodings[codePage] ?? codePageEncodings[1252];
    return { text: new TextDecoder(label).decode(bytes), encoding: id, bom: false };
  }
}

// ---- Images ----

export interface ImageInfo {
  format: string;
  mime: string;
  images: { width: number; height: number; bits: number }[];
}

/** Header information of .ico/.cur/.bmp/.png files (sizes and color depths), for previews. */
export function imageInfo(bytes: Uint8Array): ImageInfo | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 6 && view.getUint16(0, true) === 0 && (view.getUint16(2, true) === 1 || view.getUint16(2, true) === 2)) {
    const cursor = view.getUint16(2, true) === 2;
    const count = view.getUint16(4, true);
    const images = [];
    for (let i = 0; i < count && 6 + i * 16 + 16 <= bytes.length; i++) {
      const entry = 6 + i * 16;
      const offset = view.getUint32(entry + 12, true);
      let bits = cursor ? 0 : view.getUint16(entry + 6, true);
      if (offset + 16 <= bytes.length) {
        if (bytes[offset] === 0x89 && bytes[offset + 1] === 0x50) bits = bits || 32;
        else if (offset + 16 <= bytes.length) bits = view.getUint16(offset + 14, true) || bits;
      }
      images.push({ width: bytes[entry] || 256, height: bytes[entry + 1] || 256, bits });
    }
    return { format: cursor ? 'cur' : 'ico', mime: 'image/x-icon', images };
  }
  if (bytes.length >= 30 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const headerSize = view.getUint32(14, true);
    const width = headerSize === 12 ? view.getUint16(18, true) : view.getInt32(18, true);
    const height = headerSize === 12 ? view.getUint16(20, true) : Math.abs(view.getInt32(22, true));
    const bits = headerSize === 12 ? view.getUint16(24, true) : view.getUint16(28, true);
    return { format: 'bmp', mime: 'image/bmp', images: [{ width, height, bits }] };
  }
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { format: 'png', mime: 'image/png', images: [{ width: view.getUint32(16), height: view.getUint32(20), bits: bytes[24] * 4 }] };
  }
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { format: 'gif', mime: 'image/gif', images: [{ width: view.getUint16(6, true), height: view.getUint16(8, true), bits: 8 }] };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return { format: 'jpg', mime: 'image/jpeg', images: [] };
  return undefined;
}

/** Image bytes that a browser can display: cursors are shown as icons (same layout, type 1). */
export function displayableImage(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= 6 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 2 && bytes[3] === 0) {
    const copy = new Uint8Array(bytes);
    copy[2] = 1;
    const count = copy[4] | (copy[5] << 8);
    // Hotspot fields of cursors are planes/bit count in icons.
    for (let i = 0; i < count && 6 + i * 16 + 16 <= copy.length; i++) {
      const entry = 6 + i * 16;
      copy[entry + 4] = 1; copy[entry + 5] = 0; copy[entry + 6] = 0; copy[entry + 7] = 0;
    }
    return copy;
  }
  return bytes;
}
