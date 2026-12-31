// OpenAPI client generator ("Add > REST API Client..."), like Visual Studio's OpenAPI service reference and
// `dotnet openapi add url|file`: the specification is downloaded or copied into OpenAPIs/, referenced by an
// <OpenApiReference> item (SourceUrl, CodeGenerator, Namespace, ClassName, Options) and generated at build time by the
// NSwag.ApiDescription.Client / Microsoft.Extensions.ApiDescription.Client packages. Refresh downloads the
// specification again and summarizes what changed; Remove deletes the reference, the file and the unused packages.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultClassName, diffOpenApi, filePathOf, fileUrl, OpenApiDiff, openApiFileName, openApiGenerators, openApiPackages, summarizeOpenApi, validNamespace } from '../../core/Services';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { addPackages, applyChange, download, itemPath, lower, openFile, pickFile, projectName, properties, readSource, removePackages, ServiceItem, serviceItems } from './common';

export interface OpenApiOptions {
  /** URL (http/https) or local file of the specification. */
  source: string;
  generator?: string;
  namespace?: string;
  className?: string;
  /** Additional NSwag options, e.g. "/UseBaseUrl:false /GenerateClientInterfaces:true". */
  options?: string;
}

const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const sourceOf = (item: ServiceItem) => item.metadata.SourceUrl ?? item.metadata.SourceUri ?? '';

export async function openApiReferences(solution: string, project: string): Promise<ServiceItem[]> {
  return (await serviceItems(solution, project, ['OpenApiReference'])).items;
}

/** Adds an OpenAPI reference to the project and the packages generating its client. Returns the item Include. */
export async function addOpenApiReference(explorer: SolutionExplorer, solution: string, project: string, options: OpenApiOptions): Promise<string> {
  const source = options.source.trim();
  if (!source) throw new Error(l10n.t('Enter the URL or the file of the OpenAPI specification.'));
  const generator = options.generator || 'NSwagCSharp';
  if (!openApiGenerators.includes(generator)) throw new Error(l10n.t('Unknown code generator: {0}', generator));
  const isUrl = /^https?:\/\//i.test(source);
  const local = isUrl ? undefined : path.resolve(path.dirname(project), filePathOf(source) ?? source);
  const sourceUrl = isUrl ? source : fileUrl(local!);
  const existing = await openApiReferences(solution, project);
  if (existing.some(item => sourceOf(item).toLowerCase() === sourceUrl.toLowerCase()))
    throw new Error(l10n.t('The project already references {0}.', source));
  const text = await readSource(local ?? source);
  try {
    summarizeOpenApi(text);
  } catch {
    throw new Error(l10n.t('{0} is not an OpenAPI (Swagger) specification.', source));
  }
  const directory = path.join(path.dirname(project), 'OpenAPIs');
  const name = openApiFileName(local ?? source);
  let target = path.join(directory, name);
  for (let i = 1; fs.existsSync(target) || existing.some(item => path.resolve(path.dirname(project), item.include).toLowerCase() === target.toLowerCase()); i++)
    target = path.join(directory, name.replace(/(\.[^.]+)$/, `${i}$1`));
  const namespace = options.namespace?.trim() || undefined;
  if (namespace && !validNamespace(namespace)) throw new Error(l10n.t('Invalid namespace: {0}', namespace));
  const className = options.className?.trim() || (generator === 'NSwagCSharp' ? defaultClassName(target) : undefined);
  if (className && !identifier.test(className)) throw new Error(l10n.t('Invalid class name: {0}', className));
  const include = itemPath(project, target);
  await applyChange(explorer, solution, project, {
    files: [local ? { path: target, from: local } : { path: target, text }],
    items: [{
      type: 'OpenApiReference', include, metadata: {
        SourceUrl: sourceUrl, CodeGenerator: generator, Namespace: namespace ?? null, ClassName: className ?? null,
        Options: options.options?.trim() || null
      }
    }]
  }, l10n.t('Adding the OpenAPI reference...'));
  await addPackages(explorer, solution, project, openApiPackages(generator));
  return include;
}

/** Downloads (or copies) the specification again; returns what changed (undefined when it was missing before). */
export async function refreshOpenApiReference(explorer: SolutionExplorer, solution: string, project: string, include: string): Promise<OpenApiDiff | undefined> {
  const item = (await openApiReferences(solution, project)).find(i => i.include.toLowerCase() === include.toLowerCase());
  if (!item) throw new Error(l10n.t('The project has no OpenAPI reference {0}.', include));
  const url = sourceOf(item);
  if (!url) throw new Error(l10n.t('The OpenAPI reference {0} has no source URL to refresh from.', include));
  const local = filePathOf(url);
  const after = local ? fs.readFileSync(local, 'utf8') : await download(url);
  try {
    summarizeOpenApi(after);
  } catch {
    throw new Error(l10n.t('{0} is not an OpenAPI (Swagger) specification.', url));
  }
  const file = path.resolve(path.dirname(project), item.include);
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  let diff: OpenApiDiff | undefined;
  try {
    diff = before === undefined ? undefined : diffOpenApi(before, after);
  } catch {
    diff = undefined;
  }
  if (!diff?.identical) await applyChange(explorer, solution, project, { files: [{ path: file, text: after }] }, l10n.t('Refreshing the OpenAPI reference...'));
  return diff;
}

