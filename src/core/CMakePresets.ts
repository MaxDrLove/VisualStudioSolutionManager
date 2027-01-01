// CMake Presets editor model (CMakePresets.json and CMakeUserPresets.json, cmake-presets(7)): the presets of each
// kind, the values they inherit (fields from the first preset of "inherits" that sets them; environment and cache
// variables merged), validation like CMake (versions, names, inheritance, associated configure presets, workflow
// steps), and edits of the document that keep its formatting and the fields the editor does not show (src/core/JsonEdit.ts).
// The presets of CMakePresets.json (for CMakeUserPresets.json) and of "include" files are read for inheritance.
import * as path from 'node:path';
import { appendJsonItem, parseJson, renameJsonKey, setJsonValue } from './JsonEdit';
import { l10n } from './l10n';

export type PresetKind = 'configurePresets' | 'buildPresets' | 'testPresets' | 'packagePresets' | 'workflowPresets';
export const presetKinds: PresetKind[] = ['configurePresets', 'buildPresets', 'testPresets', 'packagePresets', 'workflowPresets'];
/** Schema version that introduced each kind. */
export const kindVersions: Record<PresetKind, number> = { configurePresets: 1, buildPresets: 2, testPresets: 2, packagePresets: 6, workflowPresets: 6 };
export type PresetMap = 'cacheVariables' | 'environment';
export type FieldType = 'string' | 'boolean' | 'integer' | 'list' | 'choice' | 'configurePreset';

export interface PresetField {
  /** Dotted path in the preset: generator, architecture.value, output.outputOnFailure... */
  key: string;
  type: FieldType;
  /** Inherited from the presets of "inherits" (not: displayName, description, hidden, inherits). */
  inherited: boolean;
  choices?: string[];
  /** Schema version that introduced the field. */
  version?: number;
}

export const generators = ['Ninja', 'Ninja Multi-Config', 'Visual Studio 18 2026', 'Visual Studio 17 2022', 'Visual Studio 16 2019', 'Unix Makefiles',
  'NMake Makefiles', 'NMake Makefiles JOM', 'MinGW Makefiles', 'MSYS Makefiles', 'Xcode'];
export const cacheTypes = ['BOOL', 'STRING', 'PATH', 'FILEPATH', 'INTERNAL'];
const strategies = ['set', 'external'];

const header: PresetField[] = [
  { key: 'displayName', type: 'string', inherited: false },
  { key: 'description', type: 'string', inherited: false },
  { key: 'hidden', type: 'boolean', inherited: false },
  { key: 'inherits', type: 'list', inherited: false }
];
const associated: PresetField[] = [
  { key: 'configurePreset', type: 'configurePreset', inherited: true },
  { key: 'inheritConfigureEnvironment', type: 'boolean', inherited: true }
];
export const presetFields: Record<PresetKind, PresetField[]> = {
  configurePresets: [...header,
    { key: 'generator', type: 'choice', inherited: true, choices: generators },
    { key: 'binaryDir', type: 'string', inherited: true },
    { key: 'installDir', type: 'string', inherited: true, version: 3 },
    { key: 'toolchainFile', type: 'string', inherited: true, version: 3 },
    { key: 'architecture.value', type: 'string', inherited: true },
    { key: 'architecture.strategy', type: 'choice', inherited: true, choices: strategies },
    { key: 'toolset.value', type: 'string', inherited: true },
    { key: 'toolset.strategy', type: 'choice', inherited: true, choices: strategies }],
  buildPresets: [...header, ...associated,
    { key: 'configuration', type: 'string', inherited: true },
    { key: 'targets', type: 'list', inherited: true },
    { key: 'jobs', type: 'integer', inherited: true },
    { key: 'cleanFirst', type: 'boolean', inherited: true },
    { key: 'verbose', type: 'boolean', inherited: true, version: 6 },
    { key: 'nativeToolOptions', type: 'list', inherited: true }],
  testPresets: [...header, ...associated,
    { key: 'configuration', type: 'string', inherited: true },
    { key: 'output.outputOnFailure', type: 'boolean', inherited: true },
    { key: 'output.verbosity', type: 'choice', inherited: true, choices: ['default', 'verbose', 'extra'] },
    { key: 'filter.include.name', type: 'string', inherited: true },
    { key: 'filter.include.label', type: 'string', inherited: true },
    { key: 'filter.exclude.name', type: 'string', inherited: true },
    { key: 'filter.exclude.label', type: 'string', inherited: true },
    { key: 'execution.jobs', type: 'integer', inherited: true },
    { key: 'execution.stopOnFailure', type: 'boolean', inherited: true },
    { key: 'execution.timeout', type: 'integer', inherited: true }],
  packagePresets: [...header, ...associated,
    { key: 'generators', type: 'list', inherited: true },
    { key: 'configurations', type: 'list', inherited: true },
    { key: 'packageName', type: 'string', inherited: true },
    { key: 'packageVersion', type: 'string', inherited: true },
    { key: 'packageDirectory', type: 'string', inherited: true }],
  workflowPresets: header.slice(0, 2)
};
export const presetMaps: Record<PresetKind, PresetMap[]> = {
  configurePresets: ['cacheVariables', 'environment'], buildPresets: ['environment'], testPresets: ['environment'], packagePresets: ['environment'],
  workflowPresets: []
};

