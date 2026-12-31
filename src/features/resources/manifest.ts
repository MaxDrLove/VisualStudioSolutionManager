// Manifest designer (app.manifest, *.manifest) and "Add > Application Manifest": the settings of Visual Studio's
// manifest template (requested execution level and uiAccess, supported OS, DPI awareness, long paths, UTF-8 code
// page, segment heap, Common Controls v6, assembly identity), edited in the XML without touching the rest.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { dpiModes, editManifest, executionLevels, ManifestChange, newManifest, readManifest, supportedOs } from '../../core/AppManifest';
import { l10n } from '../../core/l10n';
import { Edit, evaluateProperties } from '../../core/SolutionParser';
import { applyEdit } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { openWithDesigner } from '../../windows/editors';
import { WindowSpec } from '../../windows/Window';
import { needProject, Target } from '../registry';
import { ownerOf, setDocumentText, uniqueFile } from './common';

export const manifestViewType = 'drlove.manifestEditor';

interface ManifestState {
  file: string;
  name: string;
  project?: string;
  cpp: boolean;
  /** Whether the project uses this file as its application manifest (ApplicationManifest property or Manifest item). */
  used?: boolean;
  /** C++: the linker writes the execution level (UAC settings) unless the manifest sets it. */
  linkerUac: boolean;
  settings?: ReturnType<typeof readManifest>;
  supportedOs: { id: string; label: string }[];
  executionLevels: string[];
  dpiModes: string[];
  error?: string;
}

export function manifestEditor(explorer: SolutionExplorer) {
  return (document: vscode.TextDocument): WindowSpec<ManifestState> => {
    const file = document.uri.fsPath;
    return {
      page: 'manifestEditor',
      strings: {
        identity: l10n.t('Assembly Identity'), identityName: l10n.t('Name'), identityVersion: l10n.t('Version'),
        security: l10n.t('User Account Control'), executionLevel: l10n.t('Requested execution level'), uiAccess: l10n.t('UI access (uiAccess)'),
        asInvoker: l10n.t('asInvoker (same rights as the caller)'), highestAvailable: l10n.t('highestAvailable (highest rights of the user)'),
        requireAdministrator: l10n.t('requireAdministrator (elevation required)'), notSet: l10n.t('(not set)'),
        linkerUac: l10n.t('The linker writes the execution level of this C++ project (Linker > Manifest File > UAC Execution Level).'),
        compatibility: l10n.t('Supported operating systems'), compatibilityHint: l10n.t('Windows versions the application was designed and tested for.'),
        windowsSettings: l10n.t('Windows settings'), dpi: l10n.t('DPI awareness'), dpiDefault: l10n.t('(not set: DPI unaware)'),
        unaware: l10n.t('Unaware'), system: l10n.t('System aware'), PerMonitor: l10n.t('Per monitor'), PerMonitorV2: l10n.t('Per monitor (v2)'),
        longPathAware: l10n.t('Long path aware (paths longer than MAX_PATH)'), utf8: l10n.t('UTF-8 active code page'),
        segmentHeap: l10n.t('Segment heap'), dependencies: l10n.t('Dependencies'), commonControls: l10n.t('Common Controls version 6 (visual styles)'),
        project: l10n.t('Project: {0}'), noProject: l10n.t('Not part of a project'), used: l10n.t('Application manifest of the project'),
        notUsed: l10n.t('The project does not use this file as its application manifest.'), invalid: l10n.t('The file cannot be read as a manifest: {0}'),
        viewSource: l10n.t('View XML')
      },
      async load() {
        const owner = await ownerOf(explorer, file);
        const cpp = owner?.evaluation.language === 'cpp';
        let used: boolean | undefined;
        if (owner && !cpp) {
          try {
            const evaluation = await evaluateProperties(owner.solution, owner.project, explorer.settings(owner.solution), ['ApplicationManifest']);
            const value = evaluation.properties.ApplicationManifest;
            used = !!value && same(path.resolve(path.dirname(owner.project), value), file);
          } catch {
            used = undefined;
          }
        } else if (owner) used = owner.item?.kind === 'Manifest';
        const base = {
          file, name: path.basename(file), project: owner ? path.basename(owner.project) : undefined, cpp, used,
          supportedOs, executionLevels, dpiModes, linkerUac: false
        };
        try {
          const settings = readManifest(document.getText());
          return { ...base, settings, linkerUac: cpp && !settings.executionLevel };
        } catch (error) {
          return { ...base, error: error instanceof Error ? error.message : String(error) };
        }
      },
      actions: {
        set: (change: ManifestChange) => setDocumentText(document, editManifest(document.getText(), change)),
        viewSource: () => vscode.commands.executeCommand('vscode.openWith', document.uri, 'default')
      },
      free: ['set', 'viewSource']
    };
  };
}

/** Add > Application Manifest: app.manifest from the VS template; .NET projects reference it (ApplicationManifest). */
export async function addApplicationManifest(explorer: SolutionExplorer, target: Target | undefined): Promise<string | undefined> {
  const { solution, project } = needProject(target);
  const settings = explorer.settings(solution);
  const evaluation = await evaluateProperties(solution, project, settings, ['ApplicationManifest']);
  const cpp = evaluation.language === 'cpp';
  if (!cpp && !['cs', 'vb', 'fs'].includes(evaluation.language)) throw new Error(l10n.t('This project type does not support application manifests.'));
  const folder = target?.node?.kind === 'folder' && target.file && fs.existsSync(target.file) ? target.file : path.dirname(project);
  const file = uniqueFile(folder, 'app', '.manifest');
  const name = (evaluation.properties.AssemblyName || path.basename(project, path.extname(project))).replace(/[^\w.-]/g, '_');
  const created = await applyEdit(explorer, solution, {
    action: 'createFile', project, file, item: cpp ? 'Manifest' : undefined, value: newManifest(name, !cpp)
  } as Edit, [project]);
  if (!created) return undefined;
  if (!cpp && !evaluation.properties.ApplicationManifest) {
    const relative = path.relative(path.dirname(project), file);
    await applyEdit(explorer, solution, { action: 'setProperty', project, property: 'ApplicationManifest', value: relative } as Edit, [project]);
  }
  await openWithDesigner(file, manifestViewType);
  return file;
}
