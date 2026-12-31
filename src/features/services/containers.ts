// Container window: .NET SDK container publishing settings of a project (EnableSdkContainerSupport, ContainerRepository,
// ContainerImageTag(s), ContainerBaseImage, ContainerFamily... ContainerPort and ContainerEnvironmentVariable items) and
// "Publish Container Image" (`dotnet publish -t:PublishContainer`) to the local Docker daemon, a registry or a tar archive
// (ContainerArchiveOutputPath, which needs no Docker).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { containerProperties, defaultRepository, publishContainerArguments } from '../../core/Services';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { applyChange, isWeb, lower, output, projectName, properties, runLogged, runStreaming, serviceItems } from './common';

export interface DockerInfo {
  available: boolean;
  version: string;
}

let docker: DockerInfo | undefined;

/** Docker CLI detection (`docker --version`); Docker is optional (tar archives and registries do not need it). */
export async function detectDocker(cwd: string, force = false): Promise<DockerInfo> {
  if (docker && !force) return docker;
  const result = await runLogged('docker', ['--version'], cwd, { timeout: 30000 });
  docker = { available: result.code === 0, version: result.code === 0 ? result.stdout.trim() : '' };
  return docker;
}

export type Destination = 'daemon' | 'archive' | 'registry';

export interface PublishOptions {
  destination: Destination;
  configuration?: string;
  /** Folder or .tar.gz file of the archive (destination archive). */
  archive?: string;
  /** Registry host (destination registry), e.g. myregistry.azurecr.io. */
  registry?: string;
}

/** Publishes the container image; returns the exit code and the archive written (destination archive). */
export async function publishContainer(project: string, options: PublishOptions, onLine?: (line: string) => void): Promise<{ code: number; archive?: string }> {
  const directory = path.dirname(project);
  const configuration = options.configuration || 'Release';
  let archive: string | undefined;
  if (options.destination === 'archive') {
    archive = path.resolve(directory, options.archive || path.join('bin', configuration, 'container'));
    if (!/\.tar(\.gz)?$/i.test(archive)) fs.mkdirSync(archive, { recursive: true });
    else fs.mkdirSync(path.dirname(archive), { recursive: true });
  } else if (options.destination === 'daemon' && !(await detectDocker(directory)).available) {
    throw new Error(l10n.t('Docker was not found: publish the image to a tar archive or to a registry instead.'));
  }
  const args = publishContainerArguments(project, configuration, archive ? (/\.tar(\.gz)?$/i.test(archive) ? archive : archive + path.sep) : undefined);
  if (options.destination === 'registry') {
    if (!options.registry?.trim()) throw new Error(l10n.t('Enter the registry to publish to.'));
    args.push(`-p:ContainerRegistry=${options.registry.trim()}`);
  }
  const started = Date.now();
  const code = await runStreaming('dotnet', args, directory, onLine);
  let written: string | undefined;
  if (archive) {
    if (/\.tar(\.gz)?$/i.test(archive)) written = fs.existsSync(archive) ? archive : undefined;
    else written = fs.readdirSync(archive).filter(f => /\.tar(\.gz)?$/i.test(f)).map(f => path.join(archive!, f))
      .filter(f => fs.statSync(f).mtimeMs >= started - 2000).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  }
  return { code, archive: written };
}

const descriptions: Record<string, string> = {
  EnableSdkContainerSupport: 'Enables `dotnet publish -t:PublishContainer` (on by default for web projects and, in recent SDKs, for executables).',
  ContainerRegistry: 'Destination registry (e.g. myregistry.azurecr.io). Empty publishes to the local Docker daemon.',
  ContainerRepository: 'Name of the image repository (defaults to the assembly name in lower case).',
  ContainerImageTag: 'Tag of the image (defaults to the project Version).',
  ContainerImageTags: 'Several tags separated with ";" (replaces ContainerImageTag).',
  ContainerBaseImage: 'Base image (defaults to mcr.microsoft.com/dotnet/aspnet or runtime for the target framework).',
  ContainerFamily: 'Variant of the default base image, e.g. alpine, noble-chiseled, azurelinux3.0.',
  ContainerRuntimeIdentifier: 'Runtime identifier of the image (e.g. linux-x64, linux-arm64).',
  ContainerWorkingDirectory: 'Working directory of the application in the container (default /app).',
  ContainerUser: 'User running the application (default app on .NET 8+).',
  ContainerArchiveOutputPath: 'Writes the image to a tar.gz archive instead of a daemon or registry (no Docker needed).'
};

