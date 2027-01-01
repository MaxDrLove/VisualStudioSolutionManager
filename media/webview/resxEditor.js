// ResX designer (Managed Resources Editor): category tabs (Strings, Images, Icons, Audio, Files, Other), a strings grid
// edited in place (Name, Value, Comment; a last row adds a string), other resources with previews and "Add Existing
// File...", Remove Resource and the Access Modifier (code generation) drop-down.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const categories = ['strings', 'images', 'icons', 'audio', 'files', 'other'];
  let tab = 'strings';
  let filter = '';
  let selected = new Set();

  function validate(state, name, except) {
    const trimmed = (name || '').trim();
    if (!trimmed) return s.empty;
    if (state.entries.some(e => e.name !== except && e.name.toLowerCase() === trimmed.toLowerCase())) return ui.format(s.duplicate, trimmed);
    return undefined;
  }

  // Selection changes only update classes in the strings grid, so the cell editors keep the focus.
  function choose(event, name) {
    const before = [...selected].join('\n');
    if (event.ctrlKey || event.metaKey) selected.has(name) ? selected.delete(name) : selected.add(name);
    else selected = new Set([name]);
    for (const row of document.querySelectorAll('[data-name]')) row.classList.toggle('selected', selected.has(row.dataset.name));
    const remove = document.getElementById('remove');
    if (remove) remove.disabled = !selected.size;
    // The details pane of the other categories follows the selection.
    if (tab !== 'strings' && before !== [...selected].join('\n')) ui.draw();
  }

  async function addString(state, name) {
    const values = await ui.prompt({
      title: s.addString, id: 'add', ok: s.addString,
      fields: [{ name: 'name', label: s.name, value: name || '' }, { name: 'value', label: s.value }, { name: 'comment', label: s.comment }],
      validate: v => validate(state, v.name)
    });
    if (values && await ui.run('add', { name: values.name.trim(), value: values.value, comment: values.comment })) {
      selected = new Set([values.name.trim()]);
      tab = 'strings';
      ui.draw();
    }
  }

  async function addRow(state, name) {
    const problem = validate(state, name);
    if (problem) {
      ui.showStatus(problem, true);
      return;
    }
    if (await ui.run('add', { name: name.trim(), value: '' })) {
      selected = new Set([name.trim()]);
      ui.draw();
      const value = document.getElementById(`value-${name.trim()}`);
      if (value) value.focus();
    }
  }

  async function rename(state, entry, value) {
    if (value === entry.name) return;
    const problem = validate(state, value, entry.name);
    if (problem) {
      ui.showStatus(problem, true);
      ui.draw();
      return;
    }
    if (await ui.run('rename', { name: entry.name, newName: value.trim() })) {
      if (selected.delete(entry.name)) selected.add(value.trim());
    } else ui.draw();
  }

  async function addFile() {
    const result = await ui.run('addFile', { category: tab });
    if (result && result.value && result.value.length) {
      const entry = ui.state.entries.find(e => e.name === result.value[0]);
      if (entry) tab = entry.category;
      selected = new Set(result.value);
      ui.draw();
    }
  }

  async function remove(state) {
    const names = state.entries.filter(e => selected.has(e.name)).map(e => e.name);
    if (names.length && await ui.run('remove', { names })) {
      selected.clear();
      ui.draw();
    }
  }

  /** Multi-line text cell (values and comments may contain line breaks), committed when it loses focus. */
  function area(value, onCommit, props) {
    const original = value || '';
    const element = h('textarea', {
      class: 'textbox cell', id: props.id, rows: Math.min(Math.max(original.split('\n').length, 1), 6), spellcheck: false, 'aria-label': props.label,
      value: original
    });
    element.addEventListener('change', () => onCommit(element.value));
    element.addEventListener('keydown', event => {
      if (event.key === 'Escape' && element.value !== original) {
        element.value = original;
        event.stopPropagation();
      }
    });
    return element;
  }

  function matches(entry) {
    const term = filter.trim().toLowerCase();
    return !term || entry.name.toLowerCase().includes(term) || entry.value.toLowerCase().includes(term) || entry.comment.toLowerCase().includes(term);
  }

  function stringsView(state, list) {
    return h('div', { class: 'scroll', id: 'strings' },
      h('table', { class: 'table resx-strings' },
        h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.value }), h('th', { text: s.comment }))),
        h('tbody', {},
          list.map(e => h('tr', ui.clickable({
            class: [selected.has(e.name) && 'selected'], id: `row-${e.name}`, 'data-name': e.name,
            onclick: event => choose(event, e.name)
          }),
          h('td', {}, h('div', { class: 'resx-name' },
            ui.textbox(e.name, value => rename(state, e, value), { id: `name-${e.name}`, label: s.name }),
            e.warning ? h('span', { class: 'tag warning', title: e.warning, text: '!' }) : null)),
          h('td', {}, area(e.value, value => ui.run('set', { name: e.name, field: 'value', value }), { id: `value-${e.name}`, label: s.value })),
          h('td', {}, area(e.comment, value => ui.run('set', { name: e.name, field: 'comment', value }), { id: `comment-${e.name}`, label: s.comment })))),
          h('tr', { class: 'resx-new' },
            h('td', {}, ui.textbox('', value => value.trim() && addRow(state, value), { id: 'new-name', placeholder: s.newName, label: s.newName })),
            h('td', {}), h('td', {})))));
  }

  function size(bytes) {
    return bytes === undefined ? '' : ui.format(s.bytes, ui.number(bytes));
  }

  function details(state, entry) {
    if (!entry) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: s.noPreview }));
    const props = [[s.type, entry.type]];
    if (entry.path !== undefined) props.push([s.path, entry.path + (entry.exists ? '' : ` (${s.missing})`)]);
    if (entry.size !== undefined) props.push([s.size, size(entry.size)]);
    if (entry.dimensions) props.push(['', entry.dimensions]);
    return h('div', { class: 'details', id: 'details' },
      h('h2', { class: 'resx-title', text: entry.name }),
      entry.preview ? h('div', { class: 'resx-preview' }, h('img', { src: entry.preview, alt: entry.name, id: 'preview' }))
        : entry.excerpt !== undefined ? h('pre', { class: 'resx-excerpt', id: 'preview', text: entry.excerpt })
          : h('div', { class: 'hint', text: entry.category === 'audio' ? s.audioHint : s.noPreview }),
      h('dl', { class: 'properties' }, props.flatMap(([name, value]) => [h('dt', { text: name }), h('dd', { text: value })])),
      ui.field(s.comment, area(entry.comment, value => ui.run('set', { name: entry.name, field: 'comment', value }), { id: `comment-${entry.name}`, label: s.comment })),
      entry.path !== undefined ? h('div', {}, ui.button(s.open, () => ui.run('open', { name: entry.name }), { id: 'open', disabled: !entry.exists })) : null);
  }

  function filesView(state, list) {
    const current = list.find(e => selected.has(e.name));
    return h('div', { class: 'split' },
      h('div', { class: 'list', id: 'resources', role: 'listbox' },
        list.length ? list.map(e => h('div', ui.clickable({
          class: ['list-item', 'resx-item', selected.has(e.name) && 'selected'], id: `item-${e.name}`, 'data-name': e.name, role: 'option',
          'aria-selected': String(selected.has(e.name)),
          onclick: event => choose(event, e.name),
          ondblclick: () => e.path !== undefined && ui.run('open', { name: e.name })
        }),
        h('div', { class: 'resx-thumb' }, e.preview ? h('img', { src: e.preview, alt: '' }) : h('span', { class: 'resx-glyph', text: e.category === 'audio' ? '♪' : '▤' })),
        h('div', { class: 'resx-item-text' },
          ui.textbox(e.name, value => rename(state, e, value), { id: `name-${e.name}`, label: s.name }),
          h('div', { class: 'meta', text: [e.path, e.dimensions || size(e.size)].filter(Boolean).join(' · ') })),
        e.warning ? h('span', { class: 'tag warning', title: e.warning, text: '!' }) : null,
        e.path !== undefined && !e.exists ? h('span', { class: 'tag error', text: s.missing }) : null))
          : h('div', { class: 'empty', text: s.noResources })),
      details(state, current));
  }

  function render(state) {
    const counts = Object.fromEntries(categories.map(c => [c, state.entries.filter(e => e.category === c).length]));
    const list = state.entries.filter(e => e.category === tab && matches(e));
    selected = new Set([...selected].filter(name => state.entries.some(e => e.name === name)));
    const vb = state.language === 'vb';
    const subtitle = [state.project ? ui.format(s.project, state.project) : s.noProject, state.culture ? ui.format(s.culture, state.culture) : '',
      state.access !== 'none' && state.designer ? ui.format(s.generated, state.designer) : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'window resx' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', text: subtitle })),
        ui.field(s.accessModifier, ui.select([
          { value: 'internal', label: vb ? s.friend : s.internal }, { value: 'public', label: s.public }, { value: 'none', label: s.noCodeGeneration }
        ], state.access, value => ui.run('access', { value }), { id: 'access', label: s.accessModifier, disabled: !state.generation, title: state.generation ? '' : s.notGenerated }))),
      ui.tabs(categories.map(c => ({ id: c, label: s[c], badge: counts[c] })), tab, id => {
        tab = id;
        selected.clear();
        ui.draw();
      }),
      ui.toolbar(
        tab === 'strings' ? ui.button(s.addString, () => addString(state), { id: 'add-string', icon: '+' })
          : ui.button(s.addFile, addFile, { id: 'add-file', icon: '+', disabled: tab === 'other' }),
        tab === 'strings' ? ui.button(s.addFile, addFile, { id: 'add-file' }) : null,
        ui.button(s.remove, () => remove(state), { id: 'remove', icon: '✕', disabled: !selected.size }),
        h('span', { class: 'spacer' }),
        ui.textbox(filter, null, { id: 'filter', class: 'search', placeholder: s.filter, label: s.filter, onInput: value => { filter = value; ui.draw(); } })),
      state.error ? h('div', { class: 'empty', text: ui.format(s.invalidFile, state.error) })
        : tab === 'strings' ? stringsView(state, list) : filesView(state, list));
  }

  ui.page(render);
})();
