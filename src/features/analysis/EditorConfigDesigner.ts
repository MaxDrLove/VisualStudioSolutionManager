// EditorConfig designer (.editorconfig and global analyzer configs), like Visual Studio's EditorConfig designer:
// sections (globs) on the left; for the selected section, the tabs Whitespace (core and formatting options), Code Style
// (.NET / C# / Visual Basic options with value and severity), Naming Style (rules, symbol specifications, styles),
// Analyzers (dotnet_diagnostic.<ID>.severity with the rule catalog of the projects the file applies to) and Other keys.
// Every change is a minimal edit of the document (src/core/EditorConfig.ts): comments, unknown keys and order are
// kept; the TextDocument stays the source of truth (dirty state, undo, save).
// Also "Add > New EditorConfig" (empty or the .NET template) on solution, project and folder nodes.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  addConfigSection, ConfigSection, globMatches, isGlobalConfig, joinOption, namingModel, namingPrefix, parseConfig, removeConfigKeys,
  removeConfigSection, renameConfigSection, sectionValue, setConfigValue, setConfigValues, severities, severityKey, splitOption
} from '../../core/EditorConfig';
import { accessibilities, capitalizations, categoryLabel, editorConfigTemplate, modifiers, optionApplies, styleOptions, symbolKinds } from '../../core/CodeStyle';
import { replaceDocument, openWithDesigner } from '../../windows/editors';
import { WindowSpec } from '../../windows/Window';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Target } from '../registry';
import { l10n } from '../../core/l10n';
import { cachedCatalog, catalogRules, defaultEol, FolderProject, projectsFor, readCatalog, severityLabels, writeTextFile } from './catalog';

export const editorConfigViewType = 'drlove.editorConfig';

const preambleKeys = ['root', 'is_global', 'global_level'];
const keyPattern = /^[\w.\-]+$/;
const sectionPattern = /^[^\r\n\]]+$/;

/** Whether a key is shown on a dedicated tab (the others are listed on the Other tab). */
function knownKey(key: string, options: Set<string>, preamble: boolean): boolean {
  const lower = key.toLowerCase();
  return options.has(lower) || preamble && preambleKeys.includes(lower) || lower === 'dotnet_analyzer_diagnostic.severity'
    || /^dotnet_diagnostic\..+\.severity$/.test(lower)
    || /^dotnet_naming_(rule|symbols|style)\./.test(lower);
}

const languageLabel = (language: string) => language === 'cs' ? 'C#' : language === 'vb' ? 'Visual Basic' : language === 'dotnet' ? '.NET' : '';

