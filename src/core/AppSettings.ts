// Application settings (.settings): the Settings designer model, the generated Settings.Designer.cs/.vb (like
// Visual Studio's SettingsSingleFileGenerator) and the synchronization of App.config sections
// (userSettings/applicationSettings/connectionStrings). Edits go through XmlEdit, so formatting is kept.
// No vscode import: unit tested.
import { XmlDocument, XmlElement, encodeText, encodeAttribute } from './XmlEdit';

export interface Setting {
  name: string;
  type: string;
  scope: 'User' | 'Application';
  value: string;
  generateDefaultValueInCode: boolean;
  /** Raw DesignTimeValue (connection strings, web service URLs). */
  designTimeValue?: string;
  provider?: string;
  description?: string;
  roaming?: boolean;
}

export interface SettingsFile {
  namespace: string;
  className: string;
  useMySettingsClassName: boolean;
  settings: Setting[];
}

export const connectionStringType = '(Connection string)';
export const webServiceType = '(Web Service URL)';

/** Types offered in the Type column, like the VS Settings designer. */
export const settingTypes = [
  'System.Boolean', 'System.Byte', 'System.Char', 'System.DateTime', 'System.Decimal', 'System.Double', 'System.Guid', 'System.Int16',
  'System.Int32', 'System.Int64', 'System.SByte', 'System.Single', 'System.String', 'System.Collections.Specialized.StringCollection',
  'System.Drawing.Color', 'System.Drawing.Font', 'System.Drawing.Point', 'System.Drawing.Size', 'System.TimeSpan', 'System.UInt16',
  'System.UInt32', 'System.UInt64', connectionStringType, webServiceType
];

/** Short names shown by the designer (bool, int, string...). */
export const typeDisplay: Record<string, string> = {
  'System.Boolean': 'bool', 'System.Byte': 'byte', 'System.Char': 'char', 'System.DateTime': 'System.DateTime', 'System.Decimal': 'decimal',
  'System.Double': 'double', 'System.Guid': 'System.Guid', 'System.Int16': 'short', 'System.Int32': 'int', 'System.Int64': 'long',
  'System.SByte': 'sbyte', 'System.Single': 'float', 'System.String': 'string', 'System.UInt16': 'ushort', 'System.UInt32': 'uint',
  'System.UInt64': 'ulong', 'System.TimeSpan': 'System.TimeSpan'
};

const settingsNs = 'http://schemas.microsoft.com/VisualStudio/2004/01/settings';

export function readSettings(text: string): SettingsFile {
  const document = new XmlDocument(text);
  const root = document.root;
  const settings = XmlDocument.elements(XmlDocument.element(root, 'Settings') ?? root, 'Setting').map(settingOf);
  return {
    namespace: XmlDocument.attribute(root, 'GeneratedClassNamespace') ?? '',
    className: XmlDocument.attribute(root, 'GeneratedClassName') ?? 'Settings',
    useMySettingsClassName: XmlDocument.attribute(root, 'UseMySettingsClassName')?.toLowerCase() === 'true',
    settings
  };
}

function settingOf(element: XmlElement): Setting {
  const values = XmlDocument.elements(element, 'Value');
  const value = values.find(v => (XmlDocument.attribute(v, 'Profile') ?? '(Default)') === '(Default)') ?? values[0];
  const designTime = XmlDocument.elements(element, 'DesignTimeValue')[0];
  return {
    name: XmlDocument.attribute(element, 'Name') ?? '',
    type: XmlDocument.attribute(element, 'Type') ?? 'System.String',
    scope: XmlDocument.attribute(element, 'Scope') === 'Application' ? 'Application' : 'User',
    value: XmlDocument.textOf(value),
    generateDefaultValueInCode: XmlDocument.attribute(element, 'GenerateDefaultValueInCode')?.toLowerCase() !== 'false',
    designTimeValue: designTime ? XmlDocument.textOf(designTime) : undefined,
    provider: XmlDocument.attribute(element, 'Provider'),
    description: XmlDocument.attribute(element, 'Description'),
    roaming: XmlDocument.attribute(element, 'Roaming')?.toLowerCase() === 'true'
  };
}