type Json = Record<string, unknown>;

export interface PresetEntry {
  kind: PresetKind;
  /** Position in its file's array. */
  index: number;
  name: string;
  file: string;
  /** Preset of the edited document (the others come from CMakePresets.json or "include" files). */
  local: boolean;
  raw: Json;
}

export interface Problem {
  severity: 'error' | 'warning';
  message: string;
  kind?: PresetKind;
  name?: string;
}

export interface PresetsModel {
  file: string;
  version: number | undefined;
  presets: PresetEntry[];
  /** Files read besides the document (CMakePresets.json of a user file, "include" files). */
  files: string[];
  problems: Problem[];
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter(v => typeof v === 'string') : [];
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** Value at a dotted path; `architecture.value` also reads the string form of architecture and toolset. */
export function fieldValue(raw: Json, key: string): unknown {
  const [first, ...rest] = key.split('.');
  let value: unknown = raw[first];
  if ((first === 'architecture' || first === 'toolset') && typeof value === 'string') return rest[0] === 'value' ? value : undefined;
  for (const part of rest) value = isObject(value) ? value[part] : undefined;
  return value;
}

/**
 * Reads the presets of a document and of the files it brings in: CMakePresets.json next to a CMakeUserPresets.json
 * (implicitly included) and "include" files, recursively. `read` returns a file's text (undefined when missing).
 */
export function analyzePresets(file: string, text: string, read: (file: string) => string | undefined): PresetsModel {
  const problems: Problem[] = [];
  const presets: PresetEntry[] = [];
  const files: string[] = [];
  const visited: string[] = [];
  let version: number | undefined;
  const load = (current: string, content: string | undefined, local: boolean) => {
    if (visited.some(f => same(f, current))) return;
    visited.push(current);
    if (!local) files.push(current);
    if (content === undefined) {
      problems.push({ severity: 'error', message: l10n.t('The included file {0} was not found.', current) });
      return;
    }
    let json: unknown;
    try { json = parseJson(content) ?? {}; } catch (error) {
      problems.push({ severity: 'error', message: l10n.t('{0} is not valid JSON: {1}', path.basename(current), error instanceof Error ? error.message : String(error)) });
      return;
    }
    if (!isObject(json)) {
      problems.push({ severity: 'error', message: l10n.t('{0} must contain a JSON object.', path.basename(current)) });
      return;
    }
    if (local) version = typeof json.version === 'number' ? json.version : undefined;
    for (const kind of presetKinds) {
      const items = json[kind];
      if (items === undefined) continue;
      if (!Array.isArray(items)) {
        problems.push({ severity: 'error', message: l10n.t('"{0}" must be an array.', kind) });
        continue;
      }
      items.forEach((raw, index) => {
        if (!isObject(raw) || typeof raw.name !== 'string' || !raw.name) {
          if (local) problems.push({ severity: 'error', message: l10n.t('Preset {0} of "{1}" has no name.', index + 1, kind), kind });
          return;
        }
        presets.push({ kind, index, name: raw.name, file: current, local, raw });
      });
    }
    for (const include of list(json.include)) {
      const target = path.resolve(path.dirname(current), include);
      load(target, read(target), false);
    }
  };
  load(file, text, true);
  if (/^CMakeUserPresets\.json$/i.test(path.basename(file))) {
    const main = path.join(path.dirname(file), 'CMakePresets.json');
    const content = read(main);
    if (content !== undefined) load(main, content, false);
  }
  const model: PresetsModel = { file, version, presets, files, problems };
  problems.push(...validate(model));
  return model;
}

export function findPreset(model: PresetsModel, kind: PresetKind, name: string): PresetEntry | undefined {
  return model.presets.find(p => p.kind === kind && p.name === name);
}

/** Inherited value of a field: the preset's own value, else the first preset of "inherits" (depth first) that sets it. */
export function effectiveField(model: PresetsModel, preset: PresetEntry, key: string, seen: string[] = []): { value: unknown; source: string } | undefined {
  const own = fieldValue(preset.raw, key);
  if (own !== undefined) return { value: own, source: preset.name };
  const field = presetFields[preset.kind].find(f => f.key === key);
  if (field && !field.inherited || seen.includes(preset.name)) return undefined;
  for (const parent of list(preset.raw.inherits)) {
    const base = findPreset(model, preset.kind, parent);
    const found = base && effectiveField(model, base, key, [...seen, preset.name]);
    if (found) return found;
  }
  return undefined;
}

/** Entries of a map (cacheVariables, environment) with those inherited: the preset's own first, then earlier parents. */
export function effectiveMap(model: PresetsModel, preset: PresetEntry, map: PresetMap, seen: string[] = []): { name: string; value: unknown; source: string }[] {
  const result = new Map<string, { name: string; value: unknown; source: string }>();
  const own = preset.raw[map];
  if (isObject(own)) for (const [name, value] of Object.entries(own)) result.set(name, { name, value, source: preset.name });
  if (!seen.includes(preset.name)) {
    for (const parent of list(preset.raw.inherits)) {
      const base = findPreset(model, preset.kind, parent);
      if (!base) continue;
      for (const entry of effectiveMap(model, base, map, [...seen, preset.name])) if (!result.has(entry.name)) result.set(entry.name, entry);
    }
  }
  return [...result.values()];
}

function validate(model: PresetsModel): Problem[] {
  const problems: Problem[] = [];
  const { version } = model;
  const local = model.presets.filter(p => p.local);
  if (version === undefined) problems.push({ severity: 'error', message: l10n.t('The "version" field is missing (CMake requires it).') });
  for (const kind of presetKinds) {
    if (version !== undefined && version < kindVersions[kind] && local.some(p => p.kind === kind))
      problems.push({ severity: 'error', message: l10n.t('"{0}" needs version {1} or later (the file has version {2}).', kind, kindVersions[kind], version), kind });
    for (const field of presetFields[kind])
      if (field.version && version !== undefined && version < field.version && local.some(p => p.kind === kind && fieldValue(p.raw, field.key) !== undefined))
        problems.push({ severity: 'warning', message: l10n.t('"{0}" needs version {1} or later (the file has version {2}).', field.key, field.version, version), kind });
  }
  for (const preset of local) {
    const at = { kind: preset.kind, name: preset.name };
    if (model.presets.some(p => p !== preset && p.kind === preset.kind && p.name === preset.name))
      problems.push({ severity: 'error', message: l10n.t('The name {0} is used by more than one preset.', preset.name), ...at });
    for (const parent of list(preset.raw.inherits)) {
      if (!findPreset(model, preset.kind, parent))
        problems.push({ severity: 'error', message: l10n.t('{0} inherits from {1}, which does not exist.', preset.name, parent), ...at });
    }
    if (inherits(model, preset, preset.name, []))
      problems.push({ severity: 'error', message: l10n.t('{0} inherits from itself (cycle).', preset.name), ...at });
    const hidden = preset.raw.hidden === true;
    if (['buildPresets', 'testPresets', 'packagePresets'].includes(preset.kind) && !hidden) {
      const configure = effectiveField(model, preset, 'configurePreset')?.value;
      if (typeof configure !== 'string' || !configure)
        problems.push({ severity: 'error', message: l10n.t('{0} has no configure preset (set one or inherit it).', preset.name), ...at });
      else if (!findPreset(model, 'configurePresets', configure))
        problems.push({ severity: 'error', message: l10n.t('{0} uses the configure preset {1}, which does not exist.', preset.name, configure), ...at });
    }
    if (preset.kind === 'configurePresets' && !hidden && version !== undefined && version < 3) {
      for (const key of ['generator', 'binaryDir'])
        if (effectiveField(model, preset, key) === undefined)
          problems.push({ severity: 'error', message: l10n.t('{0} has no {1} (required before version 3).', preset.name, key), ...at });
    }
    if (preset.kind === 'workflowPresets') {
      const steps = Array.isArray(preset.raw.steps) ? preset.raw.steps.filter(isObject) : [];
      if (!steps.length || steps[0].type !== 'configure')
        problems.push({ severity: 'error', message: l10n.t('The first step of the workflow {0} must be a configure step.', preset.name), ...at });
      const configure = steps[0]?.type === 'configure' ? steps[0].name : undefined;
      steps.forEach((step, index) => {
        const kind = `${String(step.type)}Presets` as PresetKind;
        if (index > 0 && step.type === 'configure')
          problems.push({ severity: 'error', message: l10n.t('Only the first step of the workflow {0} can be a configure step.', preset.name), ...at });
        const used = presetKinds.includes(kind) && kind !== 'workflowPresets' && typeof step.name === 'string' ? findPreset(model, kind, step.name) : undefined;
        if (!used)
          problems.push({ severity: 'error', message: l10n.t('Step {0} of the workflow {1} uses a {2} preset that does not exist: {3}.', index + 1, preset.name, String(step.type), String(step.name)), ...at });
        // CMake runs every step in the build folder of the first one: their presets use its configure preset.
        else if (index > 0 && step.type !== 'configure' && typeof configure === 'string' && effectiveField(model, used, 'configurePreset')?.value !== configure)
          problems.push({ severity: 'error', message: l10n.t('Step {0} of the workflow {1} uses {2}, whose configure preset is not {3}.', index + 1, preset.name, used.name, configure), ...at });
      });
    }
  }
  return problems;
}

function inherits(model: PresetsModel, preset: PresetEntry, name: string, seen: string[]): boolean {
  for (const parent of list(preset.raw.inherits)) {
    if (parent === name) return true;
    if (seen.includes(parent)) continue;
    const base = findPreset(model, preset.kind, parent);
    if (base && inherits(model, base, name, [...seen, parent])) return true;
  }
  return false;
}

// ---- Edits: each returns the new document text ---------------------------------------------------------------

function presetsOf(text: string, kind: PresetKind): Json[] {
  const json = parseJson(text);
  const items = isObject(json) ? json[kind] : undefined;
  return Array.isArray(items) ? items as Json[] : [];
}

function presetAt(text: string, kind: PresetKind, index: number): Json {
  const preset = presetsOf(text, kind)[index];
  if (!isObject(preset)) throw new Error(l10n.t('The preset no longer exists. Reload the editor.'));
  return preset;
}

/** Converts the text of a field from the editor ('' removes it) to its JSON value. */
export function parseFieldValue(field: PresetField, value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined;
  switch (field.type) {
    case 'boolean':
      if (value === true || value === 'true') return true;
      if (value === false || value === 'false') return false;
      throw new Error(l10n.t('{0} must be true or false.', field.key));
    case 'integer': {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 0) throw new Error(l10n.t('{0} must be a whole number.', field.key));
      return number;
    }
    case 'list': {
      const items = (Array.isArray(value) ? value.map(String) : String(value).split(',')).map(v => v.trim()).filter(Boolean);
      return items.length ? items : undefined;
    }
    default:
      return String(value);
  }
}

