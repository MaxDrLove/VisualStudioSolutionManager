// Batch Build: solution configurations with Build check boxes (the active one checked by default) and the number of
// projects built in each; Build / Rebuild / Clean build the checked configurations, Select All / Deselect All, Close.
'use strict';
(() => {
  const { h, strings: s } = ui;
  // Checked configurations by key ("Debug | Any CPU"), kept across reloads; undefined until the first render.
  let checked;

  async function build(state, target) {
    const configurations = state.rows.filter(r => checked.has(r.key)).map(r => ({ configurationName: r.configurationName, platform: r.platform }));
    const result = await ui.run('build', { configurations, target });
    if (result) ui.showStatus(result.value ? s.succeeded : s.cancelled, false);
  }

  function render(state) {
    if (!checked) checked = new Set(state.rows.some(r => r.key === state.active) ? [state.active] : []);
    for (const key of [...checked]) if (!state.rows.some(r => r.key === key)) checked.delete(key);
    const count = state.rows.filter(r => checked.has(r.key)).length;
    const toggle = (key, value) => {
      if (value) checked.add(key);
      else checked.delete(key);
      ui.draw();
    };
    const all = value => {
      checked = new Set(value ? state.rows.map(r => r.key) : []);
      ui.draw();
    };
    return h('div', { class: 'window' },
      h('div', { class: 'body batch-build' },
        h('div', { class: 'content padded' },
          h('div', { class: 'section-title', text: s.check }),
          h('div', { class: 'scroll', id: 'configurations' },
            h('table', { class: 'table', id: 'rows' },
              h('thead', {}, h('tr', {},
                h('th', { class: 'center', text: s.build }), h('th', { text: s.configuration }), h('th', { text: s.platform }),
                h('th', { class: 'center', text: s.projects }))),
              h('tbody', {}, state.rows.length ? state.rows.map((row, index) => h('tr', { class: checked.has(row.key) && 'selected' },
                h('td', { class: 'center' }, ui.checkbox(null, checked.has(row.key), value => toggle(row.key, value), { id: `row-${index}`, label: row.key })),
                h('td', { text: row.configurationName }), h('td', { text: row.platform }), h('td', { class: 'center', text: ui.number(row.projects) })))
                : h('tr', {}, h('td', { colSpan: 4, class: 'hint', text: s.none })))))),
        h('div', { class: 'side-buttons' },
          ui.button(s.build, () => build(state, 'Build'), { id: 'build', primary: true, disabled: !count }),
          ui.button(s.rebuild, () => build(state, 'Rebuild'), { id: 'rebuild', disabled: !count }),
          ui.button(s.clean, () => build(state, 'Clean'), { id: 'clean', disabled: !count }),
          ui.button(s.selectAll, () => all(true), { id: 'select-all' }),
          ui.button(s.deselectAll, () => all(false), { id: 'deselect-all' }))),
      ui.footer(h('span', { class: 'hint', id: 'selection', text: ui.format(s.selected, count, state.rows.length) }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
