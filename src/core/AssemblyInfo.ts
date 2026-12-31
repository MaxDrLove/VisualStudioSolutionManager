// Assembly information (VS "Assembly Information..." dialog): the fields, their MSBuild properties for SDK-style
// projects, and in-place edits of the attributes of Properties\AssemblyInfo.cs / My Project\AssemblyInfo.vb for
// legacy projects or GenerateAssemblyInfo=false. No vscode import: unit tested.

export interface AssemblyField {
  key: string;
  label: string;
  attribute: string;
  namespace: string;
  /** MSBuild property used by the .NET SDK to generate the attribute (none: an AssemblyAttribute item). */
  property?: string;
  kind: 'text' | 'version' | 'guid' | 'bool' | 'language';
}

export const assemblyFields: AssemblyField[] = [
  { key: 'title', label: 'Title', attribute: 'AssemblyTitle', namespace: 'System.Reflection', property: 'AssemblyTitle', kind: 'text' },
  { key: 'description', label: 'Description', attribute: 'AssemblyDescription', namespace: 'System.Reflection', property: 'Description', kind: 'text' },
  { key: 'company', label: 'Company', attribute: 'AssemblyCompany', namespace: 'System.Reflection', property: 'Company', kind: 'text' },
  { key: 'product', label: 'Product', attribute: 'AssemblyProduct', namespace: 'System.Reflection', property: 'Product', kind: 'text' },
  { key: 'copyright', label: 'Copyright', attribute: 'AssemblyCopyright', namespace: 'System.Reflection', property: 'Copyright', kind: 'text' },
  { key: 'trademark', label: 'Trademark', attribute: 'AssemblyTrademark', namespace: 'System.Reflection', property: 'Trademark', kind: 'text' },
  { key: 'assemblyVersion', label: 'Assembly version', attribute: 'AssemblyVersion', namespace: 'System.Reflection', property: 'AssemblyVersion', kind: 'version' },
  { key: 'fileVersion', label: 'File version', attribute: 'AssemblyFileVersion', namespace: 'System.Reflection', property: 'FileVersion', kind: 'version' },
  { key: 'guid', label: 'GUID', attribute: 'Guid', namespace: 'System.Runtime.InteropServices', kind: 'guid' },
  { key: 'neutralLanguage', label: 'Neutral language', attribute: 'NeutralResourcesLanguage', namespace: 'System.Resources', property: 'NeutralLanguage', kind: 'language' },
  { key: 'comVisible', label: 'Make assembly COM-Visible', attribute: 'ComVisible', namespace: 'System.Runtime.InteropServices', kind: 'bool' }
];

/** Validates a field value like the VS dialog (version numbers up to 65534, wildcards in the assembly version, GUID). */
export function validateAssemblyField(key: string, value: string): string | undefined {
  const field = assemblyFields.find(f => f.key === key);
  if (!field) return `Unknown field ${key}.`;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (field.kind === 'version') {
    const wildcard = key === 'assemblyVersion' ? /^\d+(\.\d+){0,3}$|^\d+(\.\d+){0,2}\.\*$/ : /^\d+(\.\d+){0,3}$/;
    if (!wildcard.test(trimmed) || trimmed.split('.').some(p => p !== '*' && Number(p) > 65534)) {
      return `"${value}" is not a valid version: up to four numbers between 0 and 65534${key === 'assemblyVersion' ? ' (the last ones can be *)' : ''}.`;
    }
  }
  if (field.kind === 'guid' && !/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(trimmed)) return `"${value}" is not a valid GUID.`;
  if (field.kind === 'bool' && !/^(true|false)$/i.test(trimmed)) return `"${value}" is not True or False.`;
  if (field.kind === 'language') {
    try {
      Intl.getCanonicalLocales(trimmed);
    } catch {
      return `"${value}" is not a valid culture name.`;
    }
  }
  return undefined;
}

export interface AttributeOccurrence {
  name: string;
  value: string;
  start: number;
  end: number;
  /** Range of the argument list content (between the parentheses). */
  argsStart: number;
  argsEnd: number;
}

const csAttribute = /^[ \t]*\[[ \t]*assembly[ \t]*:[ \t]*((?:global::)?[\w.]+?)(?:Attribute)?[ \t]*\(([^\r\n]*)\)[ \t]*\][ \t]*(\/\/[^\r\n]*)?$/gim;
const vbAttribute = /^[ \t]*<[ \t]*Assembly[ \t]*:[ \t]*((?:Global\.)?[\w.]+?)(?:Attribute)?[ \t]*\(([^\r\n]*)\)[ \t]*>[ \t]*('[^\r\n]*)?$/gim;

function unquote(argument: string, language: 'cs' | 'vb'): string {
  const text = argument.trim();
  if (language === 'cs') {
    if (text.startsWith('@"')) return text.slice(2, -1).replace(/""/g, '"');
    if (text.startsWith('"')) return text.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c: string) =>
      c.length > 1 ? String.fromCharCode(parseInt(c.slice(1), 16)) : ({ n: '\n', r: '\r', t: '\t', '0': '\0' } as Record<string, string>)[c] ?? c);
  } else if (text.startsWith('"')) return text.slice(1, -1).replace(/""/g, '"');
  return text;
}

