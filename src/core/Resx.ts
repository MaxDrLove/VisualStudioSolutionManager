// Managed resources (.resx): reads and edits entries through XmlEdit (format preserved), and generates the strongly
// typed resource class like Visual Studio's ResXFileCodeGenerator / PublicResXFileCodeGenerator
// (StronglyTypedResourceBuilder) for C# and Visual Basic. No vscode import: unit tested.
import { XmlDocument, XmlElement, encodeText, encodeAttribute } from './XmlEdit';

export interface ResxEntry {
  name: string;
  value: string;
  comment: string;
  type?: string;
  mimetype?: string;
  /** For ResXFileRef entries: the referenced file (relative to the .resx) and its type. */
  fileRef?: { path: string; type: string; encoding?: string };
  kind: 'string' | 'file' | 'object';
}

export const fileRefType = 'System.Resources.ResXFileRef, System.Windows.Forms';
const winforms = 'System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089';
const mscorlib = 'mscorlib, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089';
const drawing = 'System.Drawing, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a';

/** Type written for a file added with "Add Existing File", like VS (images, icons, audio, text, other files). */
export function fileRefTypeFor(extension: string): { type: string; encoding?: string; category: 'images' | 'icons' | 'audio' | 'files' } {
  const ext = extension.toLowerCase();
  if (['.png', '.bmp', '.gif', '.jpg', '.jpeg', '.tif', '.tiff', '.emf', '.wmf', '.exif'].includes(ext)) {
    return { type: `System.Drawing.Bitmap, ${drawing}`, category: 'images' };
  }
  if (ext === '.ico') return { type: `System.Drawing.Icon, ${drawing}`, category: 'icons' };
  if (ext === '.wav') return { type: `System.IO.MemoryStream, ${mscorlib}`, category: 'audio' };
  if (['.txt', '.xml', '.htm', '.html', '.css', '.js', '.json', '.csv', '.sql', '.xsd', '.xsl', '.xslt', '.config', '.md'].includes(ext)) {
    return { type: `System.String, ${mscorlib}`, encoding: 'utf-8', category: 'files' };
  }
  return { type: `System.Byte[], ${mscorlib}`, category: 'files' };
}

const isStringType = (type: string | undefined) => !type || /^System\.String(,|$)/.test(type);

function entryOf(element: XmlElement): ResxEntry {
  const name = XmlDocument.attribute(element, 'name') ?? '';
  const type = XmlDocument.attribute(element, 'type');
  const mimetype = XmlDocument.attribute(element, 'mimetype');
  const value = XmlDocument.textOf(XmlDocument.element(element, 'value'));
  const comment = XmlDocument.textOf(XmlDocument.element(element, 'comment'));
  if (type && /^System\.Resources\.ResXFileRef\b/.test(type)) {
    const [path, fileType, encoding] = value.split(';');
    return { name, value, comment, type, mimetype, kind: 'file', fileRef: { path: path.trim(), type: (fileType ?? '').trim(), encoding: encoding?.trim() } };
  }
  return { name, value, comment, type, mimetype, kind: !mimetype && isStringType(type) ? 'string' : 'object' };
}

export function readResx(text: string): ResxEntry[] {
  const document = new XmlDocument(text);
  return XmlDocument.elements(document.root, 'data').map(entryOf);
}

const dataElement = (document: XmlDocument, name: string) =>
  XmlDocument.elements(document.root, 'data').find(e => XmlDocument.attribute(e, 'name') === name);

/** Checks a resource name like the VS editor: not empty, unique (case-insensitive). */
export function validateName(entries: ResxEntry[], name: string, except?: string): string | undefined {
  if (!name.trim()) return 'The resource name cannot be empty.';
  if (entries.some(e => e.name !== except && e.name.toLowerCase() === name.toLowerCase())) return `The resource name "${name}" already exists.`;
  return undefined;
}

/** Warning shown for names that are not valid identifiers (the generated property uses a fixed-up name). */
export function nameWarning(name: string): string | undefined {
  return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ? undefined : `"${name}" is not a valid identifier: the generated property is named ${propertyName(name)}.`;
}

