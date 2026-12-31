// Visual C++ Build Customization Files: check the customizations the project imports (masm, marmasm, lc, CUDA...),
// "Find Existing..." adds another .targets file to the list; OK / Apply write the ExtensionSettings and
// ExtensionTargets imports, Cancel discards the changes.
'use strict';
(() => {
  const { h, strings: s } = ui;
  // Pending check states by lower-case .targets path, and files added with Find Existing.
  const pending = new Map();
  const added = [];
  const lower = value => String(value || '').toLowerCase();

  function rows(state) {
    const list = [...state.customizations];
    for (const file of added) if (!list.some(c => lower(c.targets) === lower(file)))
      list.push({ name: file.replace(/^.*[\\/]/, '').replace(/\.targets$/i, ''), targets: file, props: null, rules: null, builtIn: false, exists: true, enabled: false });
    return list;
  }

  const checked = item => pending.has(lower(item.targets)) ? pending.get(lower(item.targets)) : item.enabled;

  function changes(state) {
    const enable = [];
    const disable = [];
    for (const item of rows(state)) {
      const value = checked(item);
      if (value && !item.enabled) enable.push(item.targets);
      if (!value && item.enabled) disable.push(item.targets);
    }
    return { enable, disable };
  }

  async function apply(state, close) {
    const value = changes(state);
    const result = await ui.run(close ? 'ok' : 'apply', value);
    if (result && !close) {
      pending.clear();
      added.length = 0;
      ui.draw();
    }
  }

  async function findExisting() {
    const result = await ui.run('findExisting', {});
    if (result && result.value) {
      if (!added.some(file => lower(file) === lower(result.value))) added.push(result.value);
      pending.set(lower(result.value), true);
      ui.draw();
    }
  }

  function render(state) {
    const list = rows(state);
    const dirty = changes(state);
    return h('div', { class: 'window cpp-build-customizations' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: s.subtitle }))),
      h('div', { class: 'scroll padded' },
        h('div', { class: 'section' }, h('h2', { text: s.available }),
          list.length ? h('table', { class: 'table', id: 'customizations' },
            h('thead', {}, h('tr', {}, h('th', { class: 'center' }), h('th', { text: s.name }), h('th', { text: s.path }))),
            h('tbody', {}, list.map((item, i) => h('tr', { title: item.rules ? ui.format(s.rules, item.rules) : item.targets },
              h('td', { class: 'center' }, ui.checkbox('', checked(item), value => {
                pending.set(lower(item.targets), value);
                ui.draw();
              }, { id: `customization-${i}`, label: item.name })),
              h('td', {}, h('span', { text: item.name }), item.builtIn ? h('span', { class: 'tag cbc-tag', text: s.builtIn }) : null,
                item.exists ? null : h('span', { class: 'tag error cbc-tag', text: s.missing })),
              h('td', { class: 'wrap', text: item.targets })))))
            : h('div', { class: 'empty', text: s.none }),
          h('div', { class: 'hint', text: ui.format(s.folder, state.folder) })),
        state.unresolved.length ? h('div', { class: 'section' }, h('h3', { text: s.unresolved }),
          h('ul', {}, state.unresolved.map(item => h('li', { text: `${item.project} (${item.group})` })))) : null),
      ui.footer(ui.button(s.findExisting, () => findExisting(), { id: 'find-existing' }),
        ui.button(ui.strings.ok, () => apply(state, true), { id: 'ok', primary: true }),
        ui.button(ui.strings.cancel, () => ui.run('cancel'), { id: 'cancel' }),
        ui.button(ui.strings.apply, () => apply(state, false), { id: 'apply', disabled: !dirty.enable.length && !dirty.disable.length })));
  }

  ui.page(render);
})();
