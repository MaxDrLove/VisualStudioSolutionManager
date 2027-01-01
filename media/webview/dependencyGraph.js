// Dependency Graph: project and package nodes ("node-<index>", HTML boxes positioned by the extension's layout) over
// an SVG layer of edges (references solid, build dependencies dashed, packages dotted, cycles red). A click or Space
// selects a node and highlights its dependencies and dependents; a double-click or Enter opens the project file.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const SVG = 'http://www.w3.org/2000/svg';
  let selected;
  let query = '';
  let zoom = 1;

  const svg = (tag, attrs = {}, ...children) => {
    const element = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) element.setAttribute(key, String(value));
    for (const child of children) if (child) element.append(child);
    return element;
  };

  // Cubic curve between the facing sides of two boxes (back edges of cycles go against the layer direction).
  function edgePath(from, to, direction) {
    if (direction === 'TB') {
      const down = to.y >= from.y + from.height;
      const x1 = from.x + from.width / 2, y1 = down ? from.y + from.height : from.y;
      const x2 = to.x + to.width / 2, y2 = down ? to.y : to.y + to.height;
      const d = Math.max(24, Math.abs(y2 - y1) / 2) * (down ? 1 : -1);
      return `M ${x1} ${y1} C ${x1} ${y1 + d}, ${x2} ${y2 - d}, ${x2} ${y2}`;
    }
    const right = to.x >= from.x + from.width;
    const x1 = right ? from.x + from.width : from.x, y1 = from.y + from.height / 2;
    const x2 = right ? to.x : to.x + to.width, y2 = to.y + to.height / 2;
    const d = Math.max(24, Math.abs(x2 - x1) / 2) * (right ? 1 : -1);
    return `M ${x1} ${y1} C ${x1 + d} ${y1}, ${x2 - d} ${y2}, ${x2} ${y2}`;
  }

  const kindLabel = node => node.kind === 'package' ? s.package : node.kind === 'external' ? s.external : s.project;
  const edgeLabel = kind => kind === 'build' ? s.build : kind === 'package' ? s.packageReference : s.reference;
  const typeLabel = type => ({ cs: 'C#', vb: 'Visual Basic', fs: 'F#', cpp: 'C++', shared: s.shared, other: '' })[type] ?? type;

  function render(state) {
    const { layout } = state;
    const byId = new Map(layout.nodes.map(n => [n.id, n]));
    if (selected && !byId.has(selected)) selected = undefined;
    const related = new Set(selected ? [selected] : []);
    for (const e of layout.edges) {
      if (e.from === selected) related.add(e.to);
      if (e.to === selected) related.add(e.from);
    }
    const q = query.trim().toLowerCase();
    const dimmed = n => selected && !related.has(n.id) || q && !n.label.toLowerCase().includes(q);
    const open = node => node.path && node.kind !== 'package' ? ui.run('open', { id: node.id }) : undefined;

    const edges = svg('svg', { class: 'graph-edges', width: layout.width, height: layout.height, viewBox: `0 0 ${layout.width} ${layout.height}`, 'aria-hidden': 'true' },
      svg('defs', {},
        svg('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
          svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'arrow' })),
        svg('marker', { id: 'arrow-cycle', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
          svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'arrow cycle' })),
        svg('marker', { id: 'arrow-highlighted', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
          svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'arrow highlighted' }))),
      ...layout.edges.map(e => {
        const from = byId.get(e.from);
        const to = byId.get(e.to);
        if (!from || !to) return null;
        const touches = selected && (e.from === selected || e.to === selected);
        return svg('path', {
          d: edgePath(from, to, state.direction), 'marker-end': e.cycle ? 'url(#arrow-cycle)' : touches ? 'url(#arrow-highlighted)' : 'url(#arrow)',
          class: ['edge', `edge-${e.kind}`, e.cycle && 'cycle', touches && 'highlighted', selected && !touches && 'dimmed'].filter(Boolean).join(' ')
        }, svg('title', {}, document.createTextNode(`${from.label} → ${to.label} (${edgeLabel(e.kind)})`)));
      }));

    const nodes = layout.nodes.map((n, index) => {
      const dependsOn = layout.edges.filter(e => e.from === n.id).map(e => byId.get(e.to).label);
      const usedBy = layout.edges.filter(e => e.to === n.id).map(e => byId.get(e.from).label);
      const tooltip = [n.label, kindLabel(n), n.path || '', n.error || '',
        ui.format(s.dependsOn, dependsOn.join(', ') || s.nothing), ui.format(s.usedBy, usedBy.join(', ') || s.nothing)].filter(Boolean).join('\n');
      const element = h('div', ui.clickable({
        id: `node-${index}`, role: 'button', title: tooltip, 'aria-pressed': String(selected === n.id),
        class: ['graph-node', `node-${n.kind}`, n.missing && 'missing', n.error && 'failed', selected === n.id && 'selected',
          related.has(n.id) && selected !== n.id && 'related', dimmed(n) && 'dimmed'],
        onclick: () => { selected = selected === n.id ? undefined : n.id; ui.draw(); },
        ondblclick: () => open(n)
      }, selected === n.id),
      h('span', { class: 'node-label', text: n.label }),
      h('span', { class: 'node-detail', text: [n.kind === 'package' ? n.detail : typeLabel(n.detail), n.missing ? s.missing : ''].filter(Boolean).join(' ') }));
      element.style.left = `${n.x}px`;
      element.style.top = `${n.y}px`;
      element.style.width = `${n.width}px`;
      element.style.height = `${n.height}px`;
      return element;
    });

    const canvas = h('div', { class: 'graph-canvas', id: 'graph' }, edges, nodes);
    canvas.style.width = `${layout.width}px`;
    canvas.style.height = `${layout.height}px`;
    canvas.style.transform = `scale(${zoom})`;
    const sizer = h('div', { class: 'graph-sizer' }, canvas);
    sizer.style.width = `${Math.ceil(layout.width * zoom)}px`;
    sizer.style.height = `${Math.ceil(layout.height * zoom)}px`;
    const current = selected && byId.get(selected);
    const setZoom = value => { zoom = Math.min(3, Math.max(0.25, Math.round(value * 100) / 100)); ui.draw(); };

    return h('div', { class: 'window dependency-graph' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.title }), h('span', { class: 'subtitle', id: 'subtitle', text: state.subtitle }))),
      ui.toolbar(
        ui.textbox(query, null, { id: 'search', class: 'search', placeholder: s.search, label: s.search, onInput: value => { query = value; ui.draw(); } }),
        ui.checkbox(s.showPackages, state.packages, value => ui.run('options', { packages: value }), { id: 'show-packages' }),
        ui.select([{ value: 'TB', label: s.topToBottom }, { value: 'LR', label: s.leftToRight }], state.direction,
          value => ui.run('options', { direction: value }), { id: 'direction', label: s.direction, title: s.direction }),
        h('span', { class: 'spacer' }),
        ui.button('−', () => setZoom(zoom / 1.25), { id: 'zoom-out', title: s.zoomOut, class: 'small' }),
        h('span', { class: 'zoom', id: 'zoom', text: `${Math.round(zoom * 100)} %` }),
        ui.button('+', () => setZoom(zoom * 1.25), { id: 'zoom-in', title: s.zoomIn, class: 'small' }),
        ui.button('1:1', () => setZoom(1), { id: 'zoom-reset', title: s.zoomReset, class: 'small' }),
        ui.button(s.open, () => current && open(current), { id: 'open', disabled: !current || !current.path || current.kind === 'package' }),
        ui.button(s.export, () => ui.run('export'), { id: 'export' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      layout.cycles.length ? h('div', { class: 'graph-info error-text', id: 'cycles', text: ui.format(s.cycles, layout.cycles.map(c => c.join(' → ')).join(' | ')) }) : null,
      state.errors.length ? h('div', { class: 'graph-info hint', id: 'errors', text: ui.format(s.errors, state.errors.join(' | ')) }) : null,
      h('div', { class: 'body' }, h('div', { class: 'content' },
        layout.nodes.length ? h('div', { class: 'scroll graph-viewport', id: 'viewport' }, sizer) : h('div', { class: 'empty', text: s.empty }))),
      ui.footer(h('span', { class: 'hint', id: 'details', text: current
        ? `${current.label} — ${kindLabel(current)}${current.path ? ` — ${current.path}` : ''}`
        : s.hint }),
      ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
