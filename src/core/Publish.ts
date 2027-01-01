// Publish profiles of .NET SDK-style projects (<AppDesignerFolder>\PublishProfiles\*.pubxml), like the Visual Studio
// Publish page: the kind of target a profile publishes to, the settings of Folder profiles (configuration, framework,
// deployment mode, runtime, file publish options, location), what a publish passes to MSBuild, and the Visual Studio
// templates of new Folder profiles. No VS Code dependency (unit tested).
//
// The .NET SDK imports the profile named by PublishProfile (and its .pubxml.user) into the project, after the project's
// own properties. `dotnet publish` does not apply the profile's Configuration (it publishes in Release), needs the target
// framework of a multi-targeted project on the command line, and ignores PublishUrl and DeleteExistingFiles (only
// `DeployOnBuild` publishing copies to PublishUrl): the extension passes the configuration, platform and framework,
// publishes web Folder profiles to their PublishUrl and deletes the existing files itself.
import * as os from 'node:os';
import * as path from 'node:path';
import { l10n } from './l10n';

export interface PublishProfile {
  name: string;
  /** Full path of the .pubxml file. */
  file: string;
  /** Unconditional properties of the profile (the last value of each), in file order. */
  properties: Record<string, string>;
  /** A <name>.pubxml.user file sits next to it (credentials and user settings, also imported by the .NET SDK). */
  user: boolean;
  /** Why the file cannot be read, when it cannot. */
  error?: string;
}

export type ProfileKind = 'folder' | 'clickOnce' | 'webDeploy' | 'package' | 'ftp' | 'azure' | 'container' | 'other';

const key = (properties: Record<string, string>, name: string) => Object.keys(properties).find(k => k.toLowerCase() === name.toLowerCase());

/** Whether the profile sets a property (MSBuild property names are case-insensitive), even to an empty value. */
export function hasProperty(properties: Record<string, string>, name: string): boolean {
  return key(properties, name) !== undefined;
}

/** Value of a property of the profile, trimmed; '' when it is not set. */
export function profileValue(properties: Record<string, string>, name: string): string {
  const found = key(properties, name);
  return found === undefined ? '' : properties[found].trim();
}

/**
 * What the profile publishes to, from the properties Visual Studio writes: PublishProtocol (Folder and ClickOnce
 * profiles of .NET projects), WebPublishMethod and PublishProvider (web profiles), _TargetId. A profile that sets none
 * of them (written by hand for `dotnet publish -p:PublishProfile=...`) publishes to its PublishDir: a Folder profile.
 */
export function profileKind(properties: Record<string, string>): ProfileKind {
  const value = (name: string) => profileValue(properties, name).toLowerCase();
  const protocol = value('PublishProtocol') || value('WebPublishMethod');
  const provider = value('PublishProvider');
  const target = value('_TargetId');
  if (protocol === 'clickonce' || target === 'clickonce') return 'clickOnce';
  if (provider === 'containerregistry' || value('DockerPublish') === 'true' || protocol === 'docker' || /container|docker/.test(target)) return 'container';
  if (provider.startsWith('azure') || target.startsWith('azure') || ['zipdeploy', 'onedeploy', 'kudu'].includes(protocol)) return 'azure';
  if (protocol === 'filesystem' || target === 'folder' || !protocol && !provider && !target) return 'folder';
  if (protocol === 'msdeploy') return 'webDeploy';
  if (protocol === 'package' || protocol === 'msdeploypackage') return 'package';
  if (protocol === 'ftp') return 'ftp';
  return 'other';
}

/**
 * Property holding the location of a Folder profile: PublishUrl in the web template (WebPublishMethod or PublishProvider
 * FileSystem, published by MSBuild's FileSystemPublish), PublishDir otherwise.
 */
export function locationProperty(properties: Record<string, string>): 'PublishUrl' | 'PublishDir' {
  const fileSystem = /^filesystem$/i.test(profileValue(properties, 'WebPublishMethod')) || /^filesystem$/i.test(profileValue(properties, 'PublishProvider'));
  return fileSystem && profileValue(properties, 'PublishUrl') ? 'PublishUrl' : 'PublishDir';
}

/** Settings of a Folder profile, as Visual Studio's profile settings dialog shows them. */
export interface FolderSettings {
  /** Target location as written in the profile (relative to the project, or absolute); '' for the .NET SDK default. */
  location: string;
  configuration: string;
  /** Platform as written ("Any CPU", "x64"...), '' when the profile sets none. */
  platform: string;
  framework: string;
  /** Deployment mode: true for self-contained, false for framework-dependent. */
  selfContained: boolean;
  /** Target runtime identifier, '' for Portable. */
  runtime: string;
  singleFile: boolean;
  readyToRun: boolean;
  trimmed: boolean;
  deleteExisting: boolean;
}