/** Sets (or removes with '') a field of a preset of the document. */
export function setPresetField(text: string, kind: PresetKind, index: number, key: string, value: unknown): string {
  const field = presetFields[kind].find(f => f.key === key);
  if (!field) throw new Error(l10n.t('Unknown field: {0}', key));
  const raw = presetAt(text, kind, index);
  let parsed = parseFieldValue(field, value);
  const [first, ...rest] = key.split('.');
  // architecture and toolset: a string, or { value, strategy } when a strategy is set.
  if (first === 'architecture' || first === 'toolset') {
    const current = raw[first];
    const parts = { value: typeof current === 'string' ? current : isObject(current) ? current.value as string | undefined : undefined,
      strategy: isObject(current) ? current.strategy as string | undefined : undefined };
    parts[rest[0] as 'value' | 'strategy'] = parsed as string | undefined;
    const next = !parts.value && !parts.strategy ? undefined : parts.strategy ? { ...isObject(current) ? current : {}, ...parts } : parts.value;
    return setJsonValue(text, [kind, index, first], next);
  }
  // "inherits" keeps the string form for a single preset when it had it.
  if (key === 'inherits' && Array.isArray(parsed) && parsed.length === 1 && typeof raw.inherits === 'string') parsed = parsed[0];
  let result = setJsonValue(text, [kind, index, ...key.split('.')], parsed);
  // Removing the last field of output, filter.include... removes the emptied objects too.
  if (parsed === undefined) {
    const parts = key.split('.');
    for (let depth = parts.length - 1; depth > 0; depth--) {
      const parent = fieldValue(presetAt(result, kind, index), parts.slice(0, depth).join('.'));
      if (!isObject(parent) || Object.keys(parent).length) break;
      result = setJsonValue(result, [kind, index, ...parts.slice(0, depth)], undefined);
    }
  }
  return result;
}

