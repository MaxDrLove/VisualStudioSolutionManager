import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, run } from './Cli';
import { l10n } from './l10n';

export interface Template {
  name: string;
  shortName: string;
  languages: string[];
  defaultLanguage?: string;
  tags: string;
}

// Parses the table printed by "dotnet new list". Header texts are localized (French on this machine), so column
// boundaries come from the dashed separator line instead. The default language is shown in brackets, e.g. "[C#],F#".
export function parseTemplateTable(text: string): Template[] {
  const lines = text.split(/\r?\n/);
  const separator = lines.findIndex(line => /^-{3,}(\s+-{3,})+\s*$/.test(line));
  if (separator < 0) return [];
  const columns: [number, number][] = [];
  const pattern = /-+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(lines[separator]))) columns.push([match.index, match.index + match[0].length]);
  const cell = (line: string, index: number) => {
    const [start] = columns[index];
    const end = index + 1 < columns.length ? columns[index + 1][0] : line.length;
    return line.slice(start, end).trim();
  };
  const templates: Template[] = [];
  for (const line of lines.slice(separator + 1)) {
    if (!line.trim()) continue;
    const languageCell = columns.length > 2 ? cell(line, 2) : '';
    const languages = languageCell.split(',').map(l => l.trim()).filter(Boolean);
    templates.push({
      name: cell(line, 0),
      shortName: cell(line, 1).split(',')[0].trim(),
      languages: languages.map(l => l.replace(/[[\]]/g, '')),
      defaultLanguage: languages.find(l => l.startsWith('['))?.replace(/[[\]]/g, ''),
      tags: columns.length > 3 ? cell(line, 3) : ''
    });
  }
  return templates.filter(t => t.shortName);
}

export async function listTemplates(type: 'project' | 'item', cwd: string): Promise<Template[]> {
  const output = await check('dotnet', ['new', 'list', '--type', type, '--columns', 'language', '--columns', 'tags'], cwd, 120000);
  return parseTemplateTable(output);
}

const languageOptions: Record<string, string> = { cs: 'C#', vb: 'VB', fs: 'F#' };

export async function createFromTemplate(shortName: string, name: string, directory: string, options: {
  language?: string; project?: string; framework?: string; extra?: string[];
} = {}): Promise<string> {
  const args = ['new', shortName, '-n', name, '-o', directory, '--no-update-check'];
  if (options.language) args.push('-lang', languageOptions[options.language] ?? options.language);
  if (options.framework) args.push('--framework', options.framework);
  if (options.project) args.push('--project', options.project);
  args.push(...options.extra ?? []);
  return check('dotnet', args, fs.existsSync(directory) ? directory : path.dirname(directory), 300000);
}

// "dotnet new uninstall" without arguments lists installed packages, each followed by the command line that
// removes it; that command line is not localized, so it is a reliable way to extract package ids.
export async function installedTemplatePackages(cwd: string): Promise<string[]> {
  const result = await run('dotnet', ['new', 'uninstall'], cwd, 120000);
  const ids = new Set<string>();
  for (const match of result.stdout.matchAll(/dotnet new uninstall\s+(\S+)/g)) ids.add(match[1]);
  return Array.from(ids).sort();
}

export function installTemplatePackage(id: string, cwd: string): Promise<string> {
  return check('dotnet', ['new', 'install', id], cwd, 600000);
}

export function uninstallTemplatePackage(id: string, cwd: string): Promise<string> {
  return check('dotnet', ['new', 'uninstall', id], cwd, 120000);
}

// Turns a file name into a valid identifier (class, module or namespace segment).
export function identifier(name: string): string {
  const value = name.replace(/[^\p{L}\p{N}_]/gu, '_');
  return !value || /^\d/.test(value) ? `_${value}` : value;
}

// Default namespace of a new item, like Visual Studio: root namespace followed by the project-relative folder path.
export function namespaceFor(rootNamespace: string, projectDirectory: string, directory: string): string {
  const relative = path.relative(projectDirectory, directory);
  const parts = relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(/[\\/]/) : [];
  return [rootNamespace || 'App', ...parts].filter(Boolean).map(part => part.split('.').map(identifier).join('.')).join('.');
}

// Built-in "Add New Item" templates that do not need dotnet new. `type` overrides the MSBuild item type, and
// `companion` is a second file created next to the first one (C++ class .h + .cpp).
export interface ItemTemplate {
  label: string;
  baseName: string;
  description: string;
  extension: string;
  type?: string;
  content(namespace: string, name: string): string;
  companion?: { extension: string; content(namespace: string, name: string): string };
}

// Default file name of a built-in item in a new folder, e.g. Class1.cs.
export function defaultItemName(template: ItemTemplate): string {
  return `${template.baseName}1${template.extension}`;
}

const csharp = (kind: string, extra = '') => (ns: string, name: string) =>
  `namespace ${ns};\n\npublic ${kind} ${name}${extra}\n{\n}\n`;

