// MSBuild Structured Log Viewer: read-only designer for *.binlog files. The .NET helper replays the log with MSBuild's
// BinaryLogReplayEventSource, caches the tree (Build > Project > Target > Task > messages) and returns the children
// of a node by pages; the window keeps the expanded nodes and the loaded pages, and sends the visible rows to the page,
// so big logs stay responsive. Details show the message, the project's evaluation (global properties, properties,
// items), the target outputs and the build environment when the log recorded them; search finds nodes by text or code.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { invoke } from '../../core/SolutionParser';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { WindowSpec } from '../../windows/Window';
import { openLocation } from './common';

export interface LogNode {
  id: number;
  kind: string;
  text: string;
  detail: string | null;
  more: boolean;
  duration: number | null;
  file: string | null;
  line: number;
  column: number;
  count: number;
  failed: boolean;
  code: string | null;
  link: number;
  errors: number;
  warnings: number;
}

interface Page { id: number; total: number; skip: number; children: LogNode[] }

export interface LogSummary {
  path: string;
  size: number;
  succeeded: boolean | null;
  errors: number;
  warnings: number;
  projects: number;
  targets: number;
  tasks: number;
  nodes: number;
  start: string | null;
  duration: number | null;
  evaluations: number;
  problem: string | null;
  errorsFolder: number;
  warningsFolder: number;
  evaluationFolder: number;
}

type Pairs = [string, string][];
type Items = { include: string; metadata: Pairs }[];

export interface LogDetails {
  node: LogNode;
  message: string;
  line: number;
  path: { id: number; kind: string; text: string }[];
  globals: Pairs | null;
  evaluationFile: string | null;
  properties: Pairs | null;
  items: { type: string; items: Items }[] | null;
  outputs: Items | null;
  environment: Pairs | null;
}

interface SearchResult { id: number; kind: string; text: string; context: string; failed: boolean }

const PAGE = 500;

