// Filters editor: filter tree of the project (.vcxproj.filters) with the files of each filter, the properties of the
// selected filter (Name, Extensions, UniqueIdentifier, ParseFiles, SourceControlFiles), New / Rename / Delete / Move
// filters, moving the selected files (Ctrl+click selects several) to another filter, and "Sort Files by Extension Masks".
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ROOT = '';
  const INVALID = /[/:*?"<>|;%$@]|^\\|\\$|\\\\/;
  const GUID = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const collapsed = new Set();
  // Selection: a filter name (ROOT = project root) or a set of file paths.
  let selection = { filter: undefined, files: new Set() };
  // Filter created, renamed or moved by the last edit: stays selected until the reloaded state contains it.
  let expected;

  const leaf = name => name.split('\\').pop();
  const parentOf = name => name.includes('\\') ? name.slice(0, name.lastIndexOf('\\')) : ROOT;
  const directory = state => state.project.replace(/[\\/][^\\/]*$/, '');
  const relative = (state, file) => {
    const base = directory(state) + '\\';
    return file.toLowerCase().startsWith(base.toLowerCase()) ? file.slice(base.length) : file;
  };
  const filterOf = (state, file) => file.filter && state.filters.some(f => same(f.name, file.filter)) ? state.filters.find(f => same(f.name, file.filter)).name : ROOT;

  // Every filter name, including parents only implied by a nested filter.
  function allFilters(state) {
    const names = new Map();
    for (const filter of state.filters) {
      const parts = filter.name.split('\\');
      for (let i = 1; i <= parts.length; i++) {
        const name = parts.slice(0, i).join('\\');
        if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
      }
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  }

  function selectedFiles(state) {
    return state.files.filter(file => selection.files.has(file.path));
  }

  function selectFilter(name, edited) {
    expected = edited ? name : undefined;
    selection = { filter: name, files: new Set() };
    ui.draw();
  }

  function selectFile(path, add) {
    if (add) {
      const files = new Set(selection.files);
      files.has(path) ? files.delete(path) : files.add(path);
      selection = { filter: undefined, files };
    } else selection = { filter: undefined, files: new Set([path]) };
    ui.draw();
  }

  const edit = operations => ui.run('edit', { operations });

  function validateName(state, name, parent, current) {
    const value = (name || '').trim();
    if (!value || INVALID.test(value) || value.includes('\\')) return s.invalidName;
    const full = parent ? `${parent}\\${value}` : value;
    if (!same(full, current) && allFilters(state).some(other => same(other, full))) return ui.format(s.exists, full);
    return undefined;
  }

  async function newFilter(state) {
    const parent = selection.filter || ROOT;
    const values = await ui.prompt({
      title: s.newTitle, id: 'new-filter-dialog', ok: s.create,
      fields: [
        { name: 'name', label: s.filterName, value: 'New Filter' },
        { name: 'extensions', label: s.extensions, value: '', placeholder: 'cpp;h' }
      ],
      validate: v => validateName(state, v.name, parent)
    });
    if (!values) return;
    const name = parent ? `${parent}\\${values.name.trim()}` : values.name.trim();
    if (await edit([{ op: 'create', name, extensions: values.extensions.trim() || undefined }])) {
      collapsed.delete(parent.toLowerCase());
      selectFilter(name, true);
    }
  }

  async function rename(state, to) {
    const name = selection.filter;
    if (!name) return;
    if (to === undefined) {
      const values = await ui.prompt({
        title: s.renameTitle, id: 'rename-filter', ok: s.rename.replace(/\.\.\.$/, ''),
        fields: [{ name: 'name', label: s.filterName, value: leaf(name) }],
        validate: v => validateName(state, v.name, parentOf(name), name)
      });
      if (!values) return;
      to = values.name.trim();
    } else if (validateName(state, to, parentOf(name), name)) {
      ui.showStatus(validateName(state, to, parentOf(name), name), true);
      return;
    }
    if (to === leaf(name)) return;
    if (await edit([{ op: 'rename', name, to }])) selectFilter(parentOf(name) ? `${parentOf(name)}\\${to}` : to, true);
  }

  async function remove() {
    const name = selection.filter;
    if (!name) return;
    if (await ui.confirm(ui.format(s.confirmDelete, name), s.delete, s.deleteDetail)) {
      if (await edit([{ op: 'delete', name }])) selectFilter(undefined);
    }
  }

  async function moveFilter(state) {
    const name = selection.filter;
    if (!name) return;
    const options = [{ value: ROOT, label: s.root }, ...allFilters(state)
      .filter(other => !same(other, name) && !other.toLowerCase().startsWith(`${name.toLowerCase()}\\`) && !same(other, parentOf(name)))];
    const values = await ui.prompt({
      title: s.moveTitle, id: 'move-filter', ok: s.move,
      fields: [{ name: 'parent', label: s.parent, type: 'select', value: options.find(o => o.value !== parentOf(name))?.value ?? ROOT, options }],
      validate: v => validateName(state, leaf(name), v.parent, name)
    });
    if (!values) return;
    if (await edit([{ op: 'move', name, parent: values.parent || null }])) selectFilter(values.parent ? `${values.parent}\\${leaf(name)}` : leaf(name), true);
  }

  async function moveFiles(state, target) {
    const files = selectedFiles(state);
    if (!files.length) return;
    await edit([{ op: 'assign', files: files.map(file => ({ path: file.path, filter: target || null })) }]);
  }

  async function sort() {
    const result = await ui.run('sort');
    if (result) ui.showStatus(result.value ? ui.format(s.sorted, result.value) : s.nothingToSort);
  }

  const key = handler => event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handler(event);
    }
  };

  function filterRow(state, name, depth, files) {
    const filter = state.filters.find(f => same(f.name, name));
    const children = allFilters(state).filter(other => same(parentOf(other), name));
    const own = files.filter(file => same(filterOf(state, file), name));
    const open = !collapsed.has(name.toLowerCase());
    const hasChildren = children.length + own.length > 0;
    const toggle = () => { open ? collapsed.add(name.toLowerCase()) : collapsed.delete(name.toLowerCase()); ui.draw(); };
    const row = h('div', {
      class: ['tree-row', 'filter-row', selection.filter === name && 'selected'], id: `filter-${name}`, tabIndex: 0, role: 'treeitem',
      'aria-expanded': hasChildren ? String(open) : undefined, title: filter && filter.extensions ? `${s.extensions}: ${filter.extensions}` : name,
      onclick: () => selectFilter(name),
      onkeydown: event => {
        // Right expands and Left collapses, as in the Visual Studio tree.
        if (hasChildren && event.key === (open ? 'ArrowLeft' : 'ArrowRight')) { event.preventDefault(); toggle(); return; }
        key(() => selectFilter(name))(event);
      }
    }, h('span', { class: 'tree-indent', 'data-depth': String(depth) }),
    h('span', {
      class: 'twistie', text: hasChildren ? (open ? '▾' : '▸') : '',
      onclick: event => {
        event.stopPropagation();
        toggle();
      }
    }), h('span', { class: 'pm-icon', 'aria-hidden': 'true', text: '▣' }), h('span', { text: leaf(name) }),
    filter && filter.extensions ? h('span', { class: 'hint small', text: filter.extensions }) : null);
    if (!open) return [row];
    return [row, ...children.flatMap(child => filterRow(state, child, depth + 1, files)), ...own.map(file => fileRow(state, file, depth + 1))];
  }

  function fileRow(state, file, depth) {
    const index = state.files.indexOf(file);
    return h('div', {
      class: ['tree-row', 'file-row', selection.files.has(file.path) && 'selected'], id: `file-${index}`, tabIndex: 0, role: 'treeitem',
      title: `${file.path} (${file.type})`, onclick: event => selectFile(file.path, event.ctrlKey || event.metaKey),
      onkeydown: key(event => selectFile(file.path, event.ctrlKey || event.metaKey)), ondblclick: () => ui.run('open', { file: file.path })
    }, h('span', { class: 'tree-indent', 'data-depth': String(depth) }), h('span', { class: 'twistie' }),
    h('span', { class: 'pm-icon', 'aria-hidden': 'true', text: '▫' }), h('span', { text: relative(state, file.path) }),
    h('span', { class: 'hint small', text: file.type }));
  }

  function tree(state) {
    const roots = allFilters(state).filter(name => !name.includes('\\'));
    const loose = state.files.filter(file => filterOf(state, file) === ROOT);
    return h('div', { class: 'list cpp-tree', id: 'tree', role: 'tree' },
      h('div', {
        class: ['tree-row', 'filter-row', selection.filter === ROOT && 'selected'], id: 'filter-root', tabIndex: 0, role: 'treeitem',
        onclick: () => selectFilter(ROOT), onkeydown: key(() => selectFilter(ROOT))
      }, h('span', { class: 'pm-icon', 'aria-hidden': 'true', text: '◆' }), h('span', { class: 'name', text: state.name || leaf(state.project) })),
      roots.flatMap(name => filterRow(state, name, 1, state.files)),
      loose.map(file => fileRow(state, file, 1)));
  }

  function filterDetails(state) {
    const name = selection.filter;
    const filter = state.filters.find(f => same(f.name, name));
    const own = state.files.filter(file => same(filterOf(state, file), name));
    if (name === ROOT) {
      return [h('h2', { text: s.root }), h('div', { class: 'hint', text: ui.format(s.files, own.length) }),
        state.exists ? null : h('div', { class: 'hint', text: s.noFile })];
    }
    const flag = value => value ? String(value).toLowerCase() : null;
    const rows = [
      { key: 'Name', label: s.name, value: leaf(name), editor: 'text' },
      { key: 'Extensions', label: s.extensions, value: filter ? filter.extensions || '' : '', editor: 'text', description: s.extensionsHelp },
      { key: 'UniqueIdentifier', label: s.uniqueIdentifier, value: filter ? filter.uniqueIdentifier || '' : '', editor: 'text', description: s.identifierHelp },
      { key: 'ParseFiles', label: s.parseFiles, value: filter ? flag(filter.parseFiles) : null, editor: 'select', options: [{ value: null, label: s.default }, { value: 'true', label: s.yes }, { value: 'false', label: s.no }] },
      { key: 'SourceControlFiles', label: s.sourceControlFiles, value: filter ? flag(filter.sourceControlFiles) : null, editor: 'select', options: [{ value: null, label: s.default }, { value: 'true', label: s.yes }, { value: 'false', label: s.no }] }
    ];
    const description = ui.description();
    return [h('h2', { text: name }),
      ui.propertyGrid({
        id: 'properties', flat: true, categories: [{ name: s.properties, rows }],
        onSelect: row => description.show(row.label, row.description),
        onChange: (row, value) => {
          if (row.key === 'Name') return void rename(state, (value || '').trim());
          if (row.key === 'UniqueIdentifier' && value && !GUID.test(value.trim())) return void ui.showStatus(s.invalidGuid, true);
          const text = value === null || value === undefined ? null : String(value).trim();
          void edit([{ op: 'set', name, field: row.key, value: text || null }]);
        }
      }),
      description.element,
      h('div', { class: 'hint', text: ui.format(s.files, own.length) })];
  }

  function fileDetails(state) {
    const files = selectedFiles(state);
    const filters = allFilters(state);
    const current = files.length && files.every(file => same(filterOf(state, file), filterOf(state, files[0]))) ? filterOf(state, files[0]) : undefined;
    return [h('h2', { text: files.length === 1 ? relative(state, files[0].path) : ui.format(s.filesSelected, files.length) }),
      files.length === 1 ? h('dl', { class: 'properties' }, h('dt', { text: s.file }), h('dd', { text: files[0].path }),
        h('dt', { text: s.itemType }), h('dd', { text: files[0].type })) : null,
      ui.field(s.moveFiles, ui.select([{ value: ROOT, label: s.root }, ...filters], current === undefined ? null : current,
        value => value !== null && moveFiles(state, value), { id: 'move-files', label: s.moveFiles })),
      files.length === 1 ? ui.button(s.open, () => ui.run('open', { file: files[0].path }), { id: 'open' }) : null];
  }

  function details(state) {
    let content;
    if (selection.filter !== undefined) content = filterDetails(state);
    else if (selection.files.size) content = fileDetails(state);
    else content = [h('div', { class: 'hint', text: s.selectHint })];
    return h('div', { class: 'details', id: 'details' }, content);
  }

  function render(state) {
    const names = allFilters(state);
    if (expected && names.includes(expected)) expected = undefined;
    if (selection.filter && selection.filter !== expected && !names.includes(selection.filter)) selection.filter = undefined;
    for (const file of [...selection.files]) if (!state.files.some(f => f.path === file)) selection.files.delete(file);
    const filterSelected = !!selection.filter;
    return h('div', { class: 'window cpp-filters' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: state.path }))),
      ui.toolbar(
        ui.button(s.newFilter, () => newFilter(state), { id: 'new-filter', disabled: !!selection.files.size }),
        ui.button(s.rename, () => rename(state), { id: 'rename', disabled: !filterSelected }),
        ui.button(s.delete, () => remove(), { id: 'delete', disabled: !filterSelected }),
        ui.button(s.moveTo, () => moveFilter(state), { id: 'move', disabled: !filterSelected }),
        ui.button(s.sort, () => sort(), { id: 'sort', disabled: !state.filters.some(f => f.extensions) }),
        h('span', { class: 'spacer' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      h('div', { class: 'split' }, tree(state), details(state)));
  }

  // Page commands: { select: filter name } selects a filter, { selectFiles: [paths] } selects files (tests, tree).
  ui.page(render, message => {
    if (message.select !== undefined) selectFilter(message.select);
    else if (message.selectFiles) {
      selection = { filter: undefined, files: new Set(message.selectFiles.map(file => ui.state.files.find(f => same(f.path, file))?.path ?? file)) };
      ui.draw();
    }
  });
})();
