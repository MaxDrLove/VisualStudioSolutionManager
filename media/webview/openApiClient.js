// REST API Client (OpenAPI service references): the "Add new OpenAPI service reference" form (URL or file, code
// generator, namespace, class name, options, preview of the operations) and the references of the project with
// Refresh (summary of the changes) and Remove.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const form = { kind: 'url', source: '', generator: 'NSwagCSharp', namespace: undefined, className: '', options: '', classEdited: false };
  let preview;
  let message;

  async function inspect() {
    if (!form.source.trim()) return ui.showStatus(s.sourceRequired, true);
    const result = await ui.run('inspect', { source: form.source.trim() });
    if (!result) return;
    preview = result.value;
    if (!form.classEdited) form.className = preview.className;
    ui.draw();
  }

  async function add(state) {
    if (!form.source.trim()) return ui.showStatus(s.sourceRequired, true);
    const namespace = form.namespace === undefined ? state.namespace : form.namespace;
    if (namespace && !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(namespace)) return ui.showStatus(s.invalidNamespace, true);
    if (form.className && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(form.className)) return ui.showStatus(s.invalidClass, true);
    const result = await ui.run('add', {
      source: form.source.trim(), generator: form.generator, namespace, className: form.className, options: form.options
    });
    if (result) {
      message = ui.format(s.added, result.value);
      Object.assign(form, { source: '', className: '', options: '', classEdited: false });
      preview = undefined;
      ui.draw();
    }
  }

  async function refresh(reference) {
    const result = await ui.run('refresh', { include: reference.include });
    if (!result) return;
    const d = result.value;
    message = !d ? ui.format(s.refreshed, reference.include)
      : d.identical ? ui.format(s.unchanged, reference.include)
        : ui.format(s.changed, reference.include, d.changedLines, d.addedOperations.length, d.removedOperations.length, d.addedSchemas.length, d.removedSchemas.length);
    ui.draw();
  }

  function addForm(state) {
    const namespace = form.namespace === undefined ? state.namespace : form.namespace;
    return h('div', { class: 'section card', id: 'add-form' },
      h('h2', { text: s.add }),
      h('div', { class: 'option' },
        h('label', { class: 'checkbox' }, h('input', { type: 'radio', name: 'kind', id: 'kind-url', checked: form.kind === 'url', onchange: () => { form.kind = 'url'; ui.draw(); } }), h('span', { text: s.url })),
        h('label', { class: 'checkbox' }, h('input', { type: 'radio', name: 'kind', id: 'kind-file', checked: form.kind === 'file', onchange: () => { form.kind = 'file'; ui.draw(); } }), h('span', { text: s.file }))),
      ui.field(s.source, h('span', { class: 'path-row' },
        ui.textbox(form.source, null, {
          id: 'source', label: s.source, placeholder: form.kind === 'url' ? 'https://localhost:5001/swagger/v1/swagger.json' : 'C:\\specs\\openapi.json',
          onInput: v => { form.source = v; preview = undefined; }, onEnter: inspect
        }),
        form.kind === 'file' ? ui.button(s.browse, async () => {
          const result = await ui.run('browse');
          if (result && result.value) {
            form.source = result.value;
            await inspect();
          }
        }, { id: 'browse', class: 'small' }) : null,
        ui.button(s.preview, inspect, { id: 'inspect', class: 'small' }))),
      ui.field(s.generator, ui.select([{ value: 'NSwagCSharp', label: s.csharp }, { value: 'NSwagTypeScript', label: s.typescript }], form.generator,
        value => { form.generator = value; ui.draw(); }, { id: 'generator', label: s.generator })),
      ui.field(s.namespace, ui.textbox(namespace, null, { id: 'namespace', label: s.namespace, onInput: v => { form.namespace = v; } })),
      ui.field(s.className, ui.textbox(form.className, null, { id: 'class-name', label: s.className, onInput: v => { form.className = v; form.classEdited = true; } })),
      ui.field(s.options, ui.textbox(form.options, null, { id: 'options', label: s.options, placeholder: s.optionsHint, onInput: v => { form.options = v; } })),
      preview ? h('div', { class: 'preview', id: 'preview' },
        h('div', {}, h('strong', { text: `${preview.title} ${preview.version}`.trim() }), ' ',
          h('span', { class: 'hint', text: `${ui.format(s.operations, preview.operations.length)}, ${ui.format(s.schemas, preview.schemas.length)}` })),
        h('ul', { class: 'operations' }, preview.operations.slice(0, 50).map(op => h('li', { class: 'mono', text: op })))) : null,
      h('div', { class: 'package-actions' }, ui.button(s.finish, () => add(state), { id: 'add-reference', primary: true })));
  }

  function references(state) {
    return h('div', { class: 'section', id: 'references' },
      h('h2', { text: s.references }),
      state.references.length ? state.references.map((r, index) => h('div', { class: 'card reference', id: `reference-${index}`, 'data-include': r.include },
        h('div', { class: 'file-title' }, h('strong', { class: 'mono', text: r.include }),
          r.summary ? h('span', { class: 'hint', text: `${r.summary.title} ${r.summary.version} — ${ui.format(s.operations, r.summary.operations)}` }) : null,
          r.exists ? null : h('span', { class: 'tag error', text: s.missingFile })),
        h('dl', { class: 'properties' },
          h('dt', { text: s.sourceUrl }), h('dd', { class: 'mono', text: r.source || s.none }),
          h('dt', { text: s.generatorName }), h('dd', { text: r.generator }),
          r.namespace ? [h('dt', { text: s.namespace }), h('dd', { text: r.namespace })] : null,
          r.className ? [h('dt', { text: s.className }), h('dd', { text: r.className })] : null,
          r.options ? [h('dt', { text: s.options }), h('dd', { class: 'mono', text: r.options })] : null),
        h('div', { class: 'package-actions' },
          ui.button(s.refresh, () => refresh(r), { id: `refresh-${index}`, class: 'small', disabled: !r.source }),
          r.exists ? ui.button(s.open, () => ui.run('open', { include: r.include }), { id: `open-${index}`, class: 'small' }) : null,
          ui.button(s.remove, async () => {
            if (await ui.confirm(ui.format(s.confirmRemove, r.include), s.remove, s.removeDetail)) await ui.run('remove', { include: r.include });
          }, { id: `remove-${index}`, class: 'small' }))))
        : h('div', { class: 'hint', text: s.noReferences }));
  }

  function render(state) {
    return h('div', { class: 'window open-api' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: ui.format(s.title, state.name) }))),
      message ? h('div', { class: 'banner', id: 'message', text: message }) : null,
      h('div', { class: 'scroll padded body' }, addForm(state), references(state)));
  }

  ui.page(render);
})();
