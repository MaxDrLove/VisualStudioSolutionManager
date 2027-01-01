// Publish window (Visual Studio's Publish page) of a .NET project: its publish profiles (<AppDesignerFolder>\PublishProfiles\
// *.pubxml), New / Rename / Delete, the settings of Folder profiles (target location, configuration, platform, target
// framework, deployment mode, target runtime, file publish options), every property of any profile, and Publish through
// the build pipeline (MS — Build output, Problems, progress notification with Cancel, Cancel Build). Folder profiles of
// SDK-style projects are published; the others (IIS, Azure, FTP, ClickOnce...) are listed and edited. See src/core/Publish.ts.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildRunner } from '../../builds';
import {
  defaultLocation, deletionProblem, folderChanges, FolderSettings, folderProfileText, folderSettings, locationProperty, nextProfileName, ProfileKind,
  profileFolder, profileKind, profileNameProblem, profileProblems, PublishProfile, publishRequest
} from '../../core/Publish';
import { Evaluation, invoke } from '../../core/SolutionParser';
import { errorText } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { applyChange, isWeb, lower, projectName, properties } from './common';

// Runtimes of Visual Studio's Target runtime list, after Portable.
const runtimes = ['win-x64', 'win-x86', 'win-arm64', 'linux-x64', 'linux-arm', 'linux-arm64', 'linux-musl-x64', 'linux-musl-arm64', 'osx-x64', 'osx-arm64'];

const kindLabel = (kind: ProfileKind): string => ({
  folder: l10n.t('Folder'), clickOnce: 'ClickOnce', webDeploy: l10n.t('Web Server (IIS) with Web Deploy'), package: l10n.t('Web Deploy Package'),
  ftp: l10n.t('FTP/FTPS Server'), azure: 'Azure', container: l10n.t('Container Registry'), other: l10n.t('Other')
})[kind];
const list = (value: string | undefined) => (value ?? '').split(';').map(v => v.trim()).filter(Boolean);
const unique = (values: string[]) => values.filter((value, index) => value && values.findIndex(v => v.toLowerCase() === value.toLowerCase()) === index);

interface Context {
  evaluation: Evaluation;
  /** Folder of the profiles: <project folder>\<AppDesignerFolder>\PublishProfiles. */
  folder: string;
  profiles: PublishProfile[];
  web: boolean;
  /** SDK-style .NET project: profiles are published with the .NET SDK. */
  supported: boolean;
  frameworks: string[];
}