/** A name not used by the presets of a kind: `base`, else base-2, base-3... */
export function uniqueName(model: PresetsModel, kind: PresetKind, base: string): string {
  let name = base;
  for (let n = 2; findPreset(model, kind, name); n++) name = `${base}-${n}`;
  return name;
}

/** New preset of a kind, like the presets Visual Studio creates: configure presets build with Ninja in out/build/<name>. */
export function newPreset(model: PresetsModel, kind: PresetKind, name: string): Json {
  const configure = model.presets.find(p => p.kind === 'configurePresets' && p.raw.hidden !== true)?.name;
  switch (kind) {
    case 'configurePresets':
      return { name, displayName: name, generator: 'Ninja', binaryDir: '${sourceDir}/out/build/${presetName}', installDir: '${sourceDir}/out/install/${presetName}' };
    case 'workflowPresets':
      return { name, steps: configure ? [{ type: 'configure', name: configure }] : [] };
    default:
      return configure ? { name, configurePreset: configure } : { name };
  }
}

export function addPreset(text: string, kind: PresetKind, preset: Json): string {
  if (!preset.name || typeof preset.name !== 'string') throw new Error(l10n.t('A preset needs a name.'));
  if (presetsOf(text, kind).some(p => isObject(p) && p.name === preset.name)) throw new Error(l10n.t('The name {0} is already used.', preset.name));
  let result = text;
  const json = parseJson(text);
  // A preset added to an empty document or to a file whose version is too old for its kind raises the version.
  const version = isObject(json) && typeof json.version === 'number' ? json.version : undefined;
  if (version === undefined || version < kindVersions[kind]) result = setJsonValue(result, ['version'], Math.max(version ?? 0, kindVersions[kind], 3));
  return appendJsonItem(result, [kind], preset);
}

