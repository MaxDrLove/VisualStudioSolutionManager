// Edit Solution Filter: the solution's projects grouped by solution folder with check boxes (a folder checks or clears
// all its projects), Select All / Select None, Add Dependencies (checks the projects the checked ones depend on),
// Save (into the open .slnf), Save As... (a new .slnf) and Close.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const key = file => file.toLowerCase();
  // Checked projects (lowercased paths), kept across reloads; undefined until the first render.
  let checked;
  // Result of the last Add Dependencies, shown under the list until the selection changes.
  let notice = '';

  const projectsUnder = node => node.kind === 'project' ? [node.path] : node.children.flatMap(projectsUnder);
  const selection = state => state.projects.filter(p => checked.has(key(p.path))).map(p => p.path);

  async function addDependencies(state) {
    const result = await ui.run('dependencies', { projects: selection(state) });
    if (!result) return;
    const before = checked.size;
    for (const file of result.value) if (state.projects.some(p => key(p.path) === key(file))) checked.add(key(file));
    notice = ui.format(s.added, checked.size - before);
    ui.draw();
  }

  function row(node, depth) {
    const files = projectsUnder(node).map(key);
    const count = files.filter(file => checked.has(file)).length;
    const box = ui.checkbox(node.name, count > 0 && count === files.length, value => {
      for (const file of files) {
        if (value) checked.add(file);
        else checked.delete(file);
      }
      notice = '';
      ui.draw();
    }, { id: node.id, class: 'filter-check' });
    const input = box.querySelector('input');
    if (input) input.indeterminate = count > 0 && count < files.length;
    return h('div', { class: ['filter-row', `depth-${Math.min(depth, 12)}`, node.kind === 'folder' ? 'filter-folder' : 'filter-project'] },
      box, node.description ? h('span', { class: 'hint filter-path', text: node.description }) : null);
  }

  function rows(nodes, depth) {
    return nodes.flatMap(node => [row(node, depth), ...node.kind === 'folder' ? rows(node.children, depth + 1) : []]);
  }

  function render(state) {
    if (!checked) checked = new Set(state.loaded.map(key));
    for (const file of [...checked]) if (!state.projects.some(p => key(p.path) === file)) checked.delete(file);
    const count = selection(state).length;
    const all = value => {
      checked = new Set(value ? state.projects.map(p => key(p.path)) : []);
      notice = '';
      ui.draw();
    };
    return h('div', { class: 'window' },
      h('div', { class: 'body solution-filter' },
        h('div', { class: 'content padded' },
          h('div', { class: 'hint', id: 'source', text: state.filter ? ui.format(s.filter, state.filter) : ui.format(s.solution, state.name) }),
          state.filter ? null : h('div', { class: 'hint', id: 'no-filter', text: s.noFilter }),
          h('div', { class: 'section-title', text: s.check }),
          h('div', { class: 'scroll filter-tree', id: 'projects' },
            state.projects.length ? rows(state.tree, 0) : h('div', { class: 'hint', text: s.noProjects })),
          notice ? h('div', { class: 'hint', id: 'notice', role: 'status', text: notice }) : null),
        h('div', { class: 'side-buttons' },
          ui.button(s.selectAll, () => all(true), { id: 'select-all' }),
          ui.button(s.selectNone, () => all(false), { id: 'select-none' }),
          ui.button(s.dependencies, () => addDependencies(state), { id: 'dependencies', disabled: !count }))),
      ui.footer(h('span', { class: 'hint', id: 'selection', text: ui.format(s.selected, count, state.projects.length) }),
        ui.button(s.save, () => ui.run('save', { projects: selection(state) }), { id: 'save', primary: true, disabled: !state.filter || !count }),
        ui.button(s.saveAs, () => ui.run('saveAs', { projects: selection(state) }), { id: 'save-as', primary: !state.filter, disabled: !count }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
