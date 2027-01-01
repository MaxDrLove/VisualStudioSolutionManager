// Settings designer: the Visual Studio grid Name / Type / Scope / Value edited in place, Add / Remove Setting,
// Access Modifier (code generation) and View Code.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let selected = new Set();

  function choose(event, name) {
    if (event.ctrlKey || event.metaKey) selected.has(name) ? selected.delete(name) : selected.add(name);
    else selected = new Set([name]);
    for (const row of document.querySelectorAll('[data-name]')) row.classList.toggle('selected', selected.has(row.dataset.name));
    const remove = document.getElementById('remove');
    if (remove) remove.disabled = !selected.size;
  }

  async function add() {
    const result = await ui.run('add');
    if (result) {
      selected = new Set([result.value]);
      ui.draw();
      const name = document.getElementById(`name-${result.value}`);
      if (name) {
        name.focus();
        name.select();
      }
    }
  }

  async function rename(state, setting, value) {
    const name = value.trim();
    if (name === setting.name) return;
    const problem = !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ? ui.format(s.invalid, name)
      : state.settings.some(x => x !== setting && x.name.toLowerCase() === name.toLowerCase()) ? ui.format(s.duplicate, name) : undefined;
    if (problem) {
      ui.showStatus(problem, true);
      ui.draw();
      return;
    }
    if (await ui.run('rename', { name: setting.name, newName: name })) {
      if (selected.delete(setting.name)) selected.add(name);
    } else ui.draw();
  }

  async function set(setting, field, value) {
    if (!await ui.run('set', { name: setting.name, field, value })) ui.draw();
  }

  function valueEditor(setting) {
    const id = `value-${setting.name}`;
    if (setting.type === 'System.Boolean') {
      const value = /^true$/i.test(setting.value) ? 'True' : /^false$/i.test(setting.value) ? 'False' : setting.value;
      return ui.select(['False', 'True'], value, v => set(setting, 'value', v), { id, label: s.value });
    }
    return ui.textbox(setting.value, v => set(setting, 'value', v), { id, label: s.value });
  }

  function render(state) {
    selected = new Set([...selected].filter(name => state.settings.some(x => x.name === name)));
    const vb = state.language === 'vb';
    const subtitle = [state.project ? ui.format(s.project, state.project) : s.noProject,
      state.access !== 'none' && state.designer ? ui.format(s.generated, `${state.className} (${state.designer})`) : '',
      state.generation ? state.config ? ui.format(s.config, state.config) : s.noConfig : ''].filter(Boolean).join(' · ');
    const access = [{ value: 'internal', label: vb ? s.friend : s.internal }, { value: 'public', label: s.public }];
    if (state.access === 'none') access.push({ value: 'none', label: s.noCodeGeneration, disabled: true });
    return h('div', { class: 'window settings' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', text: subtitle })),
        ui.field(s.accessModifier, ui.select(access, state.access, value => ui.run('access', { value }),
          { id: 'access', label: s.accessModifier, disabled: !state.generation }))),
      ui.toolbar(
        ui.button(s.add, add, { id: 'add-setting', icon: '+' }),
        ui.button(s.remove, () => ui.run('remove', { names: [...selected] }), { id: 'remove', icon: '✕', disabled: !selected.size }),
        h('span', { class: 'spacer' }),
        ui.button(s.viewCode, () => ui.run('viewCode'), { id: 'view-code', disabled: !state.generation })),
      h('div', { class: 'hint padded', text: s.hint }),
      state.error ? h('div', { class: 'empty', text: state.error })
        : h('div', { class: 'scroll', id: 'settings' },
          h('table', { class: 'table settings-grid' },
            h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.type }), h('th', { text: s.scope }), h('th', { text: s.value }))),
            h('tbody', {}, state.settings.map(setting => h('tr', ui.clickable({
              class: [selected.has(setting.name) && 'selected'], id: `row-${setting.name}`, 'data-name': setting.name,
              onclick: event => choose(event, setting.name)
            }),
            h('td', {}, ui.textbox(setting.name, value => rename(state, setting, value), { id: `name-${setting.name}`, label: s.name })),
            h('td', {}, ui.select(state.types, setting.type, value => set(setting, 'type', value), { id: `type-${setting.name}`, label: s.type })),
            h('td', {}, ui.select([{ value: 'User', label: s.user }, { value: 'Application', label: s.application }], setting.scope,
              value => set(setting, 'scope', value), {
                id: `scope-${setting.name}`, label: s.scope, disabled: setting.type === '(Connection string)', title: setting.type === '(Connection string)' ? s.connectionHint : ''
              })),
            h('td', {}, h('div', { class: 'settings-value' }, valueEditor(setting),
              setting.error ? h('span', { class: 'tag error', title: setting.error, text: '!' }) : null)))))),
          state.settings.length ? null : h('div', { class: 'empty', text: s.empty })));
  }

  ui.page(render);
})();