function inside(file: string, folder: string): boolean {
  const relative = path.relative(folder, file);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Window spec of the binary log viewer for one file. */
export function binaryLogSpec(explorer: SolutionExplorer, uri: vscode.Uri): WindowSpec<unknown> {
  const file = uri.fsPath;
  // Requests go to the helper of the open solution when the log belongs to it (the parsed log stays in its cache).
  const host = explorer.current && inside(file, path.dirname(explorer.current)) ? explorer.current : file;
  const call = <T>(action: string, data: Record<string, unknown> = {}) => invoke<T>(host, { action, data: { file, ...data } });

  let summary: LogSummary | undefined;
  let failure: string | undefined;
  let opening: Promise<void> | undefined;
  const pages = new Map<number, { total: number; nodes: LogNode[] }>();
  const expanded = new Set<number>();
  let selected: number | undefined;
  let details: LogDetails | undefined;
  let search: { text: string; results: SearchResult[]; total: number } | undefined;

  const store = (page: Page) => {
    const current = pages.get(page.id);
    const nodes = current && page.skip === current.nodes.length ? [...current.nodes, ...page.children] : page.skip === 0 ? page.children : current?.nodes ?? [];
    pages.set(page.id, { total: page.total, nodes });
  };

  const open = () => opening ??= (async () => {
    try {
      const result = await call<{ summary: LogSummary; root: Page }>('binlogOpen', { take: PAGE });
      summary = result.summary;
      pages.clear();
      store(result.root);
      failure = undefined;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  })();

  // Loads the children of `id` (first page, or up to `until`).
  const load = async (id: number, until?: number) => {
    const current = pages.get(id);
    if (current && (until === undefined || current.nodes.some(n => n.id === until))) return;
    store(await call<Page>('binlogChildren', { id, skip: current?.nodes.length ?? 0, take: PAGE, until }));
  };

  // Expands the ancestors of a node and loads the pages that contain it, so it is visible in the tree.
  const reveal = async (trail: { id: number }[]) => {
    let parent = 0;
    for (const step of trail) {
      await load(parent, step.id);
      if (parent !== 0) expanded.add(parent);
      parent = step.id;
    }
  };

  const rows = () => {
    const result: (LogNode & { depth: number; expanded: boolean } | { depth: number; moreOf: number; remaining: number })[] = [];
    const walk = (id: number, depth: number) => {
      const page = pages.get(id);
      if (!page) return;
      for (const node of page.nodes) {
        const open = expanded.has(node.id) && pages.has(node.id);
        result.push({ ...node, depth, expanded: open });
        if (open) walk(node.id, depth + 1);
      }
      if (page.nodes.length < page.total) result.push({ depth, moreOf: id, remaining: page.total - page.nodes.length });
    };
    walk(0, 0);
    return result;
  };

  const select = async (id: number, show: boolean) => {
    const result = await call<LogDetails>('binlogNode', { id });
    selected = id;
    details = result;
    if (show) await reveal(result.path);
  };

  return {
    page: 'binlog',
    strings: {
      title: l10n.t('MSBuild Structured Log'), succeeded: l10n.t('Build succeeded'), failed: l10n.t('Build failed'), incomplete: l10n.t('Incomplete log'),
      errors: l10n.t('Errors'), warnings: l10n.t('Warnings'), projects: l10n.t('Projects'), targets: l10n.t('Targets'), tasks: l10n.t('Tasks'),
      evaluations: l10n.t('Evaluations'), duration: l10n.t('Duration'), started: l10n.t('Started'), nodes: l10n.t('Nodes'),
      tree: l10n.t('Tree'), searchResults: l10n.t('Search Results'), searchPlaceholder: l10n.t('Search the log (text, code, file)'),
      searchCount: l10n.t('{0} results'), searchLimited: l10n.t('{0} results (first {1} shown)'), noResults: l10n.t('No results.'),
      more: l10n.t('Load {0} more...'), message: l10n.t('Message'), properties: l10n.t('Properties'), items: l10n.t('Items'),
      globals: l10n.t('Global Properties'), outputs: l10n.t('Target Outputs'), environment: l10n.t('Environment'),
      location: l10n.t('Location'), kind: l10n.t('Kind'), code: l10n.t('Code'), name: l10n.t('Name'), value: l10n.t('Value'),
      filter: l10n.t('Filter'), evaluation: l10n.t('Evaluation of {0}'), openLocation: l10n.t('Go to Source'), goToOriginal: l10n.t('Show in Tree'),
      selectNode: l10n.t('Select a node to see its details.'), reload: l10n.t('Reload'), expandAll: l10n.t('Expand'), collapse: l10n.t('Collapse'),
      ms: l10n.t('{0} ms'), seconds: l10n.t('{0} s'), problem: l10n.t('The log could not be read completely: {0}'), noEvaluation: l10n.t('The log does not contain the evaluation of this project (build with /bl and MSBuild 17+ to record it).'),
      kind_build: l10n.t('Build'), kind_folder: l10n.t('Folder'), kind_project: l10n.t('Project'), kind_target: l10n.t('Target'), kind_task: l10n.t('Task'),
      kind_message: l10n.t('Message'), kind_command: l10n.t('Command line'), kind_import: l10n.t('Import'), kind_skipped: l10n.t('Skipped'),
      kind_error: l10n.t('Error'), kind_warning: l10n.t('Warning'), kind_parameter: l10n.t('Parameter'), kind_item: l10n.t('Item'),
      kind_metadata: l10n.t('Metadata'), kind_evaluation: l10n.t('Evaluation'), kind_property: l10n.t('Property')
    },
    load: async () => {
      await open();
      return {
        file, name: path.basename(file), summary: summary ?? null, failure: failure ?? null,
        rows: summary ? rows() : [], selected: selected ?? null, details: details ?? null, search: search ?? null
      };
    },
    actions: {
      toggle: async ({ id }: { id: number }) => {
        if (expanded.has(id)) {
          expanded.delete(id);
          return;
        }
        await load(id);
        expanded.add(id);
      },
      expand: async ({ id }: { id: number }) => {
        await load(id);
        expanded.add(id);
      },
      collapse: ({ id }: { id: number }) => { expanded.delete(id); },
      more: async ({ id }: { id: number }) => {
        const current = pages.get(id);
        store(await call<Page>('binlogChildren', { id, skip: current?.nodes.length ?? 0, take: PAGE }));
      },
      select: ({ id, reveal: show }: { id: number; reveal?: boolean }) => select(id, !!show),
      search: async ({ text }: { text: string }) => {
        search = text.trim() ? { text, ...await call<{ results: SearchResult[]; total: number }>('binlogSearch', { text, limit: PAGE }) } : undefined;
      },
      open: ({ file: target, line, column }: { file: string; line?: number; column?: number }) => openLocation(target, line, column),
      reload: async () => {
        opening = undefined;
        expanded.clear();
        selected = undefined;
        details = undefined;
        search = undefined;
        await open();
      }
    },
    free: ['toggle', 'expand', 'collapse', 'more', 'select', 'search', 'open', 'reload']
  };
}