function dataMarkup(entry: { name: string; value: string; comment?: string; type?: string; mimetype?: string }, indent: string, unit: string, eol: string): string {
  const attributes = [`name="${encodeAttribute(entry.name)}"`];
  if (entry.type) attributes.push(`type="${encodeAttribute(entry.type)}"`);
  if (entry.mimetype) attributes.push(`mimetype="${encodeAttribute(entry.mimetype)}"`);
  if (!entry.type && !entry.mimetype) attributes.push('xml:space="preserve"');
  const comment = entry.comment ? `${eol}${indent}${unit}<comment>${encodeText(entry.comment)}</comment>` : '';
  return `<data ${attributes.join(' ')}>${eol}${indent}${unit}<value>${encodeText(entry.value)}</value>${comment}${eol}${indent}</data>`;
}

/** Adds a string (or a file reference when `type` is set); refuses duplicate names. */
export function addEntry(text: string, entry: { name: string; value: string; comment?: string; type?: string; mimetype?: string }): string {
  const error = validateName(readResx(text), entry.name);
  if (error) throw new Error(error);
  const document = new XmlDocument(text);
  if (entry.type?.startsWith('System.Resources.ResXFileRef') && !XmlDocument.elements(document.root, 'assembly')
    .some(a => XmlDocument.attribute(a, 'alias') === 'System.Windows.Forms')) {
    const firstData = XmlDocument.elements(document.root, 'data')[0];
    document.insert(document.root, () => `<assembly alias="System.Windows.Forms" name="${winforms}" />`, firstData ? { before: firstData } : {});
  }
  const data = XmlDocument.elements(document.root, 'data');
  const anchor = data[data.length - 1];
  document.insert(document.root, (indent, unit, eol) => dataMarkup(entry, indent, unit, eol), anchor ? { after: anchor } : {});
  return document.text;
}

export function removeEntry(text: string, name: string): string {
  const document = new XmlDocument(text);
  const element = dataElement(document, name);
  if (!element) throw new Error(`The resource ${name} was not found.`);
  document.remove(element);
  return document.text;
}

export function renameEntry(text: string, name: string, newName: string): string {
  if (name === newName) return text;
  const error = validateName(readResx(text), newName, name);
  if (error) throw new Error(error);
  const document = new XmlDocument(text);
  const element = dataElement(document, name);
  if (!element) throw new Error(`The resource ${name} was not found.`);
  document.setAttribute(element, 'name', newName);
  return document.text;
}

/** Sets the value or the comment of an entry (an empty comment removes the element). */
export function setEntry(text: string, name: string, field: 'value' | 'comment', value: string): string {
  const document = new XmlDocument(text);
  const element = dataElement(document, name);
  if (!element) throw new Error(`The resource ${name} was not found.`);
  const child = XmlDocument.element(element, field);
  if (child) {
    if (field === 'comment' && !value) document.remove(child);
    else document.setText(child, value);
  } else if (value) {
    const after = XmlDocument.element(element, 'value');
    document.insert(element, () => `<${field}>${encodeText(value)}</${field}>`, after && field === 'comment' ? { after } : {});
  }
  return document.text;
}

/** Sets the value of a resource in a culture file, adding the entry when missing (Localization Manager). */
export function setOrAddString(text: string, name: string, value: string, comment?: string): string {
  const document = new XmlDocument(text);
  if (dataElement(document, name)) return setEntry(text, name, 'value', value);
  return addEntry(text, { name, value, comment });
}

