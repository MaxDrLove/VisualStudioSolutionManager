// vcpkg manager (manifest mode): Installed tab with the ports of the project's vcpkg.json, Browse tab (vcpkg search),
// Add port (name with optional features) / Remove, and the "Use vcpkg manifest" project setting.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const PORT = /^[a-z0-9]+(-[a-z0-9]+)*(\[[a-z0-9,-]+\])?$/;
  let tab = 'installed';
  let query = '';
  // Number of searches running: a new search stops the previous one, which then returns first.
  let searching = 0;
  let features = '';
  const selected = {};

  async function search() {
    searching++;
    ui.draw();
    try {
      await ui.run('search', { term: query });
    } finally {
      searching--;
      ui.draw();
    }
  }

  async function addPort() {
    const values = await ui.prompt({
      title: s.addPort.replace(/(\.\.\.|…)$/, ''), id: 'add-port', ok: s.add,
      fields: [{ name: 'name', label: s.portName, placeholder: s.portPlaceholder }],
      validate: v => PORT.test(v.name.trim()) ? undefined : ui.format(s.invalidPort, v.name.trim())
    });
    if (values && await ui.run('add', { port: values.name.trim() })) {
      selected.installed = values.name.trim().replace(/\[.*$/, '');
      tab = 'installed';
      ui.draw();
    }
  }

  async function add(name) {
    const list = features.split(',').map(f => f.trim()).filter(Boolean);
    if (await ui.run('add', { port: list.length ? `${name}[${list.join(',')}]` : name })) {
      features = '';
      ui.draw();
    }
  }

  async function remove(name) {
    if (await ui.confirm(ui.format(s.confirmRemove, name), s.remove)) await ui.run('remove', { port: name });
  }

  function items(state) {
    const term = query.trim().toLowerCase();
    if (tab === 'installed')
      return state.ports.filter(p => !term || p.name.includes(term)).map(p => ({ name: p.name, version: '', description: p.features.length ? ui.format(s.featuresLabel, p.features.join(', ')) : '' }));
    return state.browse && !searching ? state.browse.results : [];
  }

  function emptyText(state) {
    if (tab === 'installed') return state.exists ? s.noPorts : s.noManifest;
    if (!state.tool) return `${s.notFound}\n${s.notFoundReason}`;
    if (searching) return `${ui.format(s.searching, query.trim())}\n${s.firstSearch}`;
    if (!state.browse) return s.searchHint;
    return state.browse.error || s.noResults;
  }

  function details(state, list) {
    const port = list.find(p => p.name === selected[tab]);
    if (!port) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: s.selectPort }));
    const installed = state.ports.find(p => p.name === port.name.replace(/\[.*$/, ''));
    const props = [];
    if (port.version) props.push(h('dt', { text: s.version }), h('dd', { text: port.version }));
    return h('div', { class: 'details', id: 'details' },
      h('h2', { class: 'package-title', text: port.name }),
      installed && tab === 'browse' ? h('div', {}, h('span', { class: 'tag', text: s.installedTag })) : null,
      props.length ? h('dl', { class: 'properties' }, props) : null,
      port.description ? h('div', { class: 'package-description', text: port.description }) : null,
      tab === 'installed'
        ? h('div', { class: 'package-actions' }, ui.button(s.remove, () => remove(port.name), { id: 'remove' }))
        : h('div', { class: 'package-actions' },
          port.name.includes('[') ? null : ui.field(s.features, ui.textbox(features, null, {
            id: 'features', placeholder: s.featuresPlaceholder, label: s.features, onInput: value => { features = value; }
          })),
          ui.button(s.add, () => add(port.name.replace(/\[.*$/, '')), { primary: true, id: 'add-selected', disabled: !!installed })));
  }

  function render(state) {
    const list = items(state);
    if (!list.some(p => p.name === selected[tab])) selected[tab] = list[0] && list[0].name;
    return h('div', { class: 'window vcpkg' },
      h('div', { class: 'header' },
        ui.tabs([{ id: 'installed', label: s.installed, badge: state.ports.length }, { id: 'browse', label: s.browse }], tab, id => {
          tab = id;
          ui.draw();
        }),
        h('span', { class: 'spacer' }),
        h('h1', { class: 'title', text: ui.format(s.tool, state.name) })),
      ui.toolbar(
        ui.textbox(query, null, {
          id: 'search', class: 'search', placeholder: s.searchPlaceholder, label: s.search,
          onInput: value => {
            query = value;
            if (tab === 'installed') ui.draw();
          },
          onEnter: value => {
            query = value;
            if (tab === 'browse' && state.tool) void search();
          }
        }),
        ui.button('', () => tab === 'browse' && state.tool ? search() : ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' }),
        h('span', { class: 'spacer' }),
        ui.checkbox(s.useManifest, state.enabled, value => ui.run('enable', { value }), { id: 'use-manifest', title: s.manifestHint }),
        ui.button(s.addPort, addPort, { id: 'add' }),
        ui.button(s.openManifest, () => ui.run('openManifest'), { id: 'open-manifest', disabled: !state.exists })),
      h('div', { class: 'vcpkg-info hint' },
        h('div', { text: state.exists ? `${s.manifest} ${state.manifest}` : s.noManifest }),
        h('div', { text: state.tool ? ui.format(s.tool, state.tool) : s.notFound })),
      h('div', { class: 'split' },
        h('div', { class: 'list', id: 'ports', role: 'listbox' },
          list.length ? list.map(p => h('div', {
            class: ['list-item', p.name === selected[tab] && 'selected'], id: `port-${p.name}`, tabIndex: 0, role: 'option',
            onclick: () => {
              selected[tab] = p.name;
              ui.draw();
            },
            onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.currentTarget.click(); } }
          }, h('div', { class: 'name', text: p.name }), h('div', { class: 'meta', text: p.version || '' }),
          p.description ? h('div', { class: 'summary', text: p.description }) : null))
            : h('div', { class: 'empty', text: emptyText(state) })),
        details(state, list)));
  }

  ui.page(render);
})();
