// Assembly Information (Visual Studio "Assembly Information..." dialog of the Application page): Title, Description,
// Company, Product, Copyright, Trademark, versions, GUID, neutral language and COM visibility. SDK-style projects keep
// them in MSBuild properties (and AssemblyAttribute items for Guid and ComVisible); projects with
// GenerateAssemblyInfo=false and legacy projects edit Properties\AssemblyInfo.cs / My Project\AssemblyInfo.vb in place.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assemblyFields, editAssemblyInfo, newAssemblyInfo, readAssemblyInfo, validateAssemblyField } from '../../core/AssemblyInfo';
import { l10n } from '../../core/l10n';
import { Edit, evaluateProperties, invoke } from '../../core/SolutionParser';
import { applyEdit, checkSaved } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window, WindowSpec } from '../../windows/Window';
import { editFile, openDocument } from './common';

interface AssemblyInfoState {
  project: string;
  language: string;
  /** msbuild: project properties; file: AssemblyInfo source file. */
  mode: 'msbuild' | 'file';
  /** AssemblyInfo file (file mode), created on OK when missing. */
  file?: string;
  exists: boolean;
  fields: { key: string; label: string; kind: string; value: string }[];
}

const guidType = 'System.Runtime.InteropServices.GuidAttribute';
const comVisibleType = 'System.Runtime.InteropServices.ComVisibleAttribute';
const labels = (): Record<string, string> => ({
  title: l10n.t('Title'), description: l10n.t('Description'), company: l10n.t('Company'), product: l10n.t('Product'),
  copyright: l10n.t('Copyright'), trademark: l10n.t('Trademark'), assemblyVersion: l10n.t('Assembly version'), fileVersion: l10n.t('File version'),
  guid: l10n.t('GUID'), neutralLanguage: l10n.t('Neutral language'), comVisible: l10n.t('Make assembly COM-Visible')
});

/** The AssemblyInfo file of a project: Properties\AssemblyInfo.cs, My Project\AssemblyInfo.vb or any compiled AssemblyInfo. */
function assemblyInfoFile(project: string, language: 'cs' | 'vb', files: { path: string; kind: string }[]): { file: string; exists: boolean } {
  const name = `assemblyinfo.${language}`;
  const compiled = files.filter(f => f.kind === 'Compile' && path.basename(f.path).toLowerCase() === name && fs.existsSync(f.path));
  const preferred = path.join(path.dirname(project), language === 'vb' ? 'My Project' : 'Properties', `AssemblyInfo.${language}`);
  const found = compiled.find(f => same(f.path, preferred)) ?? compiled[0];
  return found ? { file: found.path, exists: true } : { file: preferred, exists: false };
}

interface AttributeItem { include: string; metadata: Record<string, string> }