/** An empty .resx with the standard headers (and the schema comment-free layout used by new VS resource files). */
export function emptyResx(eol = '\r\n'): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<root>',
    '  <xsd:schema id="root" xmlns="" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:msdata="urn:schemas-microsoft-com:xml-msdata">',
    '    <xsd:import namespace="http://www.w3.org/XML/1998/namespace" />',
    '    <xsd:element name="root" msdata:IsDataSet="true">',
    '      <xsd:complexType>',
    '        <xsd:choice maxOccurs="unbounded">',
    '          <xsd:element name="metadata">',
    '            <xsd:complexType>',
    '              <xsd:sequence>',
    '                <xsd:element name="value" type="xsd:string" minOccurs="0" />',
    '              </xsd:sequence>',
    '              <xsd:attribute name="name" use="required" type="xsd:string" />',
    '              <xsd:attribute name="type" type="xsd:string" />',
    '              <xsd:attribute name="mimetype" type="xsd:string" />',
    '              <xsd:attribute ref="xml:space" />',
    '            </xsd:complexType>',
    '          </xsd:element>',
    '          <xsd:element name="assembly">',
    '            <xsd:complexType>',
    '              <xsd:attribute name="alias" type="xsd:string" />',
    '              <xsd:attribute name="name" type="xsd:string" />',
    '            </xsd:complexType>',
    '          </xsd:element>',
    '          <xsd:element name="data">',
    '            <xsd:complexType>',
    '              <xsd:sequence>',
    '                <xsd:element name="value" type="xsd:string" minOccurs="0" msdata:Ordinal="1" />',
    '                <xsd:element name="comment" type="xsd:string" minOccurs="0" msdata:Ordinal="2" />',
    '              </xsd:sequence>',
    '              <xsd:attribute name="name" type="xsd:string" use="required" msdata:Ordinal="1" />',
    '              <xsd:attribute name="type" type="xsd:string" msdata:Ordinal="3" />',
    '              <xsd:attribute name="mimetype" type="xsd:string" msdata:Ordinal="4" />',
    '              <xsd:attribute ref="xml:space" />',
    '            </xsd:complexType>',
    '          </xsd:element>',
    '          <xsd:element name="resheader">',
    '            <xsd:complexType>',
    '              <xsd:sequence>',
    '                <xsd:element name="value" type="xsd:string" minOccurs="0" msdata:Ordinal="1" />',
    '              </xsd:sequence>',
    '              <xsd:attribute name="name" type="xsd:string" use="required" />',
    '            </xsd:complexType>',
    '          </xsd:element>',
    '        </xsd:choice>',
    '      </xsd:complexType>',
    '    </xsd:element>',
    '  </xsd:schema>',
    '  <resheader name="resmimetype">',
    '    <value>text/microsoft-resx</value>',
    '  </resheader>',
    '  <resheader name="version">',
    '    <value>2.0</value>',
    '  </resheader>',
    '  <resheader name="reader">',
    `    <value>System.Resources.ResXResourceReader, ${winforms}</value>`,
    '  </resheader>',
    '  <resheader name="writer">',
    `    <value>System.Resources.ResXResourceWriter, ${winforms}</value>`,
    '  </resheader>',
    '</root>',
    ''
  ].join(eol);
}

/** A culture file with the same string keys as the base file and empty values to translate (Localization Manager "Add Culture"). */
export function cultureResx(baseText: string): string {
  const document = new XmlDocument(baseText);
  for (const entry of readResx(baseText)) {
    const element = dataElement(document, entry.name)!;
    if (entry.kind !== 'string') document.remove(element);
    else {
      const value = XmlDocument.element(element, 'value');
      if (value) document.setText(value, '');
    }
  }
  return document.text;
}

// ---- Strongly typed resource class ----

const csharpKeywords = new Set(('abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum '
  + 'event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator '
  + 'out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try '
  + 'typeof uint ulong unchecked unsafe ushort using virtual void volatile while').split(' '));
const vbKeywords = new Set(('addhandler addressof alias and andalso as boolean byref byte byval call case catch cbool cbyte cchar cdate cdbl cdec char cint '
  + 'class clng cobj const continue csbyte cshort csng cstr ctype cuint culng cushort date decimal declare default delegate dim directcast do double each else '
  + 'elseif end endif enum erase error event exit false finally for friend function get gettype getxmlnamespace global gosub goto handles if implements '
  + 'imports in inherits integer interface is isnot let lib like long loop me mod module mustinherit mustoverride mybase myclass namespace narrowing new next '
  + 'not nothing notinheritable notoverridable object of on operator option optional or orelse overloads overridable overrides paramarray partial private '
  + 'property protected public raiseevent readonly redim rem removehandler resume return sbyte select set shadows shared short single static step stop '
  + 'string structure sub synclock then throw to true try trycast typeof uinteger ulong ushort using variant wend when while widening with withevents '
  + 'writeonly xor').split(' '));

/** Property name generated for a resource name (invalid characters replaced by _, like StronglyTypedResourceBuilder). */
export function propertyName(name: string, language: 'cs' | 'vb' = 'cs'): string {
  let result = name.replace(/[^\p{L}\p{N}_]/gu, '_');
  if (!result || /^\p{N}/u.test(result)) result = `_${result}`;
  if (language === 'cs' ? csharpKeywords.has(result) : vbKeywords.has(result.toLowerCase())) result = `_${result}`;
  return result;
}

export interface GeneratorOptions {
  language: 'cs' | 'vb';
  /** Namespace of the class (C#), or the VB namespace relative to the root namespace ('' for none). */
  namespace: string;
  className: string;
  /** Manifest resource name: RootNamespace[.Folder].Name. */
  baseName: string;
  isPublic: boolean;
  /** VB "My Project\Resources.resx": a module in My.Resources (VbMyResourcesResXFileCodeGenerator). */
  myResources?: boolean;
  /** C# file-scoped style is never used: the generator writes a block namespace, like VS. */
  eol?: string;
}

