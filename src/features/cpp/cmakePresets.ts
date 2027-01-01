// CMake Presets editor (CMakePresets.json and CMakeUserPresets.json): the Configure, Build, Test, Package and Workflow
// presets with their fields, the values they inherit (shown in gray with the preset they come from), cache and
// environment variables, workflow steps and the problems CMake would report. Every change is a minimal edit of the
// document (src/core/CMakePresets.ts): formatting, vendor fields and the fields the editor does not show are kept, and
// the TextDocument stays the source of truth (dirty state, undo, save). Presets of CMakePresets.json (for the user
// file) and of "include" files are listed read-only for inheritance. Opens with "Edit CMake Presets..." on a CMake
// project of Folder Projects, or Open With... on the file.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  addPreset, analyzePresets, cacheTypes, duplicatePreset, effectiveField, effectiveMap, fieldValue, kindVersions, mapValue, newPreset, PresetKind,
  PresetMap, presetFields, presetKinds, presetMaps, removePreset, renameMapEntry, renamePreset, setMapEntry, setPresetField, setPresetsVersion,
  setWorkflowSteps, uniqueName
} from '../../core/CMakePresets';
import { replaceDocument } from '../../windows/editors';
import { WindowSpec } from '../../windows/Window';
import { l10n } from '../../core/l10n';

export const cmakePresetsViewType = 'ms.cmakePresets';

