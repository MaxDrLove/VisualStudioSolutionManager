// Format-preserving XML editing for designers (.resx, .settings, .manifest, App.config): a tolerant parser that keeps
// the offsets of every node, and edits that only touch the changed range (attributes, text, inserted or removed
// elements), so comments, whitespace, attribute order, quotes and line endings of the rest of the file are kept.
// No vscode import: unit tested.

export interface XmlAttribute {
  name: string;
  value: string;
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
}

export interface XmlElement {
  kind: 'element';
  name: string;
  attributes: XmlAttribute[];
  children: XmlNode[];
  parent?: XmlElement;
  start: number;
  end: number;
  /** Offset just after the start tag. */
  openEnd: number;
  /** Offset of the end tag ("</"), or of "/>" for an empty element. */
  closeStart: number;
  selfClosing: boolean;
}

export interface XmlText { kind: 'text'; start: number; end: number; value: string }
export interface XmlComment { kind: 'comment'; start: number; end: number; content: string }
export interface XmlOther { kind: 'other'; start: number; end: number }
export type XmlNode = XmlElement | XmlText | XmlComment | XmlOther;

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return entities[name] ?? match;
  });
}

export function encodeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function encodeAttribute(text: string, quote = '"'): string {
  const value = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;').replace(/\n/g, '&#xA;');
  return quote === '"' ? value.replace(/"/g, '&quot;') : value.replace(/'/g, '&apos;');
}

/** Line number (1-based) of an offset, for error messages. */
const lineOf = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

export class XmlDocument {
  text: string;
  nodes: XmlNode[] = [];
  root!: XmlElement;
  readonly eol: string;
  readonly unit: string;

  constructor(text: string) {
    this.text = text;
    this.eol = text.includes('\r\n') ? '\r\n' : '\n';
    this.parse();
    this.unit = this.detectUnit();
  }

  private parse(): void {
    const text = this.text;
    const top: XmlNode[] = [];
    const stack: XmlElement[] = [];
    const add = (node: XmlNode) => {
      const parent = stack[stack.length - 1];
      if (parent) {
        if (node.kind === 'element') node.parent = parent;
        parent.children.push(node);
      } else top.push(node);
    };
    let i = 0;
    while (i < text.length) {
      const lt = text.indexOf('<', i);
      if (lt < 0) {
        add({ kind: 'text', start: i, end: text.length, value: decodeXml(text.slice(i)) });
        break;
      }
      if (lt > i) add({ kind: 'text', start: i, end: lt, value: decodeXml(text.slice(i, lt)) });
      if (text.startsWith('<!--', lt)) {
        const close = text.indexOf('-->', lt + 4);
        if (close < 0) throw new Error(`Unterminated comment at line ${lineOf(text, lt)}.`);
        add({ kind: 'comment', start: lt, end: close + 3, content: text.slice(lt + 4, close) });
        i = close + 3;
      } else if (text.startsWith('<![CDATA[', lt)) {
        const close = text.indexOf(']]>', lt);
        if (close < 0) throw new Error(`Unterminated CDATA section at line ${lineOf(text, lt)}.`);
        add({ kind: 'text', start: lt, end: close + 3, value: text.slice(lt + 9, close) });
        i = close + 3;
      } else if (text.startsWith('<?', lt)) {
        const close = text.indexOf('?>', lt);
        if (close < 0) throw new Error(`Unterminated processing instruction at line ${lineOf(text, lt)}.`);
        add({ kind: 'other', start: lt, end: close + 2 });
        i = close + 2;
      } else if (text.startsWith('<!', lt)) {
        // DOCTYPE, possibly with an internal subset.
        let depth = 0;
        let j = lt + 2;
        for (; j < text.length; j++) {
          if (text[j] === '[') depth++;
          else if (text[j] === ']') depth--;
          else if (text[j] === '>' && depth <= 0) break;
        }
        add({ kind: 'other', start: lt, end: j + 1 });
        i = j + 1;
      } else if (text[lt + 1] === '/') {
        const close = text.indexOf('>', lt);
        const name = text.slice(lt + 2, close).trim();
        const element = stack.pop();
        if (!element || element.name !== name) throw new Error(`Unexpected </${name}> at line ${lineOf(text, lt)}.`);
        element.closeStart = lt;
        element.end = close + 1;
        i = close + 1;
      } else {
        const match = /^<([^\s/>]+)/.exec(text.slice(lt, lt + 300));
        if (!match) throw new Error(`Invalid markup at line ${lineOf(text, lt)}.`);
        const element: XmlElement = {
          kind: 'element', name: match[1], attributes: [], children: [], start: lt, end: -1, openEnd: -1, closeStart: -1, selfClosing: false
        };
        let j = lt + match[0].length;
        const attribute = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/y;
        for (;;) {
          attribute.lastIndex = j;
          const found = attribute.exec(text);
          if (!found) break;
          const quoted = found[2];
          const valueEnd = attribute.lastIndex - 1;
          element.attributes.push({
            name: found[1], value: decodeXml(found[3] ?? found[4] ?? ''),
            start: j + found[0].indexOf(found[1]), end: attribute.lastIndex, valueStart: valueEnd - quoted.length + 2, valueEnd
          });
          j = attribute.lastIndex;
        }
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text.startsWith('/>', j)) {
          element.selfClosing = true;
          element.closeStart = j;
          element.openEnd = element.end = j + 2;
          add(element);
          i = j + 2;
        } else if (text[j] === '>') {
          element.openEnd = j + 1;
          add(element);
          stack.push(element);
          i = j + 1;
        } else throw new Error(`Invalid start tag <${element.name}> at line ${lineOf(text, lt)}.`);
      }
    }
    if (stack.length) throw new Error(`Missing </${stack[stack.length - 1].name}>.`);
    const root = top.find((node): node is XmlElement => node.kind === 'element');
    if (!root) throw new Error('The document has no root element.');
    this.nodes = top;
    this.root = root;
  }

  // Indentation step: the smallest positive difference between an element and its first indented child.
  private detectUnit(): string {
    let best: string | undefined;
    const visit = (element: XmlElement) => {
      const outer = this.indentOf(element);
      for (const child of element.children) {
        if (child.kind !== 'element') continue;
        const inner = this.indentOf(child);
        if (inner !== undefined && outer !== undefined && inner.length > outer.length && inner.startsWith(outer)) {
          const step = inner.slice(outer.length);
          if (!best || step.length < best.length) best = step;
        }
        visit(child);
      }
    };
    visit(this.root);
    return best ?? '  ';
  }

  /** Whitespace before a node on its line, or undefined when other content precedes it on that line. */
  indentOf(node: { start: number }): string | undefined {
    const lineStart = this.text.lastIndexOf('\n', node.start - 1) + 1;
    const prefix = this.text.slice(lineStart, node.start);
    return /^[ \t]*$/.test(prefix) ? prefix : undefined;
  }

  /** Indentation of the children of `parent`: that of an existing child element, else one step deeper than the parent. */
  childIndent(parent: XmlElement): string {
    for (const child of parent.children) {
      if (child.kind === 'element' || child.kind === 'comment') {
        const indent = this.indentOf(child);
        if (indent !== undefined) return indent;
      }
    }
    return (this.indentOf(parent) ?? '') + this.unit;
  }

  replace(start: number, end: number, value: string): void {
    this.text = this.text.slice(0, start) + value + this.text.slice(end);
    this.parse();
  }

  // ---- Queries ----

  static elements(parent: XmlElement, name?: string): XmlElement[] {
    return parent.children.filter((c): c is XmlElement => c.kind === 'element' && (name === undefined || localName(c.name) === name));
  }

  static element(parent: XmlElement | undefined, name: string): XmlElement | undefined {
    return parent ? XmlDocument.elements(parent, name)[0] : undefined;
  }

  static attribute(element: XmlElement | undefined, name: string): string | undefined {
    return element?.attributes.find(a => a.name === name)?.value;
  }

  /** Decoded text content (text and CDATA, recursively). */
  static textOf(element: XmlElement | undefined): string {
    if (!element) return '';
    return element.children.map(c => c.kind === 'text' ? c.value : c.kind === 'element' ? XmlDocument.textOf(c) : '').join('');
  }

  /** Re-finds an element after an edit (offsets change): `path` lists child element names from the root. */
  find(...path: string[]): XmlElement | undefined {
    let current: XmlElement | undefined = this.root;
    for (const name of path) current = XmlDocument.element(current, name);
    return current;
  }

  /** Raw source text of a node. */
  source(node: { start: number; end: number }): string {
    return this.text.slice(node.start, node.end);
  }

  // ---- Edits (the document is parsed again after each one: look elements up again afterwards) ----

  setAttribute(element: XmlElement, name: string, value: string): void {
    const existing = element.attributes.find(a => a.name === name);
    if (existing) {
      const quote = this.text[existing.valueStart - 1];
      this.replace(existing.valueStart, existing.valueEnd, encodeAttribute(value, quote));
      return;
    }
    const last = element.attributes[element.attributes.length - 1];
    const at = last ? last.end : element.start + 1 + element.name.length;
    this.replace(at, at, ` ${name}="${encodeAttribute(value)}"`);
  }

  removeAttribute(element: XmlElement, name: string): void {
    const existing = element.attributes.find(a => a.name === name);
    if (!existing) return;
    let start = existing.start;
    while (start > 0 && /[ \t\r\n]/.test(this.text[start - 1])) start--;
    this.replace(start, existing.end, '');
  }

  /** Replaces the content of an element with raw markup (an empty element gets an end tag). */
  setInner(element: XmlElement, markup: string): void {
    if (element.selfClosing) {
      let start = element.closeStart;
      while (/[ \t]/.test(this.text[start - 1])) start--;
      this.replace(start, element.end, `>${markup}</${element.name}>`);
    } else this.replace(element.openEnd, element.closeStart, markup);
  }

  /** Replaces the content of an element with text (escaped). */
  setText(element: XmlElement, value: string): void {
    if (XmlDocument.textOf(element) === value && !element.children.some(c => c.kind === 'element')) return;
    this.setInner(element, encodeText(value));
  }

  /**
   * Inserts markup as a child of `parent`, on its own line: after `after`, before `before`, or after the last child.
   * `build` receives the indentation of the new element, the indentation step and the line break, so that multi-line
   * markup can indent its own lines; the first line must not be indented.
   */
  insert(parent: XmlElement, build: (indent: string, unit: string, eol: string) => string,
    position: { after?: XmlNode; before?: XmlNode } = {}): void {
    const indent = this.childIndent(parent);
    const markup = build(indent, this.unit, this.eol);
    const outer = this.indentOf(parent) ?? '';
    if (position.before) {
      const lineIndent = this.indentOf(position.before);
      if (lineIndent !== undefined) {
        this.replace(position.before.start, position.before.start, `${markup}${this.eol}${lineIndent}`);
        return;
      }
      this.replace(position.before.start, position.before.start, markup);
      return;
    }
    const content = parent.children.filter(c => c.kind !== 'text' || c.value.trim());
    const anchor = position.after ?? content[content.length - 1];
    if (anchor) this.replace(anchor.end, anchor.end, `${this.eol}${indent}${markup}`);
    else if (parent.selfClosing) this.setInner(parent, `${this.eol}${indent}${markup}${this.eol}${outer}`);
    else this.replace(parent.openEnd, parent.closeStart, `${this.eol}${indent}${markup}${this.eol}${outer}`);
  }

  /** Removes a node; when it stands alone on its line(s), the line is removed too. */
  remove(node: XmlNode): void {
    let start = node.start;
    let end = node.end;
    const lineStart = this.text.lastIndexOf('\n', start - 1) + 1;
    const after = /^[ \t]*(\r?\n|$)/.exec(this.text.slice(end));
    if (/^[ \t]*$/.test(this.text.slice(lineStart, start)) && after) {
      // Remove the whole line, keeping the parent's closing tag on the following line.
      if (lineStart > 0) {
        start = lineStart;
        end += after[0].length;
        if (!after[1]) {
          // Last line of the file: remove the preceding line break instead.
          start = this.text[lineStart - 2] === '\r' ? lineStart - 2 : lineStart - 1;
        }
      } else end += after[0].length;
    }
    this.replace(start, end, '');
  }

  /** Replaces a node (element or comment) with markup. */
  replaceNode(node: XmlNode, markup: string): void {
    this.replace(node.start, node.end, markup);
  }
}

export function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon < 0 ? name : name.slice(colon + 1);
}
