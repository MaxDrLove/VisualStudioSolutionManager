// Container tools: "Add > Docker Support..." (multi-stage Dockerfile of the Visual Studio template for the project type and
// target framework, .dockerignore at the solution root, "Container (Dockerfile)" launch profile, DockerDefaultTargetOS /
// DockerfileContext properties) and "Add > Container Orchestrator Support..." (docker-compose.yml and
// docker-compose.override.yml at the solution root). Docker itself is not needed to add the files.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultLaunchSettings, launchSettingsPath } from '../../core/Launch';
import { parseJson, setJsonValue } from '../../core/JsonEdit';
import { composeFile, composeOverride, composeServiceName, dockerfile, dockerignore, dockerLaunchProfile, DockerProject, frameworkMajor } from '../../core/Services';
import { applyEdit } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { addPackages, applyChange, isWeb, lower, projectName, properties, serviceItems, ServiceChange } from './common';

export const containerToolsPackage = 'Microsoft.VisualStudio.Azure.Containers.Tools.Targets';

export interface DockerOptions {
  os: 'Linux' | 'Windows';
  /** Replace an existing Dockerfile. */
  overwrite?: boolean;
  /** Add the Visual Studio container tools package (needed by Visual Studio's container debugging only). */
  toolsPackage?: boolean;
  /** docker-compose: add the compose files to the Solution Items folder. */
  solutionItems?: boolean;
}

const posix = (file: string) => file.replace(/\\/g, '/');

/** Project files referenced by the project, recursively (paths relative to the build context). */
function projectReferences(project: string, context: string): string[] {
  const found = new Map<string, string>();
  const visit = (file: string) => {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    for (const match of text.matchAll(/<ProjectReference\b[^>]*\bInclude\s*=\s*"([^"]+)"/g)) {
      const referenced = path.resolve(path.dirname(file), match[1].replace(/\$\(MSBuildThisFileDirectory\)/gi, ''));
      const key = lower(referenced);
      if (found.has(key) || !fs.existsSync(referenced)) continue;
      found.set(key, posix(path.relative(context, referenced)));
      visit(referenced);
    }
  };
  visit(project);
  return [...found.values()].sort();
}

/** What Docker support writes for a project: Dockerfile content and the settings derived from the project. */
export async function dockerPlan(explorer: SolutionExplorer, solution: string, project: string, os: 'Linux' | 'Windows') {
  const evaluation = await properties(explorer, solution, project, ['AssemblyName', 'UsingMicrosoftNETSdkWeb', 'OutputType']);
  const { sdk } = await serviceItems(solution, project, []);
  const framework = evaluation.targetFramework || evaluation.properties.TargetFramework || (evaluation.properties.TargetFrameworks ?? '').split(';')[0] || '';
  const major = frameworkMajor(framework);
  if (!major) throw new Error(l10n.t('Docker support requires a .NET (Core) project: {0} targets {1}.', projectName(project), framework || '?'));
  const context = path.dirname(solution);
  const web = isWeb(sdk, evaluation);
  const info: DockerProject = {
    name: projectName(project), file: posix(path.relative(context, project)), references: projectReferences(project, context),
    assembly: evaluation.properties.AssemblyName || projectName(project), major, web, os
  };
  return { info, text: dockerfile(info), context, framework, web, major, evaluation, dockerfilePath: path.join(path.dirname(project), 'Dockerfile') };
}

/** Writes the Docker support files and settings (one transaction). */
export async function addDockerSupport(explorer: SolutionExplorer, solution: string, project: string, options: DockerOptions): Promise<string> {
  const plan = await dockerPlan(explorer, solution, project, options.os === 'Windows' ? 'Windows' : 'Linux');
  const change = dockerChange(project, plan, options);
  await applyChange(explorer, solution, project, change, l10n.t('Adding Docker support...'));
  if (options.toolsPackage) await addPackages(explorer, solution, project, [containerToolsPackage]);
  return plan.dockerfilePath;
}

function dockerChange(project: string, plan: Awaited<ReturnType<typeof dockerPlan>>, options: DockerOptions): ServiceChange {
  const files: NonNullable<ServiceChange['files']> = [];
  if (!fs.existsSync(plan.dockerfilePath) || options.overwrite) files.push({ path: plan.dockerfilePath, text: plan.text });
  const ignore = path.join(plan.context, '.dockerignore');
  if (!fs.existsSync(ignore)) files.push({ path: ignore, text: dockerignore() });
  const launch = launchSettingsPath(project);
  const profile = dockerLaunchProfile(plan.web, plan.major);
  const current = fs.existsSync(launch) ? fs.readFileSync(launch, 'utf8') : defaultLaunchSettings(project, plan.evaluation);
  const profiles = (parseJson(current) as { profiles?: Record<string, unknown> } | undefined)?.profiles ?? {};
  if (!(profile.name in profiles)) files.push({ path: launch, text: setJsonValue(current, ['profiles', profile.name], profile.profile) });
  return { files, properties: { DockerDefaultTargetOS: plan.info.os, DockerfileContext: posixContext(project, plan.context) } };
}