export function emptySettings(namespace: string, className = 'Settings', useMySettings = false): string {
  const my = useMySettings ? ' UseMySettingsClassName="true"' : '';
  return `<?xml version='1.0' encoding='utf-8'?>\r\n<SettingsFile xmlns="${settingsNs}" CurrentProfile="(Default)"`
    + `${namespace ? ` GeneratedClassNamespace="${encodeAttribute(namespace)}"` : ''} GeneratedClassName="${encodeAttribute(className)}"${my}>\r\n`
    + '  <Profiles />\r\n  <Settings />\r\n</SettingsFile>\r\n';
}

export function validateSettingName(settings: Setting[], name: string, except?: string): string | undefined {
  if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) return `"${name}" is not a valid identifier.`;
  if (settings.some(s => s.name !== except && s.name.toLowerCase() === name.toLowerCase())) return `A setting named "${name}" already exists.`;
  if (['Default', 'Properties', 'Item', 'Context', 'Providers', 'PropertyValues', 'SettingsKey'].includes(name)) {
    return `"${name}" is a reserved name.`;
  }
  return undefined;
}

/** Validates a value for its type (bool, numbers, Guid, TimeSpan...); unknown types accept any text. */
export function validateSettingValue(type: string, value: string): string | undefined {
  if (value === '') return undefined;
  const integer = (min: bigint, max: bigint) => {
    if (!/^[+-]?\d+$/.test(value.trim())) return `"${value}" is not a valid ${typeDisplay[type]}.`;
    const number = BigInt(value.trim());
    return number < min || number > max ? `${value} is outside the range of ${typeDisplay[type]}.` : undefined;
  };
  switch (type) {
    case 'System.Boolean': return /^(true|false)$/i.test(value.trim()) ? undefined : `"${value}" is not a valid bool (True or False).`;
    case 'System.Byte': return integer(0n, 255n);
    case 'System.SByte': return integer(-128n, 127n);
    case 'System.Int16': return integer(-32768n, 32767n);
    case 'System.UInt16': return integer(0n, 65535n);
    case 'System.Int32': return integer(-2147483648n, 2147483647n);
    case 'System.UInt32': return integer(0n, 4294967295n);
    case 'System.Int64': return integer(-9223372036854775808n, 9223372036854775807n);
    case 'System.UInt64': return integer(0n, 18446744073709551615n);
    case 'System.Single': case 'System.Double': case 'System.Decimal':
      return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim()) ? undefined : `"${value}" is not a valid number.`;
    case 'System.Char': return [...value].length === 1 ? undefined : 'A char value is a single character.';
    case 'System.Guid':
      return /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(value.trim()) ? undefined : `"${value}" is not a valid Guid.`;
    case 'System.TimeSpan': return /^-?(\d+\.)?\d{1,2}:\d{1,2}(:\d{1,2}(\.\d{1,7})?)?$/.test(value.trim()) ? undefined : `"${value}" is not a valid TimeSpan (e.g. 00:30:00).`;
    default: return undefined;
  }
}

const settingElement = (document: XmlDocument, name: string) =>
  XmlDocument.elements(XmlDocument.element(document.root, 'Settings') ?? document.root, 'Setting').find(e => XmlDocument.attribute(e, 'Name') === name);

function settingsElement(document: XmlDocument): XmlElement {
  let element = XmlDocument.element(document.root, 'Settings');
  if (!element) {
    document.insert(document.root, () => '<Settings />');
    element = XmlDocument.element(document.root, 'Settings')!;
  }
  return element;
}

/** Serialized connection string, as VS stores it in DesignTimeValue. */
function serializedConnectionString(value: string, eol: string): string {
  return `<?xml version="1.0" encoding="utf-16"?>${eol}<SerializableConnectionString xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" `
    + `xmlns:xsd="http://www.w3.org/2001/XMLSchema">${eol}  <ConnectionString>${encodeText(value)}</ConnectionString>${eol}</SerializableConnectionString>`;
}

function settingMarkup(setting: Setting, indent: string, unit: string, eol: string): string {
  const attributes = [`Name="${encodeAttribute(setting.name)}"`];
  if (setting.type === connectionStringType || setting.type === webServiceType) attributes.push(`Type="${encodeAttribute(setting.type)}"`);
  else attributes.push(`Type="${encodeAttribute(setting.type)}"`);
  attributes.push(`Scope="${setting.scope}"`);
  const lines = [`<Setting ${attributes.join(' ')}>`];
  if (setting.type === connectionStringType) {
    lines.push(`${indent}${unit}<DesignTimeValue Profile="(Default)">${encodeText(serializedConnectionString(setting.value, eol))}</DesignTimeValue>`);
  }
  lines.push(`${indent}${unit}<Value Profile="(Default)">${encodeText(setting.value)}</Value>`, `${indent}</Setting>`);
  return lines.join(eol);
}

