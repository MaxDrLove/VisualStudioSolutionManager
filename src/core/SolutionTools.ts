// Pure helpers of the "solution" feature area (src/features/solution): moves between solution folders, solution
// filter selections, the Edit Solution Filter tree, solution item and web site item templates, secondary views.
import * as path from 'node:path';
import type { FolderInfo, ProjectInfo, Settings } from './SolutionParser';
import { l10n } from './l10n';

const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ===== Moves between solution folders =====
/** What is moved: a project (project file), a solution folder (its path, e.g. "/A/B/") or a solution item (file + folder). */
export interface MoveSource {
  kind: string;
  /** Solution folder path of a solutionFolder, or folder containing a solutionFile. */
  folder?: string;
  file?: string;
  project?: string;
  /** Solution folder containing a project (null at the solution root). */
  parent?: string | null;
}

export interface MovePlan {
  projects: string[];
  folders: string[];
  items: { folder: string; file: string }[];
  /** Destination solution folder; null is the solution root (solution items then go to "Solution Items"). */
  destination: string | null;
}

/** Solution-level nodes move within the solution file; files and project folders move on disk. */
export const solutionLevel = (kind: string) => ['project', 'unloaded', 'solutionFolder', 'solutionFile'].includes(kind);

/**
 * Destination folder of a drop or paste onto `target`: the solution root, a solution folder, or the folder containing
 * the target project or solution item. Undefined when the target cannot receive solution-level nodes.
 */
export function moveDestination(target: MoveSource): string | null | undefined {
  switch (target.kind) {
    case 'solution': return null;
    case 'solutionFolder': return target.folder ?? null;
    case 'project': case 'unloaded': return target.parent ?? null;
    case 'solutionFile': return target.folder ?? null;
    default: return undefined;
  }
}

/**
 * Builds the solution.move request: nodes inside a selected folder move with it and are skipped; moving a folder
 * into itself or one of its subfolders is refused.
 */
export function planMove(sources: MoveSource[], destination: string | null): MovePlan {
  const folders = Array.from(new Set(sources.filter(s => s.kind === 'solutionFolder' && s.folder).map(s => s.folder!)));
  const inside = (folder: string | null | undefined, ancestor: string) => !!folder && folder.toLowerCase().startsWith(ancestor.toLowerCase());
  const top = folders.filter(f => !folders.some(other => other !== f && inside(f, other)));
  if (destination && top.some(f => inside(destination, f))) throw new Error(l10n.t('A folder cannot be moved into itself.'));
  const moved = (folder: string | null | undefined) => top.some(f => inside(folder, f));
  const projects: string[] = [];
  for (const source of sources)
    if ((source.kind === 'project' || source.kind === 'unloaded') && source.project && !moved(source.parent) &&
      !projects.some(p => same(p, source.project))) projects.push(source.project);
  const items: { folder: string; file: string }[] = [];
  for (const source of sources)
    if (source.kind === 'solutionFile' && source.file && source.folder && !moved(source.folder) &&
      !items.some(i => same(i.file, source.file) && i.folder === source.folder)) items.push({ folder: source.folder, file: source.file });
  if (!top.length && !projects.length && !items.length) throw new Error(l10n.t('Nothing to move.'));
  return { projects, folders: top, items, destination };
}

// ===== Solution filters =====
/** A project is loaded unless the user unloaded it or it is outside the filter and was not loaded on top of it. */
export function isLoaded(settings: Settings, project: Pick<ProjectInfo, 'path' | 'filtered'>): boolean {
  return !settings.unloaded?.some(p => same(p, project.path)) && (project.filtered || !!settings.loaded?.some(p => same(p, project.path)));
}

/** Settings where `projects` are loaded (removed from the unloaded list, added on top of the filter when outside it). */
export function withLoaded(settings: Settings, all: Pick<ProjectInfo, 'path' | 'filtered'>[], projects: string[]): Settings {
  let unloaded = [...settings.unloaded ?? []];
  let loaded = [...settings.loaded ?? []];
  for (const file of projects) {
    const project = all.find(p => same(p.path, file));
    if (!project) continue;
    unloaded = unloaded.filter(p => !same(p, project.path));
    loaded = loaded.filter(p => !same(p, project.path));
    if (!project.filtered) loaded.push(project.path);
  }
  return { ...settings, unloaded, loaded };
}

