// Environment Manager: launch profiles (left) with their environment and variables (right), and the configuration files
// appsettings.{Environment}.json (second tab) with Create / Open / Delete.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'profiles';
  let selected;
  let newVariable;
  let newFile;

  const custom = '\u0000custom';

  async function chooseEnvironment(profile, value) {
    if (value !== custom) {
      await ui.run('setEnvironment', { profile: profile.name, value: value || null });
      return;
    }
    const result = await ui.prompt({
      title: s.newEnvironment, id: 'new-environment', fields: [{ name: 'name', label: s.environmentName, value: '' }],
      validate: values => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(values.name.trim()) ? undefined : s.invalidName
    });
    if (result) await ui.run('setEnvironment', { profile: profile.name, value: result.name.trim() });
    else ui.draw();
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

  function profilesTab(state) {
    if (!state.launchExists) {
      return h('div', { class: 'padded section' },
        h('div', { class: 'hint', text: s.noLaunch }),
        h('div', {}, ui.button(s.createLaunch, () => ui.run('createLaunch'), { id: 'create-launch', primary: true })));
    }
    if (!state.profiles.some(p => p.name === selected)) selected = state.profiles[0] && state.profiles[0].name;
    const profile = state.profiles.find(p => p.name === selected);
    const options = [{ value: '', label: s.notSet }, ...state.environments.map(e => ({ value: e, label: e })), { value: custom, label: s.newEnvironment }];
    return h('div', { class: 'split' },
      h('div', { class: 'list', id: 'profiles' }, state.profiles.map(p => h('div', ui.clickable({
        class: ['list-item', p.name === selected ? 'selected' : ''], id: `profile-${p.name}`,
        onclick: () => { selected = p.name; newVariable = undefined; ui.draw(); }
      }, p.name === selected),
      h('span', { class: 'name', text: p.name }),
      h('span', { class: 'meta', text: p.environment || s.notSet }),
      h('span', { class: 'summary', text: ui.format(s.command, p.commandName) })))),
      h('div', { class: 'details' }, profile
        ? [
          h('h2', { text: profile.name }),
          ui.field(s.environment, ui.select(options, profile.environment || '', value => chooseEnvironment(profile, value), { id: 'environment', label: s.environment })),
          h('div', { class: 'hint', text: ui.format(s.variableHint, profile.variable) }),
          variables(profile),
          h('div', {}, ui.button(s.open, () => ui.run('open', { launch: true }), { id: 'open-launch' }))
        ]
        : h('div', { class: 'empty', text: s.selectProfile })));
  }

  function filesTab(state) {
    const rows = [];
    rows.push(h('tr', { id: 'settings-base' },
      h('td', { class: 'mono', text: 'appsettings.json' }),
      h('td', { text: state.base ? s.base : s.missing }),
      h('td', { class: 'actions' }, state.base ? ui.button(s.open, () => ui.run('open', { environment: '' }), { id: 'open-base', class: 'small' }) : null)));
    for (const f of state.files) {
      rows.push(h('tr', { id: `settings-${f.environment}` },
        h('td', { class: 'mono', text: f.file }),
        h('td', { text: f.profiles.length ? ui.format(s.usedBy, f.profiles.join(', ')) : '' }),
        h('td', { class: 'actions' },
          ui.button(s.open, () => ui.run('open', { environment: f.environment }), { id: `open-${f.environment}`, class: 'small' }),
          ui.button(s.delete, async () => {
            if (await ui.confirm(ui.format(s.confirmDelete, f.file), s.delete)) await ui.run('deleteSettings', { environment: f.environment });
          }, { id: `delete-${f.environment}`, class: 'small' }))));
    }
    const create = async () => {
      const name = newFile.name.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) {
        ui.showStatus(s.invalidName, true);
        return;
      }
      if (state.files.some(f => f.environment.toLowerCase() === name.toLowerCase())) {
        ui.showStatus(ui.format(s.exists, `appsettings.${name}.json`), true);
        return;
      }
      if (await ui.run('createSettings', { environment: name, copy: newFile.copy })) {
        newFile = undefined;
        ui.draw();
      }
    };
    return h('div', { class: 'padded section' },
      h('table', { class: 'table settings' }, h('tbody', {}, rows)),
      newFile
        ? h('div', { class: 'section new-file' },
          ui.field(s.environmentName, ui.textbox(newFile.name, null, { id: 'new-settings-name', label: s.environmentName, onInput: v => { newFile.name = v; }, onEnter: create })),
          ui.checkbox(s.copyBase, newFile.copy, value => { newFile.copy = value; }, { id: 'new-settings-copy' }),
          h('div', { class: 'package-actions' },
            ui.button(s.create, create, { id: 'new-settings-create', primary: true }),
            ui.button(s.cancel, () => { newFile = undefined; ui.draw(); }, { id: 'new-settings-cancel' })))
        : h('div', {}, ui.button(s.createSettings, () => {
          newFile = { name: '', copy: !!state.base };
          ui.draw();
          const input = document.getElementById('new-settings-name');
          if (input) input.focus();
        }, { id: 'add-settings', icon: '+' })));
  }

  function render(state) {
    return h('div', { class: 'window environments' },
      h('div', { class: 'header' }, h('div', { class: 'title' },
        h('h1', { text: ui.format(s.title, state.name) }),
        h('span', { class: 'subtitle', text: ui.format(s.launchFile, state.launchFile) }))),
      ui.tabs([{ id: 'profiles', label: s.profiles }, { id: 'files', label: s.settings, badge: state.files.length }], tab, id => { tab = id; ui.draw(); }),
      h('div', { class: 'scroll body' }, tab === 'profiles' ? profilesTab(state) : filesTab(state)));
  }

  ui.page(render);
})();