export type SettingChange =
  | { action: 'add'; setting: Partial<Setting> & { name: string } }
  | { action: 'remove'; name: string }
  | { action: 'rename'; name: string; newName: string }
  | { action: 'set'; name: string; field: 'type' | 'scope' | 'value'; value: string };

export function editSettings(text: string, change: SettingChange): string {
  const file = readSettings(text);
  const document = new XmlDocument(text);
  switch (change.action) {
    case 'add': {
      const error = validateSettingName(file.settings, change.setting.name);
      if (error) throw new Error(error);
      const setting: Setting = {
        type: 'System.String', scope: 'User', value: '', generateDefaultValueInCode: true, ...change.setting
      } as Setting;
      if (setting.type === connectionStringType) setting.scope = 'Application';
      const valueError = validateSettingValue(setting.type, setting.value);
      if (valueError) throw new Error(valueError);
      const parent = settingsElement(document);
      document.insert(parent, (indent, unit, eol) => settingMarkup(setting, indent, unit, eol));
      return document.text;
    }
    case 'remove': {
      const element = settingElement(document, change.name);
      if (!element) throw new Error(`The setting ${change.name} was not found.`);
      document.remove(element);
      const parent = XmlDocument.element(document.root, 'Settings');
      if (parent && !XmlDocument.elements(parent).length && !parent.children.some(c => c.kind === 'comment')) {
        document.replaceNode(parent, '<Settings />');
      }
      return document.text;
    }
    case 'rename': {
      if (change.name === change.newName) return text;
      const error = validateSettingName(file.settings, change.newName, change.name);
      if (error) throw new Error(error);
      const element = settingElement(document, change.name);
      if (!element) throw new Error(`The setting ${change.name} was not found.`);
      document.setAttribute(element, 'Name', change.newName);
      return document.text;
    }
    case 'set': {
      const element = settingElement(document, change.name);
      const setting = file.settings.find(s => s.name === change.name);
      if (!element || !setting) throw new Error(`The setting ${change.name} was not found.`);
      if (change.field === 'scope') {
        if (change.value !== 'User' && change.value !== 'Application') throw new Error(`Unknown scope ${change.value}.`);
        if (setting.type === connectionStringType && change.value === 'User') throw new Error('Connection strings are always application settings.');
        document.setAttribute(element, 'Scope', change.value);
        return document.text;
      }
      if (change.field === 'type') {
        if (!change.value.trim()) throw new Error('The type is empty.');
        const valueError = validateSettingValue(change.value, setting.value);
        document.setAttribute(element, 'Type', change.value);
        let updated = document.text;
        // Like VS, a value that is not valid for the new type is reset.
        if (valueError) updated = editSettings(updated, { action: 'set', name: change.name, field: 'value', value: '' });
        if (change.value === connectionStringType) {
          updated = editSettings(updated, { action: 'set', name: change.name, field: 'scope', value: 'Application' });
          updated = setDesignTimeValue(updated, change.name, serializedConnectionString(readSettings(updated).settings.find(s => s.name === change.name)!.value, document.eol));
        } else updated = setDesignTimeValue(updated, change.name, undefined);
        return updated;
      }
      const valueError = validateSettingValue(setting.type, change.value);
      if (valueError) throw new Error(valueError);
      const values = XmlDocument.elements(element, 'Value');
      const value = values.find(v => (XmlDocument.attribute(v, 'Profile') ?? '(Default)') === '(Default)') ?? values[0];
      if (value) document.setText(value, change.value);
      else document.insert(element, () => `<Value Profile="(Default)">${encodeText(change.value)}</Value>`);
      let updated = document.text;
      if (setting.type === connectionStringType) updated = setDesignTimeValue(updated, change.name, serializedConnectionString(change.value, document.eol));
      return updated;
    }
  }
}

