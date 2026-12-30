// Docked Properties window: selected object, Categorized / Alphabetical / Property Pages toolbar, property grid and
// description pane. Edited values are applied immediately by the extension (action "set").
'use strict';
(() => {
  const { h, strings: s } = ui;
  document.body.classList.add('view');
  let alphabetical = false;
  let selected;

  function tool(id, icon, title, active, onClick, disabled) {
    return h('button', {
      type: 'button', id, class: ['tool', active && 'active'], title, 'aria-label': title, 'aria-pressed': String(!!active),
      disabled: !!disabled, onclick: onClick, text: icon
    });
  }

  function render(state) {
    if (!state.kind) return h('div', { class: 'empty', text: s.noSelection });
    const rows = state.categories.flatMap(c => c.rows);
    if (!rows.some(r => r.key === selected)) selected = rows[0] && rows[0].key;
    const description = ui.description();
    const show = row => description.show(row.label, row.description || '');
    const current = rows.find(r => r.key === selected);
    if (current) show(current);
    const categories = alphabetical
      ? [{ name: '', rows: [...rows].sort((a, b) => a.label.localeCompare(b.label, ui.language)) }]
      : state.categories;
    return [
      h('div', { class: 'object', title: state.name },
        h('span', { class: 'name', text: state.name }), h('span', { class: 'type', text: state.type })),
      h('div', { class: 'view-toolbar', role: 'toolbar' },
        tool('categorized', '▤', s.categorized, !alphabetical, () => { alphabetical = false; ui.draw(); }),
        tool('alphabetical', 'AZ', s.alphabetical, alphabetical, () => { alphabetical = true; ui.draw(); }),
        tool('property-pages', '⚙', s.propertyPages, false, () => ui.run('propertyPages'), !state.pages)),
      ui.propertyGrid({
        id: 'properties', categories, flat: alphabetical, selected,
        onSelect: row => {
          selected = row.key;
          show(row);
        },
        onChange: (row, value) => ui.run('set', { key: row.key, value })
      }),
      description.element
    ];
  }

  ui.page(render);
})();
