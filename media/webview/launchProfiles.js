// Launch Profiles: the profiles of launchSettings.json (left, with New / Copy / Rename / Delete) and the settings of the
// selected one (right): the fields of its kind, its environment variables, and the profile used by Start and Debug.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let selected;
  let newVariable;

  function fieldControl(profile, field) {
    if (field.type === 'bool') {
      return h('div', { class: 'option' }, ui.checkbox(field.label, field.value,
        value => ui.run('set', { profile: profile.name, key: field.key, value }), { id: `field-${field.key}` }));
    }
    const box = ui.textbox(field.value, value => ui.run('set', { profile: profile.name, key: field.key, value }), { id: `field-${field.key}`, label: field.label });
    const browse = field.type === 'file' || field.type === 'folder'
      ? ui.button(s.browse, async () => {
        const picked = await ui.run('browse', { key: field.key });
        if (picked && picked.value) await ui.run('set', { profile: profile.name, key: field.key, value: picked.value });
      }, { id: `browse-${field.key}`, class: 'small' }) : null;
    return ui.field(field.label, h('div', { class: 'with-button' }, box, browse));
  }

  function variables(profile) {
    const rows = profile.variables.map(v => h('tr', { id: `variable-${v.name}` },
      h('td', { class: 'mono', text: v.name }),
      h('td', {}, ui.textbox(v.value, value => ui.run('setVariable', { profile: profile.name, name: v.name, value }), { id: `variable-value-${v.name}`, label: v.name })),
      h('td', { class: 'actions' }, ui.button(s.remove, () => ui.run('setVariable', { profile: profile.name, name: v.name, value: null }),
        { id: `variable-remove-${v.name}`, class: 'small' }))));
    if (newVariable) {
      const save = async () => {
        if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(newVariable.name.trim())) {
          ui.showStatus(s.invalidVariable, true);
          return;
        }
        if (await ui.run('setVariable', { profile: profile.name, name: newVariable.name.trim(), value: newVariable.value })) {
          newVariable = undefined;
          ui.draw();
        }
      };
      rows.push(h('tr', { class: 'editing' },
        h('td', {}, ui.textbox(newVariable.name, null, { id: 'new-variable-name', label: s.name, placeholder: s.name, onInput: v => { newVariable.name = v; }, onEnter: save })),
        h('td', {}, ui.textbox(newVariable.value, null, { id: 'new-variable-value', label: s.value, placeholder: s.value, onInput: v => { newVariable.value = v; }, onEnter: save })),
        h('td', { class: 'actions' },
          ui.button(s.ok, save, { id: 'new-variable-save', primary: true, class: 'small' }),
          ui.button(s.cancel, () => { newVariable = undefined; ui.draw(); }, { id: 'new-variable-cancel', class: 'small' }))));
    }
    return h('div', { class: 'section' },
      h('h2', { text: s.variables }),
      rows.length
        ? h('table', { class: 'table variables' }, h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.value }), h('th', { text: '' }))), h('tbody', {}, rows))
        : h('div', { class: 'hint', text: s.noVariables }),
      h('div', {}, ui.button(s.addVariable, () => {
        newVariable = { name: '', value: '' };
        ui.draw();
        const input = document.getElementById('new-variable-name');
        if (input) input.focus();
      }, { id: 'add-variable', icon: '+' })));
  }

  async function select(result) {
    if (result && typeof result.value === 'string') selected = result.value;
    newVariable = undefined;
    ui.draw();
  }

  function details(state, profile) {
    if (!profile) return h('div', { class: 'empty', text: state.profiles.length ? s.selectProfile : s.noProfiles });
    return [
      h('div', { class: 'profile-header' },
        h('h2', { text: profile.name }),
        h('span', { class: 'meta', text: ui.format(s.kind, profile.kind) }),
        profile.name === state.active
          ? h('span', { class: 'badge active', id: 'active', text: s.active })
          : profile.supported ? ui.button(s.useForStart, () => ui.run('setActive', { profile: profile.name }), { id: 'set-active', class: 'small' }) : null),
      profile.supported ? null : h('div', { class: 'hint', id: 'unsupported', text: s.unsupported }),
      h('div', { class: 'section fields' }, profile.fields.map(field => fieldControl(profile, field))),
      variables(profile),
      profile.other.length ? h('div', { class: 'hint', id: 'other', text: ui.format(s.other, profile.other.join(', ')) }) : null
    ];
  }

  function render(state) {
    const header = h('div', { class: 'header' }, h('div', { class: 'title' },
      h('h1', { text: `${s.title} — ${state.name}` }),
      h('span', { class: 'subtitle', text: ui.format(s.file, state.file) })),
      state.exists ? ui.button(s.open, () => ui.run('open'), { id: 'open-file', class: 'small' }) : null);
    if (!state.exists) {
      return h('div', { class: 'window launch-profiles' }, header, h('div', { class: 'padded section' },
        h('div', { class: 'hint', text: s.noLaunch }),
        h('div', {}, ui.button(s.createLaunch, () => ui.run('createLaunch'), { id: 'create-launch', primary: true }))));
    }
    if (!state.profiles.some(p => p.name === selected)) selected = state.active || state.profiles[0] && state.profiles[0].name;
    const profile = state.profiles.find(p => p.name === selected);
    const actions = ui.toolbar(
      ui.select([{ value: '', label: s.newProfile }, ...state.kinds], '', async kind => { if (kind) await select(await ui.run('add', { kind })); }, { id: 'new-profile', label: s.newProfile }),
      ui.button(s.copy, async () => select(await ui.run('copy', { profile: selected })), { id: 'copy-profile', class: 'small', disabled: !profile }),
      ui.button(s.rename, async () => {
        const result = await ui.prompt({
          title: s.rename, id: 'rename-dialog', fields: [{ name: 'name', label: s.profileName, value: selected }],
          validate: values => values.name.trim() ? undefined : s.emptyName
        });
        if (result) await select(await ui.run('rename', { profile: selected, name: result.name }));
        else ui.draw();
      }, { id: 'rename-profile', class: 'small', disabled: !profile }),
      ui.button(s.delete, async () => {
        if (await ui.confirm(ui.format(s.confirmDelete, selected), s.delete)) await ui.run('remove', { profile: selected });
      }, { id: 'delete-profile', class: 'small', disabled: !profile }));
    return h('div', { class: 'window launch-profiles' }, header,
      h('div', { class: 'split body' },
        h('div', { class: 'list-pane' }, actions,
          h('div', { class: 'list', id: 'profiles' }, state.profiles.map(p => h('div', ui.clickable({
            class: ['list-item', p.name === selected ? 'selected' : ''], id: `profile-${p.name}`,
            onclick: () => { selected = p.name; newVariable = undefined; ui.draw(); }
          }, p.name === selected),
          h('span', { class: 'name', text: p.name }),
          h('span', { class: 'meta', text: p.name === state.active ? `${p.kind} · ${s.active}` : p.kind }))))),
        h('div', { class: 'details scroll' }, details(state, profile))));
  }

  ui.page(render);
})();
