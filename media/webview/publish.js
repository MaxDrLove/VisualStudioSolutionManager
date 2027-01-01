// Publish window (Visual Studio's Publish page): the publish profiles of the project with New Profile / Rename / Delete /
// Open File, the settings of Folder profiles (target location, configuration, platform, target framework, deployment mode,
// target runtime, file publish options), every property of the selected profile, and Publish with its status and output.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const property = { name: '', value: '' };

  async function create(state) {
    const values = await ui.prompt({
      title: s.newTitle, id: 'create', fields: [{ name: 'name', label: s.profileName, value: state.nextName }],
      validate: v => v.name.trim() ? '' : s.enterName
    });
    if (values) await ui.run('create', { name: values.name.trim() });
  }

  async function rename(profile) {
    const values = await ui.prompt({
      title: s.renameTitle, id: 'rename', fields: [{ name: 'name', label: s.newName, value: profile.name }],
      validate: v => v.name.trim() ? '' : s.enterName
    });
    if (values && values.name.trim() !== profile.name) await ui.run('rename', { from: profile.name, to: values.name.trim() });
  }

  async function remove(profile) {
    if (await ui.confirm(ui.format(s.deleteQuestion, profile.name), s.delete, s.deleteDetail)) await ui.run('remove', { name: profile.name });
  }

  // Folder profile settings, like Visual Studio's profile settings dialog: a Portable runtime allows neither a
  // self-contained deployment, a single file nor ReadyToRun, and trimming needs a self-contained deployment.
  function settings(state, profile) {
    const value = profile.settings;
    const set = changes => ui.run('setSettings', { name: profile.name, settings: changes });
    const portable = !value.runtime;
    return h('div', { class: 'section padded', id: 'settings' },
      h('h2', { text: `${s.target}: ${profile.kindLabel}` }),
      ui.field(s.location, h('div', { class: 'location' },
        ui.textbox(value.location, v => set({ location: v }), { id: 'location', label: s.location, placeholder: profile.defaultLocation }),
        ui.button(s.browse, () => ui.run('browse', { name: profile.name }), { id: 'browse-location', class: 'small' }))),
      h('div', { class: 'hint mono', id: 'target-folder', text: profile.folder ? ui.format(s.publishesTo, profile.folder) : s.unresolved }),
      ui.field(s.configuration, ui.select(state.configurations, value.configuration, v => set({ configuration: v || '' }), { id: 'configuration', label: s.configuration })),
      ui.field(s.platform, ui.select(state.platforms, value.platform || null, v => set({ platform: v || '' }), { id: 'platform', label: s.platform })),
      ui.field(s.framework, ui.select(state.frameworks, value.framework, v => set({ framework: v || '' }), { id: 'framework', label: s.framework })),
      ui.field(s.deployment, ui.select([{ value: 'false', label: s.frameworkDependent }, { value: 'true', label: s.selfContained, disabled: portable }],
        String(value.selfContained), v => set({ selfContained: v === 'true' }), { id: 'deployment', label: s.deployment })),
      ui.field(s.runtime, ui.select([{ value: '', label: s.portable }, ...state.runtimes], value.runtime, v => set({ runtime: v || '' }), { id: 'runtime', label: s.runtime })),
      h('h3', { text: s.fileOptions }),
      h('div', { class: 'options' },
        ui.checkbox(s.singleFile, value.singleFile, v => set({ singleFile: v }), { id: 'single-file', disabled: portable }),
        ui.checkbox(s.readyToRun, value.readyToRun, v => set({ readyToRun: v }), { id: 'ready-to-run', disabled: portable }),
        ui.checkbox(s.trim, value.trimmed, v => set({ trimmed: v }), { id: 'trim', disabled: !value.selfContained }),
        ui.checkbox(s.deleteExisting, value.deleteExisting, v => set({ deleteExisting: v }), { id: 'delete-existing' })),
      profile.problems.length ? h('div', { class: 'banner warning', id: 'problems' }, profile.problems.map(text => h('div', { text }))) : null);
  }

  // Every unconditional property of the profile (any kind): edit, remove, add.
  function propertyTable(profile) {
    const set = (name, value) => ui.run('setProperty', { name: profile.name, property: name, value });
    return h('div', { class: 'section padded', id: 'profile-properties' },
      h('h2', { text: s.properties }),
      h('table', { class: 'table' }, h('tbody', {}, profile.properties.map(p => h('tr', { id: `property-${p.name}` },
        h('td', { class: 'mono', text: p.name }),
        h('td', {}, ui.textbox(p.value, v => set(p.name, v), { id: `property-value-${p.name}`, label: p.name })),
        h('td', { class: 'actions' }, ui.button(s.remove, () => set(p.name, null), { id: `remove-property-${p.name}`, class: 'small' })))))),
      h('div', { class: 'package-actions' },
        ui.textbox(property.name, null, { id: 'new-property-name', label: s.name, placeholder: s.name, onInput: v => { property.name = v; } }),
        ui.textbox(property.value, null, { id: 'new-property-value', label: s.value, placeholder: s.value, onInput: v => { property.value = v; } }),
        ui.button(s.add, async () => {
          if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(property.name.trim())) return ui.showStatus(s.invalidName, true);
          if (await ui.run('setProperty', { name: profile.name, property: property.name.trim(), value: property.value })) {
            property.name = '';
            property.value = '';
            ui.draw();
          }
        }, { id: 'add-property', class: 'small' })));
  }

  function status(state) {
    const value = state.status;
    if (value.running) return h('div', { class: 'banner', id: 'publish-status', 'data-status': 'running', text: s.running });
    if (value.code === 0) {
      return h('div', { class: 'banner success', id: 'publish-status', 'data-status': 'success' },
        h('span', { text: ui.format(s.succeeded, value.folder, ui.number(value.seconds)) }), ' ',
        ui.button(s.openFolder, () => ui.run('openFolder', { folder: value.folder }), { id: 'open-folder', class: 'small' }));
    }
    if (value.error) return h('div', { class: 'banner error', id: 'publish-status', 'data-status': value.code === null ? 'cancelled' : 'failed', text: value.error });
    return null;
  }

  function render(state) {
    const profile = state.profiles.find(p => p.name === state.selected);
    const header = h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: ui.format(s.title, state.name) }),
      h('div', { class: 'subtitle', text: state.folder })));
    const toolbar = ui.toolbar(
      ui.field(s.profile, ui.select(state.profiles.map(p => ({ value: p.name, label: `${p.name} (${p.kindLabel})` })), profile ? profile.name : null,
        v => ui.run('select', { name: v }), { id: 'profile', label: s.profile, disabled: !state.profiles.length })),
      ui.button(s.newProfile, () => create(state), { id: 'new-profile' }),
      ui.button(s.rename, () => rename(profile), { id: 'rename-profile', disabled: !profile }),
      ui.button(s.delete, () => remove(profile), { id: 'delete-profile', disabled: !profile }),
      ui.button(s.openFile, () => ui.run('openFile', { name: profile.name }), { id: 'open-profile', disabled: !profile }),
      h('span', { class: 'spacer' }),
      ui.button(state.status.running ? s.running : s.publish, () => ui.run('publish', { name: profile.name }),
        { id: 'publish', primary: true, disabled: !profile || !profile.publishable || state.status.running }));
    const body = !profile
      ? h('div', { class: 'empty', id: 'no-profiles' }, h('p', { text: s.noProfiles }), ui.button(s.newProfile, () => create(state), { id: 'create-first', primary: true }))
      : h('div', {},
        state.supported ? null : h('div', { class: 'banner warning', id: 'not-sdk', text: s.notSdk }),
        profile.error ? h('div', { class: 'banner error', id: 'unreadable', text: ui.format(s.unreadable, profile.error) }) : null,
        !profile.error && profile.kind !== 'folder' ? h('div', { class: 'banner warning', id: 'not-folder', text: ui.format(s.notFolder, profile.kindLabel) }) : null,
        status(state),
        profile.settings ? settings(state, profile) : null,
        profile.user ? h('div', { class: 'hint padded', id: 'user-file', text: s.userFile }) : null,
        propertyTable(profile),
        state.status.log.length && state.status.profile === profile.name ? h('pre', { class: 'log', id: 'publish-log', text: state.status.log.join('\n') }) : null);
    return h('div', { class: 'window publish' }, header, toolbar, h('div', { class: 'scroll body' }, body));
  }

  ui.page(render);
})();