export function removePreset(text: string, kind: PresetKind, index: number): string {
  presetAt(text, kind, index);
  return setJsonValue(text, [kind, index], undefined);
}

/** Copy of a preset under a new name (its other fields unchanged). */
export function duplicatePreset(text: string, kind: PresetKind, index: number, name: string): string {
  return addPreset(text, kind, { ...presetAt(text, kind, index), name });
}

/**
 * Renames a preset and updates the references of the document: "inherits" of the same kind, "configurePreset" of build,
 * test and package presets, and workflow steps.
 */
export function renamePreset(text: string, kind: PresetKind, index: number, name: string): string {
  const old = presetAt(text, kind, index).name as string;
  if (!name.trim()) throw new Error(l10n.t('A preset needs a name.'));
  if (name === old) return text;
  if (presetsOf(text, kind).some(p => isObject(p) && p.name === name)) throw new Error(l10n.t('The name {0} is already used.', name));
  let result = setJsonValue(text, [kind, index, 'name'], name);
  presetsOf(result, kind).forEach((preset, i) => {
    if (!isObject(preset)) return;
    if (preset.inherits === old) result = setJsonValue(result, [kind, i, 'inherits'], name);
    else if (Array.isArray(preset.inherits) && preset.inherits.includes(old))
      result = setJsonValue(result, [kind, i, 'inherits'], preset.inherits.map(p => p === old ? name : p));
  });
  if (kind === 'configurePresets') {
    for (const other of ['buildPresets', 'testPresets', 'packagePresets'] as PresetKind[])
      presetsOf(result, other).forEach((preset, i) => {
        if (isObject(preset) && preset.configurePreset === old) result = setJsonValue(result, [other, i, 'configurePreset'], name);
      });
  }
  const type = kind.replace(/Presets$/, '');
  presetsOf(result, 'workflowPresets').forEach((workflow, i) => {
    if (!isObject(workflow) || !Array.isArray(workflow.steps)) return;
    workflow.steps.forEach((step: unknown, s: number) => {
      if (isObject(step) && step.type === type && step.name === old) result = setJsonValue(result, ['workflowPresets', i, 'steps', s, 'name'], name);
    });
  });
  return result;
}