function spec(explorer: SolutionExplorer, solution: string, project: string): WindowSpec<AssemblyInfoState> {
  const settings = () => explorer.settings(solution);
  let loaded: Record<string, string> = {};
  let current: AssemblyInfoState | undefined;
  return {
    page: 'assemblyInfo',
    strings: {
      title: l10n.t('Assembly Information'), ok: l10n.t('OK'), cancel: l10n.t('Cancel'), newGuid: l10n.t('New GUID'),
      msbuild: l10n.t('Stored in the project file (MSBuild properties).'), file: l10n.t('Stored in {0}.'), newFile: l10n.t('{0} will be created.'),
      neutralNone: l10n.t('(None)'), languagePlaceholder: l10n.t('Culture name, e.g. en-US')
    },
    async load() {
      const evaluation = await explorer.evaluation(solution, project);
      const language = evaluation.language;
      if (!['cs', 'vb', 'fs'].includes(language) || evaluation.engine !== 'msbuild') throw new Error(l10n.t('This project type does not support assembly information.'));
      const names = assemblyFields.flatMap(f => f.property ? [f.property] : []);
      const properties = (await evaluateProperties(solution, project, settings(), ['GenerateAssemblyInfo', ...names])).properties;
      const generated = evaluation.sdkStyle && (properties.GenerateAssemblyInfo ?? '').toLowerCase() !== 'false';
      const text = labels();
      let values: Record<string, string> = {};
      let file: string | undefined;
      let exists = false;
      if (generated) {
        for (const field of assemblyFields) if (field.property) values[field.key] = properties[field.property] ?? '';
        const items = await invoke<AttributeItem[]>(solution, { action: 'assemblyAttributes', project }, settings());
        const guid = items.find(i => i.include === guidType);
        const comVisible = items.find(i => i.include === comVisibleType);
        values.guid = guid?.metadata._Parameter1 ?? '';
        values.comVisible = comVisible?.metadata._Parameter1?.toLowerCase() === 'true' ? 'true' : 'false';
      } else {
        if (language === 'fs') throw new Error(l10n.t('This project type does not support assembly information.'));
        ({ file, exists } = assemblyInfoFile(project, language as 'cs' | 'vb', evaluation.files));
        values = exists ? readAssemblyInfo((await openDocument(file)).getText(), language as 'cs' | 'vb') : {};
        values.comVisible ??= 'false';
      }
      loaded = Object.fromEntries(assemblyFields.map(f => [f.key, values[f.key] ?? '']));
      current = {
        project: path.basename(project), language, mode: generated ? 'msbuild' : 'file', file, exists,
        fields: assemblyFields.map(f => ({ key: f.key, label: text[f.key], kind: f.kind, value: loaded[f.key] }))
      };
      return current;
    },
    actions: {
      newGuid: () => randomUUID(),
      ok: async ({ values }: { values: Record<string, string> }) => {
        const state = current;
        if (!state) throw new Error(l10n.t('The window is not loaded yet.'));
        // A new AssemblyInfo file gets every value shown in the dialog (ComVisible(false) included: no attribute means visible).
        const creating = state.mode === 'file' && !state.exists;
        const changed = assemblyFields.filter(f => values[f.key] !== undefined && (values[f.key] !== loaded[f.key] || creating && values[f.key] !== ''));
        for (const field of changed) {
          const error = validateAssemblyField(field.key, values[field.key]);
          if (error) throw new Error(`${labels()[field.key]}: ${error}`);
        }
        if (!changed.length) return CLOSE;
        if (state.mode === 'msbuild') {
          const properties: Record<string, string> = {};
          const attributes: Record<string, Record<string, string> | null> = {};
          for (const field of changed) {
            const value = field.kind === 'text' ? values[field.key] : values[field.key].trim();
            if (field.property) properties[field.property] = value;
            else if (field.key === 'guid') attributes[guidType] = value ? { _Parameter1: value.replace(/[{}]/g, '').toLowerCase() } : null;
            else if (field.key === 'comVisible') attributes[comVisibleType] = { _Parameter1: value.toLowerCase() === 'true' ? 'true' : 'false', _Parameter1_IsLiteral: 'true' };
          }
          const done = await applyEdit(explorer, solution, { action: 'assemblyInfoSet', project, data: { properties, attributes } } as unknown as Edit, [project]);
          if (!done) return undefined;
        } else {
          const language = state.language as 'cs' | 'vb';
          let file = state.file!;
          if (!state.exists) {
            const created = await applyEdit(explorer, solution, { action: 'createFile', project, file, value: newAssemblyInfo(language) } as Edit, [project]);
            if (!created) return undefined;
            const evaluation = await explorer.evaluation(solution, project);
            file = assemblyInfoFile(project, language, evaluation.files).file;
          } else checkSaved([file]);
          await editFile(file, text => changed.reduce((result, field) => editAssemblyInfo(result, language, field.key, values[field.key]), text));
        }
        return CLOSE;
      },
      cancel: () => CLOSE
    },
    free: ['newGuid', 'cancel']
  };
}

/** Opens the Assembly Information window of a .NET project. */
export function openAssemblyInformation(explorer: SolutionExplorer, solution: string, project: string): Window<AssemblyInfoState> {
  return Window.open(`assemblyInfo:${project.toLowerCase()}`, l10n.t('Assembly Information - {0}', path.basename(project, path.extname(project))),
    explorer, spec(explorer, solution, project));
}

