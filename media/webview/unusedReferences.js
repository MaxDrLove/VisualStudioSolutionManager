// Remove Unused References: the unused references of the project (rows "reference-<index>" with a check box
// "remove-<index>"), checked when removing them is safe; "Show all references" also lists the used ones with the reason.
// "Remove Selected" removes the checked references and closes the window; compile errors are listed above the table.
'use strict';
(() => {
  const { h, strings: s } = ui;
  // Checked references by index, kept across renders of the same analysis; reset when a new analysis arrives.
  let checked;
  let analysis;
  let showAll = false;

  const typeLabel = kind => kind === 'ProjectReference' ? s.project : kind === 'PackageReference' ? s.package : s.assembly;
  const statusLabel = status => s[status] || status;

  function render(state) {
    if (analysis !== state.references) {
      analysis = state.references;
      checked = new Set(state.references.filter(r => r.status === 'unused' && r.safe && r.removable).map(r => r.index));
    }
    const unused = state.references.filter(r => r.status === 'unused');
    const selectable = unused.filter(r => r.removable);
    const rows = showAll ? state.references : unused;
    const count = selectable.filter(r => checked.has(r.index)).length;
    const toggle = (index, value) => {
      if (value) checked.add(index);
      else checked.delete(index);
      ui.draw();
    };
    const all = value => {
      checked = new Set(value ? selectable.map(r => r.index) : []);
      ui.draw();
    };
    const reason = r => [r.reason, r.frameworks.length ? ui.format(s.onlyFor, r.frameworks.join(', ')) : '',
      r.status === 'unused' && !r.removable && r.definedIn ? ui.format(s.definedIn, r.definedIn) : ''].filter(Boolean).join(' ');
    return h('div', { class: 'window unused-references' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.title }), h('span', { class: 'subtitle', text: state.subtitle })),
        ui.checkbox(s.showAll, showAll, value => { showAll = value; ui.draw(); }, { id: 'show-all' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      state.errors.length ? h('div', { class: 'unused-errors', id: 'errors' },
        h('div', { class: 'error-text', text: s.errors }),
        state.errors.map(e => h('div', { class: 'error-line', text: e }))) : null,
      state.notes.length ? h('div', { class: 'unused-notes hint', id: 'notes' }, state.notes.map(n => h('div', { text: n }))) : null,
      h('div', { class: 'body' },
        h('div', { class: 'content padded' },
          h('div', { class: 'summary', id: 'summary', text: unused.length ? ui.format(s.found, ui.number(unused.length)) : s.none }),
          h('div', { class: 'scroll' },
            h('table', { class: 'table', id: 'references' },
              h('thead', {}, h('tr', {},
                h('th', { class: 'center', text: s.remove }), h('th', { text: s.reference }), h('th', { text: s.type }),
                h('th', { text: s.version }), h('th', { text: s.reason }))),
              h('tbody', {}, rows.map(r => h('tr', { id: `reference-${r.index}`, class: [checked.has(r.index) && 'selected', `status-${r.status}`] },
                h('td', { class: 'center' }, r.status === 'unused'
                  ? ui.checkbox(null, checked.has(r.index) && r.removable, value => toggle(r.index, value),
                    { id: `remove-${r.index}`, label: r.label, disabled: !r.removable, title: r.removable ? '' : ui.format(s.definedIn, r.definedIn || '') })
                  : h('span', { class: 'status', text: statusLabel(r.status) })),
                h('td', { class: 'name', text: r.label, title: r.name }),
                h('td', { text: typeLabel(r.kind) }),
                h('td', { text: r.version || '' }),
                h('td', { class: 'wrap reason', text: reason(r) }))))))),
        h('div', { class: 'side-buttons' },
          ui.button(s.apply, () => ui.run('apply', { indexes: [...checked] }), { id: 'apply', primary: true, disabled: !count }),
          ui.button(s.selectAll, () => all(true), { id: 'select-all', disabled: !selectable.length }),
          ui.button(s.deselectAll, () => all(false), { id: 'deselect-all', disabled: !count }))),
      ui.footer(h('span', { class: 'hint', id: 'selection', text: `${ui.format(s.selected, count, selectable.length)} — ${s.hint}` }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