const reserved = new Set(['ResourceManager', 'Culture']);

const header = (comment: string) => [
  `${comment}------------------------------------------------------------------------------`,
  `${comment} <auto-generated>`,
  `${comment}     This code was generated by a tool.`,
  `${comment}`,
  `${comment}     Changes to this file may cause incorrect behavior and will be lost if`,
  `${comment}     the code is regenerated.`,
  `${comment} </auto-generated>`,
  `${comment}------------------------------------------------------------------------------`
];

/** Text of the doc comment of a resource, like StronglyTypedResourceBuilder (XML-escaped, truncated after 512 characters). */
function docComment(entry: ResxEntry): string[] {
  let summary: string;
  if (entry.kind === 'string' || (entry.kind === 'file' && /^System\.String\b/.test(entry.fileRef!.type))) {
    let value = entry.kind === 'string' ? entry.value : `the content of ${entry.fileRef!.path}`;
    if (value.length > 512) value = `${value.slice(0, 512)} [rest of string was truncated]`;
    summary = `Looks up a localized string similar to ${value}.`;
  } else summary = `Looks up a localized resource of type ${clrType(entry) ?? 'System.Object'}.`;
  return summary.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').split(/\r\n|\r|\n/);
}

/** CLR type name of a non-string resource (assembly qualification removed), undefined for streams. */
function clrType(entry: ResxEntry): string | undefined {
  const type = entry.kind === 'file' ? entry.fileRef!.type : entry.type;
  if (!type) return entry.mimetype ? 'System.Byte[]' : 'System.String';
  const name = type.split(',')[0].trim();
  return name;
}

type PropertyKind = { kind: 'string' } | { kind: 'stream' } | { kind: 'object'; type: string };

function propertyKind(entry: ResxEntry): PropertyKind {
  if (entry.kind === 'string') return { kind: 'string' };
  const type = clrType(entry) ?? 'System.Object';
  if (type === 'System.String') return { kind: 'string' };
  if (type === 'System.IO.MemoryStream' || type === 'System.IO.UnmanagedMemoryStream') return { kind: 'stream' };
  return { kind: 'object', type };
}

const csType = (type: string) => type === 'System.Byte[]' ? 'byte[]' : type;
const vbType = (type: string) => type === 'System.Byte[]' ? 'Byte()' : type;

/** Generates Resources.Designer.cs / .vb. Names that cannot become members (duplicates, reserved) are skipped like VS. */
export function generateResourceClass(entries: ResxEntry[], options: GeneratorOptions): string {
  const eol = options.eol ?? '\r\n';
  const members: { entry: ResxEntry; name: string }[] = [];
  const seen = new Set<string>();
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.name < b.name ? -1 : 1))) {
    const name = propertyName(entry.name, options.language);
    const key = options.language === 'vb' ? name.toLowerCase() : name;
    if (reserved.has(name) || name === options.className || seen.has(key)) continue;
    seen.add(key);
    members.push({ entry, name });
  }
  return (options.language === 'vb' ? generateVb(members, options) : generateCs(members, options)).join(eol) + eol;
}