function posixContext(project: string, context: string): string | null {
  const relative = path.relative(path.dirname(project), context);
  return relative ? relative.replace(/\//g, '\\') : null;
}

/** Adds docker-compose.yml / docker-compose.override.yml at the solution root (and Docker support when missing). */
export async function addOrchestratorSupport(explorer: SolutionExplorer, solution: string, project: string, options: DockerOptions): Promise<string[]> {
  const plan = await dockerPlan(explorer, solution, project, options.os === 'Windows' ? 'Windows' : 'Linux');
  const change = dockerChange(project, plan, options);
  const service = composeServiceName(plan.info.name);
  const compose = path.join(plan.context, 'docker-compose.yml');
  const override = path.join(plan.context, 'docker-compose.override.yml');
  const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const dockerfileRelative = posix(path.relative(plan.context, plan.dockerfilePath));
  change.files!.push({ path: compose, text: composeFile(read(compose), service, dockerfileRelative) });
  change.files!.push({ path: override, text: composeOverride(read(override), service, plan.web, plan.major) });
  await applyChange(explorer, solution, project, change, l10n.t('Adding container orchestrator support...'));
  if (options.toolsPackage) await addPackages(explorer, solution, project, [containerToolsPackage]);
  if (options.solutionItems) {
    const info = await explorer.info(solution);
    const listed = new Set(info.folders.flatMap(folder => folder.files.map(file => lower(path.resolve(plan.context, file)))));
    const files = [compose, override, path.join(plan.context, '.dockerignore')].filter(file => fs.existsSync(file) && !listed.has(lower(file)));
    if (files.length) await applyEdit(explorer, solution, { action: 'addSolutionItems', files });
  }
  return [compose, override];
}

export async function openDockerSupport(explorer: SolutionExplorer, solution: string, project: string, mode: 'docker' | 'compose'): Promise<Window | undefined> {
  const key = `dockerSupport:${mode}:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  let os: 'Linux' | 'Windows' = 'Linux';
  const preview = async () => {
    const plan = await dockerPlan(explorer, solution, project, os);
    const service = composeServiceName(plan.info.name);
    const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    return {
      name, mode, os, framework: plan.framework, web: plan.web, dockerfile: plan.text, dockerfileExists: fs.existsSync(plan.dockerfilePath),
      dockerfilePath: path.relative(path.dirname(solution), plan.dockerfilePath), ignoreExists: fs.existsSync(path.join(plan.context, '.dockerignore')),
      profile: dockerLaunchProfile(plan.web, plan.major).name, context: posixContext(project, plan.context) ?? '.',
      compose: mode === 'compose' ? composeFile(read(path.join(plan.context, 'docker-compose.yml')), service, posix(path.relative(plan.context, plan.dockerfilePath))) : '',
      override: mode === 'compose' ? composeOverride(read(path.join(plan.context, 'docker-compose.override.yml')), service, plan.web, plan.major) : '',
      toolsPackage: containerToolsPackage
    };
  };

  return Window.open(key, mode === 'compose' ? l10n.t('Container Orchestrator Support: {0}', name) : l10n.t('Docker Support: {0}', name), explorer, {
    page: 'dockerSupport',
    strings: {
      dockerTitle: l10n.t('Add Docker Support: {0}', '{0}'), composeTitle: l10n.t('Add Container Orchestrator Support: {0}', '{0}'),
      targetOs: l10n.t('Target OS'), linux: l10n.t('Linux'), windows: l10n.t('Windows'), overwrite: l10n.t('Replace the existing Dockerfile'),
      exists: l10n.t('{0} already exists and is kept unless you replace it.', '{0}'), toolsPackage: l10n.t('Add the Visual Studio container tools package ({0})', '{0}'),
      toolsHint: l10n.t('Only Visual Studio\'s container debugging (F5 in a container) needs it; docker build and dotnet publish do not.'),
      solutionItems: l10n.t('Add the compose files to the Solution Items folder'), orchestrator: l10n.t('Container orchestrator'),
      summary: l10n.t('Files and settings'), dockerfile: l10n.t('Dockerfile: {0}', '{0}'), ignore: l10n.t('.dockerignore at the solution root'),
      ignoreKept: l10n.t('.dockerignore already exists (kept)'), profile: l10n.t('Launch profile "{0}" in Properties/launchSettings.json', '{0}'),
      properties: l10n.t('Properties DockerDefaultTargetOS={0} and DockerfileContext={1}', '{0}', '{1}'), framework: l10n.t('Target framework: {0}', '{0}'),
      ok: l10n.t('OK'), preview: l10n.t('Preview')
    },
    load: preview,
    actions: {
      setOs: ({ value }: { value: 'Linux' | 'Windows' }) => {
        os = value === 'Windows' ? 'Windows' : 'Linux';
      },
      apply: async (options: DockerOptions) => {
        if (mode === 'compose') await addOrchestratorSupport(explorer, solution, project, { ...options, os });
        else await addDockerSupport(explorer, solution, project, { ...options, os });
        return CLOSE;
      },
      cancel: () => CLOSE
    },
    free: ['setOs', 'cancel']
  });
}
