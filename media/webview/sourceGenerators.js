// Source Generators: tree of analyzer assemblies > generators > generated files (rows "file-<a>-<g>-<f>"); a double
// click, Enter or "Open" opens the selected file read-only; "Refresh" runs the generators again.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let query = '';
  let selected;
  const collapsed = new Set();

  const keyOf = (a, g, f) => `${a}-${g}-${f}`;

  function open() {
    if (!selected) return;
    const [assembly, generator, file] = selected.split('-').map(Number);
    return ui.run('open', { assembly, generator, file });
  }

  function twistie(key) {
    const closed = collapsed.has(key) && !query;
    return h('span', {
      class: 'twistie', 'aria-hidden': 'true', text: closed ? '▸' : '▾',
      onclick: event => { event.stopPropagation(); closed ? collapsed.delete(key) : collapsed.add(key); ui.draw(); }
    });
  }

  function row(props, ...children) {
    const { onEnter, ...rest } = props;
    return h('div', {
      role: 'treeitem', tabIndex: 0, ...rest, class: ['tree-row', props.class],
      onkeydown: event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onEnter ? onEnter() : event.currentTarget.click(); }
      }
    }, children);
  }

  function tree(state) {
    const items = [];
    const q = query.toLowerCase();
    state.assemblies.forEach((assembly, a) => {
      const assemblyKey = `a${a}`;
      const generators = assembly.generators.map((generator, g) => ({
        generator, g, files: generator.files.map((file, f) => ({ file, f })).filter(({ file }) => !q || file.hintName.toLowerCase().includes(q)
          || generator.type.toLowerCase().includes(q))
      })).filter(entry => !q || entry.files.length);
      if (q && !generators.length) return;
      const toggle = () => { collapsed.has(assemblyKey) ? collapsed.delete(assemblyKey) : collapsed.add(assemblyKey); ui.draw(); };
      items.push(row({ class: 'level-0', id: `assembly-${a}`, title: assembly.path, onclick: toggle, onEnter: toggle },
        twistie(assemblyKey), h('span', { class: 'codicon-assembly', 'aria-hidden': 'true', text: '▣' }),
        h('span', { class: 'name', text: assembly.name }), h('span', { class: 'hint', text: ` ${assembly.version || ''} · ${assembly.origin}` }),
        assembly.errors.length ? h('span', { class: 'tag warning', title: assembly.errors.join('\n'), text: '!' }) : null));
      if (collapsed.has(assemblyKey) && !query) return;
      for (const { generator, g, files } of generators) {
        const generatorKey = `g${a}-${g}`;
        const toggleGenerator = () => { collapsed.has(generatorKey) ? collapsed.delete(generatorKey) : collapsed.add(generatorKey); ui.draw(); };
        items.push(row({ class: 'level-1', id: `generator-${a}-${g}`, title: generator.type, onclick: toggleGenerator, onEnter: toggleGenerator },
          twistie(generatorKey), h('span', { class: 'name', text: generator.type }),
          h('span', { class: 'hint', text: ` (${ui.format(s.fileCount, ui.number(generator.files.length))})` }),
          generator.error ? h('span', { class: 'tag error', title: generator.error, text: '!' }) : null));
        if (collapsed.has(generatorKey) && !query) continue;
        if (generator.error) items.push(h('div', { class: 'tree-row level-2 message error-text', text: ui.format(s.error, generator.error) }));
        for (const diagnostic of generator.diagnostics) items.push(h('div', { class: 'tree-row level-2 message', text: diagnostic }));
        if (!generator.files.length) items.push(h('div', { class: 'tree-row level-2 message hint', text: s.noFiles }));
        for (const { file, f } of files) {
          const key = keyOf(a, g, f);
          items.push(row({
            class: ['level-2', selected === key && 'selected'], id: `file-${key}`, title: file.hintName, 'aria-selected': String(selected === key),
            onclick: () => { selected = key; ui.draw(); },
            ondblclick: () => { selected = key; void open(); },
            onEnter: () => { selected = key; void open(); }
          }, h('span', { class: 'file-icon', 'aria-hidden': 'true', text: '🗎' }), h('span', { class: 'name', text: file.hintName }),
          h('span', { class: 'hint size', text: ui.format(s.size, ui.number(file.length)) })));
        }
      }
    });
    return items;
  }

  function render(state) {
    const exists = selected && (() => {
      const [a, g, f] = selected.split('-').map(Number);
      return !!(state.assemblies[a] && state.assemblies[a].generators[g] && state.assemblies[a].generators[g].files[f]);
    })();
    if (!exists) selected = undefined;
    const items = tree(state);
    return h('div', { class: 'window source-generators' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.title }), h('span', { class: 'subtitle', text: state.subtitle }))),
      ui.toolbar(
        ui.textbox(query, null, { id: 'search', class: 'search', placeholder: s.search, label: s.search, onInput: value => { query = value; ui.draw(); } }),
        h('span', { class: 'spacer' }),
        ui.button(s.open, open, { id: 'open', disabled: !selected }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      state.errors.length ? h('div', { class: 'generators-info hint', id: 'errors', text: ui.format(s.loadErrors, state.errors.join('\n')) }) : null,
      h('div', { class: 'body' }, h('div', { class: 'content' },
        h('div', { class: 'scroll tree', id: 'generators', role: 'tree' },
          state.assemblies.length ? items : h('div', { class: 'empty', text: s.noGenerators })))),
      ui.footer(h('span', { class: 'hint', id: 'summary', text: `${ui.format(s.summary, ui.number(state.files), ui.number(state.milliseconds))} — ${s.readOnly}` }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