export async function openContainers(explorer: SolutionExplorer, solution: string, project: string, publishTab = false): Promise<Window | undefined> {
  const key = `containers:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    if (publishTab) await existing.invoke('focus', { tab: 'publish' });
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  let tab = publishTab ? 'publish' : 'settings';
  const publish = { running: false, log: [] as string[], code: null as number | null, archive: '' as string, error: '' };
  let timer: NodeJS.Timeout | undefined;

  const win = Window.open(key, l10n.t('Container: {0}', name), explorer, {
    page: 'containers',
    strings: {
      title: l10n.t('Container: {0}', '{0}'), settings: l10n.t('Settings'), publish: l10n.t('Publish Container Image'), properties: l10n.t('Image'),
      ports: l10n.t('Ports'), variables: l10n.t('Environment variables'), port: l10n.t('Port'), type: l10n.t('Type'), name: l10n.t('Name'), value: l10n.t('Value'),
      add: l10n.t('Add'), remove: l10n.t('Remove'), noPorts: l10n.t('No ContainerPort item (web projects expose 8080 by default).'),
      noVariables: l10n.t('No ContainerEnvironmentVariable item.'), docker: l10n.t('Docker: {0}', '{0}'), dockerMissing: l10n.t('not found (publish to a tar archive or a registry)'),
      detect: l10n.t('Check again'), destination: l10n.t('Destination'), daemon: l10n.t('Local Docker daemon'), archive: l10n.t('Tar archive (no Docker needed)'),
      registry: l10n.t('Container registry'), configuration: l10n.t('Configuration'), archivePath: l10n.t('Archive folder or .tar.gz file'),
      registryHost: l10n.t('Registry'), start: l10n.t('Publish'), running: l10n.t('Publishing...'), succeeded: l10n.t('The image was published.'),
      failed: l10n.t('The publish failed (exit code {0}): see the output below.', '{0}'), written: l10n.t('Archive: {0}', '{0}'), showOutput: l10n.t('Show Output'),
      invalidPort: l10n.t('Invalid port number.'), invalidName: l10n.t('Invalid variable name.'), enable: l10n.t('Enable SDK container support'),
      notEnabled: l10n.t('SDK container support is not enabled for this project: set EnableSdkContainerSupport to true.'), image: l10n.t('Image: {0}', '{0}'),
      description: l10n.t('Select a property to see its description.')
    },
    load: async () => {
      const evaluation = await properties(explorer, solution, project, [...containerProperties, 'UsingMicrosoftNETSdkWeb', 'Version', 'AssemblyName']);
      const { items, sdk } = await serviceItems(solution, project, ['ContainerPort', 'ContainerEnvironmentVariable']);
      const info = await explorer.info(solution).catch(() => undefined);
      const web = isWeb(sdk, evaluation);
      const values = evaluation.properties;
      const repository = values.ContainerRepository || defaultRepository(values.AssemblyName || name);
      const tag = values.ContainerImageTags || values.ContainerImageTag || values.Version || 'latest';
      return {
        name, tab, web, docker: await detectDocker(directory),
        enabled: web || values.EnableSdkContainerSupport?.toLowerCase() === 'true',
        image: `${values.ContainerRegistry ? values.ContainerRegistry + '/' : ''}${repository}:${tag.split(';')[0]}`,
        properties: containerProperties.map(property => ({ name: property, value: values[property] ?? '', description: descriptions[property] ?? '' })),
        ports: items.filter(i => i.type === 'ContainerPort').map(i => ({ include: i.include, type: i.metadata.Type ?? 'tcp' })),
        variables: items.filter(i => i.type === 'ContainerEnvironmentVariable').map(i => ({ name: i.include, value: i.metadata.Value ?? '' })),
        configurations: info?.buildTypes?.length ? info.buildTypes : ['Debug', 'Release'],
        publish: { ...publish, log: publish.log.slice(-400) }
      };
    },
    actions: {
      focus: ({ tab: value }: { tab: string }) => {
        tab = value === 'publish' ? 'publish' : 'settings';
      },
      setProperty: async ({ name: property, value }: { name: string; value: string | null }) => {
        if (!containerProperties.includes(property)) throw new Error(`Unknown property: ${property}`);
        await applyChange(explorer, solution, project, { properties: { [property]: value === null || value === undefined || value === '' ? null : String(value) } });
      },
      addPort: async ({ port, type }: { port: string; type: string }) => {
        const number = Number(port);
        if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error(l10n.t('Invalid port number.'));
        await applyChange(explorer, solution, project, { items: [{ type: 'ContainerPort', include: String(number), metadata: { Type: type === 'udp' ? 'udp' : 'tcp' } }] });
      },
      removePort: async ({ include }: { include: string }) =>
        applyChange(explorer, solution, project, { items: [{ type: 'ContainerPort', include, remove: true }] }),
      setVariable: async ({ name: variable, value }: { name: string; value: string }) => {
        if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(String(variable ?? ''))) throw new Error(l10n.t('Invalid variable name.'));
        await applyChange(explorer, solution, project, { items: [{ type: 'ContainerEnvironmentVariable', include: variable, metadata: { Value: String(value ?? '') } }] });
      },
      removeVariable: async ({ name: variable }: { name: string }) =>
        applyChange(explorer, solution, project, { items: [{ type: 'ContainerEnvironmentVariable', include: variable, remove: true }] }),
      detect: async () => {
        await detectDocker(directory, true);
      },
      publish: async (options: PublishOptions) => {
        if (publish.running) return;
        Object.assign(publish, { running: true, log: [], code: null, archive: '', error: '' });
        tab = 'publish';
        void win.reload();
        timer = setInterval(() => void win.reload(), 1000);
        try {
          const result = await publishContainer(project, options, line => {
            publish.log.push(line);
            if (publish.log.length > 2000) publish.log.splice(0, publish.log.length - 2000);
          });
          publish.code = result.code;
          publish.archive = result.archive ?? '';
        } catch (error) {
          publish.error = error instanceof Error ? error.message : String(error);
          throw error;
        } finally {
          publish.running = false;
          clearInterval(timer);
          timer = undefined;
        }
      },
      showOutput: () => output().show(true)
    },
    free: ['focus', 'detect', 'showOutput']
  });
  return win;
}
