import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseJsonWithComments, splitArguments } from './Cli';
import { Evaluation } from './SolutionParser';

export interface LaunchProfile {
  name: string;
  commandName: string;
  commandLineArgs?: string;
  workingDirectory?: string;
  environmentVariables?: Record<string, string>;
  applicationUrl?: string;
  launchBrowser?: boolean;
  launchUrl?: string;
  executablePath?: string;
}

// Properties\launchSettings.json, or My Project\launchSettings.json for Visual Basic projects that already have one.
export function launchSettingsPath(project: string): string {
  const directory = path.dirname(project);
  const vb = path.join(directory, 'My Project', 'launchSettings.json');
  return project.toLowerCase().endsWith('.vbproj') && fs.existsSync(vb) ? vb : path.join(directory, 'Properties', 'launchSettings.json');
}

export function readProfiles(project: string): LaunchProfile[] {
  const file = launchSettingsPath(project);
  if (!fs.existsSync(file)) return [];
  const json = parseJsonWithComments<{ profiles?: Record<string, Omit<LaunchProfile, 'name'>> }>(fs.readFileSync(file, 'utf8'));
  return Object.entries(json.profiles ?? {}).map(([name, profile]) => ({ ...profile, name }));
}

// Only these profile kinds can be started outside Visual Studio (IIS Express, Docker, etc. cannot).
export function supportedProfile(profile: LaunchProfile): boolean {
  return profile.commandName === 'Project' || profile.commandName === 'Executable';
}

// Expands $(MSBuildProperty) and %ENVIRONMENT% references in launch profile values; unknown names are left as is.
function expand(value: string, project: string, evaluation: Evaluation): string {
  const directory = path.dirname(project) + path.sep;
  return value.replace(/\$\((\w+)\)|%(\w+)%/g, (match, property: string | undefined, variable: string | undefined) => {
    if (variable) return process.env[variable] ?? match;
    if (property === 'ProjectDir') return directory;
    if (property === 'TargetDir') return path.dirname(evaluation.targetPath) + path.sep;
    if (property === 'TargetPath') return evaluation.targetPath;
    return evaluation.properties[property!] ?? match;
  });
}

export interface LaunchPlan {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  extra: string[];
  url?: string;
  /** The command is a command line for the shell (JavaScript / TypeScript projects). */
  shell?: boolean;
}

/** JavaScript / TypeScript project of the Visual Studio JavaScript SDK (.esproj). */
export const isJavaScriptProject = (project: string): boolean => /\.esproj$/i.test(project);

// Mirrors dotnet run and the Visual Studio local debugger defaults.
// C++ projects use the LocalDebugger* properties (Debugging property page); .NET projects use the launch profile,
// then RunCommand/RunArguments, then the built target. Values still containing unexpanded $(...) are ignored.
// JavaScript / TypeScript projects run their StartupCommand (evaluated with evaluateProperties; npm start when unset) in
// the project folder, like Visual Studio.
export function launchPlan(project: string, evaluation: Evaluation, profile?: LaunchProfile): LaunchPlan {
  const directory = path.dirname(project);
  if (isJavaScriptProject(project))
    return { command: evaluation.properties.StartupCommand?.trim() || 'npm start', args: [], cwd: directory, env: {}, extra: [], shell: true };
  if (evaluation.language === 'cpp') {
    const props = evaluation.properties;
    const command = props.LocalDebuggerCommand && !props.LocalDebuggerCommand.includes('$(') ? props.LocalDebuggerCommand : evaluation.targetPath;
    const env: Record<string, string> = {};
    for (const line of (props.LocalDebuggerEnvironment ?? '').split(/\r?\n|\$\(LocalDebuggerEnvironment\)/)) {
      const index = line.indexOf('=');
      if (index > 0) env[line.slice(0, index).trim()] = line.slice(index + 1);
    }
    return {
      command, args: splitArguments(props.LocalDebuggerCommandArguments), env, extra: [],
      cwd: props.LocalDebuggerWorkingDirectory && !props.LocalDebuggerWorkingDirectory.includes('$(')
        ? path.resolve(directory, props.LocalDebuggerWorkingDirectory) : directory
    };
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(profile?.environmentVariables ?? {})) env[key] = expand(String(value), project, evaluation);
  if (profile?.applicationUrl && !env.ASPNETCORE_URLS) env.ASPNETCORE_URLS = profile.applicationUrl;
  const extra = splitArguments(profile?.commandLineArgs ? expand(profile.commandLineArgs, project, evaluation) : undefined);
  const runDirectory = evaluation.properties.RunWorkingDirectory;
  const cwd = profile?.workingDirectory ? path.resolve(directory, expand(profile.workingDirectory, project, evaluation))
    : runDirectory && !runDirectory.includes('$(') ? path.resolve(directory, runDirectory) : directory;
  const firstUrl = profile?.applicationUrl?.split(';')[0];
  const url = profile?.launchBrowser && firstUrl
    ? profile.launchUrl && /^https?:/i.test(profile.launchUrl) ? profile.launchUrl : `${firstUrl.replace(/\/$/, '')}/${profile.launchUrl ?? ''}`
    : undefined;
  if (profile?.commandName === 'Executable' && profile.executablePath)
    return { command: path.resolve(directory, expand(profile.executablePath, project, evaluation)), args: extra, cwd, env, extra, url };
  const runCommand = evaluation.properties.RunCommand;
  if (runCommand && !runCommand.includes('$(')) {
    return { command: runCommand, args: [...splitArguments(evaluation.properties.RunArguments), ...extra], cwd, env, extra, url };
  }
  return evaluation.targetPath.toLowerCase().endsWith('.dll')
    ? { command: 'dotnet', args: [evaluation.targetPath, ...extra], cwd, env, extra, url }
    : { command: evaluation.targetPath, args: extra, cwd, env, extra, url };
}

