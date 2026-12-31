// Connected Services Manager (the "Connected Services" page of a project in Visual Studio): the service references of
// the project — OpenAPI (OpenApiReference / OpenApiProjectReference), gRPC (Protobuf items and their GrpcServices),
// WCF (Connected Services/<name>) and service dependencies (Properties/serviceDependencies*.json) — with Add (gRPC here,
// WCF and OpenAPI in their windows), Update / Refresh and Remove.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setJsonValue } from '../../core/JsonEdit';
import { grpcPackages, grpcServiceTypes, protoServices, protoTemplate, readServiceDependencies } from '../../core/Services';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { addPackages, applyChange, download, itemPath, lower, openFile, pickFile, projectName, properties, readSource, serviceItems } from './common';
import { openOpenApiClient, refreshOpenApiReference, removeOpenApiReference } from './openapi';
import { findSvcutil, openServiceReference, removeServiceReference, updateServiceReference, wcfReferences } from './wcf';

export interface ConnectedService {
  id: string;
  kind: 'openapi' | 'openapi-project' | 'grpc' | 'wcf' | 'dependency';
  name: string;
  type: string;
  source: string;
  file?: string;
  details: Record<string, string>;
  canUpdate: boolean;
}

export interface GrpcOptions {
  /** new: Protos/<name>.proto from the template; file: copy of a .proto file; url: downloaded .proto file. */
  mode: 'new' | 'file' | 'url';
  source?: string;
  name?: string;
  services?: string;
}

const dependencyFiles = (project: string) => {
  const folder = path.join(path.dirname(project), 'Properties');
  return fs.existsSync(folder) ? fs.readdirSync(folder).filter(f => /^serviceDependencies(\..+)?\.json$/i.test(f)).map(f => path.join(folder, f)) : [];
};

/** Every service reference of the project. */
export async function connectedServices(solution: string, project: string): Promise<ConnectedService[]> {
  const directory = path.dirname(project);
  const { items } = await serviceItems(solution, project, ['OpenApiReference', 'OpenApiProjectReference', 'Protobuf']);
  const list: ConnectedService[] = [];
  for (const item of items) {
    const file = path.resolve(directory, item.include);
    if (item.type === 'OpenApiReference') {
      list.push({
        id: `openapi:${item.include}`, kind: 'openapi', name: item.metadata.ClassName || path.basename(item.include), type: 'OpenAPI',
        source: item.metadata.SourceUrl ?? item.metadata.SourceUri ?? item.include, file,
        details: { include: item.include, generator: item.metadata.CodeGenerator ?? 'NSwagCSharp', namespace: item.metadata.Namespace ?? '' },
        canUpdate: !!(item.metadata.SourceUrl ?? item.metadata.SourceUri)
      });
    } else if (item.type === 'OpenApiProjectReference') {
      list.push({
        id: `openapi-project:${item.include}`, kind: 'openapi-project', name: path.basename(item.include, path.extname(item.include)), type: l10n.t('OpenAPI (project)'),
        source: item.include, file, details: { include: item.include }, canUpdate: false
      });
    } else {
      const services = item.metadata.GrpcServices ?? 'Both';
      let names = '';
      try {
        names = protoServices(fs.readFileSync(file, 'utf8')).map(s => s.name).join(', ');
      } catch { /* missing file */ }
      list.push({
        id: `grpc:${item.include}`, kind: 'grpc', name: path.basename(item.include), type: `gRPC (${services})`,
        source: item.metadata.SourceUrl ?? item.include, file,
        details: { include: item.include, services, grpcServices: names, access: item.metadata.Access ?? '' }, canUpdate: !!item.metadata.SourceUrl
      });
    }
  }
  for (const reference of wcfReferences(project)) {
    list.push({
      id: `wcf:${reference.name}`, kind: 'wcf', name: reference.name, type: l10n.t('WCF Web Service'), source: reference.options?.input ?? '',
      file: path.join(reference.folder, 'Reference.cs'), details: { namespace: reference.options?.namespace ?? reference.name }, canUpdate: true
    });
  }
  for (const file of dependencyFiles(project)) {
    let dependencies: ReturnType<typeof readServiceDependencies> = [];
    try {
      dependencies = readServiceDependencies(file, fs.readFileSync(file, 'utf8'));
    } catch { /* invalid file */ }
    for (const dependency of dependencies) {
      list.push({
        id: `dependency:${path.basename(file)}:${dependency.name}`, kind: 'dependency', name: dependency.name, type: dependency.type || l10n.t('Service dependency'),
        source: path.relative(directory, file), file, details: { connectionId: dependency.connectionId }, canUpdate: false
      });
    }
  }
  return list;
}

