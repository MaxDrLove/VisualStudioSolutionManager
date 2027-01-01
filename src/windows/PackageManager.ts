// NuGet Package Manager and vcpkg windows, like Visual Studio's "NuGet Package Manager" (project or solution) and the
// vcpkg manifest editor. Pages only render the state built here; every edit goes through the dotnet CLI (`cli` from
// managers.ts: approval, unsaved-file check, progress, Packages output, refresh) or the vcpkg manifest functions.
// Network operations (search, versions, updates, audit) are `free` actions so they do not hold the explorer lock.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  addPackage, addPort, createManifest, findVcpkg, ListedPackage, listPackages, PackageResult, packageVersions, Port, portName,
  readManifest, removePackage, removePort, searchPackages, searchPorts
} from '../core/Packages';
import { packagesConfigFile } from '../core/ProjectTypes';
import { applyEdit, checkSaved, errorText } from '../ui';
import { isUnloaded, same, SolutionExplorer } from '../views/SolutionExplorer';
import { Window } from './Window';
import { l10n } from '../core/l10n';

/** Runs a dotnet CLI package operation on an approved project and logs it to the Packages output (managers.ts). */
export type PackageCli = (project: string, title: string, work: () => Promise<string>) => Promise<boolean>;

export interface PackageManagerOptions {
  solution: string;
  /** Project to manage; undefined manages the packages of every .NET project in the solution. */
  project?: string;
  cli: PackageCli;
  output: vscode.OutputChannel;
}

interface Installed { project: string; version: string }
interface Update { project: string; current: string; latest: string }
interface Vulnerable { project: string; id: string; version: string; transitive: boolean }

const projectName = (file: string) => path.basename(file, path.extname(file));
const lower = (value: string) => value.toLowerCase();

// Groups entries by package id (case-insensitive), keeping the first spelling of the id.
function byId<T>(entries: (T & { id: string })[]): { id: string; entries: T[] }[] {
  const map = new Map<string, { id: string; entries: T[] }>();
  for (const entry of entries) {
    const known = map.get(lower(entry.id));
    if (known) known.entries.push(entry);
    else map.set(lower(entry.id), { id: entry.id, entries: [entry] });
  }
  return Array.from(map.values()).sort((a, b) => a.id.localeCompare(b.id, 'en', { sensitivity: 'base' }));
}

