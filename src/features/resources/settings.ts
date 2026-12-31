// Settings designer (.settings, Visual Studio's Settings designer): grid Name / Type / Scope / Value (connection
// strings included) and the Access Modifier; saving regenerates Settings.Designer.cs / .vb like
// SettingsSingleFileGenerator (PublicSettingsSingleFileGenerator for Public) and updates the userSettings,
// applicationSettings and connectionStrings sections of the project's App.config when it exists.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import {
  connectionStringType, editSettings, generateSettingsClass, readSettings, Setting, settingTypes, syncAppConfig, typeDisplay, validateSettingName,
  validateSettingValue, webServiceType
} from '../../core/AppSettings';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { WindowSpec } from '../../windows/Window';
import { editFile, eolOf, Owner, ownerOf, relativeFolder, setDocumentText, setItems, writeGenerated } from './common';

export const settingsViewType = 'drlove.settingsEditor';

const generators = { internal: 'SettingsSingleFileGenerator', public: 'PublicSettingsSingleFileGenerator' };

interface SettingsState {
  file: string;
  name: string;
  project?: string;
  language?: string;
  access: 'internal' | 'public' | 'none';
  generation: boolean;
  designer?: string;
  config?: string;
  className: string;
  settings: { name: string; type: string; scope: string; value: string; error?: string }[];
  types: { value: string; label: string }[];
  error?: string;
}

interface Generation {
  language: 'cs' | 'vb';
  designer: string;
  namespace: string;
  rootNamespace: string;
  section: string;
  config?: string;
}

const accessOf = (generator: string | undefined): 'internal' | 'public' | 'none' => {
  const value = (generator ?? '').toLowerCase();
  return value === generators.public.toLowerCase() ? 'public' : value === generators.internal.toLowerCase() ? 'internal' : 'none';
};

/** Designer file, namespace and App.config section of a .settings file, like the VS generator. */
function generationOf(owner: Owner | undefined, file: string, text: string): Generation | undefined {
  const language = owner?.evaluation.language;
  if (!owner || language !== 'cs' && language !== 'vb') return undefined;
  const settings = readSettings(text);
  const name = path.basename(file, path.extname(file));
  const output = owner.item?.metadata?.LastGenOutput;
  const designer = path.join(path.dirname(file), output && !/[\\/]/.test(output) ? output : `${name}.Designer.${language}`);
  const root = (owner.evaluation.properties.RootNamespace ?? '').trim();
  const folders = relativeFolder(owner.project, file).split(/[\\/]+/).filter(Boolean).map(part => part.replace(/[^\p{L}\p{N}_]/gu, '_'));
  const config = owner.evaluation.files.find(f => /^app\.config$/i.test(path.basename(f.path)) && f.exists)?.path
    ?? [path.join(path.dirname(owner.project), 'App.config')].find(f => fs.existsSync(f));
  if (language === 'cs') {
    const namespace = settings.namespace || [root, ...folders].join('.');
    return { language, designer, namespace, rootNamespace: root, section: [namespace, settings.className].filter(Boolean).join('.'), config };
  }
  const namespace = settings.useMySettingsClassName ? 'My' : settings.namespace;
  const className = settings.useMySettingsClassName ? 'MySettings' : settings.className;
  return { language, designer, namespace, rootNamespace: root, section: [root, namespace, className].filter(Boolean).join('.'), config };
}

/** Regenerates Settings.Designer.cs/.vb and updates App.config (on save). Returns whether something was written. */
export async function regenerateSettings(explorer: SolutionExplorer, file: string, text: string, access?: 'internal' | 'public'): Promise<boolean> {
  const owner = await ownerOf(explorer, file);
  const generation = generationOf(owner, file, text);
  const level = access ?? accessOf(owner?.item?.metadata?.Generator);
  if (!generation || level === 'none') return false;
  const settings = readSettings(text);
  let changed = writeGenerated(generation.designer, generateSettingsClass(settings, {
    language: generation.language, namespace: generation.namespace, isPublic: level === 'public', rootNamespace: generation.rootNamespace,
    eol: eolOf(generation.designer)
  }));
  if (generation.config) changed = await editFile(generation.config, config => syncAppConfig(config, generation.section, settings.settings)) || changed;
  return changed;
}

function checkName(settings: Setting[], name: string, except?: string): void {
  if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) throw new Error(l10n.t('"{0}" is not a valid identifier.', name));
  if (validateSettingName(settings, name, except)) {
    throw new Error(settings.some(s => s.name !== except && s.name.toLowerCase() === name.toLowerCase())
      ? l10n.t('A setting named "{0}" already exists.', name) : l10n.t('"{0}" is a reserved name.', name));
  }
}

function checkValue(type: string, value: string): void {
  if (validateSettingValue(type, value)) throw new Error(l10n.t('"{0}" is not a valid value for the type {1}.', value, typeDisplay[type] ?? type));
}