export async function openPublish(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `publish:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  const name = projectName(project);
  const directory = path.dirname(project);
  let selected: string | undefined;
  const status = { running: false, profile: '', folder: '', code: null as number | null, error: '', seconds: 0, log: [] as string[] };
  let timer: NodeJS.Timeout | undefined;

  const read = async (): Promise<Context> => {
    const evaluation = await properties(explorer, solution, project, ['AppDesignerFolder', 'UsingMicrosoftNETSdkWeb', 'Configurations', 'Platforms',
      'RuntimeIdentifier', 'RuntimeIdentifiers', 'SelfContained', 'PublishSingleFile', 'PublishReadyToRun', 'PublishTrimmed']);
    const folder = path.join(directory, evaluation.properties.AppDesignerFolder || 'Properties', 'PublishProfiles');
    const profiles = await invoke<PublishProfile[]>(solution, { action: 'publishProfiles', data: { folder } });
    const frameworks = evaluation.targetFrameworks.length ? evaluation.targetFrameworks : [evaluation.targetFramework].filter(Boolean);
    return {
      evaluation, folder, profiles, frameworks, web: isWeb(undefined, evaluation),
      supported: evaluation.sdkStyle && ['cs', 'vb', 'fs'].includes(evaluation.language)
    };
  };
  const defaults = (context: Context) => ({ framework: context.evaluation.targetFramework || context.frameworks[0] || '', properties: context.evaluation.properties });
  const find = (context: Context, profile: string) => {
    const found = context.profiles.find(p => p.name === profile);
    if (!found) throw new Error(l10n.t('The publish profile "{0}" no longer exists.', profile));
    return found;
  };

  // Applies settings of a Folder profile with the changes Visual Studio makes along (src/core/Publish.ts folderChanges).
  const edit = async (profileName: string, settings: Partial<FolderSettings>) => {
    const context = await read();
    const profile = find(context, profileName);
    const changes = folderChanges(profile.properties, defaults(context), settings);
    if (Object.keys(changes).length) await applyChange(explorer, solution, project, { fileProperties: [{ path: profile.file, properties: changes }] });
  };

  const win = Window.open(key, l10n.t('Publish: {0}', name), explorer, {
    page: 'publish',
    strings: {
      title: l10n.t('Publish: {0}', '{0}'), profile: l10n.t('Profile'), newProfile: l10n.t('New Profile...'), rename: l10n.t('Rename...'), delete: l10n.t('Delete'),
      openFile: l10n.t('Open File'), publish: l10n.t('Publish'), running: l10n.t('Publishing...'), succeeded: l10n.t('Published to {0} ({1} s).', '{0}', '{1}'),
      cancelled: l10n.t('Publishing was cancelled.'), openFolder: l10n.t('Open Folder'), noProfiles: l10n.t('This project has no publish profile. Create a Folder profile to publish it to a folder.'),
      target: l10n.t('Target'), location: l10n.t('Target location'), browse: l10n.t('Browse...'), configuration: l10n.t('Configuration'), platform: l10n.t('Platform'),
      framework: l10n.t('Target framework'), deployment: l10n.t('Deployment mode'), frameworkDependent: l10n.t('Framework-dependent'), selfContained: l10n.t('Self-contained'),
      runtime: l10n.t('Target runtime'), portable: l10n.t('Portable'), fileOptions: l10n.t('File publish options'), singleFile: l10n.t('Produce single file'),
      readyToRun: l10n.t('Enable ReadyToRun compilation'), trim: l10n.t('Trim unused code'), deleteExisting: l10n.t('Delete all existing files prior to publish'),
      publishesTo: l10n.t('Publishes to {0}', '{0}'), unresolved: l10n.t('The target location uses MSBuild properties that cannot be resolved here.'),
      properties: l10n.t('Properties'), name: l10n.t('Name'), value: l10n.t('Value'), add: l10n.t('Add'), remove: l10n.t('Remove'), invalidName: l10n.t('Invalid property name.'),
      profileName: l10n.t('Profile name'), newTitle: l10n.t('New Folder Profile'), renameTitle: l10n.t('Rename Profile'), newName: l10n.t('New name'),
      enterName: l10n.t('Enter a profile name.'),
      deleteQuestion: l10n.t('Delete the publish profile "{0}"?', '{0}'), deleteDetail: l10n.t('Its .pubxml file and its .pubxml.user file, if any, are deleted.'),
      notFolder: l10n.t('MS Solution Manager publishes Folder profiles: publish this {0} profile from Visual Studio. Its properties can be edited below.', '{0}'),
      notSdk: l10n.t('Publish profiles are published here with the .NET SDK, for SDK-style projects: publish this project from Visual Studio.'),
      userFile: l10n.t('User settings of this profile (.pubxml.user) are applied too.'), unreadable: l10n.t('The profile cannot be read: {0}', '{0}')
    },
    load: async () => {
      const context = await read();
      const { evaluation, profiles, frameworks, supported } = context;
      if (!profiles.some(p => p.name === selected)) selected = profiles[0]?.name;
      const configurations = list(evaluation.properties.Configurations);
      const platforms = list(evaluation.properties.Platforms).map(p => /^anycpu$/i.test(p) ? 'Any CPU' : p);
      return {
        name, web: context.web, supported, selected, folder: path.relative(directory, context.folder), nextName: nextProfileName(profiles.map(p => p.name)),
        profiles: profiles.map(profile => {
          const kind = profileKind(profile.properties);
          const settings = kind === 'folder' && !profile.error ? folderSettings(profile.properties, defaults(context)) : undefined;
          const folder = settings ? profileFolder(project, profile, settings) : undefined;
          return {
            name: profile.name, file: profile.file, user: profile.user, error: profile.error ?? '', kind, kindLabel: kindLabel(kind),
            properties: Object.entries(profile.properties).map(([property, value]) => ({ name: property, value })),
            settings, locationProperty: settings ? locationProperty(profile.properties) : '', folder: folder ?? '',
            defaultLocation: settings ? defaultLocation(settings) : '',
            problems: settings ? profileProblems(settings, frameworks) : [],
            publishable: supported && !!settings
          };
        }),
        configurations: unique([...configurations.length ? configurations : ['Debug', 'Release'], ...profiles.map(p => folderSettings(p.properties, defaults(context)).configuration)]),
        platforms: unique([...platforms.length ? platforms : ['Any CPU'], ...profiles.map(p => folderSettings(p.properties, defaults(context)).platform)]),
        frameworks: unique([...frameworks, ...profiles.map(p => folderSettings(p.properties, defaults(context)).framework)]),
        runtimes: unique([...runtimes, ...list(evaluation.properties.RuntimeIdentifiers), ...profiles.map(p => folderSettings(p.properties, defaults(context)).runtime)]),
        status: { ...status, log: status.log.slice(-400) }
      };
    },
    actions: {
      select: ({ name: profile }: { name: string }) => {
        selected = profile;
      },
      // New Folder profile from the Visual Studio template, in the configuration Release when the project has it.
      create: async ({ name: profile }: { name: string }) => {
        const context = await read();
        const problem = profileNameProblem(profile ?? '', context.profiles.map(p => p.name));
        if (problem) throw new Error(problem);
        const { evaluation } = context;
        const configuration = list(evaluation.properties.Configurations).find(c => /^release$/i.test(c)) ?? (list(evaluation.properties.Configurations).length ? evaluation.configuration : 'Release');
        const framework = defaults(context).framework;
        const text = folderProfileText({ web: context.web, configuration, platform: evaluation.platform || 'AnyCPU', framework, location: defaultLocation({ configuration, framework, runtime: '' }) });
        await applyChange(explorer, solution, project, { files: [{ path: path.join(context.folder, `${profile.trim()}.pubxml`), text }] });
        selected = profile.trim();
      },
      rename: async ({ from, to }: { from: string; to: string }) => {
        const context = await read();
        const profile = find(context, from);
        const problem = profileNameProblem(to ?? '', context.profiles.filter(p => p !== profile).map(p => p.name));
        if (problem) throw new Error(problem);
        const target = path.join(path.dirname(profile.file), `${to.trim()}.pubxml`);
        if (lower(target) === lower(profile.file)) {
          // Only the case changes: the files are renamed in place.
          fs.renameSync(profile.file, target);
          if (profile.user) fs.renameSync(profile.file + '.user', target + '.user');
          explorer.refresh();
        } else {
          const files = [{ path: target, from: profile.file }];
          const deletes = [profile.file];
          if (profile.user) {
            files.push({ path: target + '.user', from: profile.file + '.user' });
            deletes.push(profile.file + '.user');
          }
          await applyChange(explorer, solution, project, { files, deletes });
        }
        selected = to.trim();
      },
      remove: async ({ name: profile }: { name: string }) => {
        const found = find(await read(), profile);
        await applyChange(explorer, solution, project, { deletes: [found.file, ...found.user ? [found.file + '.user'] : []] });
        if (selected === profile) selected = undefined;
      },
      setSettings: ({ name: profile, settings }: { name: string; settings: Partial<FolderSettings> }) => edit(profile, settings),
      setProperty: async ({ name: profile, property, value }: { name: string; property: string; value: string | null }) => {
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(String(property ?? ''))) throw new Error(l10n.t('Invalid property name "{0}".', String(property)));
        const found = find(await read(), profile);
        await applyChange(explorer, solution, project, { fileProperties: [{ path: found.file, properties: { [property]: value === null || value === undefined ? null : String(value) } }] });
      },
      // Browse... for the target location: kept relative to the project folder when it is inside it, like Visual Studio.
      browse: async ({ name: profile }: { name: string }) => {
        const context = await read();
        const found = find(context, profile);
        const settings = folderSettings(found.properties, defaults(context));
        const current = profileFolder(project, found, settings);
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: l10n.t('Target location'),
          defaultUri: vscode.Uri.file(current && fs.existsSync(current) ? current : directory)
        });
        if (!picked?.length) return;
        const chosen = picked[0].fsPath;
        const relative = path.relative(directory, chosen);
        await edit(profile, { location: relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('\\') : chosen });
      },
      publish: async ({ name: profileName }: { name: string }) => {
        if (status.running) return;
        const context = await read();
        const profile = find(context, profileName);
        if (!context.supported) throw new Error(l10n.t('Publish profiles are published here with the .NET SDK, for SDK-style projects: publish this project from Visual Studio.'));
        if (profile.error) throw new Error(l10n.t('The profile cannot be read: {0}', profile.error));
        const kind = profileKind(profile.properties);
        if (kind !== 'folder') throw new Error(l10n.t('MS Solution Manager publishes Folder profiles: publish this {0} profile from Visual Studio. Its properties can be edited below.', kindLabel(kind)));
        const settings = folderSettings(profile.properties, defaults(context));
        const folder = profileFolder(project, profile, settings);
        if (!folder) throw new Error(l10n.t('The target location uses MSBuild properties that cannot be resolved here.'));
        if (!buildRunner) throw new Error(l10n.t('Open a solution first.'));
        const problem = settings.deleteExisting && fs.existsSync(folder) ? deletionProblem(folder, project, solution) : undefined;
        if (problem) throw new Error(problem);
        const request = publishRequest(profile, settings, context.frameworks, folder);
        Object.assign(status, { running: true, profile: profile.name, folder, code: null, error: '', seconds: 0, log: [] });
        const started = Date.now();
        void win.reload();
        timer = setInterval(() => void win.reload(), 1000);
        try {
          // "Delete all existing files prior to publish", like Visual Studio but to the trash unless files.enableTrash is off,
          // like the Explorer (never a folder holding the project, the solution or the home folder, see deletionProblem).
          if (settings.deleteExisting && fs.existsSync(folder)) {
            status.log.push(l10n.t('Deleting the existing files of {0}...', folder));
            const useTrash = vscode.workspace.getConfiguration('files').get<boolean>('enableTrash', true);
            for (const entry of fs.readdirSync(folder)) {
              const uri = vscode.Uri.file(path.join(folder, entry));
              try {
                await vscode.workspace.fs.delete(uri, { recursive: true, useTrash });
              } catch (error) {
                // No trash on this system (some Linux setups): deleted permanently.
                if (!useTrash) throw error;
                await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
              }
            }
          }
          const done = await buildRunner(solution, project, 'Publish', {
            profile: request,
            onOutput: line => {
              status.log.push(line);
              if (status.log.length > 2000) status.log.splice(0, status.log.length - 2000);
            }
          });
          if (done) status.code = 0;
          else status.error = l10n.t('Publishing was cancelled.');
        } catch (error) {
          status.code = 1;
          status.error = errorText(error);
        } finally {
          status.running = false;
          status.seconds = Math.round((Date.now() - started) / 100) / 10;
          clearInterval(timer);
          timer = undefined;
        }
      },
      openFile: async ({ name: profile }: { name: string }) => {
        await vscode.window.showTextDocument(vscode.Uri.file(find(await read(), profile).file), { preview: false });
      },
      openFolder: async ({ folder }: { folder: string }) => {
        if (!folder || !fs.existsSync(folder)) throw new Error(l10n.t('The folder "{0}" does not exist yet.', folder));
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
      }
    },
    free: ['select', 'openFile', 'openFolder']
  });
  win.panel?.onDidDispose(() => clearInterval(timer));
  return win;
}
