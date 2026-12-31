// Assembly Information dialog: the fields of Visual Studio's dialog, edited locally and applied with OK.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const edits = {};

  // Same rules as the extension (validateAssemblyField), for immediate feedback.
  function problem(field, value) {
    const v = value.trim();
    if (!v) return '';
    if (field.kind === 'version') {
      const pattern = field.key === 'assemblyVersion' ? /^\d+(\.\d+){0,3}$|^\d+(\.\d+){0,2}\.\*$/ : /^\d+(\.\d+){0,3}$/;
      if (!pattern.test(v) || v.split('.').some(p => p !== '*' && Number(p) > 65534)) return '!';
    }
    if (field.kind === 'guid' && !/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(v)) return '!';
    return '';
  }

  const valueOf = field => edits[field.key] !== undefined ? edits[field.key] : field.value;

  async function newGuid() {
    let guid;
    try {
      guid = crypto.randomUUID();
    } catch {
      guid = (await ui.run('newGuid') || {}).value;
    }
    if (guid) {
      edits.guid = guid;
      ui.draw();
    }
  }

  function editor(field) {
    const id = `field-${field.key}`;
    const value = valueOf(field);
    const commit = v => { edits[field.key] = v; ui.draw(); };
    if (field.kind === 'bool') return ui.checkbox(field.label, value === 'true', v => commit(v ? 'true' : 'false'), { id });
    const box = ui.textbox(value, commit, {
      id, label: field.label, class: problem(field, value) ? 'invalid' : '',
      placeholder: field.kind === 'language' ? s.languagePlaceholder : ''
    });
    return ui.field(field.label, field.kind === 'guid'
      ? h('div', { class: 'assembly-row' }, box, ui.button(s.newGuid, newGuid, { id: 'new-guid', class: 'small' }))
      : box);
  }

  function render(state) {
    const where = state.mode === 'msbuild' ? s.msbuild : ui.format(state.exists ? s.file : s.newFile, state.file);
    const invalid = state.fields.some(f => f.kind !== 'bool' && problem(f, valueOf(f)));
    return h('div', { class: 'window assembly-info' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('span', { class: 'subtitle', text: state.project }))),
      h('div', { class: 'scroll assembly-fields' },
        state.fields.map(editor),
        h('div', { class: 'hint', text: where })),
      ui.footer(null,
        ui.button(s.ok, () => ui.run('ok', { values: Object.fromEntries(state.fields.map(f => [f.key, valueOf(f)])) }),
          { id: 'ok', primary: true, disabled: invalid }),
        ui.button(s.cancel, () => ui.run('cancel'), { id: 'cancel' })));
  }

  ui.page(render);
})();