/** Project values used where the profile sets nothing: the evaluated project properties and its target framework. */
export interface ProjectDefaults {
  framework: string;
  properties: Record<string, string>;
}

const truthy = (value: string) => /^true$/i.test(value.trim());

// Profile setting names; the web template stores the configuration and platform under LastUsed* names.
const names = {
  configuration: ['Configuration', 'LastUsedBuildConfiguration'], platform: ['Platform', 'LastUsedPlatform'], framework: ['TargetFramework'],
  runtime: ['RuntimeIdentifier'], selfContained: ['SelfContained'], singleFile: ['PublishSingleFile'], readyToRun: ['PublishReadyToRun'],
  trimmed: ['PublishTrimmed'], deleteExisting: ['DeleteExistingFiles']
} as const;

// The profile's own spelling of a setting, or the name Visual Studio writes in this template.
function settingName(properties: Record<string, string>, setting: keyof typeof names): string {
  const candidates: readonly string[] = names[setting];
  const present = candidates.map(name => key(properties, name)).find(Boolean);
  if (present) return present;
  return (locationProperty(properties) === 'PublishUrl' ? candidates[1] : undefined) ?? candidates[0];
}

/** Current settings of a Folder profile: its values, else the project's (the profile is imported after them). */
export function folderSettings(properties: Record<string, string>, project: ProjectDefaults): FolderSettings {
  const value = (setting: keyof typeof names, fallback = '') => {
    const name = names[setting].map(n => key(properties, n)).find(Boolean);
    return name !== undefined ? properties[name].trim() : fallback;
  };
  const projectValue = (name: string) => profileValue(project.properties, name);
  const flag = (setting: keyof typeof names, property: string) => truthy(value(setting, projectValue(property)));
  return {
    location: profileValue(properties, locationProperty(properties)),
    configuration: value('configuration') || 'Release',
    platform: value('platform'),
    framework: value('framework') || project.framework,
    selfContained: flag('selfContained', 'SelfContained'),
    runtime: value('runtime', projectValue('RuntimeIdentifier')),
    singleFile: flag('singleFile', 'PublishSingleFile'),
    readyToRun: flag('readyToRun', 'PublishReadyToRun'),
    trimmed: flag('trimmed', 'PublishTrimmed'),
    deleteExisting: flag('deleteExisting', 'DeleteExistingFiles')
  };
}

/** Location Visual Studio gives a new Folder profile: bin\Release\net8.0\publish\, then win-x64\ for a runtime. */
export function defaultLocation(settings: Pick<FolderSettings, 'configuration' | 'framework' | 'runtime'>): string {
  return `${['bin', settings.configuration, settings.framework, 'publish', settings.runtime].filter(Boolean).join('\\')}\\`;
}