function setDesignTimeValue(text: string, name: string, value: string | undefined): string {
  const document = new XmlDocument(text);
  const element = settingElement(document, name)!;
  const existing = XmlDocument.elements(element, 'DesignTimeValue')[0];
  if (value === undefined) {
    if (existing) document.remove(existing);
  } else if (existing) document.setText(existing, value);
  else {
    const first = XmlDocument.elements(element)[0];
    document.insert(element, () => `<DesignTimeValue Profile="(Default)">${encodeText(value)}</DesignTimeValue>`, first ? { before: first } : {});
  }
  return document.text;
}

// ---- Generated code ----

const csTypes: Record<string, string> = {
  'System.Boolean': 'bool', 'System.Byte': 'byte', 'System.Char': 'char', 'System.Decimal': 'decimal', 'System.Double': 'double',
  'System.Int16': 'short', 'System.Int32': 'int', 'System.Int64': 'long', 'System.SByte': 'sbyte', 'System.Single': 'float',
  'System.String': 'string', 'System.UInt16': 'ushort', 'System.UInt32': 'uint', 'System.UInt64': 'ulong', 'System.Object': 'object'
};
const vbTypes: Record<string, string> = {
  'System.Boolean': 'Boolean', 'System.Byte': 'Byte', 'System.Char': 'Char', 'System.DateTime': 'Date', 'System.Decimal': 'Decimal',
  'System.Double': 'Double', 'System.Int16': 'Short', 'System.Int32': 'Integer', 'System.Int64': 'Long', 'System.SByte': 'SByte',
  'System.Single': 'Single', 'System.String': 'String', 'System.UInt16': 'UShort', 'System.UInt32': 'UInteger', 'System.UInt64': 'ULong',
  'System.Object': 'Object'
};

const clrTypeOf = (setting: Setting) => setting.type === connectionStringType || setting.type === webServiceType ? 'System.String' : setting.type;
const csTypeName = (type: string) => csTypes[type] ?? `global::${type}`;
const vbTypeName = (type: string) => vbTypes[type] ?? `Global.${type}`;
const csString = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
const vbString = (value: string) => `"${value.replace(/"/g, '""').replace(/\r\n/g, '"&Global.Microsoft.VisualBasic.ChrW(13)&Global.Microsoft.VisualBasic.ChrW(10)&"')}"`;

export interface SettingsGeneratorOptions {
  language: 'cs' | 'vb';
  /** Namespace of the generated class (C#); for VB, the namespace relative to the root namespace. */
  namespace: string;
  isPublic: boolean;
  /** VB: root namespace of the project (My.Settings module). */
  rootNamespace?: string;
  eol?: string;
}

const autoGenerated = (comment: string) => [
  `${comment}------------------------------------------------------------------------------`,
  `${comment} <auto-generated>`,
  `${comment}     This code was generated by a tool.`,
  `${comment}`,
  `${comment}     Changes to this file may cause incorrect behavior and will be lost if`,
  `${comment}     the code is regenerated.`,
  `${comment} </auto-generated>`,
  `${comment}------------------------------------------------------------------------------`
];

const generatorAttribute = 'Microsoft.VisualStudio.Editors.SettingsDesigner.SettingsSingleFileGenerator';

/** Settings.Designer.cs / .vb, like SettingsSingleFileGenerator. */
export function generateSettingsClass(file: SettingsFile, options: SettingsGeneratorOptions): string {
  const eol = options.eol ?? '\r\n';
  return (options.language === 'vb' ? generateVb(file, options) : generateCs(file, options)).join(eol) + eol;
}

