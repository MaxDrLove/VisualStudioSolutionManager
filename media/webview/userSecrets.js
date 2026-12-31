// Manage User Secrets: grid of the secrets.json keys (nested sections flattened with ':'), values masked until shown,
// inline add / edit / remove, and "Open secrets.json". Values are requested one at a time and only kept in this page.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const MASK = '••••••••';
  const revealed = new Map();
  let filter = '';
  // Inline editors: the new secret row and the row being edited (key -> { key, value }).
  let adding;
  let editing;

  async function reveal(key) {
    if (revealed.has(key)) revealed.delete(key);
    else {
      const result = await ui.run('reveal', { key });
      if (result && result.value !== null && result.value !== undefined) revealed.set(key, result.value);
    }
    ui.draw();
  }

  async function startEdit(key) {
    const result = revealed.has(key) ? { value: revealed.get(key) } : await ui.run('reveal', { key });
    if (!result) return;
    editing = { original: key, key, value: result.value === null || result.value === undefined ? '' : result.value };
    ui.draw();
    const input = document.getElementById('edit-value');
    if (input) input.focus();
  }

  function invalid(state, key, previous) {
    const name = key.trim();
    if (!name || /^:|:$|::/.test(name)) return s.invalidKey;
    if (state.secrets.some(e => e.key.toLowerCase() === name.toLowerCase() && (!previous || previous.toLowerCase() !== name.toLowerCase())))
      return ui.format(s.duplicate, name);
    return undefined;
  }

  async function save(state, entry, previous) {
    const problem = invalid(state, entry.key, previous);
    if (problem) {
      ui.showStatus(problem, true);
      return;
    }
    if (await ui.run('set', { key: entry.key.trim(), value: entry.value, previous })) {
      if (previous) revealed.delete(previous);
      revealed.delete(entry.key.trim());
      if (previous) editing = undefined;
      else adding = undefined;
      ui.draw();
    }
  }

  async function remove(key) {
    if (await ui.confirm(ui.format(s.confirmRemove, key), s.remove)) {
      revealed.delete(key);
      await ui.run('remove', { key });
    }
  }

  function editorRow(state, entry, previous) {
    const prefix = previous ? 'edit' : 'new';
    return h('tr', { class: 'editing' },
      h('td', {}, ui.textbox(entry.key, null, {
        id: `${prefix}-key`, label: s.key, placeholder: 'Section:Key', onInput: value => { entry.key = value; },
        onEnter: () => save(state, entry, previous)
      })),
      h('td', {}, ui.textbox(entry.value, null, {
        id: `${prefix}-value`, label: s.value, type: 'password', onInput: value => { entry.value = value; },
        onEnter: () => save(state, entry, previous)
      })),
      h('td', { class: 'actions' },
        ui.button(s.save, () => save(state, entry, previous), { id: `${prefix}-save`, primary: true, class: 'small' }),
        ui.button(s.cancel, () => {
          if (previous) editing = undefined;
          else adding = undefined;
          ui.draw();
        }, { id: `${prefix}-cancel`, class: 'small' })));
  }

  function render(state) {
    for (const key of [...revealed.keys()]) if (!state.secrets.some(e => e.key === key)) revealed.delete(key);
    const term = filter.trim().toLowerCase();
    const list = state.secrets.filter(e => !term || e.key.toLowerCase().includes(term));
    const rows = list.map(entry => editing && editing.original === entry.key ? editorRow(state, editing, entry.key) : h('tr', { id: `secret-${entry.key}` },
      h('td', { class: 'key' }, entry.key, entry.nested ? h('span', { class: 'tag', text: s.nested }) : null),
      h('td', { class: ['value', revealed.has(entry.key) ? 'shown' : 'masked'], id: `value-${entry.key}` }, revealed.has(entry.key) ? revealed.get(entry.key) : MASK),
      h('td', { class: 'actions' },
        ui.button(revealed.has(entry.key) ? s.hide : s.reveal, () => reveal(entry.key), { id: `reveal-${entry.key}`, class: 'small' }),
        ui.button(s.edit, () => startEdit(entry.key), { id: `edit-${entry.key}`, class: 'small' }),
        ui.button(s.remove, () => remove(entry.key), { id: `remove-${entry.key}`, class: 'small' }))));
    if (adding) rows.unshift(editorRow(state, adding));
    return h('div', { class: 'window user-secrets' },
      h('div', { class: 'header' }, h('div', { class: 'title' },
        h('h1', { text: ui.format(s.title, state.name) }),
        h('span', { class: 'subtitle', text: ui.format(s.id, state.id) }))),
      ui.toolbar(
        ui.button(s.add, () => {
          adding = { key: '', value: '' };
          ui.draw();
          const input = document.getElementById('new-key');
          if (input) input.focus();
        }, { id: 'add-secret', primary: true, icon: '+' }),
        ui.button(s.open, () => ui.run('open'), { id: 'open-file' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' }),
        h('span', { class: 'spacer' }),
        ui.textbox(filter, null, { id: 'filter', class: 'search', placeholder: s.filter, label: s.filter, onInput: value => { filter = value; ui.draw(); } })),
      h('div', { class: 'secrets-info hint' },
        h('div', { text: ui.format(s.file, state.file) }),
        h('div', { text: state.exists ? `${ui.format(s.count, state.secrets.length)} — ${s.hint}` : s.noFile })),
      h('div', { class: 'scroll', id: 'secrets' },
        rows.length
          ? h('table', { class: 'table secrets' },
            h('thead', {}, h('tr', {}, h('th', { text: s.key }), h('th', { text: s.value }), h('th', { text: '' }))),
            h('tbody', {}, rows))
          : h('div', { class: 'empty', text: s.noSecrets })));
  }

  ui.page(render);
})();
