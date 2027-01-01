// Connected Services: the service references of the project (OpenAPI, gRPC, WCF) and its service dependencies, with
// Add (OpenAPI / gRPC / WCF), Update, Remove and Open; gRPC references are added in an inline panel.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let grpc;
  let message;
  let selected;

  async function addGrpc() {
    if (grpc.mode === 'new' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(grpc.name.trim().replace(/\.proto$/i, ''))) return ui.showStatus(s.invalidName, true);
    if (grpc.mode !== 'new' && !grpc.source.trim()) return ui.showStatus(s.sourceRequired, true);
    const result = await ui.run('addGrpc', { mode: grpc.mode, name: grpc.name.trim(), source: grpc.source.trim(), services: grpc.services });
    if (result) {
      message = ui.format(s.added, result.value);
      grpc = undefined;
      ui.draw();
    }
  }

  function grpcPanel() {
    const radio = (mode, label) => h('label', { class: 'checkbox' },
      h('input', { type: 'radio', name: 'grpc-mode', id: `grpc-mode-${mode}`, checked: grpc.mode === mode, onchange: () => { grpc.mode = mode; ui.draw(); } }),
      h('span', { text: label }));
    return h('div', { class: 'section card', id: 'grpc-panel' },
      h('h2', { text: s.grpcTitle }),
      h('div', { class: 'option' }, radio('new', s.grpcNew), radio('file', s.grpcFile), radio('url', s.grpcUrl)),
      grpc.mode === 'new'
        ? ui.field(s.fileName, ui.textbox(grpc.name, null, { id: 'grpc-name', label: s.fileName, placeholder: 'greet', onInput: v => { grpc.name = v; }, onEnter: addGrpc }))
        : ui.field(grpc.mode === 'url' ? s.grpcUrl : s.grpcFile, h('span', { class: 'path-row' },
          ui.textbox(grpc.source, null, { id: 'grpc-source', label: s.source, onInput: v => { grpc.source = v; }, onEnter: addGrpc }),
          grpc.mode === 'file' ? ui.button(s.browse, async () => {
            const result = await ui.run('browseProto');
            if (result && result.value) {
              grpc.source = result.value;
              ui.draw();
            }
          }, { id: 'grpc-browse', class: 'small' }) : null)),
      ui.field(s.services, ui.select([{ value: 'Client', label: s.client }, { value: 'Server', label: s.server }, { value: 'Both', label: s.both }, { value: 'None', label: s.none }],
        grpc.services, v => { grpc.services = v; }, { id: 'grpc-services', label: s.services })),
      h('div', { class: 'package-actions' },
        ui.button(s.finish, addGrpc, { id: 'grpc-finish', primary: true }),
        ui.button(s.cancel, () => { grpc = undefined; ui.draw(); }, { id: 'grpc-cancel' })));
  }

  async function remove(service) {
    const removable = service.kind === 'grpc' && service.file;
    const pending = ui.prompt({
      title: ui.format(s.confirmRemove, service.name), id: 'confirm', ok: s.remove,
      fields: removable ? [{ name: 'deleteFile', type: 'checkbox', label: ui.format(s.deleteFile, service.details.include), value: true }] : []
    });
    const result = await pending;
    if (result) await ui.run('remove', { id: service.id, deleteFile: removable ? !!result.deleteFile : true });
  }

  async function update(service) {
    const result = await ui.run('update', { id: service.id });
    if (result) {
      message = ui.format(result.value === 'unchanged' ? s.unchanged : s.updated, service.name);
      ui.draw();
    }
  }

  function row(service, index) {
    return h('tr', ui.clickable({ id: `service-${index}`, 'data-id': service.id, class: selected === service.id ? 'selected' : '', onclick: () => { selected = service.id; ui.draw(); } },
      selected === service.id),
      h('td', {}, h('strong', { text: service.name }),
        service.details.grpcServices ? h('div', { class: 'hint', text: ui.format(s.generatedServices, service.details.grpcServices) }) : null,
        service.details.connectionId ? h('div', { class: 'hint', text: ui.format(s.connection, service.details.connectionId) }) : null),
      h('td', {}, service.kind === 'grpc'
        ? ui.select([{ value: 'Client', label: 'gRPC (Client)' }, { value: 'Server', label: 'gRPC (Server)' }, { value: 'Both', label: 'gRPC (Both)' }, { value: 'None', label: 'gRPC (None)' }],
          service.details.services, v => ui.run('setServices', { id: service.id, services: v }), { id: `services-${index}`, label: s.type })
        : service.type),
      h('td', { class: 'mono wrap', text: service.source }),
      h('td', { class: 'actions' },
        service.canUpdate ? ui.button(service.kind === 'openapi' ? s.refresh : s.update, () => update(service), { id: `update-${index}`, class: 'small' }) : null,
        service.file ? ui.button(s.open, () => ui.run('open', { id: service.id }), { id: `open-${index}`, class: 'small' }) : null,
        ui.button(s.remove, () => remove(service), { id: `remove-${index}`, class: 'small' })));
  }

  function table(list, empty, offset) {
    return list.length
      ? h('table', { class: 'table services' },
        h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.type }), h('th', { text: s.source }), h('th', { text: '' }))),
        h('tbody', {}, list.map((service, i) => row(service, offset + i))))
      : h('div', { class: 'hint', text: empty });
  }

  function render(state) {
    const references = state.services.filter(x => x.kind !== 'dependency');
    const dependencies = state.services.filter(x => x.kind === 'dependency');
    const card = (id, title, hint, onClick) => h('button', { type: 'button', class: 'add-card', id, onclick: onClick }, h('strong', { text: title }), h('span', { class: 'hint', text: hint }));
    return h('div', { class: 'window connected-services' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: ui.format(s.title, state.name) }))),
      message ? h('div', { class: 'banner', id: 'message', text: message }) : null,
      h('div', { class: 'scroll padded body' },
        h('div', { class: 'section' },
          h('h2', { text: s.add }),
          h('div', { class: 'add-cards' },
            card('add-openapi', s.addOpenApi, s.addOpenApiHint, () => ui.run('add', { kind: 'openapi' })),
            card('add-grpc', s.addGrpc, s.addGrpcHint, () => { grpc = { mode: 'new', name: 'greet', source: '', services: 'Client' }; ui.draw(); }),
            card('add-wcf', s.addWcf, s.addWcfHint, () => ui.run('add', { kind: 'wcf' })))),
        grpc ? grpcPanel() : null,
        h('div', { class: 'section', id: 'references' }, h('h2', { text: s.references }), table(references, s.noReferences, 0)),
        h('div', { class: 'section', id: 'dependencies' }, h('h2', { text: s.dependencies }), table(dependencies, s.noDependencies, references.length))));
  }

  ui.page(render);
})();