/** Adds a .proto file (new from the template, copied or downloaded) with its Protobuf item and the gRPC packages. */
export async function addGrpcReference(explorer: SolutionExplorer, solution: string, project: string, options: GrpcOptions): Promise<string> {
  const directory = path.dirname(project);
  const services = options.services && grpcServiceTypes.includes(options.services) ? options.services : 'Client';
  let text: string;
  let fileName: string;
  let sourceUrl: string | undefined;
  if (options.mode === 'new') {
    const name = (options.name ?? '').trim().replace(/\.proto$/i, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(l10n.t('Invalid file name: {0}', options.name ?? ''));
    const evaluation = await properties(explorer, solution, project, ['RootNamespace']);
    const namespace = evaluation.properties.RootNamespace || projectName(project).replace(/[^A-Za-z0-9_.]/g, '_');
    text = protoTemplate(namespace, name.toLowerCase());
    fileName = `${name}.proto`;
  } else {
    const source = (options.source ?? '').trim();
    if (!source) throw new Error(l10n.t('Enter the file or the URL of the .proto file.'));
    if (options.mode === 'url') {
      if (!/^https?:\/\//i.test(source)) throw new Error(l10n.t('Invalid URL: {0}', source));
      text = await download(source);
      sourceUrl = source;
      fileName = decodeURIComponent(new URL(source).pathname).split('/').pop() || 'service.proto';
    } else {
      text = await readSource(path.resolve(directory, source));
      fileName = path.basename(source);
    }
    if (!/\bsyntax\s*=|\bmessage\s+\w+|\bservice\s+\w+/.test(text)) throw new Error(l10n.t('{0} is not a Protocol Buffers (.proto) file.', source));
    if (!/\.proto$/i.test(fileName)) fileName += '.proto';
  }
  const existing = (await serviceItems(solution, project, ['Protobuf'])).items;
  let target = path.join(directory, 'Protos', fileName);
  for (let i = 1; fs.existsSync(target) || existing.some(item => path.resolve(directory, item.include).toLowerCase() === target.toLowerCase()); i++)
    target = path.join(directory, 'Protos', fileName.replace(/\.proto$/i, `${i}.proto`));
  const include = itemPath(project, target);
  await applyChange(explorer, solution, project, {
    files: [{ path: target, text }],
    items: [{ type: 'Protobuf', include, metadata: { GrpcServices: services, SourceUrl: sourceUrl ?? null } }]
  }, l10n.t('Adding the gRPC service reference...'));
  if (services !== 'None') await addPackages(explorer, solution, project, grpcPackages(services));
  return include;
}

export async function openConnectedServices(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `connectedServices:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const directory = path.dirname(project);
  const find = async (id: string) => {
    const service = (await connectedServices(solution, project)).find(s => s.id === id);
    if (!service) throw new Error(l10n.t('The service reference no longer exists.'));
    return service;
  };

  return Window.open(key, l10n.t('Connected Services: {0}', name), explorer, {
    page: 'connectedServices',
    strings: {
      title: l10n.t('Connected Services: {0}', '{0}'), references: l10n.t('Service References (OpenAPI, gRPC, WCF)'), dependencies: l10n.t('Service Dependencies'),
      add: l10n.t('Add'), addOpenApi: l10n.t('OpenAPI'), addGrpc: l10n.t('gRPC'), addWcf: l10n.t('WCF Web Service'),
      addOpenApiHint: l10n.t('Generate a REST API client from an OpenAPI (Swagger) specification.'), addGrpcHint: l10n.t('Add a .proto file and generate the gRPC client or service.'),
      addWcfHint: l10n.t('Generate a client for a WCF / SOAP web service (dotnet-svcutil).'),
      name: l10n.t('Name'), type: l10n.t('Type'), source: l10n.t('Source'), update: l10n.t('Update'), refresh: l10n.t('Refresh'), remove: l10n.t('Remove'), open: l10n.t('Open'),
      noReferences: l10n.t('No service reference. Use Add to connect the project to an OpenAPI, gRPC or WCF service.'),
      noDependencies: l10n.t('No service dependency (Properties/serviceDependencies.json).'),
      confirmRemove: l10n.t('Remove the service reference {0}?', '{0}'), deleteFile: l10n.t('Also delete the file {0}', '{0}'),
      grpcTitle: l10n.t('Add a gRPC service reference'), grpcNew: l10n.t('Create a new .proto file'), grpcFile: l10n.t('File'), grpcUrl: l10n.t('URL'),
      fileName: l10n.t('File name'), browse: l10n.t('Browse...'), services: l10n.t('Type of class to be generated'),
      client: l10n.t('Client'), server: l10n.t('Server'), both: l10n.t('Client and server'), none: l10n.t('Messages only'), finish: l10n.t('Finish'),
      generatedServices: l10n.t('Services: {0}', '{0}'), connection: l10n.t('Connection: {0}', '{0}'), updated: l10n.t('{0} updated.', '{0}'),
      unchanged: l10n.t('{0}: no change.', '{0}'), added: l10n.t('{0} added.', '{0}'), invalidName: l10n.t('Invalid file name.'), sourceRequired: l10n.t('Enter the file or the URL of the .proto file.')
    },
    load: async () => ({ name, services: await connectedServices(solution, project) }),
    actions: {
      add: async ({ kind }: { kind: 'openapi' | 'wcf' }) => {
        if (kind === 'wcf') await openServiceReference(explorer, solution, project);
        else await openOpenApiClient(explorer, solution, project);
      },
      addGrpc: async (options: GrpcOptions) => addGrpcReference(explorer, solution, project, options),
      browseProto: async () => await pickFile(l10n.t('Protocol Buffers file'), { Protobuf: ['proto'] }) ?? null,
      update: async ({ id }: { id: string }) => {
        const service = await find(id);
        if (service.kind === 'openapi') {
          const diff = await refreshOpenApiReference(explorer, solution, project, service.details.include);
          return diff?.identical ? 'unchanged' : 'updated';
        }
        if (service.kind === 'wcf') {
          await updateServiceReference(explorer, solution, project, await findSvcutil(path.dirname(solution)), service.name);
          return 'updated';
        }
        if (service.kind === 'grpc' && service.file && /^https?:/i.test(service.source)) {
          const text = await download(service.source);
          const before = fs.existsSync(service.file) ? fs.readFileSync(service.file, 'utf8') : '';
          if (before === text) return 'unchanged';
          await applyChange(explorer, solution, project, { files: [{ path: service.file, text }] }, l10n.t('Updating {0}...', service.name));
          return 'updated';
        }
        throw new Error(l10n.t('{0} cannot be updated: it has no source to update from.', service.name));
      },
      setServices: async ({ id, services }: { id: string; services: string }) => {
        const service = await find(id);
        if (service.kind !== 'grpc' || !grpcServiceTypes.includes(services)) return;
        await applyChange(explorer, solution, project, { items: [{ type: 'Protobuf', include: service.details.include, metadata: { GrpcServices: services } }] });
        if (services !== 'None') await addPackages(explorer, solution, project, grpcPackages(services));
      },
      remove: async ({ id, deleteFile }: { id: string; deleteFile?: boolean }) => {
        const service = await find(id);
        switch (service.kind) {
          case 'openapi':
            return removeOpenApiReference(explorer, solution, project, service.details.include, deleteFile !== false);
          case 'wcf':
            return removeServiceReference(explorer, solution, project, service.name);
          case 'openapi-project':
          case 'grpc': {
            const inside = service.file && !path.relative(directory, service.file).startsWith('..') && fs.existsSync(service.file);
            return applyChange(explorer, solution, project, {
              items: [{ type: service.kind === 'grpc' ? 'Protobuf' : 'OpenApiProjectReference', include: service.details.include, remove: true }],
              deletes: service.kind === 'grpc' && deleteFile && inside ? [service.file!] : []
            }, l10n.t('Removing {0}...', service.name));
          }
          case 'dependency': {
            const files = dependencyFiles(project).filter(file => fs.readFileSync(file, 'utf8').includes(`"${service.name}"`));
            return applyChange(explorer, solution, project, {
              files: files.map(file => ({ path: file, text: setJsonValue(fs.readFileSync(file, 'utf8'), ['dependencies', service.name], undefined) }))
            }, l10n.t('Removing {0}...', service.name));
          }
        }
      },
      open: async ({ id }: { id: string }) => {
        const service = await find(id);
        if (service.file && fs.existsSync(service.file)) await openFile(service.file);
      }
    },
    free: ['add', 'browseProto', 'open']
  });
}
