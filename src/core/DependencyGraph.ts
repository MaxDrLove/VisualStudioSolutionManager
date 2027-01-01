// Dependency graph of a solution (Dependency Graph window, like Visual Studio's Code Map for a solution): projects, the
// projects they reference (also outside the solution), their build dependencies stored in the solution and, optionally,
// their NuGet packages. The layout is layered like Code Map: projects that nothing depends on first, dependencies after
// them (longest path), each layer ordered to reduce crossings (barycenter sweeps). Edges closing a cycle are marked.
import * as path from 'node:path';

/** A project of the solution as the .NET helper's dependencyGraph action reports it. */
export interface GraphProject {
  name: string;
  path: string;
  /** cs, vb, fs, cpp, shared or other (Evaluation.LanguageOf). */
  type: string;
  exists: boolean;
  /** Build dependencies stored in the solution (project paths). */
  dependencies: string[];
  /** ProjectReference items (project paths). */
  references: string[];
  packages: { name: string; version: string | null }[];
  error: string | null;
}

export type GraphNodeKind = 'project' | 'external' | 'package';
export type GraphEdgeKind = 'reference' | 'build' | 'package';

export interface GraphNode {
  id: string;
  label: string;
  kind: GraphNodeKind;
  /** Project language, package version. */
  detail: string;
  path?: string;
  missing?: boolean;
  error?: string;
  /** Layer (0 = nothing depends on it) and position in the layer, then coordinates of the box. */
  layer: number;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  /** The edge closes a dependency cycle (drawn against the layer order). */
  cycle: boolean;
}

export interface GraphLayout {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
  /** Projects of each dependency cycle, by label. */
  cycles: string[][];
}

export interface GraphOptions {
  packages: boolean;
  /** TB: layers from top to bottom; LR: from left to right. */
  direction: 'TB' | 'LR';
}

const key = (file: string) => (process.platform === 'win32' ? file.toLowerCase() : file);

/** Nodes and edges of the graph (without coordinates). */
export function buildGraph(projects: GraphProject[], options: Pick<GraphOptions, 'packages'>): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const node = (id: string, label: string, kind: GraphNodeKind, detail: string, extra: Partial<GraphNode> = {}) => {
    if (!nodes.has(id)) nodes.set(id, { id, label, kind, detail, layer: 0, order: 0, x: 0, y: 0, width: 0, height: 0, ...extra });
    return id;
  };
  const edge = (from: string, to: string, kind: GraphEdgeKind) => {
    if (from === to) return;
    const id = `${from}>${to}`;
    const existing = edges.get(id);
    // A project reference also stored as a build dependency is shown once, as a reference.
    if (!existing || existing.kind === 'build' && kind === 'reference') edges.set(id, { from, to, kind, cycle: false });
  };
  for (const project of projects) {
    node(`p:${key(project.path)}`, project.name, 'project', project.type, {
      path: project.path, missing: !project.exists || undefined, error: project.error ?? undefined
    });
  }
  for (const project of projects) {
    const from = `p:${key(project.path)}`;
    for (const reference of project.references) {
      const id = `p:${key(reference)}`;
      if (!nodes.has(id)) {
        // The last segment with either separator: references can keep the Windows paths of the project file.
        const name = reference.split(/[\\/]/).pop() ?? reference;
        const extension = path.extname(name);
        node(id, name.slice(0, name.length - extension.length), 'external', extension.slice(1), { path: reference });
      }
      edge(from, id, 'reference');
    }
    for (const dependency of project.dependencies) {
      const id = `p:${key(dependency)}`;
      if (nodes.has(id)) edge(from, id, 'build');
    }
    if (!options.packages) continue;
    for (const pkg of project.packages) {
      const id = `n:${pkg.name.toLowerCase()}@${pkg.version ?? ''}`;
      node(id, pkg.name, 'package', pkg.version ?? '');
      edge(from, id, 'package');
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}

/** Width of a node box for its label (approximate text width, clamped). */
export function nodeWidth(label: string, detail: string): number {
  return Math.min(280, Math.max(110, Math.max(label.length * 7.2, detail.length * 6) + 28));
}

/**
 * Marks the edges closing cycles (depth-first back edges, visiting nodes and edges in input order) and returns the
 * cycles they close, as node ids.
 */
export function findCycles(nodes: GraphNode[], edges: GraphEdge[]): string[][] {
  const outgoing = new Map<string, GraphEdge[]>(nodes.map(n => [n.id, []]));
  for (const e of edges) outgoing.get(e.from)?.push(e);
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (id: string) => {
    state.set(id, 1);
    stack.push(id);
    for (const e of outgoing.get(id) ?? []) {
      const next = state.get(e.to);
      if (next === 1) {
        e.cycle = true;
        cycles.push(stack.slice(stack.indexOf(e.to)));
      } else if (next === undefined) visit(e.to);
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);
  return cycles;
}

/** Positions the nodes in layers and returns the drawing size. Mutates and returns the nodes and edges. */
export function layoutGraph(graph: { nodes: GraphNode[]; edges: GraphEdge[] }, direction: GraphOptions['direction']): GraphLayout {
  const { nodes, edges } = graph;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const cycles = findCycles(nodes, edges).map(cycle => cycle.map(id => byId.get(id)!.label));
  const forward = edges.filter(e => !e.cycle);
  const outgoing = new Map<string, string[]>(nodes.map(n => [n.id, []]));
  const incoming = new Map<string, string[]>(nodes.map(n => [n.id, []]));
  for (const e of forward) {
    outgoing.get(e.from)!.push(e.to);
    incoming.get(e.to)!.push(e.from);
  }
  // Layer = longest path from a node nothing depends on; dependencies always sit in a later layer.
  const layer = new Map<string, number>();
  const depth = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    layer.set(id, 0);
    const value = Math.max(0, ...incoming.get(id)!.map(from => depth(from) + 1));
    layer.set(id, value);
    return value;
  };
  for (const n of nodes) n.layer = depth(n.id);
  const layers: GraphNode[][] = [];
  for (const n of [...nodes].sort((a, b) => kindRank(a) - kindRank(b) || a.label.localeCompare(b.label, 'en', { sensitivity: 'base' })))
    (layers[n.layer] ??= []).push(n);
  for (let i = 0; i < layers.length; i++) layers[i] ??= [];
  const renumber = (list: GraphNode[]) => list.forEach((n, index) => { n.order = index; });
  layers.forEach(renumber);
  // Barycenter sweeps: order each layer by the mean position of its neighbors in the previous (then next) layer.
  const barycenter = (n: GraphNode, neighbors: string[]) => {
    const positions = neighbors.map(id => byId.get(id)!.order);
    return positions.length ? positions.reduce((a, b) => a + b, 0) / positions.length : n.order;
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let i = 1; i < layers.length; i++) {
      layers[i].sort((a, b) => barycenter(a, incoming.get(a.id)!) - barycenter(b, incoming.get(b.id)!) || a.order - b.order);
      renumber(layers[i]);
    }
    for (let i = layers.length - 2; i >= 0; i--) {
      layers[i].sort((a, b) => barycenter(a, outgoing.get(a.id)!) - barycenter(b, outgoing.get(b.id)!) || a.order - b.order);
      renumber(layers[i]);
    }
  }
  // Coordinates: layers along the main axis, nodes centered along the cross axis.
  const height = 40;
  const margin = 20;
  const gap = direction === 'TB' ? 24 : 16;
  const layerGap = direction === 'TB' ? 70 : 90;
  for (const n of nodes) {
    n.width = nodeWidth(n.label, n.detail);
    n.height = height;
  }
  const extent = (list: GraphNode[]) => list.reduce((sum, n) => sum + (direction === 'TB' ? n.width : n.height), 0) + gap * Math.max(0, list.length - 1);
  const cross = Math.max(0, ...layers.map(extent));
  let main = margin;
  for (const list of layers) {
    let offset = margin + (cross - extent(list)) / 2;
    const thickness = Math.max(0, ...list.map(n => direction === 'TB' ? n.height : n.width));
    for (const n of list) {
      if (direction === 'TB') {
        n.x = Math.round(offset);
        n.y = main;
        offset += n.width + gap;
      } else {
        n.x = main;
        n.y = Math.round(offset);
        offset += n.height + gap;
      }
    }
    main += thickness + layerGap;
  }
  const size = main - layerGap + margin;
  return {
    nodes, edges, cycles,
    width: Math.round(direction === 'TB' ? cross + 2 * margin : size),
    height: Math.round(direction === 'TB' ? size : cross + 2 * margin)
  };
}