export function quote(value: string, language: 'cs' | 'vb'): string {
  return language === 'cs'
    ? `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`
    : `"${value.replace(/"/g, '""')}"`;
}

/** The first argument of the argument list (named arguments and extra arguments are kept when editing). */
function firstArgument(args: string): { value: string; length: number } {
  let i = 0;
  let inString = false;
  for (; i < args.length; i++) {
    const c = args[i];
    if (c === '"') {
      if (inString && args[i + 1] === '"') { i++; continue; }
      inString = !inString;
    } else if (c === '\\' && inString) i++;
    else if (c === ',' && !inString) break;
  }
  return { value: args.slice(0, i), length: i };
}

export function readAttributes(text: string, language: 'cs' | 'vb'): AttributeOccurrence[] {
  const pattern = new RegExp((language === 'cs' ? csAttribute : vbAttribute).source, 'gim');
  const result: AttributeOccurrence[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const name = match[1].replace(/^(global::|Global\.)/i, '').split('.').pop()!.replace(/Attribute$/, '');
    const argsStart = match.index + match[0].indexOf('(', match[0].indexOf(match[1]) + match[1].length) + 1;
    const argsEnd = argsStart + match[2].length;
    result.push({ name, value: unquote(firstArgument(match[2]).value, language), start: match.index, end: match.index + match[0].length, argsStart, argsEnd });
  }
  return result;
}

export function readAssemblyInfo(text: string, language: 'cs' | 'vb'): Record<string, string> {
  const attributes = readAttributes(text, language);
  const values: Record<string, string> = {};
  for (const field of assemblyFields) {
    const found = attributes.find(a => a.name === field.attribute);
    if (found) values[field.key] = field.kind === 'bool' ? (found.value.toLowerCase() === 'true' ? 'true' : 'false') : found.value;
  }
  return values;
}

function usesNamespace(text: string, namespace: string, language: 'cs' | 'vb'): boolean {
  const escaped = namespace.replace(/\./g, '\\.');
  return language === 'cs' ? new RegExp(`^\\s*using\\s+${escaped}\\s*;`, 'm').test(text) : new RegExp(`^\\s*Imports\\s+${escaped}\\s*$`, 'mi').test(text);
}

/**
 * Sets one attribute in AssemblyInfo.cs/.vb. Text fields keep an empty attribute when cleared (like VS); the GUID,
 * versions and neutral language are removed when empty. A missing attribute is added after the last one.
 */
export function editAssemblyInfo(text: string, language: 'cs' | 'vb', key: string, value: string): string {
  const field = assemblyFields.find(f => f.key === key);
  if (!field) throw new Error(`Unknown field ${key}.`);
  const error = validateAssemblyField(key, value);
  if (error) throw new Error(error);
  const trimmed = field.kind === 'text' ? value : value.trim();
  const literal = field.kind === 'bool'
    ? (language === 'cs' ? (trimmed.toLowerCase() === 'true' ? 'true' : 'false') : (trimmed.toLowerCase() === 'true' ? 'True' : 'False'))
    : quote(field.kind === 'guid' ? trimmed.replace(/[{}]/g, '').toLowerCase() : trimmed, language);
  const attributes = readAttributes(text, language);
  const existing = attributes.find(a => a.name === field.attribute);
  const remove = !trimmed && field.kind !== 'text';
  if (existing) {
    if (remove) {
      const lineEnd = text.indexOf('\n', existing.end);
      return text.slice(0, existing.start) + text.slice(lineEnd < 0 ? text.length : lineEnd + 1);
    }
    const args = text.slice(existing.argsStart, existing.argsEnd);
    const first = firstArgument(args);
    const leading = /^\s*/.exec(first.value)![0];
    return text.slice(0, existing.argsStart) + leading + literal + args.slice(first.length) + text.slice(existing.argsEnd);
  }
  if (remove) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const name = usesNamespace(text, field.namespace, language) ? field.attribute : `${field.namespace}.${field.attribute}`;
  const line = language === 'cs' ? `[assembly: ${name}(${literal})]` : `<Assembly: ${name}(${literal})>`;
  const last = attributes[attributes.length - 1];
  if (last) return text.slice(0, last.end) + eol + line + text.slice(last.end);
  return text + (text && !text.endsWith('\n') ? eol : '') + line + eol;
}

/** A new AssemblyInfo file (when a legacy project has none). */
export function newAssemblyInfo(language: 'cs' | 'vb'): string {
  return language === 'cs'
    ? 'using System.Reflection;\r\nusing System.Runtime.InteropServices;\r\n\r\n'
    : 'Imports System.Reflection\r\nImports System.Runtime.InteropServices\r\n\r\n';
}