/** Removes the reference and its file; the generator packages are removed with the last reference. */
export async function removeOpenApiReference(explorer: SolutionExplorer, solution: string, project: string, include: string, deleteFile = true): Promise<void> {
  const items = await openApiReferences(solution, project);
  const item = items.find(i => i.include.toLowerCase() === include.toLowerCase());
  if (!item) return;
  const file = path.resolve(path.dirname(project), item.include);
  const inside = !path.relative(path.dirname(project), file).startsWith('..');
  await applyChange(explorer, solution, project, {
    items: [{ type: 'OpenApiReference', include: item.include, remove: true }],
    deletes: deleteFile && inside && fs.existsSync(file) ? [file] : []
  }, l10n.t('Removing the OpenAPI reference...'));
  const remaining = items.length - 1 + (await serviceItems(solution, project, ['OpenApiProjectReference'])).items.length;
  if (!remaining) await removePackages(explorer, solution, project, ['NSwag.ApiDescription.Client', 'Microsoft.Extensions.ApiDescription.Client']);
}

export async function openOpenApiClient(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `openApiClient:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const rootNamespace = async () => {
    const evaluation = await properties(explorer, solution, project, ['RootNamespace']);
    return evaluation.properties.RootNamespace || name.replace(/[^A-Za-z0-9_.]/g, '_');
  };
  const describe = (item: ServiceItem) => {
    const file = path.resolve(path.dirname(project), item.include);
    let summary: { title: string; version: string; operations: number; schemas: number } | undefined;
    try {
      const s = summarizeOpenApi(fs.readFileSync(file, 'utf8'));
      summary = { title: s.title, version: s.version, operations: s.operations.length, schemas: s.schemas.length };
    } catch { /* missing or invalid file */ }
    return {
      include: item.include, source: sourceOf(item), generator: item.metadata.CodeGenerator ?? 'NSwagCSharp',
      namespace: item.metadata.Namespace ?? '', className: item.metadata.ClassName ?? '', options: item.metadata.Options ?? '',
      exists: fs.existsSync(file), summary
    };
  };

  return Window.open(key, l10n.t('REST API Client: {0}', name), explorer, {
    page: 'openApiClient',
    strings: {
      title: l10n.t('OpenAPI service references: {0}', '{0}'), add: l10n.t('Add new OpenAPI service reference'), source: l10n.t('Specification source'),
      url: l10n.t('URL'), file: l10n.t('File'), browse: l10n.t('Browse...'), namespace: l10n.t('Namespace for the generated code'),
      className: l10n.t('Class name for the generated code'), generator: l10n.t('Code generation language'), options: l10n.t('Additional options for code generation'),
      optionsHint: l10n.t('NSwag options, for example /UseBaseUrl:false /GenerateClientInterfaces:true'),
      preview: l10n.t('Preview'), finish: l10n.t('Add Reference'), references: l10n.t('References'), noReferences: l10n.t('The project has no OpenAPI service reference.'),
      refresh: l10n.t('Refresh'), remove: l10n.t('Remove'), open: l10n.t('Open'), confirmRemove: l10n.t('Remove the OpenAPI reference {0}?', '{0}'),
      removeDetail: l10n.t('The reference, the specification file and, with the last reference, the generator packages are removed.'),
      operations: l10n.t('{0} operations', '{0}'), schemas: l10n.t('{0} schemas', '{0}'), missingFile: l10n.t('Specification file missing'),
      unchanged: l10n.t('{0}: the specification has not changed.', '{0}'),
      changed: l10n.t('{0} refreshed: {1} changed lines, operations +{2} −{3}, schemas +{4} −{5}.', '{0}', '{1}', '{2}', '{3}', '{4}', '{5}'),
      refreshed: l10n.t('{0} refreshed.', '{0}'), added: l10n.t('{0} added. The client is generated when the project is built.', '{0}'),
      csharp: l10n.t('C# (NSwagCSharp)'), typescript: l10n.t('TypeScript (NSwagTypeScript)'), sourceRequired: l10n.t('Enter the URL or the file of the OpenAPI specification.'),
      invalidNamespace: l10n.t('Invalid namespace.'), invalidClass: l10n.t('Invalid class name.'), generatorName: l10n.t('Generator'), sourceUrl: l10n.t('Source')
    },
    load: async () => ({
      name, namespace: await rootNamespace(), references: (await openApiReferences(solution, project)).map(describe)
    }),
    actions: {
      browse: async () => await pickFile(l10n.t('OpenAPI specification'), { OpenAPI: ['json', 'yaml', 'yml'] }) ?? null,
      inspect: async ({ source }: { source: string }) => {
        const text = await readSource(/^https?:/i.test(source) ? source : path.resolve(path.dirname(project), filePathOf(source) ?? source));
        let summary;
        try {
          summary = summarizeOpenApi(text);
        } catch {
          throw new Error(l10n.t('{0} is not an OpenAPI (Swagger) specification.', source));
        }
        return { ...summary, className: defaultClassName(openApiFileName(source)) };
      },
      add: async (options: OpenApiOptions) => await addOpenApiReference(explorer, solution, project, options),
      refresh: async ({ include }: { include: string }) => await refreshOpenApiReference(explorer, solution, project, include) ?? null,
      remove: async ({ include }: { include: string }) => removeOpenApiReference(explorer, solution, project, include),
      open: async ({ include }: { include: string }) => openFile(path.resolve(path.dirname(project), include))
    },
    free: ['browse', 'inspect', 'open']
  });
}
