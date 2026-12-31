// PCH Diagnostics: precompiled header problems of a C++ project (missing or duplicate creators, missing header,
// sources not including the header first, C files using a C++ PCH, mismatched headers, forced includes...), merged
// across configurations, with Error List style filters; double-click (or Enter) opens the file at the line.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const shown = { error: true, warning: true, info: true };
  const icons = { error: '⛔', warning: '⚠', info: 'ℹ' };
  const fileName = file => file.replace(/^.*[\\/]/, '');

  const open = item => ui.run('open', { file: item.file, line: item.line });

  function render(state) {
    const count = severity => state.diagnostics.filter(d => d.severity === severity).length;
    const visible = state.diagnostics.filter(d => shown[d.severity]);
    const filter = (severity, label) => ui.checkbox(`${icons[severity]} ${ui.format('{0} {1}', count(severity), label)}`, shown[severity], value => {
      shown[severity] = value;
      ui.draw();
    }, { id: `show-${severity}` });
    return h('div', { class: 'window cpp-pch-diagnostics' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: state.project }))),
      ui.toolbar(filter('error', s.errors), filter('warning', s.warnings), filter('info', s.messages),
        h('span', { class: 'spacer' }),
        h('span', { class: 'hint', id: 'summary', text: ui.format(s.summary, state.configurations.length) }),
        ui.button(s.manager, () => ui.run('manager'), { id: 'manager' }),
        ui.button(s.refresh, () => ui.run('refresh'), { id: 'refresh', icon: '↻' })),
      state.evaluated ? null : h('div', { class: 'hint padded', text: s.notEvaluated }),
      h('div', { class: 'scroll' }, state.diagnostics.length
        ? h('table', { class: 'table', id: 'diagnostics' },
          h('thead', {}, h('tr', {}, h('th', {}), h('th', { text: s.code }), h('th', { text: s.description }), h('th', { text: s.file }),
            h('th', { text: s.line }), h('th', { text: s.configurations }))),
          h('tbody', {}, visible.map(item => {
            const i = state.diagnostics.indexOf(item);
            return h('tr', {
              id: `diagnostic-${i}`, class: ['diagnostic', item.severity], tabIndex: 0, title: item.file,
              ondblclick: () => open(item), onkeydown: event => { if (event.key === 'Enter') open(item); }
            }, h('td', { class: 'center', 'aria-label': item.severity, text: icons[item.severity] }), h('td', { text: item.code }),
            h('td', { class: 'wrap', text: item.message }), h('td', { text: fileName(item.file) }), h('td', { text: item.line ? String(item.line) : '' }),
            h('td', { class: 'wrap', text: item.configurations.length === state.configurations.length ? s.all : item.configurations.join(', ') }));
          })))
        : h('div', { class: 'empty', id: 'no-problems', text: s.noProblems })));
  }

  ui.page(render);
})();