const readText = (file: string) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
};
const sameFile = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** Editor text of a JSON value (lists comma-separated); null when the value is not set. */
function display(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

/** Value and type of a cache variable or environment variable ({ type, value } objects, booleans, null for unset). */
function variable(value: unknown): { value: string | null; type: string } {
  if (value === null) return { value: null, type: '' };
  if (typeof value === 'object' && !Array.isArray(value)) {
    const entry = value as { type?: unknown; value?: unknown };
    return { value: display(entry.value) ?? '', type: typeof entry.type === 'string' ? entry.type : '' };
  }
  return { value: display(value) ?? '', type: '' };
}

export function cmakePresetsDesigner(document: vscode.TextDocument): WindowSpec<unknown> {
  const file = document.uri.fsPath;
  const directory = path.dirname(file);
  const text = () => document.getText();
  // Open documents win over the files on disk (unsaved changes of CMakePresets.json).
  const read = (other: string) => {
    const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && sameFile(d.uri.fsPath, other));
    return open ? open.getText() : readText(other);
  };
  const model = () => analyzePresets(file, text(), read);
  const edit = async (updated: string) => {
    if (!await replaceDocument(document, updated)) throw new Error(l10n.t('The document could not be edited.'));
  };
  const kindOf = (kind: string): PresetKind => {
    if (!presetKinds.includes(kind as PresetKind)) throw new Error(l10n.t('Unknown preset type: {0}', kind));
    return kind as PresetKind;
  };
  const mapOf = (kind: PresetKind, map: string): PresetMap => {
    if (!presetMaps[kind].includes(map as PresetMap)) throw new Error(l10n.t('Unknown field: {0}', map));
    return map as PresetMap;
  };

  const load = async () => {
    const m = model();
    const kinds = presetKinds.map(kind => ({
      kind, version: kindVersions[kind], maps: presetMaps[kind],
      fields: presetFields[kind].map(f => ({ key: f.key, type: f.type, inherited: f.inherited, choices: f.choices ?? null, version: f.version ?? null })),
      presets: m.presets.filter(p => p.kind === kind).map(p => ({
        index: p.index, name: p.name, local: p.local, file: p.local ? null : path.relative(directory, p.file),
        hidden: p.raw.hidden === true,
        values: Object.fromEntries(presetFields[kind].map(f => [f.key, display(fieldValue(p.raw, f.key))])),
        inherited: Object.fromEntries(presetFields[kind].filter(f => f.inherited).map(f => {
          const found = fieldValue(p.raw, f.key) === undefined ? effectiveField(m, p, f.key) : undefined;
          return [f.key, found ? { value: display(found.value), source: found.source } : null];
        })),
        variables: Object.fromEntries(presetMaps[kind].map(map => [map, effectiveMap(m, p, map)
          .map(entry => ({ name: entry.name, ...variable(entry.value), source: entry.source, own: entry.source === p.name }))])),
        steps: kind === 'workflowPresets' && Array.isArray(p.raw.steps)
          ? p.raw.steps.map(step => ({ type: String((step as { type?: unknown }).type ?? ''), name: String((step as { name?: unknown }).name ?? '') })) : [],
        problems: m.problems.filter(x => x.kind === kind && x.name === p.name).map(x => x.message)
      }))
    }));
    return {
      file: path.basename(file), version: m.version ?? null, others: m.files.map(f => path.relative(directory, f)),
      problems: m.problems.filter(x => !x.name).map(x => ({ severity: x.severity, message: x.message })),
      count: m.problems.length, kinds, cacheTypes
    };
  };

  return {
    page: 'cmakePresets',
    strings: {
      title: l10n.t('CMake Presets'), alsoReads: l10n.t('Also reads: {0}'), version: l10n.t('Version'), openText: l10n.t('Open in Text Editor'),
      configurePresets: l10n.t('Configure'), buildPresets: l10n.t('Build'), testPresets: l10n.t('Test'), packagePresets: l10n.t('Package'),
      workflowPresets: l10n.t('Workflow'), add: l10n.t('Add...'), addTitle: l10n.t('Add Preset ({0})'), duplicate: l10n.t('Duplicate'),
      remove: l10n.t('Remove'), rename: l10n.t('Rename...'), name: l10n.t('Name'), newName: l10n.t('Preset name'), nameRequired: l10n.t('Enter a name.'),
      nameUsed: l10n.t('The name {0} is already used.'), removeConfirm: l10n.t('Remove the preset {0}? Presets that use it are not changed.'),
      kindVersion: l10n.t('These presets need version {0} or later: adding one raises the version of the file.'),
      hidden: l10n.t('hidden'), readOnly: l10n.t('from {0} (read-only)'), openFile: l10n.t('Open {0}'), inheritedFrom: l10n.t('inherited from {0}'),
      notSet: l10n.t('(not set)'), needsVersion: l10n.t('needs version {0}'), noPresets: l10n.t('No preset of this type. Add one to start.'),
      select: l10n.t('Select a preset.'), general: l10n.t('General'), settings: l10n.t('Settings'),
      cacheVariables: l10n.t('Cache variables'), environment: l10n.t('Environment variables'), noVariables: l10n.t('No variables.'),
      type: l10n.t('Type'), value: l10n.t('Value'), source: l10n.t('Defined in'), unset: l10n.t('(unset)'), override: l10n.t('Override'),
      addVariable: l10n.t('Add Variable'), variableName: l10n.t('Variable name'), variableValue: l10n.t('Value'),
      steps: l10n.t('Steps'), noSteps: l10n.t('No steps.'), addStep: l10n.t('Add Step'), up: l10n.t('Move Up'), down: l10n.t('Move Down'),
      problemCount: l10n.t('{0} problem(s) found.'), noProblem: l10n.t('No problems found.'),
      list: l10n.t('Comma-separated list'),
      ...Object.fromEntries(Object.entries({
        displayName: l10n.t('Display name'), description: l10n.t('Description'), hidden: l10n.t('Hidden (base preset only)'), inherits: l10n.t('Inherits'),
        generator: l10n.t('Generator'), binaryDir: l10n.t('Build folder (binaryDir)'), installDir: l10n.t('Install folder (installDir)'),
        toolchainFile: l10n.t('Toolchain file'), 'architecture.value': l10n.t('Architecture'), 'architecture.strategy': l10n.t('Architecture strategy'),
        'toolset.value': l10n.t('Toolset'), 'toolset.strategy': l10n.t('Toolset strategy'), configurePreset: l10n.t('Configure preset'),
        inheritConfigureEnvironment: l10n.t('Inherit the configure environment'), configuration: l10n.t('Configuration'), targets: l10n.t('Targets'),
        jobs: l10n.t('Parallel jobs'), cleanFirst: l10n.t('Clean first'), verbose: l10n.t('Verbose'), nativeToolOptions: l10n.t('Native tool options'),
        'output.outputOnFailure': l10n.t('Output on failure'), 'output.verbosity': l10n.t('Output verbosity'),
        'filter.include.name': l10n.t('Include tests (name regex)'), 'filter.include.label': l10n.t('Include tests (label regex)'),
        'filter.exclude.name': l10n.t('Exclude tests (name regex)'), 'filter.exclude.label': l10n.t('Exclude tests (label regex)'),
        'execution.jobs': l10n.t('Parallel test jobs'), 'execution.stopOnFailure': l10n.t('Stop on failure'), 'execution.timeout': l10n.t('Timeout (seconds)'),
        generators: l10n.t('CPack generators'), configurations: l10n.t('Configurations'), packageName: l10n.t('Package name'),
        packageVersion: l10n.t('Package version'), packageDirectory: l10n.t('Package folder')
      }).map(([key, label]) => [`label:${key}`, label]))
    },
    load,
    actions: {
      set: async ({ kind, index, key, value }: { kind: string; index: number; key: string; value: unknown }) =>
        edit(setPresetField(text(), kindOf(kind), index, key, value)),
      add: async ({ kind, name }: { kind: string; name?: string }) => {
        const k = kindOf(kind);
        const m = model();
        const chosen = name?.trim() || uniqueName(m, k, k === 'configurePresets' ? 'x64-debug' : k.replace(/Presets$/, ''));
        await edit(addPreset(text(), k, newPreset(m, k, chosen)));
        return chosen;
      },
      duplicate: async ({ kind, index }: { kind: string; index: number }) => {
        const k = kindOf(kind);
        const m = model();
        const source = m.presets.find(p => p.local && p.kind === k && p.index === index);
        if (!source) throw new Error(l10n.t('The preset no longer exists. Reload the editor.'));
        const name = uniqueName(m, k, `${source.name}-copy`);
        await edit(duplicatePreset(text(), k, index, name));
        return name;
      },
      remove: async ({ kind, index }: { kind: string; index: number }) => edit(removePreset(text(), kindOf(kind), index)),
      rename: async ({ kind, index, name }: { kind: string; index: number; name: string }) => {
        await edit(renamePreset(text(), kindOf(kind), index, String(name ?? '').trim()));
        return String(name).trim();
      },
      setVariable: async ({ kind, index, map, name, value, type }: { kind: string; index: number; map: string; name: string; value: string | null; type?: string }) => {
        const k = kindOf(kind);
        const m = mapOf(k, map);
        const key = String(name ?? '').trim();
        // A variable written as a JSON boolean (its own or the inherited one it overrides) stays one when it is set to
        // true or false without a type.
        const current = model();
        const preset = current.presets.find(p => p.local && p.kind === k && p.index === index);
        const previous = preset ? effectiveMap(current, preset, m).find(entry => entry.name === key)?.value : undefined;
        const json = typeof previous === 'boolean' && !type && typeof value === 'string' && /^(true|false)$/i.test(value)
          ? value.toLowerCase() === 'true' : mapValue(m, value, type || undefined);
        await edit(setMapEntry(text(), k, index, m, key, json));
      },
      removeVariable: async ({ kind, index, map, name }: { kind: string; index: number; map: string; name: string }) => {
        const k = kindOf(kind);
        await edit(setMapEntry(text(), k, index, mapOf(k, map), name, undefined));
      },
      renameVariable: async ({ kind, index, map, from, to }: { kind: string; index: number; map: string; from: string; to: string }) => {
        const k = kindOf(kind);
        await edit(renameMapEntry(text(), k, index, mapOf(k, map), from, String(to ?? '').trim()));
      },
      steps: async ({ index, steps }: { index: number; steps: { type: string; name: string }[] }) => edit(setWorkflowSteps(text(), index, steps)),
      version: async ({ version }: { version: number | string }) => edit(setPresetsVersion(text(), Number(version))),
      openFile: async ({ file: relative }: { file: string }) => {
        const target = path.resolve(directory, relative);
        if (!model().files.some(f => sameFile(f, target))) throw new Error(l10n.t('No file is associated with this item.'));
        await vscode.window.showTextDocument(vscode.Uri.file(target));
      },
      openText: async () => {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      }
    },
    free: ['openFile', 'openText']
  };
}