export function editorConfigDesigner(explorer: SolutionExplorer, document: vscode.TextDocument): WindowSpec<unknown> {
  const file = document.uri.fsPath;
  const folder = path.dirname(file);
  let selected: number | undefined;
  let projects: FolderProject[] | undefined;
  let project: string | undefined;
  let rulesError: string | null = null;

  const text = () => document.getText();
  const global = () => isGlobalConfig(text(), file);
  const edit = async (updated: string) => {
    if (!await replaceDocument(document, updated)) throw new Error(l10n.t('The document could not be edited.'));
  };
  /** Section of the edits: the selected one; must exist (header or global section). */
  const section = (): number => {
    const config = parseConfig(text());
    if (selected === undefined || selected >= config.sections.length || selected === 0 && !global())
      throw new Error(l10n.t('Select or add a section first.'));
    return selected;
  };

  const defaultSection = (sections: ConfigSection[], isGlobal: boolean) => {
    if (isGlobal) return 0;
    const source = sections.findIndex((s, i) => i > 0 && globMatches(s.name!, 'Class1.cs'));
    return source > 0 ? source : sections.length > 1 ? 1 : 0;
  };

  const load = async () => {
    const config = parseConfig(text());
    const isGlobal = global();
    if (selected === undefined || selected >= config.sections.length || selected === 0 && !isGlobal && config.sections.length > 1)
      selected = defaultSection(config.sections, isGlobal);
    const current = config.sections[selected];
    const editable = selected > 0 || isGlobal;
    const languages = selected === 0 ? { cs: true, vb: true }
      : { cs: globMatches(current.name!, 'Class1.cs'), vb: globMatches(current.name!, 'Class1.vb') };
    const options = styleOptions();
    const labels = severityLabels();

    const optionRow = (o: typeof options[number]) => {
      const raw = sectionValue(current, o.key);
      const { value, severity } = o.severity ? splitOption(raw) : { value: raw ?? null, severity: null };
      const group = o.language === 'all' ? categoryLabel(o.category) : `${languageLabel(o.language)} — ${categoryLabel(o.category)}`;
      return { key: o.key, label: o.label, group, values: o.values, custom: !!o.custom, value, severity, hasSeverity: !!o.severity,
        defaultValue: o.defaultValue, defaultSeverity: o.severity ?? null };
    };
    const applicable = options.filter(o => optionApplies(o, languages));

    // Analyzer rules: catalog of the chosen project (loaded on demand), plus the IDs configured in the section.
    projects ??= await projectsFor(explorer, folder);
    if (!project || !projects.some(p => p.project === project)) project = projects[0]?.project;
    const catalog = project ? cachedCatalog(project) : undefined;
    const configured = new Map<string, string>();
    for (const property of current.properties) {
      const match = /^dotnet_diagnostic\.(.+)\.severity$/i.exec(property.key);
      if (match) configured.set(match[1].toUpperCase(), property.value.toLowerCase());
    }
    const known = catalog ? catalogRules(catalog) : [];
    const rules = known.map(r => ({
      id: r.id, title: r.title, category: r.category, assembly: r.assembly, helpLink: r.helpLink, description: r.description,
      defaultSeverity: r.enabledByDefault ? labels[r.defaultSeverity] ?? r.defaultSeverity : labels.none,
      configured: configured.get(r.id.toUpperCase()) ?? null
    }));
    for (const [id, severity] of configured) {
      if (!known.some(r => r.id.toUpperCase() === id))
        rules.push({ id, title: '', category: '', assembly: '', helpLink: null, description: '', defaultSeverity: '', configured: severity });
    }

    return {
      file, name: path.basename(file), global: isGlobal, editorConfig: path.basename(file).toLowerCase() === '.editorconfig',
      root: sectionValue(config.sections[0], 'root')?.toLowerCase() === 'true',
      isGlobalKey: sectionValue(config.sections[0], 'is_global')?.toLowerCase() === 'true',
      globalLevel: sectionValue(config.sections[0], 'global_level') ?? '',
      sections: config.sections.map((s, index) => ({ index, name: s.name, count: s.properties.length }))
        .filter(s => s.index > 0 || isGlobal),
      selected, editable, sectionName: current.name,
      languages,
      whitespace: applicable.filter(o => o.tab === 'whitespace').map(optionRow),
      codeStyle: applicable.filter(o => o.tab === 'codeStyle').map(optionRow),
      naming: namingModel(current),
      namingValues: { kinds: symbolKinds, accessibilities, modifiers, capitalizations },
      severities: severities.map(value => ({ value, label: labels[value] })),
      bulk: sectionValue(current, 'dotnet_analyzer_diagnostic.severity')?.toLowerCase() ?? null,
      projects: projects.map(p => ({ value: p.project, label: p.name })), project: project ?? null,
      rulesLoaded: !!catalog, rulesError, rules,
      other: current.properties.filter(p => !knownKey(p.key, new Set(applicable.map(o => o.key.toLowerCase())), selected === 0))
        .filter((p, i, list) => list.findIndex(q => q.key.toLowerCase() === p.key.toLowerCase()) === i)
        .map(p => ({ key: p.key, value: sectionValue(current, p.key) ?? '' }))
    };
  };

  const namingKey = (kind: string, name: string, field: string) => {
    if (!['rule', 'symbols', 'style'].includes(kind)) throw new Error(l10n.t('Unknown naming element: {0}', kind));
    if (!keyPattern.test(name)) throw new Error(l10n.t('Invalid name: {0}', name));
    return namingPrefix(kind as 'rule' | 'symbols' | 'style', name) + field;
  };

  return {
    page: 'editorConfig',
    strings: {
      sections: l10n.t('Sections'), globalSection: l10n.t('(global section)'), addSection: l10n.t('Add Section...'),
      renameSection: l10n.t('Rename...'), removeSection: l10n.t('Remove'), sectionTitle: l10n.t('Section'),
      sectionPrompt: l10n.t('Files the section applies to (EditorConfig glob, e.g. *.cs, *.{cs,vb}, src/**/*.json)'),
      sectionRequired: l10n.t('Enter a glob without "]" or line breaks.'), removeSectionConfirm: l10n.t('Remove the section [{0}] and its settings?'),
      noSection: l10n.t('This file has no section yet. Add a section such as [*] (every file) or [*.cs] (C# files) to configure options.'),
      addAll: l10n.t('Add [*]'), addCs: l10n.t('Add [*.cs]'), addVb: l10n.t('Add [*.vb]'),
      root: l10n.t('Root file (root = true: settings of parent folders are ignored)'), isGlobal: l10n.t('Global analyzer config (is_global = true)'),
      globalLevel: l10n.t('Global level'), globalHint: l10n.t('The global section applies to every source file of the projects that use this file.'),
      whitespace: l10n.t('Whitespace'), codeStyle: l10n.t('Code Style'), naming: l10n.t('Naming Style'), analyzers: l10n.t('Analyzers'), other: l10n.t('Other'),
      option: l10n.t('Option'), value: l10n.t('Value'), severity: l10n.t('Severity'), notSet: l10n.t('(not set)'), defaultValue: l10n.t('Default: {0}'),
      customValue: l10n.t('Value of {0}'), editValue: l10n.t('<Edit...>'), search: l10n.t('Search options'),
      rules: l10n.t('Naming rules'), symbols: l10n.t('Symbol specifications'), styles: l10n.t('Naming styles'), name: l10n.t('Name'),
      ruleSymbols: l10n.t('Specification'), ruleStyle: l10n.t('Required style'), priority: l10n.t('Priority'),
      kinds: l10n.t('Applicable kinds'), accessibilities: l10n.t('Accessibilities'), modifiers: l10n.t('Required modifiers'),
      capitalization: l10n.t('Capitalization'), prefix: l10n.t('Required prefix'), suffix: l10n.t('Required suffix'), separator: l10n.t('Word separator'),
      addRule: l10n.t('Add Rule...'), addSymbols: l10n.t('Add Specification...'), addStyle: l10n.t('Add Style...'), remove: l10n.t('Remove'),
      namingName: l10n.t('Name (letters, digits, _ . -)'), nameRequired: l10n.t('Enter a name made of letters, digits, _ . or -.'),
      nameExists: l10n.t('This name is already used.'), commaList: l10n.t('Comma-separated: {0}'),
      project: l10n.t('Rules of project:'), loadRules: l10n.t('Load Rules'), loadingRules: l10n.t('Reading the analyzers of the project...'),
      noProject: l10n.t('No C# or Visual Basic project uses this folder: only the configured IDs are listed.'),
      rulesHint: l10n.t('Severities are written to the selected section (dotnet_diagnostic.<ID>.severity).'),
      bulk: l10n.t('All analyzer rules (dotnet_analyzer_diagnostic.severity):'), searchRules: l10n.t('Search rules (ID, title, category)'),
      id: l10n.t('ID'), ruleTitle: l10n.t('Title'), category: l10n.t('Category'), defaultSeverity: l10n.t('Default severity'),
      key: l10n.t('Key'), addKey: l10n.t('Add Key...'), keyRequired: l10n.t('Enter a key made of letters, digits, _ . or -.'),
      otherHint: l10n.t('Keys not shown on the other tabs (other tools, analyzer options...).'),
      openText: l10n.t('Open in Text Editor'), refresh: l10n.t('Refresh'), shownCount: l10n.t('{0} of {1} rules shown')
    },
    load,
    actions: {
      select: ({ index }: { index: number }) => {
        selected = index;
      },
      addSection: async ({ name }: { name: string }) => {
        if (!sectionPattern.test(name?.trim() ?? '')) throw new Error(l10n.t('Invalid section: {0}', name));
        const result = addConfigSection(text(), name.trim());
        await edit(result.text);
        selected = result.index;
      },
      renameSection: async ({ index, name }: { index: number; name: string }) => {
        if (!sectionPattern.test(name?.trim() ?? '')) throw new Error(l10n.t('Invalid section: {0}', name));
        await edit(renameConfigSection(text(), index, name.trim()));
      },
      removeSection: async ({ index }: { index: number }) => {
        await edit(removeConfigSection(text(), index));
        selected = undefined;
      },
      // Preamble keys (root, is_global, global_level): null removes the key.
      preamble: async ({ key, value }: { key: string; value: string | null }) => {
        if (!preambleKeys.includes(key)) throw new Error(l10n.t('Unknown key: {0}', key));
        await edit(setConfigValue(text(), 0, key, value === null || value === '' ? null : value));
      },
      // Option of the Whitespace / Code Style tabs or any key of the Other tab (null or '' removes it).
      set: async ({ key, value }: { key: string; value: string | null }) => {
        if (!keyPattern.test(key ?? '')) throw new Error(l10n.t('Invalid key: {0}', key));
        await edit(setConfigValue(text(), section(), key, value === null || value === '' ? null : value));
      },
      // Code style option with a severity ("value:severity").
      option: async ({ key, value, severity }: { key: string; value: string | null; severity: string | null }) => {
        if (!keyPattern.test(key ?? '')) throw new Error(l10n.t('Invalid key: {0}', key));
        if (severity && !severities.includes(severity)) throw new Error(l10n.t('Unknown severity: {0}', severity));
        await edit(setConfigValue(text(), section(), key, joinOption(value, severity)));
      },
      namingAdd: async ({ kind, name, symbols, style, severity }: { kind: string; name: string; symbols?: string; style?: string; severity?: string }) => {
        const index = section();
        const values: [string, string | null][] = kind === 'rule'
          ? [[namingKey(kind, name, 'severity'), severity || 'suggestion'], [namingKey(kind, name, 'symbols'), symbols || null],
            [namingKey(kind, name, 'style'), style || null]]
          : kind === 'symbols'
            ? [[namingKey(kind, name, 'applicable_kinds'), 'class'], [namingKey(kind, name, 'applicable_accessibilities'), '*'],
              [namingKey(kind, name, 'required_modifiers'), '']]
            : [[namingKey(kind, name, 'required_prefix'), ''], [namingKey(kind, name, 'required_suffix'), ''],
              [namingKey(kind, name, 'word_separator'), ''], [namingKey(kind, name, 'capitalization'), 'pascal_case']];
        await edit(setConfigValues(text(), index, values));
      },
      namingSet: async ({ kind, name, field, value }: { kind: string; name: string; field: string; value: string | null }) => {
        const fields: Record<string, string[]> = {
          rule: ['symbols', 'style', 'severity', 'priority'],
          symbols: ['applicable_kinds', 'applicable_accessibilities', 'required_modifiers'],
          style: ['capitalization', 'required_prefix', 'required_suffix', 'word_separator']
        };
        if (!fields[kind]?.includes(field)) throw new Error(l10n.t('Unknown naming field: {0}', field));
        // Prefixes, suffixes, separators and modifiers keep an empty value (like Visual Studio's template).
        const keepEmpty = kind !== 'rule' && field !== 'capitalization' && field !== 'applicable_kinds';
        const written = value === null || value === '' && !keepEmpty ? null : value;
        await edit(setConfigValue(text(), section(), namingKey(kind, name, field), written));
      },
      namingRemove: async ({ kind, name }: { kind: string; name: string }) => {
        const prefix = namingKey(kind, name, '').toLowerCase();
        await edit(removeConfigKeys(text(), section(), key => key.toLowerCase().startsWith(prefix)));
      },
      project: ({ value }: { value: string }) => {
        project = value;
        rulesError = null;
      },
      loadRules: async ({ refresh }: { refresh?: boolean } = {}) => {
        projects = await projectsFor(explorer, folder);
        const entry = projects.find(p => p.project === project) ?? projects[0];
        if (!entry) return;
        project = entry.project;
        try {
          await readCatalog(explorer, entry.solution, entry.project, !!refresh);
          rulesError = null;
        } catch (error) {
          rulesError = error instanceof Error ? error.message : String(error);
        }
      },
      severity: async ({ id, severity }: { id: string; severity: string | null }) => {
        if (!/^[\w.\-]+$/.test(id ?? '')) throw new Error(l10n.t('Invalid diagnostic ID: {0}', id));
        if (severity !== null && !severities.includes(severity)) throw new Error(l10n.t('Unknown severity: {0}', severity));
        await edit(setConfigValue(text(), section(), severityKey(id), severity));
      },
      bulk: async ({ severity }: { severity: string | null }) => {
        if (severity !== null && !severities.includes(severity)) throw new Error(l10n.t('Unknown severity: {0}', severity));
        await edit(setConfigValue(text(), section(), 'dotnet_analyzer_diagnostic.severity', severity));
      },
      help: async ({ url }: { url: string }) => {
        if (/^https?:\/\//i.test(url ?? '')) await vscode.env.openExternal(vscode.Uri.parse(url));
      },
      openText: async () => {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      }
    },
    free: ['select', 'project', 'loadRules', 'help', 'openText']
  };
}

/** Folder where "New EditorConfig" creates the file: the folder node, the project's folder or the solution's folder. */
export function targetFolder(target: Target): string {
  const node = target.node;
  if (node?.kind === 'folder' && node.folder) return node.folder;
  if (node && (node.kind === 'solution' || node.kind === 'solutionFolder')) return path.dirname(target.solution);
  if (target.file && fs.existsSync(target.file)) return fs.statSync(target.file).isDirectory() ? target.file : path.dirname(target.file);
  return path.dirname(target.project ?? target.solution);
}

/** Whether an .editorconfig of a parent folder applies to `folder` (then the new file is not a root file). */
function inheritsEditorConfig(folder: string): boolean {
  for (let current = path.dirname(folder); ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, '.editorconfig'))) return true;
    if (path.dirname(current) === current) return false;
  }
}

/**
 * Add > New EditorConfig: writes an .editorconfig in the target folder (the .NET template, or an empty "[*]" file),
 * root when no parent .editorconfig applies, for Visual Basic when the target is in a Visual Basic project, then opens it
 * with the designer.
 */
export async function newEditorConfig(explorer: SolutionExplorer, target: Target, kind: 'empty' | 'dotnet'): Promise<string | undefined> {
  const folder = targetFolder(target);
  const file = path.join(folder, '.editorconfig');
  if (fs.existsSync(file)) throw new Error(l10n.t('{0} already exists.', file));
  const language = target.project && /\.vbproj$/i.test(target.project) ? 'vb' : 'cs';
  const text = editorConfigTemplate(kind, language, !inheritsEditorConfig(folder), defaultEol());
  if (!await writeTextFile(explorer, file, () => text)) return undefined;
  await openWithDesigner(file, editorConfigViewType);
  return file;
}
