// Resource script designer: resources by type (left), and the editor of the selected resource (right): String Table
// grid, Version Info, image preview, dialog preview, menu tree, accelerator table, or the source of the resource.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let selected;
  let selectedStrings = new Set();
  let filter = '';
  let block;
  let lastReveal;
  const collapsed = new Set();

  const tableKey = language => `STRINGTABLE::${language}`;
  const languageSuffix = name => name ? ` [${name}]` : '';

  function items(state) {
    const groups = new Map();
    const add = (label, item) => {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(item);
    };
    for (const table of state.stringTables) add(s.stringTable, { key: tableKey(table.language), label: s.stringTable + languageSuffix(table.languageName) });
    for (const r of state.resources) add(r.typeLabel, { key: r.key, label: r.id + languageSuffix(r.languageName), resource: r });
    return [...groups].sort((a, b) => a[0].localeCompare(b[0]));
  }

  function select(key) {
    selected = key;
    selectedStrings = new Set();
    block = undefined;
    ui.draw();
  }

  function tree(state) {
    const groups = items(state);
    if (!groups.length) return h('div', { class: 'empty', text: s.noResources });
    return h('div', { class: 'rc-tree', role: 'tree' }, groups.map(([label, list]) => {
      const closed = collapsed.has(label);
      const toggle = () => { closed ? collapsed.delete(label) : collapsed.add(label); ui.draw(); };
      return h('div', { class: 'rc-group' },
        h('div', ui.clickable({
          class: 'rc-folder', role: 'treeitem', id: `type-${label}`, 'aria-expanded': String(!closed), onclick: toggle,
          onkeydown: event => { if (event.key === (closed ? 'ArrowRight' : 'ArrowLeft')) { event.preventDefault(); toggle(); } }
        }), h('span', { class: 'twistie', text: closed ? '▸' : '▾' }), label),
        closed ? null : list.map(item => h('div', {
          class: ['list-item', 'rc-item', item.key === selected && 'selected', item.resource && item.resource.conditional && 'rc-conditional'],
          role: 'treeitem', id: `res-${item.key}`, tabIndex: 0, title: item.resource && item.resource.conditional ? s.conditional : '',
          onclick: () => select(item.key),
          ondblclick: () => item.resource && ui.run('source', { line: item.resource.line }),
          onkeydown: event => { if (event.key === 'Enter') select(item.key); }
        }, h('span', { class: 'name', text: item.label }))));
    }));
  }

  // ---- String Table ----

  async function addString(state, table) {
    const result = await ui.run('addString', { language: table.language, value: '' });
    if (result) {
      selectedStrings = new Set([result.value]);
      ui.draw();
      const caption = document.getElementById(`caption-${result.value}`);
      if (caption) caption.focus();
    }
  }

  function chooseString(event, id) {
    if (event.ctrlKey || event.metaKey) selectedStrings.has(id) ? selectedStrings.delete(id) : selectedStrings.add(id);
    else selectedStrings = new Set([id]);
    for (const row of document.querySelectorAll('[data-string]')) row.classList.toggle('selected', selectedStrings.has(row.dataset.string));
    const remove = document.getElementById('remove-strings');
    if (remove) remove.disabled = !selectedStrings.size;
  }

  function stringTable(state, table) {
    const ro = state.readonly;
    const visible = table.strings.filter(e => !filter || `${e.id} ${e.value} ${e.caption}`.toLowerCase().includes(filter.toLowerCase()));
    selectedStrings = new Set([...selectedStrings].filter(id => table.strings.some(e => e.id === id)));
    const rename = async (entry, value) => {
      const id = value.trim();
      if (id === entry.id) return;
      if (!/^[A-Za-z_]\w*$|^\d+$/.test(id)) { ui.showStatus(ui.format(s.invalidId, id), true); ui.draw(); return; }
      if (table.strings.some(e => e !== entry && e.id === id)) { ui.showStatus(ui.format(s.duplicateId, id), true); ui.draw(); return; }
      if (await ui.run('renameString', { language: table.language, id: entry.id, newId: id })) {
        if (selectedStrings.delete(entry.id)) selectedStrings.add(id);
      } else ui.draw();
    };
    return h('div', { class: 'rc-editor' },
      ui.toolbar(
        ui.button(s.newString, () => addString(state, table), { id: 'new-string', icon: '+', disabled: ro }),
        ui.button(s.remove, () => ui.run('removeStrings', { language: table.language, ids: [...selectedStrings] }), { id: 'remove-strings', icon: '✕', disabled: ro || !selectedStrings.size }),
        h('span', { class: 'spacer' }),
        ui.textbox(filter, null, { id: 'filter', placeholder: s.filter, onInput: v => { filter = v; ui.draw(); } })),
      h('div', { class: 'scroll' },
        h('table', { class: 'table rc-strings' },
          h('thead', {}, h('tr', {}, h('th', { text: s.id }), h('th', { text: s.value }), h('th', { text: s.caption }))),
          h('tbody', {}, visible.map(entry => h('tr', ui.clickable({
            id: `string-${entry.id}`, 'data-string': entry.id, class: [selectedStrings.has(entry.id) && 'selected', !entry.editable && 'rc-conditional'],
            title: entry.editable ? '' : s.conditional, onclick: event => chooseString(event, entry.id)
          }),
          h('td', {}, ui.textbox(entry.id, v => rename(entry, v), { id: `id-${entry.id}`, label: s.id, readonly: ro || !entry.editable })),
          h('td', { class: 'rc-number' }, ui.textbox(entry.value === undefined ? '' : String(entry.value),
            v => ui.run('setSymbolValue', { language: table.language, id: entry.id, value: v }).then(r => { if (!r) ui.draw(); }),
            { id: `value-${entry.id}`, label: ui.format(s.symbolValue, entry.id), readonly: ro || !entry.symbol || !state.header || !state.header.exists })),
          h('td', {}, ui.textbox(entry.caption, v => ui.run('setString', { language: table.language, id: entry.id, value: v }).then(r => { if (!r) ui.draw(); }),
            { id: `caption-${entry.id}`, label: s.caption, readonly: ro || !entry.editable }),
          h('button', { type: 'button', class: 'rc-link', title: s.goToSource, text: '↗', onclick: () => ui.run('source', { line: entry.line }) })))))),
        table.strings.length ? null : h('div', { class: 'empty', text: s.noStrings })));
  }

  // ---- Version ----

  async function addBlock(state, resource) {
    const values = await ui.prompt({
      title: s.addBlock, id: 'block',
      fields: [
        { name: 'language', label: s.blockLanguage, type: 'select', options: state.blockLanguages, value: '0409' },
        { name: 'codePage', label: s.codePage, type: 'select', options: [{ value: '04b0', label: s.unicode }, { value: '04e4', label: 'Windows-1252 (1252)' }, { value: '0000', label: '0' }], value: '04b0' }
      ]
    });
    if (values) {
      const name = `${values.language}${values.codePage}`;
      if (await ui.run('addVersionBlock', { index: resource.index, block: name })) block = name;
      ui.draw();
    }
  }

  async function addValue(resource, name) {
    const values = await ui.prompt({ title: s.addValue, id: 'value', fields: [{ name: 'key', label: s.valueName }, { name: 'value', label: s.value }], validate: v => v.key.trim() ? '' : s.valueName });
    if (values) await ui.run('setVersionValue', { index: resource.index, block: name, key: values.key.trim(), value: values.value });
  }

  function version(state, resource) {
    const ro = state.readonly;
    const v = resource.version;
    const blocks = v.blocks;
    if (!block || !blocks.some(b => b.name === block)) block = blocks[0] && blocks[0].name;
    const current = blocks.find(b => b.name === block);
    return h('div', { class: 'rc-editor scroll' },
      h('h2', { text: s.fixedInfo }),
      h('table', { class: 'table rc-version' },
        h('thead', {}, h('tr', {}, h('th', { text: s.key }), h('th', { text: s.value }))),
        h('tbody', {}, v.fixed.map(f => h('tr', { id: `fixed-row-${f.name}` },
          h('td', { text: f.name }),
          h('td', {}, ui.textbox(f.value, value => ui.run('setVersionFixed', { index: resource.index, name: f.name, value }).then(r => { if (!r) ui.draw(); }),
            { id: `fixed-${f.name}`, label: f.name, readonly: ro || !f.editable })))))),
      h('div', { class: 'toolbar' },
        ui.field(s.block, ui.select(blocks.map(b => ({ value: b.name, label: b.label })), block || '', value => { block = value; ui.draw(); }, { id: 'block', label: s.block, disabled: !blocks.length })),
        ui.button(s.addBlock, () => addBlock(state, resource), { id: 'add-block', disabled: ro }),
        ui.button(s.removeBlock, () => ui.run('removeVersionBlock', { index: resource.index, block }), { id: 'remove-block', disabled: ro || !current || !current.editable || blocks.length < 2 }),
        h('span', { class: 'spacer' }),
        ui.button(s.addValue, () => addValue(resource, block), { id: 'add-value', disabled: ro || !current || !current.editable })),
      current ? h('table', { class: 'table rc-version' },
        h('thead', {}, h('tr', {}, h('th', { text: s.key }), h('th', { text: s.value }), h('th', {}))),
        h('tbody', {}, current.values.map(entry => h('tr', { id: `version-row-${entry.key}` },
          h('td', { text: entry.key }),
          h('td', {}, ui.textbox(entry.value, value => ui.run('setVersionValue', { index: resource.index, block: current.name, key: entry.key, value }).then(r => { if (!r) ui.draw(); }),
            { id: `version-${entry.key}`, label: entry.key, readonly: ro || !entry.editable })),
          h('td', {}, ui.button('✕', () => ui.run('setVersionValue', { index: resource.index, block: current.name, key: entry.key, value: null }),
            { id: `remove-value-${entry.key}`, class: 'small', title: s.removeValue, disabled: ro || !entry.editable })))))) : null);
  }

  // ---- Previews ----

  function image(resource) {
    const i = resource.image;
    return h('div', { class: 'rc-editor scroll rc-image' },
      resource.file ? h('div', { class: 'hint' }, ui.format(s.file, resource.file), ' ',
        ui.button(s.openFile, () => ui.run('openFile', { file: resource.file }), { id: 'open-file', class: 'small' })) : null,
      !resource.fileExists ? h('div', { class: 'tag error', text: ui.format(s.missingFile, resource.file) }) : null,
      i && i.url ? h('div', { class: 'rc-preview' }, h('img', { src: i.url, id: 'preview', alt: resource.id })) : null,
      i && i.error ? h('div', { class: 'tag warning', text: i.error }) : null,
      i && i.sizes.length ? h('div', { class: 'hint', text: ui.format(s.sizes, i.sizes.join('; ')) }) : null);
  }

  // "&&" shows "&", a single "&" marks the access key (not shown), "\t" separates the shortcut.
  const visibleText = text => (text || '').replace(/&(&?)/g, '$1').replace(/\\t/g, '    ');

  function controlElement(c) {
    const type = (c.type || '').toUpperCase();
    const cls = (c.className || '').replace(/"/g, '').toLowerCase();
    const style = (c.style || '').toUpperCase();
    const text = visibleText(c.text);
    if (type === 'GROUPBOX' || cls === 'button' && style.includes('BS_GROUPBOX')) return h('fieldset', { class: 'rc-c rc-group-box' }, h('legend', { text }));
    if (['CHECKBOX', 'AUTOCHECKBOX', 'STATE3', 'AUTO3STATE'].includes(type) || cls === 'button' && /CHECKBOX|3STATE/.test(style)) {
      return h('label', { class: 'rc-c rc-check' }, h('input', { type: 'checkbox', disabled: true }), text);
    }
    if (['RADIOBUTTON', 'AUTORADIOBUTTON'].includes(type) || cls === 'button' && style.includes('RADIOBUTTON')) {
      return h('label', { class: 'rc-c rc-check' }, h('input', { type: 'radio', disabled: true }), text);
    }
    if (['PUSHBUTTON', 'DEFPUSHBUTTON', 'PUSHBOX'].includes(type) || cls === 'button') return h('div', { class: ['rc-c', 'rc-button', type === 'DEFPUSHBUTTON' && 'rc-default'], text });
    if (['LTEXT', 'CTEXT', 'RTEXT'].includes(type) || cls === 'static' && !/SS_ICON|SS_BITMAP/.test(style)) {
      return h('div', { class: ['rc-c', 'rc-text', type === 'CTEXT' && 'rc-center', type === 'RTEXT' && 'rc-right'], text });
    }
    if (type === 'EDITTEXT' || cls === 'edit') return h('div', { class: 'rc-c rc-edit', text });
    if (type === 'COMBOBOX' || cls === 'combobox') return h('div', { class: 'rc-c rc-combo' }, h('span', { text }), h('span', { class: 'rc-arrow', text: '▾' }));
    if (type === 'LISTBOX' || cls === 'listbox') return h('div', { class: 'rc-c rc-list' });
    if (type === 'ICON' || /SS_ICON|SS_BITMAP/.test(style)) return h('div', { class: 'rc-c rc-icon', text: '▣' });
    return h('div', { class: 'rc-c rc-custom', text: c.className ? c.className.replace(/"/g, '') : type });
  }

  function dialog(resource) {
    const d = resource.dialog;
    const scaleX = 1.5;
    const scaleY = 1.625;
    const frame = h('div', { class: 'rc-dialog', id: 'dialog-preview' },
      h('div', { class: 'rc-dialog-title', text: visibleText(d.caption || '') }),
      h('div', { class: 'rc-dialog-client' }, d.controls.map((c, i) => {
        const element = controlElement(c);
        element.id = `control-${i}`;
        element.title = `${c.id} (${c.type}${c.className ? ' ' + c.className : ''})`;
        element.style.left = `${c.x * scaleX}px`;
        element.style.top = `${c.y * scaleY}px`;
        element.style.width = `${Math.max(c.cx, 1) * scaleX}px`;
        element.style.height = `${Math.max(c.cy, 1) * scaleY}px`;
        element.addEventListener('dblclick', () => ui.run('source', { line: c.line }));
        return element;
      })));
    frame.lastChild.style.width = `${d.cx * scaleX}px`;
    frame.lastChild.style.height = `${d.cy * scaleY}px`;
    return h('div', { class: 'rc-editor scroll' },
      d.font ? h('div', { class: 'hint', text: ui.format(s.dialogFont, d.font.face, d.font.size) }) : null,
      h('div', { class: 'rc-dialog-host' }, frame),
      h('h2', { text: s.controls }),
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', { text: s.type }), h('th', { text: s.id }), h('th', { text: s.text }), h('th', { text: s.position }), h('th', {}))),
        h('tbody', {}, d.controls.map(c => h('tr', {},
          h('td', { text: c.className ? `${c.type} (${c.className.replace(/"/g, '')})` : c.type }), h('td', { text: c.id }), h('td', { text: c.text || '' }),
          h('td', { text: `${c.x}, ${c.y}, ${c.cx}, ${c.cy}` }),
          h('td', {}, h('button', { type: 'button', class: 'rc-link', title: s.goToSource, text: '↗', onclick: () => ui.run('source', { line: c.line }) })))))));
  }

  function menuItems(list) {
    return h('ul', { class: 'rc-menu' }, list.map(item => h('li', {},
      h('div', ui.clickable({ class: ['rc-menu-item', item.separator && 'rc-separator'], ondblclick: () => ui.run('source', { line: item.line }) }),
        item.separator ? h('span', { class: 'hint', text: s.menuSeparator }) : [
          h('span', { class: 'rc-menu-text', text: visibleText(item.text) }),
          item.id ? h('span', { class: 'meta', text: item.id }) : null,
          item.options && item.options.length ? h('span', { class: 'meta', text: item.options.join(' ') }) : null]),
      item.children && item.children.length ? menuItems(item.children) : null)));
  }

  function accelerators(resource) {
    return h('div', { class: 'rc-editor scroll' },
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', { text: s.id }), h('th', { text: s.modifiers }), h('th', { text: s.key2 }), h('th', { text: s.type }), h('th', {}))),
        h('tbody', {}, resource.accelerators.map(a => h('tr', {},
          h('td', { text: a.id }), h('td', { text: a.modifiers.join(' + ') }), h('td', { text: a.event }), h('td', { text: a.type }),
          h('td', {}, h('button', { type: 'button', class: 'rc-link', title: s.goToSource, text: '↗', onclick: () => ui.run('source', { line: a.line }) })))))));
  }

  function details(state) {
    if (selected && selected.startsWith('STRINGTABLE::')) {
      const table = state.stringTables.find(t => tableKey(t.language) === selected);
      if (table) return stringTable(state, table);
    }
    const resource = state.resources.find(r => r.key === selected);
    if (!resource) return h('div', { class: 'empty', text: s.select });
    const head = h('div', { class: 'rc-head' },
      h('strong', { text: `${resource.typeLabel} ${resource.id}` }),
      resource.value !== undefined && String(resource.value) !== resource.id ? h('span', { class: 'meta', text: ` = ${resource.value}` }) : null,
      resource.languageName ? h('span', { class: 'meta', text: ` · ${resource.languageName}` }) : null,
      resource.conditional ? h('span', { class: 'tag warning', text: s.conditional }) : null,
      h('span', { class: 'spacer' }),
      ui.button(s.goToSource, () => ui.run('source', { line: resource.line }), { id: 'go-to-source', class: 'small' }));
    let body;
    if (resource.version) body = version(state, resource);
    else if (resource.image || ['ICON', 'CURSOR', 'BITMAP', 'PNG'].includes(resource.type) && resource.file) body = image(resource);
    else if (resource.dialog) body = dialog(resource);
    else if (resource.menu) body = h('div', { class: 'rc-editor scroll' }, menuItems(resource.menu));
    else if (resource.accelerators) body = accelerators(resource);
    else if (resource.file) {
      body = h('div', { class: 'rc-editor' }, h('div', { class: 'hint' }, ui.format(s.file, resource.file), ' ',
        ui.button(s.openFile, () => ui.run('openFile', { file: resource.file }), { id: 'open-file', class: 'small', disabled: !resource.fileExists })));
    } else if (resource.text !== undefined) body = h('pre', { class: 'rc-editor rc-text-block', text: resource.text || s.empty });
    else body = h('div', { class: 'hint padded', text: s.goToSource });
    return h('div', { class: 'rc-details' }, head, body);
  }

  function render(state) {
    if (state.reveal && state.reveal !== lastReveal) {
      lastReveal = state.reveal;
      selected = state.reveal;
    }
    const keys = items(state).flatMap(([, list]) => list.map(i => i.key));
    if (!keys.includes(selected)) selected = keys[0];
    const subtitle = [state.project ? ui.format(s.project, state.project) : s.noProject,
      state.header ? ui.format(s.header, state.header.name) : s.noHeader].join(' · ');
    return h('div', { class: 'window rc' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', text: subtitle })),
        state.header && state.header.exists ? ui.button(s.openHeader, () => ui.run('openHeader'), { id: 'open-header' }) : null),
      state.readonly ? h('div', { class: 'rc-banner' }, h('span', { text: s.readonly }), ui.button(s.reopen, () => ui.run('reopen'), { id: 'reopen', class: 'small' })) : null,
      state.error ? h('div', { class: 'empty', text: state.error })
        : h('div', { class: 'split' }, h('div', { class: 'list rc-list-pane' }, tree(state)), h('div', { class: 'details' }, details(state))));
  }

  ui.page(render);
})();
