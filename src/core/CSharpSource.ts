// C# source scanning without a compiler, for Solution Explorer operations on code files: the type a file is named after
// (renaming the file offers to rename the type, like Visual Studio) and the namespace of a file (Sync Namespaces).
// Comments, literals and preprocessor lines are blanked out first, so that declarations in them are ignored.
import * as path from 'node:path';

const lineEnd = (text: string, from: number) => {
  const found = text.slice(from).search(/[\r\n]/);
  return found < 0 ? text.length : from + found;
};

// End of a string literal starting at `start` (its @ / $ prefix included): regular, verbatim (@"", quotes doubled),
// interpolated ($"", the holes are not parsed) or raw ("""...""", closed by as many quotes as it opened with).
function stringEnd(text: string, start: number): number {
  let i = start;
  let verbatim = false;
  for (; text[i] === '@' || text[i] === '$'; i++) if (text[i] === '@') verbatim = true;
  let quotes = 0;
  while (text[i + quotes] === '"') quotes++;
  if (!verbatim && quotes >= 3) {
    const close = text.indexOf('"'.repeat(quotes), i + quotes);
    return close < 0 ? text.length : close + quotes;
  }
  if (!verbatim && quotes === 2) return i + 2;
  for (i++; i < text.length; i++) {
    const c = text[i];
    if (verbatim && c === '"') {
      if (text[i + 1] !== '"') return i + 1;
      i++;
    } else if (!verbatim) {
      if (c === '\\') i++;
      else if (c === '"') return i + 1;
      else if (c === '\n') return i;
    }
  }
  return text.length;
}

function charEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length && text[i] !== '\n'; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '\'') return i + 1;
  }
  return lineEnd(text, start);
}

/** The text with comments, string and character literals and preprocessor lines replaced by spaces (line breaks kept), so offsets stay valid. */
export function codeOnly(text: string): string {
  const out = text.split('');
  let lineStart = true;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    let end: number;
    if (c === '/' && text[i + 1] === '/' || c === '#' && lineStart) end = lineEnd(text, i);
    else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      end = close < 0 ? text.length : close + 2;
    } else if (c === '\'') end = charEnd(text, i);
    else if (c === '"' || (c === '@' || c === '$') && /^[@$]+"/.test(text.slice(i, i + 16))) end = stringEnd(text, i);
    else {
      if (c === '\n') lineStart = true;
      else if (!/\s/.test(c)) lineStart = false;
      i++;
      continue;
    }
    for (let j = i; j < end; j++) if (out[j] !== '\n' && out[j] !== '\r') out[j] = ' ';
    lineStart = false;
    i = end;
  }
  return out.join('');
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Offset of the name in the first declaration of a type with that name (class, struct, interface, enum, record, record
 * struct, delegate), outside comments and literals; -1 when the file declares no such type.
 */
