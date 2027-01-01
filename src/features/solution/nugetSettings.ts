// NuGet Package Manager settings, like Visual Studio's Options > NuGet Package Manager: the package sources of every
// configuration file that applies to the solution folder (enable, add, edit, reorder, remove, credentials), the
// Package Source Mapping and audit sources of a chosen nuget.config, and the NuGet Audit properties of the solution's
// Directory.Build.props. Every edit is a minimal text change (core/NuGetConfig.ts) of the file that defines the
// setting; machine-wide files are read-only and the page confirms edits of the user-level file.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  addAuditSource, addSource, auditValues, closestBuildProps, ConfigContent, ConfigFile, configFiles, credentialEntries,
  credentialProvider, effectiveSources, isAzureArtifacts, moveSource, newBuildProps, newConfig, patternSources, readAudit,
  readConfig, removeAuditSource, removeSource, setAuditProperty, setAuditSuppression, setClear, setCredentials,
  setPatternSources, setSourceDisabled, updateSource, userConfigFolder
} from '../../core/NuGetConfig';
import { checkSaved, errorText } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { registerFeature } from '../registry';

const lower = (value: string) => value.toLowerCase();
const inside = (file: string, folder: string) => (lower(path.resolve(file)) + path.sep).startsWith(lower(path.resolve(folder)) + path.sep);