/** Converts the editor's value and type of a cache variable or environment variable to JSON. */
export function mapValue(map: PresetMap, value: string | null, type?: string): unknown {
  if (value === null) return null;
  if (map === 'environment' || !type) return value;
  if (!cacheTypes.includes(type)) throw new Error(l10n.t('Unknown cache variable type: {0}', type));
  return { type, value: type === 'BOOL' && /^(true|false)$/i.test(value) ? value.toLowerCase() === 'true' : value };
}

/** Sets (or removes with undefined) an own entry of cacheVariables or environment. */
export function setMapEntry(text: string, kind: PresetKind, index: number, map: PresetMap, name: string, value: unknown): string {
  if (!presetMaps[kind].includes(map)) throw new Error(l10n.t('Unknown field: {0}', map));
  if (!name.trim()) throw new Error(l10n.t('Enter a variable name.'));
  const raw = presetAt(text, kind, index);
  const own = raw[map];
  let result = setJsonValue(text, [kind, index, map, name], value);
  // Removing the last own entry removes the emptied map.
  if (value === undefined && isObject(own) && name in own && Object.keys(own).length === 1) result = setJsonValue(result, [kind, index, map], undefined);
  return result;
}

export function renameMapEntry(text: string, kind: PresetKind, index: number, map: PresetMap, from: string, to: string): string {
  if (!to.trim()) throw new Error(l10n.t('Enter a variable name.'));
  const own = presetAt(text, kind, index)[map];
  if (isObject(own) && to in own && to !== from) throw new Error(l10n.t('The name {0} is already used.', to));
  return renameJsonKey(text, [kind, index, map, from], to);
}

/** Replaces the steps of a workflow preset. */
export function setWorkflowSteps(text: string, index: number, steps: { type: string; name: string }[]): string {
  presetAt(text, 'workflowPresets', index);
  for (const step of steps)
    if (!['configure', 'build', 'test', 'package'].includes(step.type)) throw new Error(l10n.t('Unknown step type: {0}', step.type));
  return setJsonValue(text, ['workflowPresets', index, 'steps'], steps.map(s => ({ type: s.type, name: s.name })));
}

export function setPresetsVersion(text: string, version: number): string {
  if (!Number.isInteger(version) || version < 1) throw new Error(l10n.t('{0} must be a whole number.', 'version'));
  return setJsonValue(text, ['version'], version);
}

/** Text of a new CMakePresets.json: one configure preset (Ninja), like the presets Visual Studio creates. */
export function newPresetsFile(): string {
  return JSON.stringify({ version: 6, configurePresets: [newPreset({ file: '', version: 6, presets: [], files: [], problems: [] }, 'configurePresets', 'default')] }, null, 2) + '\n';
}