const kindRank = (n: GraphNode) => (n.kind === 'project' ? 0 : n.kind === 'external' ? 1 : 2);

/** The graph as DGML (Visual Studio's Directed Graph Markup Language, opened by Code Map). */
export function toDgml(layout: Pick<GraphLayout, 'nodes' | 'edges'>, title: string, direction: GraphOptions['direction'] = 'TB'): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const category = (kind: string) => kind === 'project' ? 'Project' : kind === 'external' ? 'ExternalProject' : kind === 'package' ? 'Package'
    : kind === 'reference' ? 'ProjectReference' : kind === 'build' ? 'BuildDependency' : 'PackageReference';
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<DirectedGraph Title="${escape(title)}" GraphDirection="${direction === 'LR' ? 'LeftToRight' : 'TopToBottom'}" Layout="Sugiyama" xmlns="http://schemas.microsoft.com/vs/2009/dgml">`,
    '  <Nodes>',
    ...layout.nodes.map(n => `    <Node Id="${escape(n.id)}" Label="${escape(n.label)}" Category="${category(n.kind)}"${n.path ? ` FilePath="${escape(n.path)}"` : ''}${n.kind === 'package' && n.detail ? ` Version="${escape(n.detail)}"` : ''} />`),
    '  </Nodes>',
    '  <Links>',
    ...layout.edges.map(e => `    <Link Source="${escape(e.from)}" Target="${escape(e.to)}" Category="${category(e.kind)}"${e.cycle ? ' Cycle="True"' : ''} />`),
    '  </Links>',
    '  <Categories>',
    '    <Category Id="Project" Background="#FF0E639C" />',
    '    <Category Id="ExternalProject" Background="#FF6C6C6C" />',
    '    <Category Id="Package" Background="#FF004B50" />',
    '    <Category Id="ProjectReference" />',
    '    <Category Id="BuildDependency" StrokeDashArray="4,2" />',
    '    <Category Id="PackageReference" StrokeDashArray="1,2" />',
    '  </Categories>',
    // FilePath is a reference property: Visual Studio's "Go To Reference" opens the project file.
    '  <Properties>',
    '    <Property Id="FilePath" Label="File Path" DataType="System.String" IsReference="True" />',
    '    <Property Id="Version" Label="Version" DataType="System.String" />',
    '    <Property Id="Cycle" Label="Cycle" DataType="System.Boolean" />',
    '  </Properties>',
    '</DirectedGraph>',
    ''
  ];
  return lines.join('\r\n');
}
