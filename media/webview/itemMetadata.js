// Item Metadata editor: the selected items (checked ones receive the changes), the merged custom metadata of the
// checked items (value, or "(different values)"; where it is defined) with Add / Edit / Remove, and the well-known
// read-only metadata of the focused item.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
  let checked;
  let selection;
  let focus = 0;
  const id = item => `${item.file.toLowerCase()}|${item.type}`;

  function merged(state, items) {
    const names = new Map();
    for (const item of items) {
      for (const name of Object.keys(item.evaluated)) if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
      for (const d of item.defined) if (!names.has(d.name.toLowerCase())) names.set(d.name.toLowerCase(), d.name);
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b)).map(name => {
      const values = items.map(i => {
        const key = Object.keys(i.evaluated).find(k => k.toLowerCase() === name.toLowerCase());
        return key === undefined ? null : i.evaluated[key];
      });
      const definitions = items.flatMap(i => i.defined.filter(d => d.name.toLowerCase() === name.toLowerCase()));
      const same = values.every(v => v === values[0]);
      return { name, value: same ? values[0] : undefined, definitions };
    });
  }

  async function editMetadata(state, items, row) {
    const existing = merged(state, items).map(r => r.name.toLowerCase());
    const reserved = [...state.reserved, ...state.wellKnown].map(n => n.toLowerCase());
    const values = await ui.prompt({
      title: row ? ui.format(s.editTitle, row.name) : s.addTitle, id: 'metadata-dialog',
      fields: [{ name: 'name', label: s.nameLabel, value: row ? row.name : '' }, { name: 'value', label: s.valueLabel, value: row && row.value != null ? row.value : '' }],
      validate: v => {
        const name = v.name.trim();
        if (!NAME.test(name)) return ui.format(s.invalidName, name);
        if (reserved.includes(name.toLowerCase())) return ui.format(s.reservedName, name);
        if ((!row || row.name.toLowerCase() !== name.toLowerCase()) && existing.includes(name.toLowerCase())) return ui.format(s.exists, name);
        return undefined;
      }
    });
    if (!values) return;
    const name = values.name.trim();
    const result = await ui.run('set', {
      items: items.map(i => ({ file: i.file, type: i.type })), name, value: values.value,
      previous: row && row.name !== name ? row.name : undefined
    });
    if (result) ui.showStatus(ui.format(s.saved, name), false);
  }

  async function removeMetadata(items, row) {
    if (!await ui.confirm(ui.format(s.removeConfirm, row.name, items.length), s.remove, s.removeDetail)) return;
    const result = await ui.run('set', { items: items.map(i => ({ file: i.file, type: i.type })), name: row.name, value: null });
    if (result) ui.showStatus(ui.format(s.removed, row.name), false);
  }

  function render(state) {
    if (!checked || selection !== state.selection) {
      checked = new Set(state.items.map(id));
      selection = state.selection;
      focus = 0;
    }
    for (const key of [...checked]) if (!state.items.some(i => id(i) === key)) checked.delete(key);
    const items = state.items.filter(i => checked.has(id(i)));
    const editable = items;
    const rows = merged(state, items);
    if (focus >= state.items.length) focus = 0;
    const focused = state.items[focus];
    const where = row => row.definitions.length
      ? row.definitions.map(d => h('a', {
        href: '#', class: 'link', text: `${ui.format(s.inProject, d.line)}${d.condition ? ` (${ui.format(s.condition, d.condition)})` : ''}`,
        onclick: event => { event.preventDefault(); ui.run('open', { line: d.line }); }
      }))
      : h('span', { class: 'hint', text: s.inherited });
    return h('div', { class: 'window item-metadata' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }), h('div', { class: 'subtitle', text: state.file }))),
      state.missing.length ? h('div', { class: 'warning-line padded', id: 'missing', text: ui.format(s.missing, state.missing.join(', ')) }) : null,
      h('div', { class: 'body' }, h('div', { class: 'split' },
        h('div', { class: 'list', id: 'items' },
          h('div', { class: 'section-title padded', text: s.items }),
          h('table', { class: 'table', id: 'item-table' }, h('tbody', {}, state.items.map((item, index) => h('tr', ui.clickable({
            id: `item-row-${index}`, class: index === focus && 'selected', onclick: event => { if (event.target.type !== 'checkbox') { focus = index; ui.draw(); } }
          }, index === focus),
          h('td', { class: 'center' }, ui.checkbox(null, checked.has(id(item)), value => { value ? checked.add(id(item)) : checked.delete(id(item)); ui.draw(); },
            { id: `item-${item.relative}`, label: item.relative })),
          h('td', { class: 'path', text: item.relative }), h('td', { class: 'hint', text: item.type }),
          h('td', {}, item.imported ? h('span', { class: 'tag', text: s.importedTag, title: ui.format(s.imported, item.definingProject || '') }) : null))))),
          h('div', { class: 'hint padded', text: s.applyTo })),
        h('div', { class: 'details', id: 'details' },
          h('div', { class: 'row' }, h('h2', { text: s.metadata }), h('span', { class: 'spacer' }),
            ui.button(s.add, () => editMetadata(state, editable), { id: 'add-metadata', primary: true, disabled: !editable.length })),
          items.length ? (rows.length ? h('table', { class: 'table', id: 'metadata' },
            h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.value }), h('th', { text: s.definedIn }), h('th', {}))),
            h('tbody', {}, rows.map(row => h('tr', { id: `metadata-${row.name}` },
              h('td', { class: 'name', text: row.name }),
              h('td', { class: ['wrap', row.value === undefined && 'hint'], text: row.value === undefined ? s.different : row.value === null ? s.notSet : row.value }),
              h('td', { class: 'wrap' }, where(row)),
              h('td', { class: 'actions' },
                ui.button(s.edit, () => editMetadata(state, editable, row), { id: `metadata-${row.name}-edit`, class: 'small', disabled: !editable.length }),
                ui.button(s.remove, () => removeMetadata(editable, row), { id: `metadata-${row.name}-remove`, class: 'small', disabled: !editable.length || !row.definitions.length }))))))
            : h('div', { class: 'hint', id: 'no-metadata', text: s.noMetadata }))
            : h('div', { class: 'hint', text: s.noItems }),
          focused ? h('div', { class: 'section' },
            h('h2', { text: `${s.wellKnown} — ${focused.relative}` }),
            h('dl', { class: 'properties', id: 'well-known' }, Object.entries(focused.wellKnown).map(([name, value]) => [h('dt', { text: name }), h('dd', { text: value })])))
            : null))),
      ui.footer(null, ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
