// .NET Aspire Orchestrator Support (Visual Studio's Add > .NET Aspire Orchestrator Support...): the app host and service
// defaults projects created from the official templates (Aspire.ProjectTemplates: dotnet new aspire-apphost and
// aspire-servicedefaults), added to the solution, the project references, and the code that registers a project in
// the app host (AddDotnetProject, or AddProject on Aspire 9 to 13) and gives it the service defaults
// (AddServiceDefaults, MapDefaultEndpoints). No VS Code dependency (unit and network tests).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { l10n } from './l10n';
import { detectProjectFile } from './ProjectTypes';
import { editSolution, parseSolution } from './SolutionParser';
import { createFromTemplate, installTemplatePackage, listTemplates } from './Templates';

export const aspireTemplates = 'Aspire.ProjectTemplates';

/** Resource name of a project in the app host, as Visual Studio writes it: lowercase letters, digits and hyphens. */
export function resourceName(projectName: string): string {
  const name = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return /^[a-z]/.test(name) ? name : `project-${name}`.replace(/-+$/, '');
}

/** Class that Aspire.Hosting.AppHost generates for a project reference (Projects.<name>): other characters become "_". */
export function projectClassName(projectName: string): string {
  const name = projectName.replace(/[^\p{L}\p{N}_]/gu, '_');
  return /^[\p{L}_]/u.test(name) ? name : `_${name}`;
}

const lineEnd = (text: string) => text.includes('\r\n') ? '\r\n' : '\n';

/**
 * Registers a project in the app host code, before builder.Build().Run() (unchanged when it is there): with its path,
 * relative to the app host folder, through AddDotnetProject when the app host uses Aspire.Hosting.Dotnet (current
 * templates, where AddProject<T> is obsolete), otherwise through the Projects.<name> class (Aspire 9 to 13).
 */