// Labels use Visual Studio's item names and are translated. The default file name comes from the untranslated
// baseName instead (e.g. "Class" -> Class1.cs, "Text" -> Text1.txt), so it is the same in every language.
export function builtinItems(language: string): ItemTemplate[] {
  const text: ItemTemplate[] = [
    { label: l10n.t('Text File'), baseName: 'Text', description: '.txt', extension: '.txt', content: () => '' },
    { label: l10n.t('JSON File'), baseName: 'JSON', description: '.json', extension: '.json', content: () => '{\n}\n' },
    { label: l10n.t('XML File'), baseName: 'XML', description: '.xml', extension: '.xml', content: () => '<?xml version="1.0" encoding="utf-8"?>\n<root />\n' },
    { label: l10n.t('Markdown File'), baseName: 'Markdown', description: '.md', extension: '.md', content: (_, name) => `# ${name}\n` }
  ];
  switch (language) {
    case 'cs':
    case 'shared':
      return [
        { label: l10n.t('Class'), baseName: 'Class', description: 'C#', extension: '.cs', content: csharp('class') },
        { label: l10n.t('Interface'), baseName: 'Interface', description: 'C#', extension: '.cs', content: csharp('interface') },
        { label: l10n.t('Enum'), baseName: 'Enum', description: 'C#', extension: '.cs', content: csharp('enum') },
        { label: l10n.t('Record'), baseName: 'Record', description: 'C#', extension: '.cs', content: (ns, name) => `namespace ${ns};\n\npublic record ${name}();\n` },
        { label: l10n.t('Struct'), baseName: 'Struct', description: 'C#', extension: '.cs', content: csharp('struct') },
        { label: l10n.t('Resources File'), baseName: 'Resources', description: '.resx', extension: '.resx', content: () => resx },
        { label: l10n.t('App Settings File'), baseName: 'App', description: 'appsettings.json', extension: '.json', content: () => '{\n}\n' },
        ...text
      ];
    case 'vb':
      return [
        { label: l10n.t('Class'), baseName: 'Class', description: 'Visual Basic', extension: '.vb', content: (ns, name) => `Public Class ${name}\n\nEnd Class\n` },
        { label: l10n.t('Module'), baseName: 'Module', description: 'Visual Basic', extension: '.vb', content: (ns, name) => `Public Module ${name}\n\nEnd Module\n` },
        { label: l10n.t('Interface'), baseName: 'Interface', description: 'Visual Basic', extension: '.vb', content: (ns, name) => `Public Interface ${name}\n\nEnd Interface\n` },
        ...text
      ];
    case 'fs':
      return [
        { label: l10n.t('Module'), baseName: 'Module', description: 'F#', extension: '.fs', content: (ns, name) => `module ${ns}.${name}\n\nlet value = 0\n` },
        { label: l10n.t('Type'), baseName: 'Type', description: 'F#', extension: '.fs', content: (ns, name) => `namespace ${ns}\n\ntype ${name}() =\n    member _.Value = 0\n` },
        { label: l10n.t('Script'), baseName: 'Script', description: 'F#', extension: '.fsx', type: 'None', content: () => '' },
        ...text
      ];
    case 'cpp':
      return [
        {
          label: l10n.t('Class'), baseName: 'Class', description: 'C++ (.h + .cpp)', extension: '.h',
          content: (_, name) => `#pragma once\n\nclass ${name}\n{\npublic:\n    ${name}();\n    ~${name}();\n};\n`,
          companion: { extension: '.cpp', content: (_, name) => `#include "${name}.h"\n\n${name}::${name}()\n{\n}\n\n${name}::~${name}()\n{\n}\n` }
        },
        // VS names this "C++ File (.cpp)"; "Source File" (base name Source) keeps the default file name Source1.cpp.
        { label: l10n.t('Source File'), baseName: 'Source', description: 'C++ (.cpp)', extension: '.cpp', content: () => '' },
        { label: l10n.t('Header File'), baseName: 'Header', description: '.h', extension: '.h', content: () => '#pragma once\n' },
        { label: l10n.t('Module Interface Unit'), baseName: 'Module', description: 'C++ (.ixx)', extension: '.ixx', content: (_, name) => `export module ${identifier(name)};\n` },
        { label: l10n.t('Resource File'), baseName: 'Resource', description: '.rc', extension: '.rc', content: () => '' },
        { label: l10n.t('Debugger Visualization File'), baseName: 'Debugger', description: '.natvis', extension: '.natvis',
          content: () => '<?xml version="1.0" encoding="utf-8"?>\n<AutoVisualizer xmlns="http://schemas.microsoft.com/vstudio/debugger/natvis/2010">\n</AutoVisualizer>\n' },
        ...text
      ];
    default:
      return text;
  }
}

const resx = `<?xml version="1.0" encoding="utf-8"?>
<root>
  <resheader name="resmimetype"><value>text/microsoft-resx</value></resheader>
  <resheader name="version"><value>2.0</value></resheader>
  <resheader name="reader"><value>System.Resources.ResXResourceReader, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value></resheader>
  <resheader name="writer"><value>System.Resources.ResXResourceWriter, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value></resheader>
</root>
`;

export function snapshot(directory: string): Set<string> {
  const files = new Set<string>();
  const walk = (current: string) => {
    if (!fs.existsSync(current)) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!['bin', 'obj', 'node_modules', '.git', '.vs'].includes(entry.name)) walk(full);
      } else files.add(full);
    }
  };
  walk(directory);
  return files;
}