/** Node of the Edit Solution Filter tree: solution folders (with their content) and projects. */
export interface FilterNode {
  kind: 'folder' | 'project';
  name: string;
  /** Solution folder path, or project file. */
  path: string;
  description?: string;
  children?: FilterNode[];
}

/** Projects grouped by solution folder like Solution Explorer: folders first, then projects, sorted by name. */
export function filterTree(folders: Pick<FolderInfo, 'name' | 'path' | 'parent'>[], projects: Pick<ProjectInfo, 'name' | 'path' | 'folder'>[],
  directory?: string): FilterNode[] {
  const roots: FilterNode[] = [];
  const nodes = new Map<string, FilterNode>();
  for (const folder of folders) nodes.set(folder.path, { kind: 'folder', name: folder.name, path: folder.path, children: [] });
  const childrenOf = (folder: string | null) => folder && nodes.has(folder) ? nodes.get(folder)!.children! : roots;
  for (const folder of folders) childrenOf(folder.parent).push(nodes.get(folder.path)!);
  for (const project of projects)
    childrenOf(project.folder).push({ kind: 'project', name: project.name, path: project.path,
      description: directory ? path.relative(directory, project.path) : undefined });
  const prune = (list: FilterNode[]): FilterNode[] => list
    .filter(node => node.kind === 'project' || (node.children = prune(node.children!)).length > 0)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'folder' ? -1 : 1) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return prune(roots);
}

/** Project files under a filter tree node. */
export function projectsUnder(node: FilterNode): string[] {
  return node.kind === 'project' ? [node.path] : (node.children ?? []).flatMap(projectsUnder);
}

// ===== New items =====
/** "Add New Item" template of a solution item or a web site file. */
export interface FileTemplate {
  label: string;
  description: string;
  /** Default file name: fixed (e.g. ".editorconfig") or baseName + "1" + extension. */
  fixedName?: string;
  baseName: string;
  extension: string;
  content(name: string): string;
  /** Second file created next to the first one (code-behind of a Web Form). */
  companion?: { extension: string; content(name: string): string };
  /** Sub folder of the web site where Visual Studio puts this kind of item (classes go to App_Code). */
  folder?: string;
}

export const defaultFileName = (template: FileTemplate) => template.fixedName ?? `${template.baseName}1${template.extension}`;

const text: FileTemplate[] = [
  { label: l10n.t('Text File'), description: '.txt', baseName: 'Text', extension: '.txt', content: () => '' },
  { label: l10n.t('JSON File'), description: '.json', baseName: 'JSON', extension: '.json', content: () => '{\n}\n' },
  { label: l10n.t('XML File'), description: '.xml', baseName: 'XML', extension: '.xml', content: () => '<?xml version="1.0" encoding="utf-8"?>\n<root />\n' }
];

/** Templates of "New Item..." on the solution and solution folders (files shared by the whole solution). */
export function solutionItemTemplates(): FileTemplate[] {
  return [
    { label: l10n.t('editorconfig File (default)'), description: '.editorconfig', fixedName: '.editorconfig', baseName: '', extension: '',
      content: () => 'root = true\n\n[*]\nindent_style = space\nindent_size = 4\ninsert_final_newline = true\ntrim_trailing_whitespace = true\n\n[*.{xml,csproj,vbproj,fsproj,vcxproj,props,targets,json,yml}]\nindent_size = 2\n' },
    { label: l10n.t('MSBuild Directory.Build.props'), description: 'Directory.Build.props', fixedName: 'Directory.Build.props', baseName: '', extension: '',
      content: () => '<Project>\n  <PropertyGroup>\n  </PropertyGroup>\n</Project>\n' },
    { label: l10n.t('MSBuild Directory.Build.targets'), description: 'Directory.Build.targets', fixedName: 'Directory.Build.targets', baseName: '', extension: '',
      content: () => '<Project>\n</Project>\n' },
    { label: l10n.t('NuGet Central Package Management'), description: 'Directory.Packages.props', fixedName: 'Directory.Packages.props', baseName: '', extension: '',
      content: () => '<Project>\n  <PropertyGroup>\n    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>\n  </PropertyGroup>\n  <ItemGroup>\n  </ItemGroup>\n</Project>\n' },
    { label: l10n.t('NuGet Configuration File'), description: 'nuget.config', fixedName: 'nuget.config', baseName: '', extension: '',
      content: () => '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />\n  </packageSources>\n</configuration>\n' },
    ...text,
    { label: l10n.t('Markdown File'), description: '.md', baseName: 'Markdown', extension: '.md', content: name => `# ${name}\n` }
  ];
}