const normalized = (location: string) => location.trim().replace(/\//g, '\\').replace(/\\*$/, '\\').toLowerCase();

/** Location written with a trailing separator, like Visual Studio. */
function withSeparator(location: string): string {
  const trimmed = location.trim();
  return !trimmed || /[\\/]$/.test(trimmed) ? trimmed : trimmed + (trimmed.includes('/') && !trimmed.includes('\\') ? '/' : '\\');
}

/**
 * Property changes of an edit of Folder profile settings (null removes a property), with what Visual Studio changes along:
 * a Portable runtime is framework-dependent without single file or ReadyToRun, trimming needs a self-contained app, and a
 * location left at its default follows the configuration, framework and runtime. An empty configuration or framework
 * removes the profile's value (an empty TargetFramework would override the project's): folderSettings' defaults apply.
 */
export function folderChanges(properties: Record<string, string>, project: ProjectDefaults, edit: Partial<FolderSettings>): Record<string, string | null> {
  const current = folderSettings(properties, project);
  const next: FolderSettings = { ...current, ...edit };
  const cleared = {
    configuration: edit.configuration !== undefined && !edit.configuration.trim(),
    framework: edit.framework !== undefined && !edit.framework.trim()
  };
  if (cleared.configuration) next.configuration = 'Release';
  if (cleared.framework) next.framework = project.framework;
  if (!next.runtime) Object.assign(next, { selfContained: false, singleFile: false, readyToRun: false });
  if (!next.selfContained) next.trimmed = false;
  if (edit.location === undefined && current.location && normalized(current.location) === normalized(defaultLocation(current)))
    next.location = defaultLocation(next);
  const changes: Record<string, string | null> = {};
  const text = (setting: keyof typeof names, value: string, remove = false) => {
    const name = settingName(properties, setting);
    if (remove) {
      if (hasProperty(properties, name)) changes[name] = null;
    } else if (!hasProperty(properties, name) || profileValue(properties, name) !== value) changes[name] = value;
  };
  if (next.location.trim() !== current.location) {
    const name = locationProperty(properties);
    changes[key(properties, name) ?? name] = next.location.trim() ? withSeparator(next.location) : null;
  }
  if (cleared.configuration || next.configuration !== current.configuration) text('configuration', next.configuration, cleared.configuration);
  if (next.platform !== current.platform) text('platform', next.platform, !next.platform);
  if (cleared.framework || next.framework !== current.framework) text('framework', next.framework, cleared.framework);
  // Portable: the profile's runtime is removed, or emptied when the project itself sets one.
  if (next.runtime !== current.runtime) text('runtime', next.runtime, !next.runtime && !profileValue(project.properties, 'RuntimeIdentifier'));
  for (const setting of ['selfContained', 'singleFile', 'readyToRun', 'trimmed', 'deleteExisting'] as const) {
    if (next[setting] !== current[setting]) text(setting, String(next[setting]));
  }
  return changes;
}

/** Problems the .NET SDK reports for these settings (NETSDK1031, NETSDK1097, NETSDK1094, NETSDK1102) or a missing framework. */
export function profileProblems(settings: FolderSettings, frameworks: string[]): string[] {
  const problems: string[] = [];
  if (frameworks.length && settings.framework && !frameworks.some(f => f.toLowerCase() === settings.framework.toLowerCase()))
    problems.push(l10n.t('The profile targets {0}, which the project does not target ({1}).', settings.framework, frameworks.join(', ')));
  if (!settings.runtime) {
    if (settings.selfContained) problems.push(l10n.t('A self-contained deployment needs a target runtime.'));
    if (settings.singleFile) problems.push(l10n.t('Producing a single file needs a target runtime.'));
    if (settings.readyToRun) problems.push(l10n.t('ReadyToRun compilation needs a target runtime.'));
  }
  if (settings.trimmed && !settings.selfContained) problems.push(l10n.t('Trimming unused code needs a self-contained deployment.'));
  return problems;
}

/** Location the .NET SDK uses when the profile sets none: bin\[Platform\]Configuration\Framework\[Runtime\]publish\. */
function sdkLocation(settings: FolderSettings): string {
  const platform = settings.platform.replace(/\s/g, '');
  return `${['bin', !/^anycpu$/i.test(platform) && platform, settings.configuration, settings.framework, settings.runtime, 'publish'].filter(Boolean).join('\\')}\\`;
}

/**
 * Full path of the folder a Folder profile publishes to (no trailing separator), with the MSBuild properties a location
 * commonly uses; undefined when it uses other properties.
 */
export function profileFolder(project: string, profile: PublishProfile, settings: FolderSettings, platform: NodeJS.Platform = process.platform): string | undefined {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const directory = paths.dirname(project);
  const values: Record<string, string> = {
    ...profile.properties,
    configuration: settings.configuration, platform: (settings.platform || 'AnyCPU').replace(/^any cpu$/i, 'AnyCPU'), targetframework: settings.framework,
    runtimeidentifier: settings.runtime, msbuildprojectdirectory: directory, projectdir: directory + paths.sep,
    msbuildthisfiledirectory: paths.dirname(profile.file) + paths.sep, msbuildprojectname: paths.basename(project, paths.extname(project))
  };
  const lookup = new Map(Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]));
  let location = settings.location || sdkLocation(settings);
  for (let pass = 0; pass < 8 && location.includes('$('); pass++) {
    location = location.replace(/\$\(([A-Za-z_][\w.-]*)\)/g, (match, name: string) => lookup.get(name.toLowerCase()) ?? match);
  }
  if (/\$\(|@\(|%\(/.test(location)) return undefined;
  const native = platform === 'win32' ? location.replace(/\//g, '\\') : location.replace(/\\/g, '/');
  return paths.resolve(directory, native).replace(/[\\/]+$/, '') || paths.parse(directory).root;
}

/** What a publish with a profile passes to MSBuild (src/builds.ts, core/Build.cs). */
export interface PublishRequest {
  /** Profile name, passed as PublishProfile: the .NET SDK imports <AppDesignerFolder>\PublishProfiles\<name>.pubxml. */
  profile: string;
  configuration: string;
  /** Project platform (AnyCPU, x64...), when the profile sets one. */
  platform?: string;
  /** Target framework, which multi-targeted projects need on the command line (NETSDK1129). */
  framework?: string;
  /** Folder of web Folder profiles (their PublishUrl), which `dotnet publish` does not use. */
  publishDir?: string;
}

export function publishRequest(profile: PublishProfile, settings: FolderSettings, frameworks: string[], folder: string | undefined): PublishRequest {
  const request: PublishRequest = { profile: profile.name, configuration: settings.configuration };
  if (settings.platform) request.platform = settings.platform.replace(/^any cpu$/i, 'AnyCPU');
  if (frameworks.length > 1) request.framework = settings.framework;
  if (folder && locationProperty(profile.properties) === 'PublishUrl') request.publishDir = folder + path.sep;
  return request;
}

const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * New Folder profile from the Visual Studio templates (UTF-8 with BOM, CRLF): FileSystem publishing to PublishDir for
 * .NET projects, or the web template (WebPublishMethod FileSystem to PublishUrl) for ASP.NET Core projects.
 */
export function folderProfileText(options: { web: boolean; configuration: string; platform: string; framework: string; location: string }): string {
  const platform = /^anycpu$/i.test(options.platform) ? 'Any CPU' : options.platform;
  const properties: [string, string][] = options.web ? [
    ['DeleteExistingFiles', 'false'], ['ExcludeApp_Data', 'false'], ['LaunchSiteAfterPublish', 'true'],
    ['LastUsedBuildConfiguration', options.configuration], ['LastUsedPlatform', platform], ['PublishProvider', 'FileSystem'],
    ['PublishUrl', options.location], ['WebPublishMethod', 'FileSystem'], ['_TargetId', 'Folder'], ['SiteUrlToLaunchAfterPublish', ''],
    ['TargetFramework', options.framework], ['SelfContained', 'false']
  ] : [
    ['Configuration', options.configuration], ['Platform', platform], ['PublishDir', options.location], ['PublishProtocol', 'FileSystem'],
    ['_TargetId', 'Folder'], ['TargetFramework', options.framework], ['SelfContained', 'false']
  ];
  return ['\uFEFF<?xml version="1.0" encoding="utf-8"?>', '<!--', 'https://go.microsoft.com/fwlink/?LinkID=208121.', '-->', '<Project>', '  <PropertyGroup>',
    ...properties.map(([name, value]) => value ? `    <${name}>${escapeXml(value)}</${name}>` : `    <${name} />`),
    '  </PropertyGroup>', '</Project>', ''].join('\r\n');
}

/** First free name of Visual Studio's series: FolderProfile, FolderProfile1, FolderProfile2... */
export function nextProfileName(existing: string[], base = 'FolderProfile'): string {
  const taken = new Set(existing.map(name => name.toLowerCase()));
  for (let index = 0; ; index++) {
    const name = index ? `${base}${index}` : base;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** Why a profile name cannot be used (it names the .pubxml file), or undefined. */
export function profileNameProblem(name: string, existing: string[]): string | undefined {
  const value = name.trim();
  if (!value) return l10n.t('Enter a profile name.');
  if (/[<>:"/\\|?*]/.test(value) || [...value].some(char => char.charCodeAt(0) < 32) || /[. ]$/.test(value) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(value))
    return l10n.t('"{0}" is not a valid profile name.', value);
  if (existing.some(other => other.toLowerCase() === value.toLowerCase())) return l10n.t('A profile named "{0}" already exists.', value);
  return undefined;
}

const inside = (child: string, parent: string) => {
  const relative = path.relative(parent, child);
  return relative === '' || !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/**
 * Why "Delete all existing files prior to publish" must not empty this folder: a drive or file system root, the home
 * folder, or a folder holding the project or the solution. Undefined when it may.
 */
export function deletionProblem(folder: string, project: string, solution: string, home = os.homedir()): string | undefined {
  const full = path.resolve(folder);
  const holds = (file: string) => inside(path.dirname(path.resolve(file)), full);
  const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (same(full, path.parse(full).root) || same(full, path.resolve(home)) || holds(project) || holds(solution))
    return l10n.t('The existing files of "{0}" are not deleted: the folder is a whole drive or the home folder, or it holds the project or the solution.', full);
  return undefined;
}