export async function openNuGetSettings(explorer: SolutionExplorer, solution: string): Promise<Window> {
  const key = `nugetSettings:${lower(solution)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  const directory = path.dirname(solution);
  const eol = process.platform === 'win32' ? '\r\n' : '\n';
  const props = path.join(directory, 'Directory.Build.props');
  // Configuration files are listed by the dotnet CLI (about a second): cached until a file is created or Refresh.
  let files: ConfigFile[] | undefined;
  let target: string | undefined;
  const chain = async () => files ??= await configFiles(directory);
  const solutionConfig = (list: ConfigFile[]) => list.find(f => same(path.dirname(f.path), directory))?.path ?? path.join(directory, 'nuget.config');
  const contents = async () => (await chain()).map(file => {
    try {
      return { ...file, content: readConfig(fs.readFileSync(file.path, 'utf8')) };
    } catch (error) {
      return { ...file, content: undefined, error: errorText(error) };
    }
  });
  const parsed = async () => (await contents()).filter((f): f is ConfigFile & { content: ConfigContent } => !!f.content);
  // The file edited by the Package Source Mapping and audit source actions: chosen in the page, the solution's by default.
  const targetFile = async () => {
    const list = await chain();
    return target && list.some(f => same(f.path, target!) && !f.readOnly) ? target : solutionConfig(list);
  };

  /** Applies a text edit to a configuration file (created when it is the solution's), unless it changes nothing. */
  const edit = async (file: string, change: (text: string) => string) => {
    if (!vscode.workspace.isTrusted) throw new Error(l10n.t('This workspace is not trusted.'));
    const list = await chain();
    if (list.some(f => same(f.path, file) && f.readOnly)) throw new Error(l10n.t('{0} is a machine-wide file: it can only be changed by an administrator.', file));
    const exists = fs.existsSync(file);
    if (!exists && !same(file, solutionConfig(list)) && !same(file, props)) throw new Error(l10n.t('File not found: {0}', file));
    checkSaved([file]);
    const before = exists ? fs.readFileSync(file, 'utf8') : same(file, props) ? newBuildProps(!!closestBuildProps(path.dirname(directory)), eol) : newConfig(eol);
    const after = change(before);
    if (after === before && exists) return false;
    fs.writeFileSync(file, after);
    if (!exists) files = undefined;
    return true;
  };
  const sourceNamed = async (name: string) => {
    const source = effectiveSources(await parsed()).sources.find(s => lower(s.name) === lower(String(name ?? '')));
    if (!source) throw new Error(l10n.t('The package source "{0}" was not found.', name));
    return source;
  };
  // Writable file for a source's own settings: the file that defines it, else the user-level file.
  const ownerOf = async (file: string) => {
    const list = await chain();
    return list.find(f => same(f.path, file))?.readOnly ? list.find(f => f.level === 'user')?.path ?? path.join(userConfigFolder(), 'NuGet.Config') : file;
  };

  const load = async () => {
    const list = await contents();
    const valid = list.filter((f): f is ConfigFile & { content: ConfigContent } => !!f.content);
    const effective = effectiveSources(valid);
    const current = await targetFile();
    const content = valid.find(f => same(f.path, current))?.content;
    let audit: ReturnType<typeof readAudit> = { suppressions: [] };
    let auditError: string | null = null;
    if (fs.existsSync(props)) {
      try {
        audit = readAudit(fs.readFileSync(props, 'utf8'));
      } catch (error) {
        auditError = errorText(error);
      }
    }
    // Projects of the solution whose closest Directory.Build.props is another one, in a subfolder: it hides this file.
    const info = await explorer.info(solution);
    const shadowed = info.projects.filter(p => p.exists).filter(p => {
      const closest = closestBuildProps(path.dirname(p.path));
      return !!closest && !same(closest, props) && inside(closest, directory) && !same(path.dirname(closest), directory);
    }).map(p => p.name);
    const solutionFile = solutionConfig(list);
    const readOnly = (file: string) => !!list.find(f => same(f.path, file))?.readOnly;
    return {
      solution: path.basename(solution), directory,
      files: list.map(f => ({ path: f.path, level: f.level, readOnly: f.readOnly, error: 'error' in f ? f.error ?? null : null })),
      solutionConfig: { path: solutionFile, exists: fs.existsSync(solutionFile) },
      sources: effective.sources.map(s => ({
        name: s.name, value: s.value, file: s.file, level: s.level, enabled: s.enabled, credentials: s.credentials,
        readOnly: readOnly(s.file), azure: isAzureArtifacts(s.value), local: !/^https?:\/\//i.test(s.value),
        // Moves reorder the sources of their file.
        canMoveUp: (valid.find(f => same(f.path, s.file))?.content.sources ?? []).findIndex(e => e.name === s.name) > 0,
        canMoveDown: (() => {
          const own = valid.find(f => same(f.path, s.file))?.content.sources ?? [];
          const index = own.findIndex(e => e.name === s.name);
          return index >= 0 && index < own.length - 1;
        })()
      })),
      targets: [
        ...list.filter(f => !f.readOnly).map(f => ({ path: f.path, level: f.level })),
        ...fs.existsSync(solutionFile) ? [] : [{ path: solutionFile, level: 'new' }]
      ],
      target: current, clear: !!content?.clearSources,
      mappings: content ? patternSources(content) : [],
      otherMappings: valid.filter(f => !same(f.path, current) && f.content.mappings.length)
        .map(f => ({ path: f.path, count: patternSources(f.content).length })),
      auditSources: effective.auditSources.map(s => ({ name: s.name, value: s.value, file: s.file, readOnly: readOnly(s.file) })),
      audit: {
        file: props, exists: fs.existsSync(props), error: auditError, shadowed,
        values: { NuGetAudit: audit.NuGetAudit ?? null, NuGetAuditMode: audit.NuGetAuditMode ?? null, NuGetAuditLevel: audit.NuGetAuditLevel ?? null },
        suppressions: audit.suppressions, parent: fs.existsSync(props) ? null : closestBuildProps(path.dirname(directory)) ?? null
      },
      choices: auditValues,
      provider: credentialProvider() ?? null,
      azure: effective.sources.some(s => isAzureArtifacts(s.value))
    };
  };

  return Window.open(key, l10n.t('NuGet Settings: {0}', path.basename(solution)), explorer, {
    page: 'nugetSettings',
    strings: {
      title: l10n.t('NuGet Package Manager Settings'), sources: l10n.t('Package Sources'), mapping: l10n.t('Package Source Mapping'),
      audit: l10n.t('Audit'), files: l10n.t('Configuration Files'), add: l10n.t('Add'), edit: l10n.t('Edit'), remove: l10n.t('Remove'),
      moveUp: l10n.t('Move Up'), moveDown: l10n.t('Move Down'), refresh: l10n.t('Refresh'), open: l10n.t('Open'), name: l10n.t('Name'),
      source: l10n.t('Source'), definedIn: l10n.t('Defined in'), enabled: l10n.t('Enabled'), file: l10n.t('Configuration file'),
      level: l10n.t('Level'), path: l10n.t('Path'), folder: l10n.t('Solution or parent folder'), user: l10n.t('User'),
      machine: l10n.t('Machine-wide'), newFile: l10n.t('new file'), readOnly: l10n.t('read-only'), credentials: l10n.t('Credentials...'),
      hasCredentials: l10n.t('credentials'), removeCredentials: l10n.t('Remove Credentials'), azure: l10n.t('Azure Artifacts'),
      addSource: l10n.t('Add Package Source'), editSource: l10n.t('Edit Package Source'), sourcePlaceholder: l10n.t('https://... or a folder'),
      saveIn: l10n.t('Save in'), confirmRemove: l10n.t('Remove the package source "{0}"?', '{0}'),
      removeDetail: l10n.t('Its credentials, disabled state and Package Source Mapping entries in {0} are removed too.', '{0}'),
      confirmUser: l10n.t('This changes your user NuGet configuration, used by every solution: {0}', '{0}'),
      clear: l10n.t('Ignore the sources of lower-priority configuration files (<clear />)'),
      noSources: l10n.t('No package sources.'), sourcesHint: l10n.t('Sources are listed by priority: the closest configuration file first. Changes are written to the file that defines the source; machine-wide sources are disabled in your user file.'),
      signIn: l10n.t('Restore with Sign-in'), signInHint: l10n.t('Runs dotnet restore --interactive in a terminal, so that credential providers can ask you to sign in.'),
      username: l10n.t('User name'), password: l10n.t('Password or personal access token'),
      clearText: l10n.t('Store the password in clear text (required outside Windows)'),
      credentialsTitle: l10n.t('Credentials for {0}', '{0}'),
      credentialsHint: l10n.t('On Windows the password is encrypted for your user account. Prefer a credential provider or an environment variable (%NAME%) for shared files.'),
      provider: l10n.t('Azure Artifacts Credential Provider: {0}', '{0}'), providerMissing: l10n.t('Azure Artifacts Credential Provider: not installed (https://aka.ms/artifacts-credprovider). Without it, Azure DevOps feeds need credentials.'),
      mappingFile: l10n.t('Configuration file'), pattern: l10n.t('Package pattern'), addPattern: l10n.t('Add Pattern'), mappedSources: l10n.t('Sources'),
      required: l10n.t('Fill in the required fields.'),
      removeAll: l10n.t('Remove All'), confirmRemoveAll: l10n.t('Remove every Package Source Mapping pattern of this file?'),
      patternPlaceholder: l10n.t('Contoso.* or Newtonsoft.Json or *'),
      invalidPattern: l10n.t('Use a package ID, a prefix ending with "*", or "*".'), pickSource: l10n.t('Select at least one source.'),
      noMappings: l10n.t('Package Source Mapping is off for this file: packages can come from any source.'),
      mappingHint: l10n.t('With Package Source Mapping, restore downloads each package only from the sources mapped to its most specific pattern; packages that match no pattern fail to restore.'),
      otherMappings: l10n.t('{0} also maps {1} pattern(s).', '{0}', '{1}'),
      auditFile: l10n.t('NuGet Audit properties in {0}', '{0}'), auditCreate: l10n.t('The file is created with the first setting.'),
      auditParent: l10n.t('The new file imports {0}, so its settings still apply.', '{0}'),
      auditShadowed: l10n.t('These projects use another Directory.Build.props, which must import this one for the settings to apply: {0}', '{0}'),
      default: l10n.t('(default)'), nugetAudit: l10n.t('Audit packages during restore (NuGetAudit)'),
      auditMode: l10n.t('Packages audited (NuGetAuditMode)'), auditLevel: l10n.t('Minimum severity reported (NuGetAuditLevel)'),
      direct: l10n.t('Direct references only'), all: l10n.t('Direct and transitive'),
      suppressions: l10n.t('Suppressed advisories (NuGetAuditSuppress)'), suppress: l10n.t('Suppress Advisory'),
      advisory: l10n.t('Advisory URL'), advisoryPlaceholder: 'https://github.com/advisories/GHSA-xxxx-xxxx-xxxx',
      noSuppressions: l10n.t('No suppressed advisories.'), auditSources: l10n.t('Audit sources'), addAuditSource: l10n.t('Add Audit Source'),
      auditSourcesHint: l10n.t('Without audit sources, NuGet reads vulnerability data from the package sources (nuget.org provides it).'),
      noAuditSources: l10n.t('No audit sources.'), createConfig: l10n.t('Create nuget.config in the Solution Folder'),
      filesHint: l10n.t('Configuration files that apply to the solution folder, by priority (as dotnet nuget config paths lists them).'),
      parseError: l10n.t('Invalid file: {0}', '{0}')
    },
    load,
    actions: {
      open: async ({ file }: { file: string }) => {
        await vscode.window.showTextDocument(vscode.Uri.file(file));
      },
      setTarget: ({ file }: { file: string }) => {
        target = file;
      },
      createConfig: async () => {
        await edit(solutionConfig(await chain()), text => text);
      },
      addSource: async ({ name, value, file }: { name: string; value: string; file: string }) => {
        const taken = effectiveSources(await parsed()).sources.find(s => lower(s.name) === lower(String(name ?? '').trim()));
        if (taken) throw new Error(l10n.t('A package source named "{0}" already exists ({1}).', taken.name, taken.file));
        await edit(file || solutionConfig(await chain()), text => addSource(text, { name: String(name ?? ''), value: String(value ?? '') }));
      },
      updateSource: async ({ name, newName, value }: { name: string; newName: string; value: string }) => {
        const source = await sourceNamed(name);
        const renamed = String(newName ?? '').trim();
        if (renamed && lower(renamed) !== lower(source.name) && effectiveSources(await parsed()).sources.some(s => lower(s.name) === lower(renamed)))
          throw new Error(l10n.t('A package source named "{0}" already exists.', renamed));
        await edit(source.file, text => updateSource(text, source.name, { name: renamed || source.name, value: String(value ?? source.value) }));
      },
      removeSource: async ({ name }: { name: string }) => {
        const source = await sourceNamed(name);
        await edit(source.file, text => removeSource(text, source.name));
      },
      moveSource: async ({ name, offset }: { name: string; offset: number }) => {
        const source = await sourceNamed(name);
        await edit(source.file, text => moveSource(text, source.name, Number(offset)));
      },
      enableSource: async ({ name, enabled }: { name: string; enabled: boolean }) => {
        const source = await sourceNamed(name);
        if (!enabled) {
          await edit(await ownerOf(source.file), text => setSourceDisabled(text, source.name, true));
          return;
        }
        // Any file of the chain may disable it: remove each entry from the writable ones.
        for (const file of await parsed()) {
          if (file.content.disabled.some(d => d.disabled && lower(d.name) === lower(source.name)) && !file.readOnly)
            await edit(file.path, text => setSourceDisabled(text, source.name, false));
        }
        if (!(await sourceNamed(name)).enabled) throw new Error(l10n.t('A machine-wide configuration file disables "{0}".', source.name));
      },
      setClear: async ({ value }: { value: boolean }) => {
        await edit(await targetFile(), text => setClear(text, 'packageSources', !!value));
      },
      setCredentials: async ({ name, username, password, clearText }: { name: string; username: string; password: string; clearText: boolean }) => {
        const source = await sourceNamed(name);
        if (!String(username ?? '').trim() || !password) throw new Error(l10n.t('Enter a user name and a password.'));
        const owner = await ownerOf(source.file);
        const entries = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Saving credentials...') },
          () => credentialEntries(source.name, source.value, String(username).trim(), String(password), !!clearText || process.platform !== 'win32'));
        await edit(owner, text => setCredentials(text, source.name, entries));
      },
      removeCredentials: async ({ name }: { name: string }) => {
        const source = await sourceNamed(name);
        for (const file of await parsed()) {
          if (!file.readOnly && file.content.credentials.some(c => lower(c) === lower(source.name)))
            await edit(file.path, text => setCredentials(text, source.name, undefined));
        }
      },
      setMapping: async ({ pattern, sources }: { pattern: string; sources: string[] }) => {
        await edit(await targetFile(), text => setPatternSources(text, String(pattern ?? '').trim(), Array.isArray(sources) ? sources.map(String) : []));
      },
      removeAllMappings: async () => {
        const file = await targetFile();
        const content = (await parsed()).find(f => same(f.path, file))?.content;
        for (const entry of content ? patternSources(content) : []) await edit(file, text => setPatternSources(text, entry.pattern, []));
      },
      addAuditSource: async ({ name, value }: { name: string; value: string }) => {
        await edit(await targetFile(), text => addAuditSource(text, { name: String(name ?? ''), value: String(value ?? '') }));
      },
      removeAuditSource: async ({ name }: { name: string }) => {
        const source = effectiveSources(await parsed()).auditSources.find(s => lower(s.name) === lower(String(name ?? '')));
        if (!source) throw new Error(l10n.t('The audit source "{0}" was not found.', name));
        await edit(source.file, text => removeAuditSource(text, source.name));
      },
      setAudit: async ({ name, value }: { name: string; value: string | null }) => {
        if (await edit(props, text => setAuditProperty(text, String(name), value === null || value === undefined || value === '' ? null : String(value)))) explorer.refresh();
      },
      suppress: async ({ url, present }: { url: string; present: boolean }) => {
        if (await edit(props, text => setAuditSuppression(text, String(url ?? ''), present !== false))) explorer.refresh();
      },
      signIn: () => {
        const terminal = vscode.window.createTerminal({ name: l10n.t('NuGet Sign-in'), cwd: directory, shellPath: 'dotnet', shellArgs: ['restore', solution, '--interactive'] });
        terminal.show();
      },
      refresh: () => {
        files = undefined;
      }
    },
    free: ['open', 'setTarget', 'signIn', 'refresh']
  });
}

export function registerNuGetSettings(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  registerFeature(context, explorer, 'nugetSettings', async target => {
    if (!target?.solution) throw new Error(l10n.t('No solution found. Open or create a solution.'));
    return openNuGetSettings(explorer, target.solution);
  }, false);
}
