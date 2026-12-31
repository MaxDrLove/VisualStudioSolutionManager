// Item Types editor: project items grouped by item type with check boxes for (bulk) selection, search and type
// filters, Change Type / Exclude / Include; the Custom Build Actions tab lists the available item types and
// adds or removes the project's own (<AvailableItemName>).
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ALL = '\u0001all';
  let tab = 'items';
  let request;
  let search = '';
  let typeFilter = ALL;
  let newType = '';
  let target;
  let newName = '';
  const selected = new Set();
  const key = file => file.toLowerCase();

  function toggle(files, value) {
    for (const file of files) value ? selected.add(key(file)) : selected.delete(key(file));
    ui.draw();
  }

  function itemsTab(state) {
    const term = search.trim().toLowerCase();
    const visible = state.items.filter(i => (typeFilter === ALL || i.type === typeFilter) && (!term || i.logical.toLowerCase().includes(term) || i.type.toLowerCase().includes(term)));
    const groups = [];
    for (const item of visible) {
      let group = groups.find(g => g.type === item.type);
      if (!group) groups.push(group = { type: item.type, items: [] });
      group.items.push(item);
    }
    const root = state.file.replace(/[\\/][^\\/]*$/, '');
    const extra = typeFilter === ALL ? state.extra.filter(f => !term || f.toLowerCase().includes(term)) : [];
    const chosen = state.items.filter(i => selected.has(key(i.path)));
    const editable = chosen;
    const chosenExtra = state.extra.filter(f => selected.has(key(f)));
    if (!target || !state.available.includes(target)) target = editable.length && state.available.includes(editable[0].type) ? editable[0].type : state.available[0];
    const rows = [];
    for (const group of groups) {
      const files = group.items.map(i => i.path);
      const all = files.length > 0 && files.every(f => selected.has(key(f)));
      rows.push(h('tr', { class: 'group-row' },
        h('td', { class: 'center' }, ui.checkbox(null, all, value => toggle(files, value), { id: `group-${group.type}`, label: ui.format(s.selectGroup, group.type), disabled: !files.length })),
        h('td', { colSpan: 2 }, h('span', { text: group.type }), h('span', { class: 'badge', text: String(group.items.length) }))));
      for (const item of group.items) {
        const checked = selected.has(key(item.path));
        rows.push(h('tr', { class: checked && 'selected', title: item.imported ? ui.format(s.importedFrom, item.definedIn || '') : item.path },
          h('td', { class: 'center' }, ui.checkbox(null, checked, value => toggle([item.path], value), { id: `item-${item.logical}`, label: item.logical })),
          h('td', { class: 'path' }, h('a', { href: '#', class: 'link', text: item.logical, onclick: event => { event.preventDefault(); ui.run('open', { file: item.path }); } })),
          h('td', {}, item.imported ? h('span', { class: 'tag', text: s.imported }) : null, item.link ? h('span', { class: 'tag', text: s.link }) : null,
            item.exists ? null : h('span', { class: 'tag warning', text: s.missing }))));
      }
    }
    if (extra.length) {
      rows.push(h('tr', { class: 'group-row' }, h('td', {}), h('td', { colSpan: 2 }, h('span', { text: s.notIncluded }), h('span', { class: 'badge', text: String(extra.length) }))));
      for (const file of extra) {
        const relative = file.startsWith(root) ? file.slice(root.length + 1).replace(/\\/g, '/') : file;
        rows.push(h('tr', { class: ['extra', selected.has(key(file)) && 'selected'] },
          h('td', { class: 'center' }, ui.checkbox(null, selected.has(key(file)), value => toggle([file], value), { id: `extra-${relative}`, label: relative })),
          h('td', { class: 'path hint', text: relative }), h('td', {})));
      }
    }
    const typeOptions = [{ value: ALL, label: s.allTypes }, ...state.types.filter(t => t.count).map(t => ({ value: t.name, label: `${t.name} (${t.count})` }))];
    if (typeFilter !== ALL && !state.types.some(t => t.name === typeFilter && t.count)) typeFilter = ALL;
    return [
      ui.toolbar(
        ui.textbox(search, null, { id: 'search', class: 'search', placeholder: s.search, onInput: value => { search = value; ui.draw(); } }),
        ui.select(typeOptions, typeFilter, value => { typeFilter = value; ui.draw(); }, { id: 'type-filter', label: s.type }),
        ui.checkbox(s.showAll, state.showAll, value => ui.run('showAll', { value }), { id: 'show-all' })),
      h('div', { class: 'body' }, h('div', { class: 'split' },
        h('div', { class: 'list', id: 'items' },
          h('table', { class: 'table', id: 'item-table' },
            h('thead', {}, h('tr', {}, h('th', {}), h('th', { text: s.item }), h('th', {}))),
            h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 3, class: 'hint', text: s.none }))))),
        h('div', { class: 'details', id: 'details' },
          h('div', { class: 'section-title', id: 'selection', text: chosen.length + chosenExtra.length ? ui.format(s.selected, chosen.length + chosenExtra.length) : s.noSelection }),
          chosen.length ? h('ul', { class: 'chosen' }, chosen.slice(0, 50).map(i => h('li', { text: `${i.logical} — ${i.type}` }))) : null,
          h('div', { class: 'section' },
            ui.field(s.changeTo, ui.select(state.available, target, value => { target = value; ui.draw(); }, { id: 'new-type', label: s.changeTo })),
            h('div', { class: 'row' },
              ui.button(s.change, async () => {
                const files = editable.map(i => i.path);
                const result = await ui.run('setType', { files, type: target });
                if (result) ui.showStatus(ui.format(s.changed, target), false);
              }, { id: 'change-type', primary: true, disabled: !editable.length || editable.every(i => i.type === target) }),
              ui.button(s.exclude, async () => {
                const files = editable.map(i => i.path);
                if (!await ui.confirm(ui.format(s.excludeConfirm, files.length), s.exclude, s.excludeDetail)) return;
                if (await ui.run('exclude', { files })) toggle(files, false);
              }, { id: 'exclude', disabled: !editable.length }),
              state.showAll ? ui.button(s.include, async () => {
                if (await ui.run('include', { files: chosenExtra })) toggle(chosenExtra, false);
              }, { id: 'include', disabled: !chosenExtra.length }) : null,
              ui.button(s.clear, () => { selected.clear(); ui.draw(); }, { id: 'clear-selection', disabled: !selected.size }))))))
    ];
  }

  function buildActionsTab(state) {
    const label = { custom: s.custom, known: s.known, available: s.availableSource };
    const add = async () => {
      const result = await ui.run('addType', { name: newName });
      if (result) {
        ui.showStatus(ui.format(s.added, result.value), false);
        newName = '';
        ui.draw();
      }
    };
    return h('div', { class: 'body' }, h('div', { class: 'content scroll padded build-actions', id: 'build-actions' },
      h('div', { class: 'hint', text: s.buildActionsHint }),
      h('div', { class: 'row' },
        ui.field(s.newType, ui.textbox(newName, value => { newName = value; }, {
          id: 'new-type-name', placeholder: s.newTypePlaceholder, onInput: value => { newName = value; }, onEnter: () => add()
        })),
        ui.button(s.add, () => add(), { id: 'add-type', primary: true })),
      h('h2', { text: s.typesTitle }),
      h('table', { class: 'table', id: 'type-table' },
        h('thead', {}, h('tr', {}, h('th', { text: s.type }), h('th', { text: s.source }), h('th', { class: 'center', text: s.count }), h('th', {}))),
        h('tbody', {}, state.types.map(t => h('tr', { id: `type-${t.name}`, class: t.source === 'custom' && 'custom' },
          h('td', { text: t.name }), h('td', { class: 'hint', text: label[t.source] || t.source }), h('td', { class: 'center', text: ui.number(t.count) }),
          h('td', {}, t.source === 'custom' ? ui.button(s.remove, async () => {
            const result = await ui.run('removeType', { name: t.name });
            if (result) ui.showStatus(ui.format(s.removed, t.name), false);
          }, { id: `remove-type-${t.name}`, class: 'small', disabled: t.count > 0, title: t.count > 0 ? ui.format(s.inUse, t.count) : '' }) : null)))))));
  }

  function render(state) {
    if (state.request && (!request || state.request.id !== request.id)) {
      request = state.request;
      tab = request.tab;
    }
    const known = new Set([...state.items.map(i => key(i.path)), ...state.extra.map(key)]);
    for (const file of [...selected]) if (!known.has(file)) selected.delete(file);
    const custom = state.types.filter(t => t.source === 'custom').length;
    return h('div', { class: 'window item-types' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }), h('div', { class: 'subtitle', text: state.file }))),
      ui.tabs([{ id: 'items', label: s.items, badge: state.items.length }, { id: 'buildActions', label: s.buildActions, badge: custom || null }], tab,
        id => { tab = id; ui.draw(); }),
      tab === 'buildActions' ? buildActionsTab(state) : itemsTab(state),
      ui.footer(h('span', { class: 'hint', text: ui.format(s.engine, state.engine) }), ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