function generateCs(file: SettingsFile, o: SettingsGeneratorOptions): string[] {
  const inner = o.namespace ? '    ' : '';
  const access = o.isPublic ? 'public' : 'internal';
  const name = file.className;
  const body: string[] = [
    '[global::System.Runtime.CompilerServices.CompilerGeneratedAttribute()]',
    `[global::System.CodeDom.Compiler.GeneratedCodeAttribute("${generatorAttribute}", "17.0.0.0")]`,
    `${access} sealed partial class ${name} : global::System.Configuration.ApplicationSettingsBase {`,
    '    ',
    `    private static ${name} defaultInstance = ((${name})(global::System.Configuration.ApplicationSettingsBase.Synchronized(new ${name}())));`,
    '    ',
    `    public static ${name} Default {`,
    '        get {',
    '            return defaultInstance;',
    '        }',
    '    }'
  ];
  for (const setting of file.settings) {
    const type = csTypeName(clrTypeOf(setting));
    body.push('    ');
    if (setting.description) body.push(`    [global::System.Configuration.SettingsDescriptionAttribute(${csString(setting.description)})]`);
    body.push(`    [global::System.Configuration.${setting.scope === 'Application' ? 'ApplicationScopedSettingAttribute' : 'UserScopedSettingAttribute'}()]`);
    body.push('    [global::System.Diagnostics.DebuggerNonUserCodeAttribute()]');
    if (setting.type === connectionStringType) body.push('    [global::System.Configuration.SpecialSettingAttribute(global::System.Configuration.SpecialSetting.ConnectionString)]');
    if (setting.type === webServiceType) body.push('    [global::System.Configuration.SpecialSettingAttribute(global::System.Configuration.SpecialSetting.WebServiceUrl)]');
    if (setting.generateDefaultValueInCode) body.push(`    [global::System.Configuration.DefaultSettingValueAttribute(${csString(setting.value)})]`);
    if (setting.roaming) body.push('    [global::System.Configuration.SettingsManageabilityAttribute(global::System.Configuration.SettingsManageability.Roaming)]');
    body.push(`    public ${type} ${setting.name} {`, '        get {', `            return ((${type})(this[${csString(setting.name)}]));`, '        }');
    if (setting.scope === 'User') body.push('        set {', `            this[${csString(setting.name)}] = value;`, '        }');
    body.push('    }');
  }
  body.push('}');
  const lines = [...autoGenerated('//'), ''];
  if (o.namespace) lines.push(`namespace ${o.namespace} {`, '    ', '    ');
  lines.push(...body.map(line => line ? inner + line : line));
  if (o.namespace) lines.push('}');
  return lines;
}