export interface DebugConfiguration {
  type: string;
  request: 'launch';
  name: string;
  [key: string]: unknown;
}

// VS Code debug configuration equivalent to F5 in Visual Studio: cppvsdbg (Windows) or cppdbg for C++, coreclr for .NET,
// and for JavaScript / TypeScript projects VS Code's JavaScript debugger, which runs the startup command in a debug
// terminal and debugs the Node.js processes it starts.
export function debugConfiguration(project: string, evaluation: Evaluation, profile?: LaunchProfile, platform = process.platform): DebugConfiguration {
  const plan = launchPlan(project, evaluation, profile);
  const name = `MS: ${path.basename(project, path.extname(project))}`;
  if (plan.shell) return { type: 'node-terminal', request: 'launch', name, command: plan.command, cwd: plan.cwd };
  if (evaluation.language === 'cpp') {
    return platform === 'win32'
      ? {
        type: 'cppvsdbg', request: 'launch', name, program: plan.command, args: plan.args, cwd: plan.cwd,
        environment: Object.entries(plan.env).map(([key, value]) => ({ name: key, value })), console: 'integratedTerminal'
      }
      : {
        type: 'cppdbg', request: 'launch', name, program: plan.command, args: plan.args, cwd: plan.cwd,
        environment: Object.entries(plan.env).map(([key, value]) => ({ name: key, value })), MIMode: platform === 'darwin' ? 'lldb' : 'gdb'
      };
  }
  const dll = evaluation.targetPath.toLowerCase().endsWith('.dll') && !(profile?.commandName === 'Executable' && profile.executablePath)
    ? evaluation.targetPath : undefined;
  const config: DebugConfiguration = {
    type: 'coreclr', request: 'launch', name,
    program: dll ?? plan.command,
    args: dll ? plan.extra : plan.args,
    cwd: plan.cwd, env: plan.env, console: 'integratedTerminal', stopAtEntry: false
  };
  if (plan.url) {
    // Opens the browser once ASP.NET Core logs its listening address, like launchBrowser in Visual Studio.
    config.serverReadyAction = { action: 'openExternally', pattern: '\\bNow listening on:\\s+(https?://\\S+)', uriFormat: plan.url };
  }
  return config;
}

// Extension providing the debugger used by debugConfiguration(): VS Code's built-in JavaScript debugger for .esproj.
export function debuggerExtension(language: Evaluation['language'], project?: string): { id: string; label: string } {
  if (project && isJavaScriptProject(project)) return { id: 'ms-vscode.js-debug', label: 'JavaScript Debugger (ms-vscode.js-debug)' };
  return language === 'cpp'
    ? { id: 'ms-vscode.cpptools', label: 'C/C++ (ms-vscode.cpptools)' }
    : { id: 'ms-dotnettools.csharp', label: 'C# (ms-dotnettools.csharp)' };
}

