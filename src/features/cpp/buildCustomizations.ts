// Build Customizations (Visual Studio's "Build Dependencies > Build Customizations..."): the build customization
// files of $(VCTargetsPath)\BuildCustomizations (masm, marmasm, lc, CUDA...) and others found with "Find Existing...",
// imported in the ExtensionSettings / ExtensionTargets import groups; and the Custom Build Tool of a file (CustomBuild
// item: Command Line, Description, Outputs, Additional Dependencies, Link Objects... per configuration).
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { cppEdit, cppRead, lower, openFile, projectName, reveal } from './common';

export interface BuildCustomizationsState {
  project: string;
  vcTargetsPath: string;
  folder: string;
  customizations: { name: string; targets: string; props: string | null; rules: string | null; builtIn: boolean; exists: boolean; enabled: boolean }[];
  unresolved: { group: string; project: string }[];
}

export async function openBuildCustomizations(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `cppBuildCustomizations:${lower(project)}`;
  const existing = reveal(key);
  if (existing) return existing;
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  const apply = ({ enable, disable }: { enable: string[]; disable: string[] }) =>
    cppEdit(explorer, solution, 'cppSetBuildCustomizations', project, { enable, disable }, [], l10n.t('Updating build customizations...'));
  return Window.open(key, l10n.t('Build Customizations - {0}', name), explorer, {
    page: 'cppBuildCustomizations',
    strings: {
      title: l10n.t('Visual C++ Build Customization Files'), subtitle: name, available: l10n.t('Available Build Customization Files:'),
      name: l10n.t('Name'), path: l10n.t('Path'), findExisting: l10n.t('Find Existing...'), missing: l10n.t('(not found)'),
      builtIn: l10n.t('built-in'), unresolved: l10n.t('Other imports (unresolved paths)'), none: l10n.t('No build customization file found.'),
      rules: l10n.t('Property rules: {0}', '{0}'), folder: l10n.t('Build customizations folder: {0}', '{0}')
    },
    load: () => cppRead<BuildCustomizationsState>(explorer, solution, 'cppBuildCustomizations', project),
    actions: {
      // Returns the .targets file to add to the list (checked); `file` comes from tests.
      findExisting: async ({ file }: { file?: string } = {}) => {
        if (file) return path.resolve(directory, file);
        const picked = await vscode.window.showOpenDialog({
          title: l10n.t('Find Existing Build Customization'), canSelectMany: false, defaultUri: vscode.Uri.file(directory),
          filters: { [l10n.t('Build Customization Files')]: ['targets'] }
        });
        return picked?.[0]?.fsPath;
      },
      apply,
      ok: async (changes: { enable: string[]; disable: string[] }) => {
        if (changes.enable.length || changes.disable.length) await apply(changes);
        return CLOSE;
      },
      cancel: () => CLOSE,
      open: ({ file }: { file: string }) => openFile(file)
    },
    free: ['findExisting', 'cancel', 'open']
  });
}

export interface CustomBuildState {
  project: string;
  configurations: string[];
  files: { path: string; type: string; settings: Record<string, Record<string, string | null>> | null }[];
}

export async function openCustomBuild(explorer: SolutionExplorer, solution: string, project: string, file?: string): Promise<Window | undefined> {
  const key = `cppCustomBuild:${lower(project)}`;
  const existing = reveal(key);
  if (existing) {
    if (file) await existing.send({ select: file });
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const window = Window.open(key, l10n.t('Custom Build Tool - {0}', name), explorer, {
    page: 'cppCustomBuild',
    strings: {
      title: l10n.t('Custom Build Tool - {0}', name), files: l10n.t('Files'), search: l10n.t('Search files'), itemType: l10n.t('Item Type'),
      configuration: l10n.t('Configuration'), all: l10n.t('All Configurations'), general: l10n.t('Custom Build Tool'),
      command: l10n.t('Command Line'), message: l10n.t('Description'), outputs: l10n.t('Outputs'), additionalInputs: l10n.t('Additional Dependencies'),
      linkObjects: l10n.t('Link Objects'), treatOutputAsContent: l10n.t('Treat Output As Content'), buildInParallel: l10n.t('Execute in Parallel'),
      yes: l10n.t('Yes'), no: l10n.t('No'), different: l10n.t('<different options>'), useCustomBuild: l10n.t('Use the Custom Build Tool'),
      selectHint: l10n.t('Select a file of the project.'), notCustom: l10n.t('Set Item Type to "Custom Build Tool" to define the command that builds this file.'),
      customBuild: l10n.t('Custom Build Tool'), open: l10n.t('Open'),
      commandHelp: l10n.t('Command line run for the file (cmd.exe syntax; macros such as %(FullPath) and $(OutDir) are expanded).'),
      messageHelp: l10n.t('Message displayed in the build output when the command runs.'),
      outputsHelp: l10n.t('Files the command produces (separated by semicolons); the command runs when they are missing or older than the inputs.'),
      inputsHelp: l10n.t('Additional files the command depends on (separated by semicolons).'),
      linkHelp: l10n.t('Whether the .obj outputs are passed to the linker.')
    },
    load: () => cppRead<CustomBuildState>(explorer, solution, 'cppCustomBuild', project),
    actions: {
      set: (data: { file: string; type?: string; configurations?: string[]; values?: Record<string, string | null> }) =>
        cppEdit(explorer, solution, 'cppSetCustomBuild', project, data, [], l10n.t('Updating the Custom Build Tool...')),
      open: ({ file: target }: { file: string }) => openFile(target)
    },
    free: ['open']
  });
  if (file) {
    await window.idle().catch(() => undefined);
    await window.send({ select: file });
  }
  return window;
}
