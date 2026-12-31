// WCF Web Service Reference: address (URL or WSDL file) with Go (services, endpoints and operations of the metadata),
// namespace, client options (type reuse, collection type, access level, synchronous operations), dotnet-svcutil
// detection / installation, and the existing references with Update and Remove.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const form = { input: '', namespace: undefined, collectionType: 'System.Array', reuseTypes: true, internal: false, sync: false };
  let discovered;
  let message;

  async function discover() {
    if (!form.input.trim()) return ui.showStatus(s.addressRequired, true);
    const result = await ui.run('discover', { source: form.input.trim() });
    discovered = result ? result.value : undefined;
    ui.draw();
  }

  async function finish(state) {
    const namespace = (form.namespace === undefined ? state.defaultNamespace : form.namespace).trim();
    if (!form.input.trim()) return ui.showStatus(s.addressRequired, true);
    if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(namespace)) return ui.showStatus(s.invalidNamespace, true);
    if (state.references.some(r => r.name.toLowerCase() === namespace.toLowerCase())) return ui.showStatus(ui.format(s.exists, namespace), true);
    const result = await ui.run('add', {
      input: form.input.trim(), namespace, collectionType: form.collectionType, reuseTypes: form.reuseTypes, internal: form.internal, sync: form.sync
    });
    if (result) {
      message = ui.format(s.added, result.value);
      form.input = '';
      form.namespace = undefined;
      discovered = undefined;
      ui.draw();
    }
  }

  function toolLine(state) {
    const label = state.tool === 'local' ? s.local : state.tool === 'global' ? s.global : state.tool === 'missing' ? s.missing : s.checking;
    return h('div', { class: ['tool-line', state.tool === 'missing' ? 'warning' : ''], id: 'tool-status', 'data-tool': state.tool || '' },
      h('span', { text: ui.format(s.tool, label) }),
      state.tool === 'missing' ? [ui.button(s.install, () => ui.run('install'), { id: 'install-tool', primary: true, class: 'small' }), h('span', { class: 'hint', text: s.installHint })] : null,
      ui.button(s.detect, () => ui.run('detect'), { id: 'detect-tool', class: 'small' }));
  }

  function addForm(state) {
    const namespace = form.namespace === undefined ? state.defaultNamespace : form.namespace;
    return h('div', { class: 'section card', id: 'add-form' },
      ui.field(s.address, h('span', { class: 'path-row' },
        ui.textbox(form.input, null, { id: 'address', label: s.address, placeholder: 'https://localhost/Service.svc?wsdl', onInput: v => { form.input = v; }, onEnter: discover }),
        ui.button(s.go, discover, { id: 'go', class: 'small', primary: true }),
        ui.button(s.browse, async () => {
          const result = await ui.run('browse');
          if (result && result.value) {
            form.input = result.value;
            await discover();
          }
        }, { id: 'browse', class: 'small' }))),
      discovered ? h('div', { class: 'discovered', id: 'discovered' },
        h('div', { class: 'columns' },
          h('div', {}, h('h3', { text: s.services }),
            discovered.services.length ? h('ul', {}, discovered.services.map(service => h('li', {}, h('strong', { text: service.name }),
              h('ul', {}, service.ports.map(port => h('li', { class: 'mono', text: `${port.name} (${port.binding}) ${port.address}` })))))) : h('div', { class: 'hint', text: s.noServices })),
          h('div', {}, h('h3', { text: s.operations }),
            h('ul', { id: 'operations' }, discovered.contracts.map(contract => h('li', {}, h('strong', { text: contract.name }),
              h('ul', {}, contract.operations.map(op => h('li', { class: 'mono', text: op }))))))))) : null,
      ui.field(s.namespace, ui.textbox(namespace, null, { id: 'namespace', label: s.namespace, onInput: v => { form.namespace = v; } })),
      h('h3', { text: s.options }),
      ui.checkbox(s.reuse, form.reuseTypes, v => { form.reuseTypes = v; }, { id: 'reuse-types' }),
      ui.field(s.collection, ui.select(state.collectionTypes, form.collectionType, v => { form.collectionType = v; }, { id: 'collection-type', label: s.collection })),
      ui.field(s.access, ui.select([{ value: 'public', label: s.public }, { value: 'internal', label: s.internal }], form.internal ? 'internal' : 'public',
        v => { form.internal = v === 'internal'; }, { id: 'access-level', label: s.access })),
      ui.checkbox(s.sync, form.sync, v => { form.sync = v; }, { id: 'sync' }),
      h('div', { class: 'hint', text: s.async }),
      h('div', { class: 'package-actions' }, ui.button(s.finish, () => finish(state), { id: 'finish', primary: true, disabled: state.tool === 'missing' })));
  }

  function references(state) {
    return h('div', { class: 'section', id: 'references' },
      h('h2', { text: s.references }),
      state.references.length ? state.references.map(r => h('div', { class: 'card reference', id: `reference-${r.name}` },
        h('strong', { text: r.name }),
        h('dl', { class: 'properties' },
          h('dt', { text: s.input }), h('dd', { class: 'mono', text: r.input }),
          h('dt', { text: s.namespace }), h('dd', { text: r.namespace }),
          h('dt', { text: s.collection }), h('dd', { text: r.collectionType || 'System.Array' }),
          h('dt', { text: s.files }), h('dd', { text: r.files.join(', ') })),
        h('div', { class: 'package-actions' },
          ui.button(s.update, async () => {
            if (await ui.run('update', { name: r.name })) {
              message = ui.format(s.updated, r.name);
              ui.draw();
            }
          }, { id: `update-${r.name}`, class: 'small', disabled: state.tool === 'missing' }),
          r.files.includes('Reference.cs') ? ui.button(s.open, () => ui.run('open', { name: r.name }), { id: `open-${r.name}`, class: 'small' }) : null,
          ui.button(s.remove, async () => {
            if (await ui.confirm(ui.format(s.confirmRemove, r.name), s.remove, s.removeDetail)) await ui.run('remove', { name: r.name });
          }, { id: `remove-${r.name}`, class: 'small' }))))
        : h('div', { class: 'hint', text: s.noReferences }));
  }

  function render(state) {
    return h('div', { class: 'window service-reference' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: ui.format(s.title, state.name) }),
        state.targetFramework ? h('span', { class: 'subtitle', text: `${s.framework}: ${state.targetFramework}` }) : null)),
      toolLine(state),
      message ? h('div', { class: 'banner', id: 'message', text: message }) : null,
      h('div', { class: 'scroll padded body' }, addForm(state), references(state)));
  }

  ui.page(render);
})();