export async function openPackageManager(explorer: SolutionExplorer, options: PackageManagerOptions): Promise<Window | undefined> {
  const { solution, project, cli, output } = options;
  const key = `nuget:${lower(project ?? solution)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (project && !await explorer.approve(project)) return undefined;
  const cwd = path.dirname(project ?? solution);

  // Data kept by the extension across reloads: search results, update list and audit summary.
  let browse: { term: string; prerelease: boolean; results: PackageResult[]; error?: string } | undefined;
  let updates: { status: 'loading' | 'loaded'; items: (Update & { id: string })[]; errors: string[] } | undefined;
  let audit: { status: 'checking' | 'done'; items: Vulnerable[]; error?: string } | undefined;
  // Solution mode: packages listed by `dotnet list package`, cached until the project or its assets file changes.
  const listed = new Map<string, { stamp: string; packages: (Installed & { id: string })[] }>();

  const projects = async () => {
    if (project) return [{ path: project, name: projectName(project) }];
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    // packages.config projects are left out: the dotnet CLI cannot manage them until they are migrated.
    return info.projects.filter(p => p.exists && /\.(cs|vb|fs)proj$/i.test(p.path) && !isUnloaded(settings, p) && !packagesConfigFile(p.path))
      .map(p => ({ path: p.path, name: p.name }));
  };
  const fromEvaluation = async (file: string) => (await explorer.evaluation(solution, file)).references
    .filter(r => r.kind === 'PackageReference' && !r.implicit).map(r => ({ id: r.name, project: file, version: r.version ?? '' }));
  const stamp = (file: string) => [file, path.join(path.dirname(file), 'obj', 'project.assets.json')]
    .map(f => fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0).join('|');
  // Top-level packages of a project; projects that cannot be listed (not restored) fall back to their evaluation.
  const solutionPackages = async (file: string) => {
    const current = stamp(file);
    const cached = listed.get(lower(file));
    if (cached?.stamp === current) return cached.packages;
    let packages: (Installed & { id: string })[];
    try {
      if (!await explorer.approve(file)) throw new Error(l10n.t('Operation cancelled.'));
      const list = (await listPackages(file)).filter(p => !p.transitive);
      // A multi-targeted project lists a package once per framework.
      packages = byId(list).map(group => ({ id: group.id, project: file, version: group.entries[0].requested ?? group.entries[0].resolved ?? '' }));
    } catch {
      packages = await fromEvaluation(file);
    }
    listed.set(lower(file), { stamp: current, packages });
    return packages;
  };

  const load = async () => {
    const list = await projects();
    const entries = (await Promise.all(list.map(p => project ? fromEvaluation(p.path) : solutionPackages(p.path)))).flat();
    const installed = byId(entries);
    const consolidate = project ? [] : installed.filter(group => new Set(group.entries.map(e => lower(e.version))).size > 1)
      .map(group => group.id);
    return {
      mode: project ? 'project' : 'solution',
      name: project ? projectName(project) : path.basename(solution),
      projects: list,
      installed,
      consolidate,
      browse: browse ?? null,
      updates: updates ? { status: updates.status, items: byId(updates.items), errors: updates.errors } : null,
      vulnerabilities: audit ? { status: audit.status, items: audit.items, error: audit.error ?? null } : null
    };
  };

  // Lists packages of every managed project; in solution mode a project that fails is reported and skipped.
  const listAll = async (settings: Parameters<typeof listPackages>[1]) => {
    const list = await projects();
    for (const p of list) if (!await explorer.approve(p.path)) throw new Error(l10n.t('Operation cancelled.'));
    const errors: string[] = [];
    const results = await Promise.all(list.map(p => listPackages(p.path, settings).catch(error => {
      errors.push(`${p.name}: ${errorText(error)}`);
      return [] as ListedPackage[];
    })));
    return { packages: results.flat(), errors };
  };

  // Installs (or updates to) a version in each project once; the cached update and audit entries become stale.
  const install = async (id: string, version: string, targets: string[], verb: 'install' | 'update') => {
    const done = new Set<string>();
    for (const target of targets) {
      if (done.has(lower(target))) continue;
      done.add(lower(target));
      const title = verb === 'update' ? l10n.t('Updating {0} to {1}...', id, version) : l10n.t('Installing {0} {1}...', id, version);
      if (!await cli(target, project ? title : `${title} (${projectName(target)})`, () => addPackage(target, id, version)))
        throw new Error(l10n.t('Operation cancelled.'));
      forget(target, id);
    }
  };
  const forget = (target: string, id: string) => {
    if (updates) updates.items = updates.items.filter(u => !(same(u.project, target) && lower(u.id) === lower(id)));
    listed.delete(lower(target));
  };

  const window = Window.open(key, project ? l10n.t('NuGet: {0}', projectName(project)) : l10n.t('NuGet - Solution'), explorer, {
    page: 'nuget',
    strings: {
      browse: l10n.t('Browse'), installed: l10n.t('Installed'), updates: l10n.t('Updates'), consolidate: l10n.t('Consolidate'),
      searchPlaceholder: l10n.t('Search (Enter)'), refresh: l10n.t('Refresh'), prerelease: l10n.t('Include prerelease'),
      vulnerabilities: l10n.t('Vulnerabilities'), projectTitle: l10n.t('NuGet Package Manager: {0}', '{0}'),
      solutionTitle: l10n.t('Manage Packages for Solution'), install: l10n.t('Install'), update: l10n.t('Update'), uninstall: l10n.t('Uninstall'),
      version: l10n.t('Version:'), installedVersion: l10n.t('Installed:'), latest: l10n.t('Latest stable {0}', '{0}'),
      latestLabel: l10n.t('Latest'), description: l10n.t('Description'), downloads: l10n.t('Downloads:'), source: l10n.t('Source:'),
      downloadsCount: l10n.t('{0} downloads', '{0}'), projectColumn: l10n.t('Project'), versionColumn: l10n.t('Version'),
      notInstalled: l10n.t('not installed'), searchHint: l10n.t('Type a search term and press Enter to search the package sources.'),
      searching: l10n.t('Searching for "{0}"...', '{0}'), noResults: l10n.t('No packages found.'), noInstalled: l10n.t('No packages installed.'),
      checkingUpdates: l10n.t('Checking for updates...'), upToDate: l10n.t('All packages are up to date.'),
      consolidated: l10n.t('All versions are already consolidated.'), loadingVersions: l10n.t('Loading versions of {0}...', '{0}'),
      vulnerable: l10n.t('vulnerable'), updateAvailable: l10n.t('update available'), selectAll: l10n.t('Select all packages'),
      updateSelected: l10n.t('Update'), auditing: l10n.t('Auditing vulnerabilities...'), vulnerableCount: l10n.t('{0} vulnerable package(s).', '{0}'),
      noVulnerabilities: l10n.t('No known vulnerabilities.'), transitive: l10n.t('(transitive)'),
      confirmUninstall: l10n.t('Uninstall {0}?', '{0}'), selectPackage: l10n.t('Select a package to see its details.'),
      noProjectSelected: l10n.t('Select at least one project.'), multipleVersions: l10n.t('Versions: {0}', '{0}'),
      seeOutput: l10n.t('See the {0} output for details.', 'MS — Packages'), versionsError: l10n.t('Versions could not be loaded: {0}', '{0}'),
      settings: l10n.t('NuGet Package Manager Settings')
    },
    load,
    actions: {
      search: async ({ term, prerelease }: { term: string; prerelease: boolean }) => {
        const text = (term ?? '').trim();
        if (!text) {
          browse = undefined;
          return 0;
        }
        browse = { term: text, prerelease: !!prerelease, results: [] };
        try {
          browse.results = await searchPackages(text, cwd, !!prerelease);
        } catch (error) {
          browse.error = errorText(error);
        }
        return browse.results.length;
      },
      // Versions of a package, newest first; errors (offline, unknown package) are returned instead of thrown.
      versions: async ({ id, prerelease }: { id: string; prerelease: boolean }) => {
        try {
          return { versions: await packageVersions(id, cwd, !!prerelease) };
        } catch (error) {
          return { versions: [], error: errorText(error) };
        }
      },
      updates: async () => {
        updates = { status: 'loading', items: [], errors: [] };
        void window?.reload();
        const { packages, errors } = await listAll({ outdated: true });
        updates = {
          status: 'loaded', errors,
          items: packages.filter(p => !p.transitive && p.latest && p.requested !== p.latest)
            .map(p => ({ id: p.id, project: p.project, current: p.requested ?? p.resolved ?? '', latest: p.latest! }))
            // Multi-targeted projects list the package once per framework.
            .filter((u, index, all) => all.findIndex(o => same(o.project, u.project) && lower(o.id) === lower(u.id)) === index)
        };
        return updates.items.length;
      },
      // Same audit as the quick pick: written to the Packages output, summarized in the window.
      vulnerabilities: async () => {
        audit = { status: 'checking', items: [] };
        void window?.reload();
        const { packages, errors } = await listAll({ vulnerable: true, transitive: true });
        const vulnerable = packages.filter(p => p.vulnerable);
        output.appendLine(l10n.t('Vulnerabilities — {0}', project ?? solution));
        for (const p of vulnerable)
          output.appendLine(`  ${project ? '' : `${path.basename(p.project)}: `}${p.transitive ? `${l10n.t('(transitive)')} ` : ''}${p.id} ${p.resolved}${project ? ` [${p.framework}]` : ''}`);
        for (const error of errors) output.appendLine(`  ${error}`);
        output.show(true);
        audit = {
          status: 'done', error: errors.length ? errors.join('\n') : undefined,
          items: vulnerable.map(p => ({ project: p.project, id: p.id, version: p.resolved ?? '', transitive: p.transitive }))
            .filter((v, index, all) => all.findIndex(o => same(o.project, v.project) && lower(o.id) === lower(v.id) && o.version === v.version) === index)
        };
        return audit.items.length;
      },
      install: ({ id, version, projects: targets }: { id: string; version: string; projects: string[] }) =>
        install(id, version, project ? [project] : targets ?? [], 'install'),
      update: ({ id, version, projects: targets }: { id: string; version: string; projects: string[] }) =>
        install(id, version, project ? [project] : targets ?? [], 'update'),
      // Updates tab: each selected package to its latest version.
      updateAll: async ({ items }: { items: { id: string; project: string; version: string }[] }) => {
        for (const item of items ?? []) await install(item.id, item.version, [item.project], 'update');
      },
      uninstall: async ({ id, projects: targets }: { id: string; projects: string[] }) => {
        const done = new Set<string>();
        for (const target of project ? [project] : targets ?? []) {
          if (done.has(lower(target))) continue;
          done.add(lower(target));
          const title = l10n.t('Uninstalling {0}...', id);
          if (!await cli(target, project ? title : `${title} (${projectName(target)})`, () => removePackage(target, id)))
            throw new Error(l10n.t('Operation cancelled.'));
          forget(target, id);
        }
      },
      refresh: () => {
        listed.clear();
        explorer.refresh();
      },
      // Gear button, like Visual Studio's: Options > NuGet Package Manager (package sources, mapping, audit).
      settings: async () => {
        await vscode.commands.executeCommand('ms.nugetSettings', { solution });
      }
    },
    free: ['search', 'versions', 'updates', 'vulnerabilities', 'refresh', 'settings']
  });
  return window;
}

export async function openVcpkgManager(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `vcpkg:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  if (!await explorer.approve(project)) return undefined;
  const name = projectName(project);
  const tool = findVcpkg();
  let browse: { term: string; results: Port[]; error?: string } | undefined;
  // The first search can last minutes (registry download): a new search, or an emptied search box, stops it.
  let searching: AbortController | undefined;
  const manifestOf = async () => (await explorer.evaluation(solution, project)).vcpkg ?? path.join(path.dirname(project), 'vcpkg.json');

  const load = async () => {
    const evaluation = await explorer.evaluation(solution, project);
    const manifest = evaluation.vcpkg ?? path.join(path.dirname(project), 'vcpkg.json');
    const exists = fs.existsSync(manifest);
    const ports = exists ? (readManifest(manifest).dependencies ?? []).map(entry => ({
      name: portName(entry),
      features: typeof entry === 'string' ? [] : Array.isArray(entry.features) ? entry.features.map(f => typeof f === 'string' ? f : String((f as { name?: string }).name ?? f)) : []
    })) : [];
    return {
      name, project, manifest, exists, ports, tool: tool ?? null,
      enabled: evaluation.properties.VcpkgEnableManifest?.toLowerCase() === 'true',
      browse: browse ?? null
    };
  };

  return Window.open(key, l10n.t('vcpkg: {0}', name), explorer, {
    page: 'vcpkg',
    strings: {
      installed: l10n.t('Installed'), browse: l10n.t('Browse'), add: l10n.t('Add'), addPort: l10n.t('Add port...'), remove: l10n.t('Remove'),
      useManifest: l10n.t('Use vcpkg manifest'), openManifest: l10n.t('Open {0}', 'vcpkg.json'), manifest: l10n.t('Manifest:'),
      noManifest: l10n.t('No manifest yet: it is created when the first port is added.'), ports: l10n.t('Ports ({0})', '{0}'),
      noPorts: l10n.t('No ports in the manifest.'), searchPlaceholder: l10n.t('Search vcpkg ports'), searching: l10n.t('vcpkg search {0}...', '{0}'),
      firstSearch: l10n.t('The first search downloads the vcpkg registry and can take several minutes.'),
      noResults: l10n.t('No ports found.'), searchHint: l10n.t('Type a search term and press Enter to search the vcpkg ports.'),
      portName: l10n.t('vcpkg port name'), portPlaceholder: l10n.t('{0} or {1}', 'fmt', 'fmt[feature]'), features: l10n.t('Features (optional)'),
      featuresPlaceholder: l10n.t('feature1,feature2'), invalidPort: l10n.t('Invalid vcpkg port name: {0}', '{0}'),
      confirmRemove: l10n.t('Remove port {0}?', '{0}'), notFound: l10n.t('vcpkg was not found.'),
      notFoundReason: l10n.t('Set VCPKG_ROOT, add vcpkg to PATH or install the vcpkg component of Visual Studio to search ports. Ports can still be added by name: the manifest is updated and the ports are installed at build time.'),
      tool: l10n.t('vcpkg: {0}', '{0}'), version: l10n.t('Version:'), installedTag: l10n.t('installed'), featuresLabel: l10n.t('Features: {0}', '{0}'),
      selectPort: l10n.t('Select a port to see its details.'), refresh: l10n.t('Refresh'),
      manifestHint: l10n.t('MSBuild installs the manifest ports when the project builds (VcpkgEnableManifest).')
    },
    load,
    actions: {
      search: async ({ term }: { term: string }) => {
        const text = (term ?? '').trim();
        searching?.abort();
        if (!text || !tool) {
          browse = undefined;
          return 0;
        }
        const current = searching = new AbortController();
        browse = { term: text, results: [] };
        try {
          const results = await searchPorts(tool, text, path.dirname(project), current.signal);
          if (current.signal.aborted) return 0;
          browse.results = results;
        } catch (error) {
          if (current.signal.aborted) return 0;
          browse.error = errorText(error);
        }
        return browse.results.length;
      },
      // Port "name" or "name[feature1,feature2]", validated by addPort; the manifest is created first when missing.
      add: async ({ port }: { port: string }) => {
        const manifest = await manifestOf();
        if (!fs.existsSync(manifest)) {
          if (!await explorer.approve(project)) throw new Error(l10n.t('Operation cancelled.'));
          await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: l10n.t('Creating vcpkg manifest...') },
            () => createManifest(tool, path.dirname(manifest), name));
        }
        checkSaved([manifest]);
        addPort(manifest, (port ?? '').trim(), name);
        explorer.refresh();
      },
      remove: async ({ port }: { port: string }) => {
        const manifest = await manifestOf();
        checkSaved([manifest]);
        removePort(manifest, port);
        explorer.refresh();
      },
      enable: async ({ value }: { value: boolean }) => {
        const result = await applyEdit(explorer, solution, { action: 'setProperty', project, property: 'VcpkgEnableManifest', value: value ? 'true' : undefined });
        if (!result) throw new Error(l10n.t('Operation cancelled.'));
      },
      openManifest: async () => {
        await vscode.window.showTextDocument(vscode.Uri.file(await manifestOf()));
      },
      refresh: () => explorer.refresh()
    },
    free: ['search', 'openManifest', 'refresh']
  });
}
