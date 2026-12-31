// Project Overview: key facts and properties of the evaluated project, item counts by type, resolved SDKs, and the
// Capabilities tab (ProjectCapability items with descriptions, filterable).
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'overview';
  let request;
  let filter = '';

  function overview(state) {
    const facts = [
      [s.file, state.file], [s.language, state.language], [s.format, state.sdkStyle ? s.sdkStyle : s.legacy],
      [s.sdk, state.sdk || s.none], [s.engine, state.engine], [s.frameworks, state.frameworks.join(';') || s.none]
    ];
    const items = state.counts.filter(c => !c.reference);
    const references = state.counts.filter(c => c.reference);
    const counts = list => h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', { text: s.type }), h('th', { class: 'center', text: s.count }))),
      h('tbody', {}, list.map(c => h('tr', { id: `count-${c.type}` }, h('td', { text: c.type }), h('td', { class: 'center', text: ui.number(c.count) })))));
    return h('div', { class: 'content scroll padded overview', id: 'overview' },
      h('dl', { class: 'properties', id: 'facts' }, facts.map(([name, value]) => [h('dt', { text: name }), h('dd', { text: value })])),
      h('div', { class: 'columns' },
        h('div', { class: 'section' }, h('h2', { text: s.properties }),
          h('table', { class: 'table', id: 'properties' },
            h('thead', {}, h('tr', {}, h('th', { text: s.property }), h('th', { text: s.value }))),
            h('tbody', {}, Object.entries(state.properties).map(([name, value]) => h('tr', {}, h('td', { text: name }), h('td', { class: 'wrap', text: value })))))),
        h('div', { class: 'section' },
          h('h2', { text: s.items }), counts(items),
          references.length ? h('h2', { text: s.references }) : null, references.length ? counts(references) : null,
          state.resolvedSdks.length ? h('h2', { text: s.resolvedSdks }) : null,
          state.resolvedSdks.length ? h('table', { class: 'table', id: 'resolved-sdks' },
            h('tbody', {}, state.resolvedSdks.map(x => h('tr', {}, h('td', { text: x.name }), h('td', { text: x.version || '' }), h('td', { class: 'wrap', text: x.path })))))
            : null)));
  }

  function capabilities(state) {
    const term = filter.trim().toLowerCase();
    const rows = state.capabilities.filter(c => !term || c.name.toLowerCase().includes(term) || c.description.toLowerCase().includes(term));
    return h('div', { class: 'content padded capabilities' },
      h('div', { class: 'hint', text: s.capabilitiesHint }),
      ui.toolbar(ui.textbox(filter, null, { id: 'filter', class: 'search', placeholder: s.filter, onInput: value => { filter = value; ui.draw(); } }),
        h('span', { class: 'hint', id: 'capability-count', text: ui.format(s.count1, rows.length) })),
      h('div', { class: 'scroll', id: 'capability-list' },
        h('table', { class: 'table', id: 'capabilities' },
          h('thead', {}, h('tr', {}, h('th', { text: s.capability }), h('th', { text: s.description }))),
          h('tbody', {}, rows.length ? rows.map(c => h('tr', { id: `capability-${c.name}` }, h('td', { class: 'name', text: c.name }), h('td', { class: 'wrap', text: c.description })))
            : h('tr', {}, h('td', { colSpan: 2, class: 'hint', text: s.noCapabilities }))))));
  }

  function render(state) {
    if (state.request && (!request || state.request.id !== request.id)) {
      request = state.request;
      tab = request.tab;
    }
    return h('div', { class: 'window project-overview' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }), h('div', { class: 'subtitle', text: state.file }))),
      ui.tabs([{ id: 'overview', label: s.overview }, { id: 'capabilities', label: s.capabilities, badge: state.capabilities.length }], tab,
        id => { tab = id; ui.draw(); }),
      h('div', { class: 'body' }, tab === 'capabilities' ? capabilities(state) : overview(state)),
      ui.footer(null, ui.button(s.refresh, () => ui.run('refresh'), { id: 'refresh' }), ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