// Content of a new launchSettings.json with a single "Project" profile, as created by Visual Studio.
export function defaultLaunchSettings(project: string, evaluation: Evaluation): string {
  const name = path.basename(project, path.extname(project));
  const web = /Microsoft\.NET\.Sdk\.Web/i.test(fs.existsSync(project) ? fs.readFileSync(project, 'utf8') : '');
  const profile: Record<string, unknown> = { commandName: 'Project' };
  if (web) Object.assign(profile, { launchBrowser: true, applicationUrl: 'http://localhost:5000', environmentVariables: { ASPNETCORE_ENVIRONMENT: 'Development' } });
  else profile.commandLineArgs = '';
  void evaluation;
  return JSON.stringify({ $schema: 'https://json.schemastore.org/launchsettings.json', profiles: { [name]: profile } }, null, 2) + '\n';
}

// ---- Launch Profiles window ----

/** Profile kinds offered by New in the Launch Profiles window (commandName values of Visual Studio's launch targets). */
export const profileKinds = ['Project', 'Executable', 'IISExpress', 'Docker', 'SdkContainer', 'WSL2'];

export interface ProfileField {
  key: string;
  type: 'text' | 'bool' | 'file' | 'folder';
  /** commandName values showing the field; other kinds show the fields of every kind marked `common`. */
  kinds: string[];
  common?: boolean;
  /** Value when the property is absent (Visual Studio's default). */
  default?: boolean;
}

/** Properties of a profile edited in the Launch Profiles window, by kind, in Visual Studio's order. */
export const profileFields: ProfileField[] = [
  { key: 'executablePath', type: 'file', kinds: ['Executable'] },
  { key: 'commandLineArgs', type: 'text', kinds: ['Project', 'Executable', 'WSL2'], common: true },
  { key: 'workingDirectory', type: 'folder', kinds: ['Project', 'Executable'], common: true },
  { key: 'applicationUrl', type: 'text', kinds: ['Project'] },
  { key: 'launchBrowser', type: 'bool', kinds: ['Project', 'IISExpress', 'Docker', 'SdkContainer', 'WSL2'] },
  { key: 'launchUrl', type: 'text', kinds: ['Project', 'IISExpress', 'Docker', 'SdkContainer', 'WSL2'] },
  { key: 'distributionName', type: 'text', kinds: ['WSL2'] },
  { key: 'publishAllPorts', type: 'bool', kinds: ['Docker', 'SdkContainer'] },
  { key: 'useSSL', type: 'bool', kinds: ['Docker', 'SdkContainer'] },
  { key: 'DockerfileRunArguments', type: 'text', kinds: ['Docker'] },
  { key: 'containerRunArguments', type: 'text', kinds: ['SdkContainer'] },
  { key: 'dotnetRunMessages', type: 'bool', kinds: ['Project'] },
  { key: 'hotReloadEnabled', type: 'bool', kinds: ['Project', 'IISExpress'], default: true },
  { key: 'nativeDebugging', type: 'bool', kinds: ['Project', 'Executable', 'IISExpress'] },
  { key: 'sqlDebugging', type: 'bool', kinds: ['Project', 'Executable', 'IISExpress'] },
  { key: 'jsWebView2Debugging', type: 'bool', kinds: ['Project', 'Executable'] },
  { key: 'remoteDebugEnabled', type: 'bool', kinds: ['Project', 'Executable'] },
  { key: 'remoteDebugMachine', type: 'text', kinds: ['Project', 'Executable'] }
];

/** Fields shown for a profile kind. */
export function fieldsOf(commandName: string): ProfileField[] {
  const known = profileFields.some(f => f.kinds.includes(commandName));
  return profileFields.filter(f => known ? f.kinds.includes(commandName) : f.common);
}

/** New profile of a kind, as Visual Studio creates it (web projects open the browser in the Development environment). */
export function newProfile(commandName: string, web: boolean): Record<string, unknown> {
  const development = { environmentVariables: { [web ? 'ASPNETCORE_ENVIRONMENT' : 'DOTNET_ENVIRONMENT']: 'Development' } };
  const container = { launchBrowser: true, launchUrl: '{Scheme}://{ServiceHost}:{ServicePort}', publishAllPorts: true, useSSL: true };
  switch (commandName) {
    case 'Project': return web ? { commandName, launchBrowser: true, ...development } : { commandName };
    case 'Executable': return { commandName, executablePath: '' };
    case 'IISExpress': return { commandName, launchBrowser: true, ...development };
    case 'Docker':
    case 'SdkContainer': return { commandName, ...container };
    case 'WSL2': return { commandName, launchBrowser: web, ...web ? development : {}, distributionName: '' };
    default: return { commandName };
  }
}

/** First free profile name: `base`, then "base 2", "base 3"... (names compared without case, like Visual Studio). */
export function uniqueProfileName(names: string[], base: string): string {
  const taken = new Set(names.map(n => n.toLowerCase()));
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