function generateVb(file: SettingsFile, o: SettingsGeneratorOptions): string[] {
  const access = o.isPublic ? 'Public' : 'Friend';
  const my = file.useMySettingsClassName;
  const name = my ? 'MySettings' : file.className;
  const namespace = my ? 'My' : o.namespace;
  const root = o.rootNamespace ? `Global.${o.rootNamespace}.` : 'Global.';
  const inner = namespace ? '    ' : '';
  const body: string[] = [
    '<Global.System.Runtime.CompilerServices.CompilerGeneratedAttribute(),  _',
    ` Global.System.CodeDom.Compiler.GeneratedCodeAttribute("${generatorAttribute}", "17.0.0.0"),  _`,
    ' Global.System.ComponentModel.EditorBrowsableAttribute(Global.System.ComponentModel.EditorBrowsableState.Advanced)>  _',
    `Partial ${access} NotInheritable Class ${name}`,
    '    Inherits Global.System.Configuration.ApplicationSettingsBase',
    '    ',
    `    Private Shared defaultInstance As ${name} = CType(Global.System.Configuration.ApplicationSettingsBase.Synchronized(New ${name}()),${name})`,
    '    '
  ];
  if (my) {
    body.push(
      '#Region "My.Settings Auto-Save Functionality"',
      '#If _MyType = "WindowsForms" Then',
      '    Private Shared addedHandler As Boolean',
      '',
      '    Private Shared addedHandlerLockObject As New Object',
      '',
      '    <Global.System.Diagnostics.DebuggerNonUserCodeAttribute(), Global.System.ComponentModel.EditorBrowsableAttribute(Global.System.ComponentModel.EditorBrowsableState.Advanced)> _',
      '    Private Shared Sub AutoSaveSettings(sender As Global.System.Object, e As Global.System.EventArgs)',
      '        If My.Application.SaveMySettingsOnExit Then',
      '            My.Settings.Save()',
      '        End If',
      '    End Sub',
      '#End If',
      '#End Region',
      '    ',
      `    Public Shared ReadOnly Property [Default]() As ${name}`,
      '        Get',
      '            ',
      '#If _MyType = "WindowsForms" Then',
      '               If Not addedHandler Then',
      '                    SyncLock addedHandlerLockObject',
      '                        If Not addedHandler Then',
      '                            AddHandler My.Application.Shutdown, AddressOf AutoSaveSettings',
      '                            addedHandler = True',
      '                        End If',
      '                    End SyncLock',
      '                End If',
      '#End If',
      '            Return defaultInstance',
      '        End Get',
      '    End Property');
  } else {
    body.push(`    Public Shared ReadOnly Property [Default]() As ${name}`, '        Get', '            Return defaultInstance', '        End Get', '    End Property');
  }
  for (const setting of file.settings) {
    const type = vbTypeName(clrTypeOf(setting));
    const attributes = [];
    if (setting.description) attributes.push(`Global.System.Configuration.SettingsDescriptionAttribute(${vbString(setting.description)})`);
    attributes.push(`Global.System.Configuration.${setting.scope === 'Application' ? 'ApplicationScopedSettingAttribute' : 'UserScopedSettingAttribute'}()`);
    attributes.push('Global.System.Diagnostics.DebuggerNonUserCodeAttribute()');
    if (setting.type === connectionStringType) attributes.push('Global.System.Configuration.SpecialSettingAttribute(Global.System.Configuration.SpecialSetting.ConnectionString)');
    if (setting.type === webServiceType) attributes.push('Global.System.Configuration.SpecialSettingAttribute(Global.System.Configuration.SpecialSetting.WebServiceUrl)');
    if (setting.generateDefaultValueInCode) attributes.push(`Global.System.Configuration.DefaultSettingValueAttribute(${vbString(setting.value)})`);
    if (setting.roaming) attributes.push('Global.System.Configuration.SettingsManageabilityAttribute(Global.System.Configuration.SettingsManageability.Roaming)');
    body.push('    ', ...attributes.map((a, i) => `    ${i ? ' ' : '<'}${a}${i === attributes.length - 1 ? '>  _' : ',  _'}`));
    const key = vbString(setting.name);
    if (setting.scope === 'User') {
      body.push(`    Public Property ${setting.name}() As ${type}`, '        Get', `            Return CType(Me(${key}),${type})`, '        End Get',
        '        Set', `            Me(${key}) = value`, '        End Set', '    End Property');
    } else {
      body.push(`    Public ReadOnly Property ${setting.name}() As ${type}`, '        Get', `            Return CType(Me(${key}),${type})`, '        End Get', '    End Property');
    }
  }
  body.push('End Class');
  const lines = [...autoGenerated("'"), '', 'Option Strict On', 'Option Explicit On', '', ''];
  if (namespace) lines.push(`Namespace ${namespace}`, '    ', '    ');
  lines.push(...body.map(line => line && !line.startsWith('#') ? inner + line : line));
  if (namespace) lines.push('End Namespace');
  if (my) {
    lines.push('', 'Namespace My', '    ', '    <Global.Microsoft.VisualBasic.HideModuleNameAttribute(),  _',
      '     Global.System.Diagnostics.DebuggerNonUserCodeAttribute(),  _',
      '     Global.System.Runtime.CompilerServices.CompilerGeneratedAttribute()>  _',
      `    ${access} Module MySettingsProperty`, '        ',
      '        <Global.System.ComponentModel.Design.HelpKeywordAttribute("My.Settings")>  _',
      `        ${access} ReadOnly Property Settings() As ${root}My.MySettings`, '            Get',
      `                Return ${root}My.MySettings.Default`, '            End Get', '        End Property', '    End Module', 'End Namespace');
  }
  return lines;
}

// ---- App.config ----

const systemAssembly = 'System, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089';

/**
 * Updates the userSettings/applicationSettings sections and the connection strings of App.config for the settings
 * class `sectionName` (Namespace.ClassName), like the VS Settings designer: values are written, settings that were
 * removed or moved to the other scope are removed. Other sections are kept untouched.
 */