/** Templates of "New Item..." in a web site project (ASP.NET Web Site items, C#). */
export function websiteItemTemplates(): FileTemplate[] {
  return [
    { label: l10n.t('Web Form'), description: '.aspx', baseName: 'WebForm', extension: '.aspx',
      content: name => `<%@ Page Language="C#" AutoEventWireup="true" CodeFile="${name}.aspx.cs" Inherits="${identifier(name)}" %>\n\n<!DOCTYPE html>\n\n<html xmlns="http://www.w3.org/1999/xhtml">\n<head runat="server">\n    <title></title>\n</head>\n<body>\n    <form id="form1" runat="server">\n        <div>\n        </div>\n    </form>\n</body>\n</html>\n`,
      companion: { extension: '.aspx.cs',
        content: name => `using System;\nusing System.Web.UI;\n\npublic partial class ${identifier(name)} : Page\n{\n    protected void Page_Load(object sender, EventArgs e)\n    {\n\n    }\n}\n` } },
    { label: l10n.t('HTML Page'), description: '.html', baseName: 'HTMLPage', extension: '.html',
      content: () => '<!DOCTYPE html>\n<html>\n<head>\n    <meta charset="utf-8" />\n    <title></title>\n</head>\n<body>\n\n</body>\n</html>\n' },
    { label: l10n.t('Style Sheet'), description: '.css', baseName: 'StyleSheet', extension: '.css', content: () => 'body {\n}\n' },
    { label: l10n.t('JavaScript File'), description: '.js', baseName: 'JavaScript', extension: '.js', content: () => '' },
    { label: l10n.t('Class'), description: 'C# (App_Code)', baseName: 'Class', extension: '.cs', folder: 'App_Code',
      content: name => `using System;\n\npublic class ${identifier(name)}\n{\n    public ${identifier(name)}()\n    {\n    }\n}\n` },
    { label: l10n.t('Web Configuration File'), description: 'Web.config', fixedName: 'Web.config', baseName: '', extension: '',
      content: () => '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <system.web>\n    <compilation debug="true" targetFramework="4.8" />\n    <httpRuntime targetFramework="4.8" />\n  </system.web>\n</configuration>\n' },
    ...text
  ];
}

function identifier(name: string): string {
  const value = name.replace(/[^\p{L}\p{N}_]/gu, '_');
  return /^\p{N}/u.test(value) ? `_${value}` : value || '_';
}

// ===== Solution Explorer views =====
/** Node a secondary Solution Explorer view is scoped to. */
export interface ViewScope {
  solution: string;
  kind: 'solution' | 'solutionFolder' | 'project' | 'folder';
  name: string;
  /** Solution folder path (solutionFolder). */
  folder?: string;
  /** Project file (project and folder). */
  project?: string;
  /** Logical path of a project folder. */
  logical?: string;
  showAll?: boolean;
}

export const viewCount = 3;

/** First free slot (1..viewCount) for a new view, or undefined when all are used. */
export function freeSlot(used: Iterable<number>): number | undefined {
  const taken = new Set(used);
  for (let slot = 1; slot <= viewCount; slot++) if (!taken.has(slot)) return slot;
  return undefined;
}