export function typeDeclaration(text: string, name: string): number {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_@])(?:(?:class|struct|interface|enum|record(?:\\s+(?:class|struct))?)\\s+@?|delegate\\s+[^;{}()=]+?\\s@?)(${escapeRegExp(name)})(?![\\p{L}\\p{N}_])`, 'du');
  return pattern.exec(codeOnly(text))?.indices?.[1]?.[0] ?? -1;
}

export interface NamespaceDeclaration {
  /** Name without spaces: Contoso.Lib.Services. */
  name: string;
  /** Offsets of the name in the text. */
  start: number;
  end: number;
  /** namespace X; rather than a namespace X { } block. */
  fileScoped: boolean;
  /** 0 for a declaration at the top of the file, 1 for one nested in another namespace... */
  depth: number;
}

/** Namespace declarations of a file, in order, outside comments and literals. */
export function namespaceDeclarations(text: string): NamespaceDeclaration[] {
  const code = codeOnly(text);
  const declarations: NamespaceDeclaration[] = [];
  let depth = 0;
  let scanned = 0;
  for (const match of code.matchAll(/(?<![\p{L}\p{N}_@.])namespace\s+(@?[\p{L}_][\p{L}\p{N}_]*(?:\s*\.\s*@?[\p{L}_][\p{L}\p{N}_]*)*)\s*([{;])/gu)) {
    for (; scanned < match.index; scanned++) depth += code[scanned] === '{' ? 1 : code[scanned] === '}' ? -1 : 0;
    const start = match.index + match[0].indexOf(match[1]);
    declarations.push({ name: match[1].replace(/\s+/g, ''), start, end: start + match[1].length, fileScoped: match[2] === ';', depth });
  }
  return declarations;
}

const keywords = new Set(['abstract', 'as', 'base', 'bool', 'break', 'byte', 'case', 'catch', 'char', 'checked', 'class', 'const', 'continue',
  'decimal', 'default', 'delegate', 'do', 'double', 'else', 'enum', 'event', 'explicit', 'extern', 'false', 'finally', 'fixed', 'float', 'for',
  'foreach', 'goto', 'if', 'implicit', 'in', 'int', 'interface', 'internal', 'is', 'lock', 'long', 'namespace', 'new', 'null', 'object',
  'operator', 'out', 'override', 'params', 'private', 'protected', 'public', 'readonly', 'ref', 'return', 'sbyte', 'sealed', 'short', 'sizeof',
  'stackalloc', 'static', 'string', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'uint', 'ulong', 'unchecked', 'unsafe',
  'ushort', 'using', 'virtual', 'void', 'volatile', 'while']);
const identifierPattern = /^[\p{L}\p{Nl}_][\p{L}\p{Mn}\p{Mc}\p{Nd}\p{Nl}\p{Pc}\p{Cf}]*$/u;

/** A C# identifier that is not a keyword: Engine, _cache, Größe (not class, 2D or My-Type). */
export const isIdentifier = (name: string) => identifierPattern.test(name) && !keywords.has(name);

/**
 * Namespace of a file matching its folder, like Visual Studio's Sync Namespaces (rule IDE0130): the root namespace of the
 * project followed by the folders of the file (split at dots, keywords escaped with @); undefined when a folder name is
 * not a valid identifier, or when there is neither a root namespace nor a folder.
 */
export function folderNamespace(rootNamespace: string, folders: string[]): string | undefined {
  const parts = folders.flatMap(folder => folder.split('.'));
  if (!parts.every(part => identifierPattern.test(part))) return undefined;
  return [rootNamespace.trim(), ...parts.map(part => keywords.has(part) ? `@${part}` : part)].filter(Boolean).join('.') || undefined;
}

/**
 * Generated code, which Sync Namespaces leaves alone like Roslyn: *.designer.cs, *.generated.cs, *.g.cs, *.g.i.cs,
 * TemporaryGeneratedFile_* files and files whose leading comments contain <auto-generated>.
 */
export function isGeneratedCode(file: string, text: string): boolean {
  const name = path.basename(file).toLowerCase();
  if (name.startsWith('temporarygeneratedfile_') || /\.(designer|generated|g|g\.i)\.cs$/.test(name)) return true;
  const header = /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*/.exec(text.replace(/^\uFEFF/, ''))?.[0] ?? '';
  return /<auto-?generated/i.test(header);
}

/** Text after replacing ranges of it (offsets into the original text, not overlapping). */
export function applyTextEdits(text: string, edits: { start: number; end: number; newText: string }[]): string {
  let result = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) result = result.slice(0, edit.start) + edit.newText + result.slice(edit.end);
  return result;
}

/**
 * Declares a partial type (outside comments and literals). Such types nearly always have other declarations (designer
 * files, XAML code-behind, source generators), which the IDE0130 rule and its Sync Namespaces fix do not support.
 */
export const declaresPartialType = (text: string) => /(?<![\p{L}\p{N}_@])partial\s+(?:class|struct|interface|record)(?![\p{L}\p{N}_])/u.test(codeOnly(text));