export function settingsEditor(explorer: SolutionExplorer) {
  return (document: vscode.TextDocument): WindowSpec<SettingsState> => {
    const file = document.uri.fsPath;
    const current = () => readSettings(document.getText());
    const change = (transform: (text: string) => string) => setDocumentText(document, transform(document.getText()));
    return {
      page: 'settingsEditor',
      strings: {
        title: l10n.t('Settings'), name: l10n.t('Name'), type: l10n.t('Type'), scope: l10n.t('Scope'), value: l10n.t('Value'),
        user: l10n.t('User'), application: l10n.t('Application'), add: l10n.t('Add Setting'), remove: l10n.t('Remove Setting'),
        accessModifier: l10n.t('Access Modifier:'), internal: l10n.t('Internal'), friend: l10n.t('Friend'), public: l10n.t('Public'),
        noCodeGeneration: l10n.t('No code generation'), viewCode: l10n.t('View Code'), project: l10n.t('Project: {0}'),
        noProject: l10n.t('Not part of a project'), generated: l10n.t('Generated class: {0}'), config: l10n.t('App.config: {0}'),
        noConfig: l10n.t('No App.config: values are compiled as defaults.'), empty: l10n.t('No settings yet: use Add Setting.'),
        hint: l10n.t('Application settings are read-only at run time; user settings can be changed and saved per user. Saving regenerates the settings class.'),
        connectionHint: l10n.t('Connection strings always have the Application scope.'), invalid: l10n.t('"{0}" is not a valid identifier.'),
        duplicate: l10n.t('A setting named "{0}" already exists.')
      },
      async load() {
        const owner = await ownerOf(explorer, file);
        const types = settingTypes.map(type => ({
          value: type, label: type === connectionStringType ? l10n.t('(Connection string)') : type === webServiceType ? l10n.t('(Web Service URL)') : typeDisplay[type] ?? type
        }));
        const base = { file, name: path.basename(file), project: owner ? path.basename(owner.project) : undefined, language: owner?.evaluation.language, types };
        try {
          const text = document.getText();
          const parsed = readSettings(text);
          const generation = generationOf(owner, file, text);
          return {
            ...base, className: parsed.useMySettingsClassName ? 'My.Settings' : parsed.className,
            access: accessOf(owner?.item?.metadata?.Generator), generation: !!generation, designer: generation && path.basename(generation.designer),
            config: generation?.config && path.basename(generation.config),
            settings: parsed.settings.map(s => ({
              name: s.name, type: s.type, scope: s.scope, value: s.value,
              error: validateSettingValue(s.type, s.value) ? l10n.t('"{0}" is not a valid value for the type {1}.', s.value, typeDisplay[s.type] ?? s.type) : undefined
            }))
          };
        } catch (error) {
          return { ...base, className: '', access: 'none', generation: false, settings: [], error: error instanceof Error ? error.message : String(error) };
        }
      },
      actions: {
        add: async () => {
          const settings = current().settings;
          let name = 'Setting';
          for (let i = 1; settings.some(s => s.name.toLowerCase() === name.toLowerCase()); i++) name = `Setting${i}`;
          await change(text => editSettings(text, { action: 'add', setting: { name, type: 'System.String', scope: 'User', value: '' } }));
          return name;
        },
        remove: async ({ names }: { names: string[] }) => {
          await change(text => names.reduce((result, name) => editSettings(result, { action: 'remove', name }), text));
        },
        rename: async ({ name, newName }: { name: string; newName: string }) => {
          if (name === newName) return;
          checkName(current().settings, newName, name);
          await change(text => editSettings(text, { action: 'rename', name, newName }));
        },
        set: async ({ name, field, value }: { name: string; field: 'type' | 'scope' | 'value'; value: string }) => {
          const setting = current().settings.find(s => s.name === name);
          if (!setting) throw new Error(l10n.t('The setting {0} was not found.', name));
          if (field === 'value') checkValue(setting.type, value);
          await change(text => {
            let result = editSettings(text, { action: 'set', name, field, value });
            // Connection strings are application-scoped, like in Visual Studio.
            if (field === 'type' && value === connectionStringType && setting.scope !== 'Application') {
              result = editSettings(result, { action: 'set', name, field: 'scope', value: 'Application' });
            }
            return result;
          });
        },
        access: async ({ value }: { value: 'internal' | 'public' }) => {
          const owner = await ownerOf(explorer, file);
          if (!owner) throw new Error(l10n.t('The file is not part of a project.'));
          const generation = generationOf(owner, file, document.getText());
          if (!generation) throw new Error(l10n.t('Code generation is not available for this file.'));
          await regenerateSettings(explorer, file, document.getText(), value);
          const custom = generation.language === 'vb' && readSettings(document.getText()).useMySettingsClassName ? { CustomToolNamespace: 'My' } : {} as Record<string, string>;
          await setItems(explorer, owner.solution, owner.project, [
            { file, type: owner.item?.kind ?? 'None', metadata: { Generator: generators[value], LastGenOutput: path.basename(generation.designer), ...custom }, ensure: true },
            { file: generation.designer, type: 'Compile', metadata: { AutoGen: 'True', DesignTimeSharedInput: 'True', DependentUpon: path.basename(file) }, ensure: true }
          ]);
        },
        viewCode: async () => {
          const owner = await ownerOf(explorer, file);
          const generation = generationOf(owner, file, document.getText());
          if (generation && fs.existsSync(generation.designer)) {
            await vscode.window.showTextDocument(vscode.Uri.file(generation.designer), { preview: false });
          } else if (owner) {
            // VS opens (or creates) the partial class file Settings.cs for event handlers; the generated file otherwise.
            const partial = owner.evaluation.files.find(f => f.kind === 'Compile' && same(path.dirname(f.path), path.dirname(file)) &&
              /^settings\.(cs|vb)$/i.test(path.basename(f.path)));
            if (partial) await vscode.window.showTextDocument(vscode.Uri.file(partial.path), { preview: false });
          }
        }
      },
      free: ['add', 'remove', 'rename', 'set', 'viewCode']
    };
  };
}