export function addProjectToAppHost(text: string, projectName: string, relativePath?: string): string {
  const className = projectClassName(projectName);
  const resource = resourceName(projectName);
  const call = relativePath ? `AddDotnetProject("${resource}", "${relativePath}");` : `AddProject<Projects.${className}>("${resource}");`;
  const present = relativePath ? new RegExp(`AddDotnetProject\\(\\s*"[^"]*"\\s*,\\s*"${relativePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i')
    : new RegExp(`\\bProjects\\.${className}\\b`);
  if (present.test(text)) return text;
  const run = /^([ \t]*)(?:await\s+)?(\w+)\.Build\(\)\.Run(?:Async)?\(/m.exec(text);
  if (!run) throw new Error(l10n.t('The app host code has no "builder.Build().Run();" line: add "builder.{0}" to it.', call));
  const eol = lineEnd(text);
  return `${text.slice(0, run.index)}${run[1]}${run[2]}.${call}${eol}${eol}${text.slice(run.index)}`;
}

const builderLine = /^([ \t]*)(?:var|[\w.<>]+)[ \t]+(\w+)[ \t]*=[ \t]*(WebApplication\.Create(?:Slim|Empty)?Builder|Host\.Create(?:Application|Empty)Builder)\(.*\);[ \t]*$/m;

/** Whether a C# file creates the host builder of an app (where the service defaults are added). */
export const hasHostBuilder = (text: string): boolean => builderLine.test(text);

/**
 * Adds the service defaults to the startup code of a project: builder.AddServiceDefaults() after the host builder is
 * created and, for web apps, app.MapDefaultEndpoints() after the app is built. Undefined when the code creates no host
 * builder on one line.
 */
export function addServiceDefaults(text: string): { text: string; endpoints: boolean } | undefined {
  const builder = builderLine.exec(text);
  if (!builder) return undefined;
  const eol = lineEnd(text);
  const [, indent, name, factory] = builder;
  let result = text;
  if (!/\.AddServiceDefaults\(\)/.test(result)) {
    const end = builder.index + builder[0].length;
    result = `${result.slice(0, end)}${eol}${eol}${indent}${name}.AddServiceDefaults();${result.slice(end)}`;
  }
  if (!factory.startsWith('WebApplication')) return { text: result, endpoints: false };
  if (/\.MapDefaultEndpoints\(\)/.test(result)) return { text: result, endpoints: true };
  const app = new RegExp(`^([ \\t]*)(?:var|WebApplication)[ \\t]+(\\w+)[ \\t]*=[ \\t]*${name}\\.Build\\(\\);[ \\t]*$`, 'm').exec(result);
  if (!app) return { text: result, endpoints: false };
  const end = app.index + app[0].length;
  return { text: `${result.slice(0, end)}${eol}${eol}${app[1]}${app[2]}.MapDefaultEndpoints();${result.slice(end)}`, endpoints: true };
}

const dotnetVersion = (framework: string) => {
  const match = /^net(\d+)\.(\d+)(?:-[\w.]+)?$/i.exec(framework.trim());
  return match && +match[1] >= 5 ? { name: `net${+match[1]}.${+match[2]}`, value: +match[1] * 100 + +match[2] } : undefined;
};

/**
 * Framework of the projects created for a project: its lowest .NET target without the platform (net9.0-windows gives
 * net9.0), which it can reference. Throws when a target is not .NET 8 or later, which the service defaults require.
 */
export function orchestrationFramework(frameworks: string[]): string {
  const versions = frameworks.map(dotnetVersion);
  if (!versions.length || versions.some(v => !v || v.value < 800))
    throw new Error(l10n.t('.NET Aspire orchestration requires a project that targets .NET 8 or later ({0}).', frameworks.join(';') || '-'));
  return versions.reduce((lowest, v) => v!.value < lowest!.value ? v : lowest)!.name;
}

const frameworkElement = /(<TargetFramework>)\s*([^<]*?)\s*(<\/TargetFramework>)/i;
const declaredFramework = (file: string) => frameworkElement.exec(fs.readFileSync(file, 'utf8'))?.[2];

/** The startup code of a project: Program.cs when it creates the host builder, else the first source file that does. */
export function startupCode(sources: string[]): string | undefined {
  const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  const ordered = [...sources.filter(f => path.basename(f).toLowerCase() === 'program.cs'), ...sources.filter(f => path.basename(f).toLowerCase() !== 'program.cs')];
  return ordered.find(file => hasHostBuilder(read(file)));
}

/** The app host and service defaults projects of a solution, when it has them. */
export async function aspireProjects(solution: string): Promise<{ appHost?: string; serviceDefaults?: string }> {
  const found: { appHost?: string; serviceDefaults?: string } = {};
  for (const project of (await parseSolution(solution)).projects) {
    if (!project.exists || !/\.csproj$/i.test(project.path)) continue;
    const text = fs.readFileSync(project.path, 'utf8');
    if (!found.appHost && detectProjectFile(project.path, { content: text }).traits.includes('aspire')) found.appHost = project.path;
    if (!found.serviceDefaults && /<IsAspireSharedProject>\s*true\s*</i.test(text)) found.serviceDefaults = project.path;
  }
  return found;
}

export interface OrchestrationResult {
  appHost: string;
  serviceDefaults: string;
  /** Projects created from the templates. */
  created: string[];
  /** Code files changed: the app host code and the startup code of the project. */
  edited: string[];
  /** Startup code of the project, when found; otherwise the service defaults must be added by hand. */
  startup?: string;
}

/**
 * Adds .NET Aspire orchestration to a project, like Visual Studio: creates <Solution>.AppHost and
 * <Solution>.ServiceDefaults from the templates when the solution has none (`install` is asked before installing the
 * templates), adds them to the solution, makes the project reference the service defaults, then registers the project in
 * the app host code and adds the service defaults to its startup code. The templates are given `framework` (see
 * orchestrationFramework); when they do not offer it, the service defaults are lowered to it, since the project
 * references them. Current app hosts build and start the projects from their path (AddDotnetProject); only the older
 * ones (Projects.<name> classes, Aspire 9 to 13) reference the project, raised to its framework when needed.
 */
export async function addOrchestration(solution: string, project: string, options: {
  sources: string[]; framework?: string; folder?: string | null; install: () => Promise<boolean>; progress?: (message: string) => void;
}): Promise<OrchestrationResult | undefined> {
  const projectName = path.basename(project, path.extname(project));
  const solutionName = path.basename(solution).replace(/\.(sln|slnx|slnf)$/i, '');
  const directory = path.dirname(solution);
  const existing = await aspireProjects(solution);
  if (existing.appHost && path.resolve(existing.appHost) === path.resolve(project)) throw new Error(l10n.t('{0} is the app host.', projectName));
  const required = options.framework ? dotnetVersion(options.framework) : undefined;
  const defaultsFramework = existing.serviceDefaults && declaredFramework(existing.serviceDefaults);
  if (required && defaultsFramework && (dotnetVersion(defaultsFramework)?.value ?? 0) > required.value)
    throw new Error(l10n.t('{0} targets {1}, which {2} ({3}) cannot reference.', path.basename(existing.serviceDefaults!), defaultsFramework, projectName, required.name));
  const missing = [...existing.appHost ? [] : ['aspire-apphost'], ...existing.serviceDefaults ? [] : ['aspire-servicedefaults']];
  const created: string[] = [];
  if (missing.length) {
    const shortNames = (await listTemplates('project', directory)).flatMap(t => t.shortName.split(',').map(s => s.trim()));
    if (missing.some(name => !shortNames.includes(name))) {
      if (!await options.install()) return undefined;
      options.progress?.(l10n.t('Installing {0}...', aspireTemplates));
      await installTemplatePackage(aspireTemplates, directory);
    }
    for (const template of missing) {
      const name = `${solutionName}.${template === 'aspire-apphost' ? 'AppHost' : 'ServiceDefaults'}`;
      const folder = path.join(directory, name);
      if (fs.existsSync(folder) && fs.readdirSync(folder).length) throw new Error(l10n.t('The folder {0} already exists and is not empty.', folder));
      options.progress?.(`dotnet new ${template} -n ${name}`);
      try {
        await createFromTemplate(template, name, folder, { framework: options.framework });
      } catch (error) {
        if (!options.framework || !/framework/i.test(error instanceof Error ? error.message : String(error))) throw error;
        await createFromTemplate(template, name, folder);
      }
      const file = path.join(folder, `${name}.csproj`);
      if (!fs.existsSync(file)) throw new Error(l10n.t('The template did not create a project file.'));
      created.push(file);
    }
    await editSolution(solution, { action: 'addProjects', files: created, folder: options.folder ?? undefined });
  }
  const appHost = existing.appHost ?? created.find(f => /\.AppHost\.csproj$/i.test(f))!;
  const serviceDefaults = existing.serviceDefaults ?? created.find(f => /\.ServiceDefaults\.csproj$/i.test(f))!;
  const dotnetHosting = /<PackageReference\s+Include="Aspire\.Hosting\.Dotnet"/i.test(fs.readFileSync(appHost, 'utf8'));
  if (required) {
    const retarget = (file: string, compatible: (value: number) => boolean) => {
      const declared = declaredFramework(file);
      const version = declared ? dotnetVersion(declared) : undefined;
      if (version && !compatible(version.value)) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(frameworkElement, `$1${required.name}$3`));
    };
    if (created.includes(serviceDefaults)) retarget(serviceDefaults, value => value <= required.value);
    if (created.includes(appHost) && !dotnetHosting) retarget(appHost, value => value >= required.value);
  }
  const references = (file: string, target: string) => new RegExp(`<ProjectReference\\s+Include="(?:[^"]*[\\\\/])?${path.basename(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'i')
    .test(fs.readFileSync(file, 'utf8'));
  options.progress?.(l10n.t('Adding the project references...'));
  if (!dotnetHosting && !references(appHost, project)) await editSolution(solution, { action: 'addReference', project: appHost, file: project });
  if (!references(project, serviceDefaults)) await editSolution(solution, { action: 'addReference', project, file: serviceDefaults });

  const edited: string[] = [];
  const update = (file: string, change: (text: string) => string) => {
    const text = fs.readFileSync(file, 'utf8');
    const changed = change(text);
    if (changed === text) return;
    fs.writeFileSync(file, changed);
    edited.push(file);
  };
  const hostCode = fs.readdirSync(path.dirname(appHost)).filter(f => f.toLowerCase().endsWith('.cs')).map(f => path.join(path.dirname(appHost), f))
    .find(f => /DistributedApplication\.CreateBuilder\(/.test(fs.readFileSync(f, 'utf8')));
  if (!hostCode) throw new Error(l10n.t('The app host code (DistributedApplication.CreateBuilder) was not found next to {0}.', path.basename(appHost)));
  const relative = path.relative(path.dirname(appHost), project).split(path.sep).join('/');
  update(hostCode, text => addProjectToAppHost(text, projectName, dotnetHosting ? relative : undefined));
  const startup = startupCode(options.sources);
  if (startup) update(startup, text => addServiceDefaults(text)?.text ?? text);
  return { appHost, serviceDefaults, created, edited, startup };
}
