// Container window: SDK container settings (property grid, ports, environment variables) and Publish Container Image
// (local daemon, tar archive or registry) with the live output of `dotnet publish -t:PublishContainer`.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab;
  let selected;
  const port = { value: '', type: 'tcp' };
  const variable = { name: '', value: '' };
  const publish = { destination: undefined, configuration: 'Release', archive: '', registry: '' };
  const description = ui.description();

  function settings(state) {
    const rows = state.properties.map(p => ({
      key: p.name, label: p.name, value: p.value, description: p.description,
      editor: p.name === 'EnableSdkContainerSupport' ? 'select' : 'text',
      options: p.name === 'EnableSdkContainerSupport' ? [{ value: '', label: '' }, { value: 'true', label: 'true' }, { value: 'false', label: 'false' }] : undefined
    }));
    return h('div', { class: 'settings' },
      state.enabled ? null : h('div', { class: 'banner warning', id: 'not-enabled' }, h('span', { text: s.notEnabled }), ' ',
        ui.button(s.enable, () => ui.run('setProperty', { name: 'EnableSdkContainerSupport', value: 'true' }), { id: 'enable', class: 'small', primary: true })),
      h('div', { class: 'hint padded', id: 'image', text: ui.format(s.image, state.image) }),
      ui.propertyGrid({
        id: 'grid', categories: [{ name: s.properties, rows }], selected,
        onSelect: row => { selected = row.key; description.show(row.label, row.description); },
        onChange: (row, value) => ui.run('setProperty', { name: row.key, value })
      }),
      description.element,
      h('div', { class: 'padded section' },
        h('h2', { text: s.ports }),
        state.ports.length ? h('table', { class: 'table' }, h('tbody', {}, state.ports.map(p => h('tr', { id: `port-${p.include}` },
          h('td', { text: p.include }), h('td', { text: p.type }),
          h('td', { class: 'actions' }, ui.button(s.remove, () => ui.run('removePort', { include: p.include }), { id: `remove-port-${p.include}`, class: 'small' }))))))
          : h('div', { class: 'hint', text: s.noPorts }),
        h('div', { class: 'package-actions' },
          ui.textbox(port.value, null, { id: 'new-port', label: s.port, placeholder: '8080', onInput: v => { port.value = v; } }),
          ui.select(['tcp', 'udp'], port.type, v => { port.type = v; }, { id: 'new-port-type', label: s.type }),
          ui.button(s.add, async () => {
            if (!/^\d+$/.test(port.value.trim()) || +port.value < 1 || +port.value > 65535) return ui.showStatus(s.invalidPort, true);
            if (await ui.run('addPort', { port: port.value.trim(), type: port.type })) { port.value = ''; ui.draw(); }
          }, { id: 'add-port', class: 'small' })),
        h('h2', { text: s.variables }),
        state.variables.length ? h('table', { class: 'table' }, h('tbody', {}, state.variables.map(v => h('tr', { id: `variable-${v.name}` },
          h('td', { class: 'mono', text: v.name }),
          h('td', {}, ui.textbox(v.value, value => ui.run('setVariable', { name: v.name, value }), { id: `variable-value-${v.name}`, label: v.name })),
          h('td', { class: 'actions' }, ui.button(s.remove, () => ui.run('removeVariable', { name: v.name }), { id: `remove-variable-${v.name}`, class: 'small' }))))))
          : h('div', { class: 'hint', text: s.noVariables }),
        h('div', { class: 'package-actions' },
          ui.textbox(variable.name, null, { id: 'new-variable-name', label: s.name, placeholder: s.name, onInput: v => { variable.name = v; } }),
          ui.textbox(variable.value, null, { id: 'new-variable-value', label: s.value, placeholder: s.value, onInput: v => { variable.value = v; } }),
          ui.button(s.add, async () => {
            if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(variable.name.trim())) return ui.showStatus(s.invalidName, true);
            if (await ui.run('setVariable', { name: variable.name.trim(), value: variable.value })) { variable.name = ''; variable.value = ''; ui.draw(); }
          }, { id: 'add-variable', class: 'small' }))));
  }

  function publishTab(state) {
    const p = state.publish;
    if (!publish.destination) publish.destination = state.docker.available ? 'daemon' : 'archive';
    const radio = (value, label, disabled) => h('label', { class: 'checkbox' },
      h('input', { type: 'radio', name: 'destination', id: `destination-${value}`, checked: publish.destination === value, disabled: !!disabled,
        onchange: () => { publish.destination = value; ui.draw(); } }), h('span', { text: label }));
    const status = p.running ? h('div', { class: 'banner', id: 'publish-status', 'data-status': 'running', text: s.running })
      : p.code === 0 ? h('div', { class: 'banner success', id: 'publish-status', 'data-status': 'success' }, h('div', { text: s.succeeded }), p.archive ? h('div', { class: 'mono', text: ui.format(s.written, p.archive) }) : null)
        : p.code !== null ? h('div', { class: 'banner error', id: 'publish-status', 'data-status': 'failed', text: ui.format(s.failed, p.code) })
          : p.error ? h('div', { class: 'banner error', id: 'publish-status', 'data-status': 'failed', text: p.error }) : null;
    return h('div', { class: 'padded section publish' },
      h('div', { class: 'hint', text: ui.format(s.image, state.image) }),
      state.enabled ? null : h('div', { class: 'banner warning', text: s.notEnabled }),
      h('h2', { text: s.destination }),
      h('div', { class: 'options' },
        radio('daemon', s.daemon, !state.docker.available),
        radio('archive', s.archive),
        radio('registry', s.registry)),
      publish.destination === 'archive' ? ui.field(s.archivePath, ui.textbox(publish.archive, null, { id: 'archive-path', label: s.archivePath, placeholder: 'bin\\Release\\container', onInput: v => { publish.archive = v; } })) : null,
      publish.destination === 'registry' ? ui.field(s.registryHost, ui.textbox(publish.registry, null, { id: 'registry', label: s.registryHost, placeholder: 'myregistry.azurecr.io', onInput: v => { publish.registry = v; } })) : null,
      ui.field(s.configuration, ui.select(state.configurations, publish.configuration, v => { publish.configuration = v; }, { id: 'configuration', label: s.configuration })),
      h('div', { class: 'package-actions' },
        ui.button(p.running ? s.running : s.start, () => ui.run('publish', { ...publish }), { id: 'start-publish', primary: true, disabled: p.running }),
        ui.button(s.showOutput, () => ui.run('showOutput'), { id: 'show-output' })),
      status,
      p.log.length ? h('pre', { class: 'log', id: 'publish-log', text: p.log.join('\n') }) : null);
  }

  // The extension chooses the tab when it changes (Publish Container Image, a running publish); the page keeps the user's choice otherwise.
  let stateTab;
  function render(state) {
    if (!tab || state.tab !== stateTab || state.publish.running) tab = state.tab;
    stateTab = state.tab;
    return h('div', { class: 'window containers' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: ui.format(s.title, state.name) }))),
      h('div', { class: ['docker-line', state.docker.available ? '' : 'warning'], id: 'docker-status', 'data-available': String(state.docker.available) },
        h('span', { text: ui.format(s.docker, state.docker.available ? state.docker.version : s.dockerMissing) }),
        ui.button(s.detect, () => ui.run('detect'), { id: 'detect-docker', class: 'small' })),
      ui.tabs([{ id: 'settings', label: s.settings }, { id: 'publish', label: s.publish }], tab, id => { tab = id; ui.run('focus', { tab: id }); ui.draw(); }),
      h('div', { class: 'scroll body' }, tab === 'publish' ? publishTab(state) : settings(state)));
  }

  ui.page(render);
})();