export function syncAppConfig(config: string, sectionName: string, settings: Setting[]): string {
  const document = new XmlDocument(config);
  if (document.root.name !== 'configuration') throw new Error('App.config has no <configuration> root element.');
  const byScope = {
    User: settings.filter(s => s.scope === 'User' && s.type !== connectionStringType),
    Application: settings.filter(s => s.scope === 'Application' && s.type !== connectionStringType)
  };
  const groups: [keyof typeof byScope, string, string, string][] = [
    ['User', 'userSettings', 'System.Configuration.UserSettingsGroup', ' allowExeDefinition="MachineToLocalUser"'],
    ['Application', 'applicationSettings', 'System.Configuration.ApplicationSettingsGroup', '']
  ];
  for (const [scope, groupName, groupType, extra] of groups) {
    const wanted = byScope[scope];
    const group = () => XmlDocument.element(document.root, groupName);
    const section = () => XmlDocument.element(group(), sectionName);
    if (!wanted.length) {
      // Keep the declarations and the section when they exist; just drop the settings that moved away.
      while (section() && XmlDocument.elements(section()!, 'setting').length) document.remove(XmlDocument.elements(section()!, 'setting')[0]);
      continue;
    }
    // Section declaration in <configSections>.
    let sections = XmlDocument.element(document.root, 'configSections');
    if (!sections) {
      const first = document.root.children.find(c => c.kind === 'element' || c.kind === 'comment');
      document.insert(document.root, () => '<configSections></configSections>', first ? { before: first } : {});
      sections = XmlDocument.element(document.root, 'configSections')!;
    }
    let declaration = XmlDocument.elements(sections, 'sectionGroup').find(g => XmlDocument.attribute(g, 'name') === groupName);
    if (!declaration) {
      document.insert(sections, () => `<sectionGroup name="${groupName}" type="${groupType}, ${systemAssembly}" ></sectionGroup>`);
      declaration = XmlDocument.elements(XmlDocument.element(document.root, 'configSections')!, 'sectionGroup').find(g => XmlDocument.attribute(g, 'name') === groupName)!;
    }
    if (!XmlDocument.elements(declaration, 'section').some(s => XmlDocument.attribute(s, 'name') === sectionName)) {
      document.insert(declaration, () => `<section name="${encodeAttribute(sectionName)}" type="System.Configuration.ClientSettingsSection, ${systemAssembly}"${extra} requirePermission="false" />`);
    }
    if (!group()) document.insert(document.root, () => `<${groupName}></${groupName}>`);
    if (!section()) document.insert(group()!, () => `<${sectionName}></${sectionName}>`);
    for (const existing of XmlDocument.elements(section()!, 'setting').map(e => XmlDocument.attribute(e, 'name'))) {
      if (!wanted.some(s => s.name === existing)) document.remove(XmlDocument.elements(section()!, 'setting').find(e => XmlDocument.attribute(e, 'name') === existing)!);
    }
    for (const setting of wanted) {
      const xml = setting.type === 'System.Collections.Specialized.StringCollection';
      const element = XmlDocument.elements(section()!, 'setting').find(e => XmlDocument.attribute(e, 'name') === setting.name);
      if (element) {
        const value = XmlDocument.element(element, 'value');
        if (xml) {
          if (value) document.setInner(value, setting.value);
        } else if (value) document.setText(value, setting.value);
        else document.insert(element, () => `<value>${encodeText(setting.value)}</value>`);
        continue;
      }
      document.insert(section()!, (indent, unit, eol) => `<setting name="${encodeAttribute(setting.name)}" serializeAs="${xml ? 'Xml' : 'String'}">`
        + `${eol}${indent}${unit}<value>${xml ? setting.value : encodeText(setting.value)}</value>${eol}${indent}</setting>`);
    }
  }
  // Connection strings: <add name="Namespace.Class.Name" connectionString="..." providerName="..." />
  const connections = settings.filter(s => s.type === connectionStringType);
  const prefix = `${sectionName}.`;
  const list = () => XmlDocument.element(document.root, 'connectionStrings');
  if (list()) {
    for (const name of XmlDocument.elements(list()!, 'add').map(e => XmlDocument.attribute(e, 'name') ?? '')) {
      if (name.startsWith(prefix) && !connections.some(c => prefix + c.name === name)) {
        document.remove(XmlDocument.elements(list()!, 'add').find(e => XmlDocument.attribute(e, 'name') === name)!);
      }
    }
  }
  if (connections.length) {
    if (!list()) {
      const after = XmlDocument.element(document.root, 'configSections');
      document.insert(document.root, () => '<connectionStrings></connectionStrings>', after ? { after } : {});
    }
    for (const connection of connections) {
      const element = XmlDocument.elements(list()!, 'add').find(e => XmlDocument.attribute(e, 'name') === prefix + connection.name);
      if (element) document.setAttribute(element, 'connectionString', connection.value);
      else {
        const provider = connection.provider ?? 'System.Data.SqlClient';
        document.insert(list()!, () => `<add name="${encodeAttribute(prefix + connection.name)}" connectionString="${encodeAttribute(connection.value)}" providerName="${encodeAttribute(provider)}" />`);
      }
    }
  }
  return document.text;
}