function generateCs(members: { entry: ResxEntry; name: string }[], o: GeneratorOptions): string[] {
  const access = o.isPublic ? 'public' : 'internal';
  const inner = o.namespace ? '    ' : '';
  const lines = [...header('//'), ''];
  if (o.namespace) lines.push(`namespace ${o.namespace} {`);
  const body: string[] = [
    'using System;',
    '',
    '',
    '/// <summary>',
    '///   A strongly-typed resource class, for looking up localized strings, etc.',
    '/// </summary>',
    '// This class was auto-generated by the StronglyTypedResourceBuilder',
    '// class via a tool like ResGen or Visual Studio.',
    '// To add or remove a member, edit your .ResX file then rerun ResGen',
    '// with the /str option, or rebuild your VS project.',
    '[global::System.CodeDom.Compiler.GeneratedCodeAttribute("System.Resources.Tools.StronglyTypedResourceBuilder", "17.0.0.0")]',
    '[global::System.Diagnostics.DebuggerNonUserCodeAttribute()]',
    '[global::System.Runtime.CompilerServices.CompilerGeneratedAttribute()]',
    `${access} class ${o.className} {`,
    '    ',
    '    private static global::System.Resources.ResourceManager resourceMan;',
    '    ',
    '    private static global::System.Globalization.CultureInfo resourceCulture;',
    '    ',
    '    [global::System.Diagnostics.CodeAnalysis.SuppressMessageAttribute("Microsoft.Performance", "CA1811:AvoidUncalledPrivateCode")]',
    `    internal ${o.className}() {`,
    '    }',
    '    ',
    '    /// <summary>',
    '    ///   Returns the cached ResourceManager instance used by this class.',
    '    /// </summary>',
    '    [global::System.ComponentModel.EditorBrowsableAttribute(global::System.ComponentModel.EditorBrowsableState.Advanced)]',
    `    ${access} static global::System.Resources.ResourceManager ResourceManager {`,
    '        get {',
    '            if (object.ReferenceEquals(resourceMan, null)) {',
    `                global::System.Resources.ResourceManager temp = new global::System.Resources.ResourceManager("${o.baseName}", typeof(${o.className}).Assembly);`,
    '                resourceMan = temp;',
    '            }',
    '            return resourceMan;',
    '        }',
    '    }',
    '    ',
    '    /// <summary>',
    '    ///   Overrides the current thread\'s CurrentUICulture property for all',
    '    ///   resource lookups using this strongly typed resource class.',
    '    /// </summary>',
    '    [global::System.ComponentModel.EditorBrowsableAttribute(global::System.ComponentModel.EditorBrowsableState.Advanced)]',
    `    ${access} static global::System.Globalization.CultureInfo Culture {`,
    '        get {',
    '            return resourceCulture;',
    '        }',
    '        set {',
    '            resourceCulture = value;',
    '        }',
    '    }'
  ];
  for (const { entry, name } of members) {
    const kind = propertyKind(entry);
    const name_ = JSON.stringify(entry.name);
    body.push('    ', '    /// <summary>', ...docComment(entry).map((line, i) => `    ///${i ? ' ' : '   '}${line}`), '    /// </summary>');
    if (kind.kind === 'string') {
      body.push(`    ${access} static string ${name} {`, '        get {', `            return ResourceManager.GetString(${name_}, resourceCulture);`, '        }', '    }');
    } else if (kind.kind === 'stream') {
      body.push(`    ${access} static System.IO.UnmanagedMemoryStream ${name} {`, '        get {',
        `            return ResourceManager.GetStream(${name_}, resourceCulture);`, '        }', '    }');
    } else {
      const type = csType(kind.type);
      body.push(`    ${access} static ${type} ${name} {`, '        get {', `            object obj = ResourceManager.GetObject(${name_}, resourceCulture);`,
        `            return ((${type})(obj));`, '        }', '    }');
    }
  }
  body.push('}');
  lines.push(...body.map(line => line ? inner + line : line));
  if (o.namespace) lines.push('}');
  return lines;
}

