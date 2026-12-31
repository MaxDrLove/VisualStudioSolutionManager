// Resource View: the resources of every resource script of a C++ project, by type, like Visual Studio.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const collapsed = new Set();
  let filter = '';

  function toggle(key) {
    collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key);
    ui.draw();
  }

  function folder(key, label, depth, children, props = {}) {
    const closed = collapsed.has(key);
    return h('div', { class: 'rv-group' },
      h('div', {
        class: ['rv-node', 'rv-folder', `rv-depth-${depth}`], id: props.id, role: 'treeitem', tabIndex: 0, 'aria-expanded': String(!closed),
        onclick: () => toggle(key), onkeydown: event => { if (event.key === 'Enter') toggle(key); }
      }, h('span', { class: 'twistie', text: closed ? '▸' : '▾' }), h('span', { text: label }), props.extra || null),
      closed ? null : children);
  }

  function render(state) {
    const match = text => !filter || text.toLowerCase().includes(filter.toLowerCase());
    return h('div', { class: 'window resource-view' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('span', { class: 'subtitle', text: state.project }))),
      ui.toolbar(ui.textbox(filter, null, { id: 'filter', placeholder: s.filter, onInput: v => { filter = v; ui.draw(); } })),
      h('div', { class: 'scroll', role: 'tree' },
        state.files.length ? state.files.map(file => folder(file.file, file.name, 0, [
          file.error ? h('div', { class: 'tag error', text: file.error }) : null,
          file.types.map(type => {
            const resources = type.resources.filter(r => match(`${r.id} ${r.language} ${type.label}`));
            if (!resources.length) return null;
            return folder(`${file.file}|${type.type}`, type.label, 1, resources.map(r => h('div', {
              class: ['rv-node', 'rv-resource', 'rv-depth-2'], id: `rv-${r.key}`, role: 'treeitem', tabIndex: 0, title: s.open,
              onclick: () => ui.run('open', { file: file.file, key: r.key }),
              onkeydown: event => { if (event.key === 'Enter') ui.run('open', { file: file.file, key: r.key }); }
            }, h('span', { class: 'name', text: r.id }), r.language ? h('span', { class: 'meta', text: ` [${r.language}]` }) : null,
            h('button', {
              type: 'button', class: 'rc-link', title: s.goToSource, text: '↗',
              onclick: event => { event.stopPropagation(); ui.run('source', { file: file.file, line: r.line }); }
            }))), { id: `rv-type-${type.type}` });
          })
        ], { id: `rv-file-${file.name}` })) : h('div', { class: 'empty', text: s.noScripts })));
  }

  ui.page(render);
})();