function generateVb(members: { entry: ResxEntry; name: string }[], o: GeneratorOptions): string[] {
  const access = o.isPublic ? 'Public' : 'Friend';
  const module = !!o.myResources;
  const shared = module ? '' : 'Shared ';
  const namespace = module ? 'My.Resources' : o.namespace;
  const inner = namespace ? '    ' : '';
  const lines = [...header("'"), '', 'Option Strict On', 'Option Explicit On', '', 'Imports System', ''];
  if (namespace) lines.push(`Namespace ${namespace}`, '    ');
  const attributes = [
    '<Global.System.CodeDom.Compiler.GeneratedCodeAttribute("System.Resources.Tools.StronglyTypedResourceBuilder", "17.0.0.0"),  _',
    ' Global.System.Diagnostics.DebuggerNonUserCodeAttribute(),  _',
    module ? ' Global.System.Runtime.CompilerServices.CompilerGeneratedAttribute(),  _' : ' Global.System.Runtime.CompilerServices.CompilerGeneratedAttribute()>  _',
    ...module ? [' Global.Microsoft.VisualBasic.HideModuleNameAttribute()>  _'] : []
  ];
  const body: string[] = [
    "'This class was auto-generated by the StronglyTypedResourceBuilder",
    "'class via a tool like ResGen or Visual Studio.",
    "'To add or remove a member, edit your .ResX file then rerun ResGen",
    "'with the /str option, or rebuild your VS project.",
    "'''<summary>",
    "'''  A strongly-typed resource class, for looking up localized strings, etc.",
    "'''</summary>",
    ...attributes,
    module ? `${access} Module ${o.className}` : `${access} Class ${o.className}`,
    '    ',
    `    Private ${shared}resourceMan As Global.System.Resources.ResourceManager`,
    '    ',
    `    Private ${shared}resourceCulture As Global.System.Globalization.CultureInfo`,
    '    '
  ];
  if (!module) {
    body.push(
      '    <Global.System.Diagnostics.CodeAnalysis.SuppressMessageAttribute("Microsoft.Performance", "CA1811:AvoidUncalledPrivateCode")>  _',
      '    Friend Sub New()',
      '        MyBase.New',
      '    End Sub',
      '    ');
  }
  body.push(
    "    '''<summary>",
    "    '''  Returns the cached ResourceManager instance used by this class.",
    "    '''</summary>",
    '    <Global.System.ComponentModel.EditorBrowsableAttribute(Global.System.ComponentModel.EditorBrowsableState.Advanced)>  _',
    `    ${access} ${shared}ReadOnly Property ResourceManager() As Global.System.Resources.ResourceManager`,
    '        Get',
    '            If Object.ReferenceEquals(resourceMan, Nothing) Then',
    `                Dim temp As Global.System.Resources.ResourceManager = New Global.System.Resources.ResourceManager("${o.baseName}", GetType(${o.className}).Assembly)`,
    '                resourceMan = temp',
    '            End If',
    '            Return resourceMan',
    '        End Get',
    '    End Property',
    '    ',
    "    '''<summary>",
    "    '''  Overrides the current thread's CurrentUICulture property for all",
    "    '''  resource lookups using this strongly typed resource class.",
    "    '''</summary>",
    '    <Global.System.ComponentModel.EditorBrowsableAttribute(Global.System.ComponentModel.EditorBrowsableState.Advanced)>  _',
    `    ${access} ${shared}Property Culture() As Global.System.Globalization.CultureInfo`,
    '        Get',
    '            Return resourceCulture',
    '        End Get',
    '        Set',
    '            resourceCulture = value',
    '        End Set',
    '    End Property');
  for (const { entry, name } of members) {
    const kind = propertyKind(entry);
    const name_ = `"${entry.name.replace(/"/g, '""')}"`;
    body.push('    ', "    '''<summary>", ...docComment(entry).map((line, i) => `    '''${i ? ' ' : '  '}${line}`), "    '''</summary>");
    if (kind.kind === 'string') {
      body.push(`    ${access} ${shared}ReadOnly Property ${name}() As String`, '        Get',
        `            Return ResourceManager.GetString(${name_}, resourceCulture)`, '        End Get', '    End Property');
    } else if (kind.kind === 'stream') {
      body.push(`    ${access} ${shared}ReadOnly Property ${name}() As System.IO.UnmanagedMemoryStream`, '        Get',
        `            Return ResourceManager.GetStream(${name_}, resourceCulture)`, '        End Get', '    End Property');
    } else {
      const type = vbType(kind.type);
      body.push(`    ${access} ${shared}ReadOnly Property ${name}() As ${type}`, '        Get',
        `            Dim obj As Object = ResourceManager.GetObject(${name_}, resourceCulture)`, `            Return CType(obj,${type})`,
        '        End Get', '    End Property');
    }
  }
  body.push(module ? 'End Module' : 'End Class');
  lines.push(...body.map(line => line ? inner + line : line));
  if (namespace) lines.push('End Namespace');
  return lines;
}

export const resxGenerators = {
  internal: 'ResXFileCodeGenerator',
  public: 'PublicResXFileCodeGenerator',
  vbMy: 'VbMyResourcesResXFileCodeGenerator'
};

/** Access modifier of a .resx from its Generator metadata: internal, public or none. */
export function accessOf(generator: string | undefined): 'internal' | 'public' | 'none' {
  const value = (generator ?? '').toLowerCase();
  if (value === 'publicresxfilecodegenerator') return 'public';
  if (value === 'resxfilecodegenerator' || value === 'vbmyresourcesresxfilecodegenerator') return 'internal';
  return 'none';
}

/** Culture of a resource file name (Strings.fr-FR.resx -> fr-FR) when it names a known language; undefined for the base file. */
export function cultureOf(fileName: string): string | undefined {
  const match = /\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.resx$/i.exec(fileName);
  if (!match) return undefined;
  try {
    const language = match[1].split('-')[0];
    const known = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(language);
    return known && Intl.getCanonicalLocales(match[1])[0] ? match[1] : undefined;
  } catch {
    return undefined;
  }
}

/** Display name of a culture, e.g. fr-FR -> "French (France)". */
export function cultureName(culture: string, locale = 'en'): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language', languageDisplay: 'standard' }).of(culture) ?? culture;
  } catch {
    return culture;
  }
}
