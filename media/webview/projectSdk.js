// Project SDK Manager: the project's MSBuild SDKs (name and version, in the form the project uses), the global.json
// that selects the .NET SDK (version, rollForward, allowPrerelease, msbuild-sdks) with create/save/delete, the
// installed .NET SDKs and the SDKs resolved for the project.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const OTHER = '\u0001other';
  let sdks;
  let sdksKey;
  let global;
  let globalKey;

  const directoryOf = file => file.replace(/[\\/][^\\/]*$/, '');
  const separator = file => file.includes('\\') ? '\\' : '/';

  function resetSdks(state) {
    const key = JSON.stringify(state.sdks.map(x => [x.name, x.version]));
    if (!sdks || key !== sdksKey) {
      sdks = state.sdks.map(x => ({ name: x.name, version: x.version || '' }));
      sdksKey = key;
    }
  }

  function resetGlobal(state) {
    const key = JSON.stringify(state.globalJson) + state.file;
    if (global && key === globalKey) return;
    globalKey = key;
    const g = state.globalJson;
    global = g
      ? {
        path: g.path, exists: true, version: g.version || '', rollForward: g.rollForward || '',
        allowPrerelease: g.allowPrerelease === null || g.allowPrerelease === undefined ? '' : String(g.allowPrerelease),
        msbuildSdks: Object.entries(g.msbuildSdks || {})
      }
      : { path: state.defaultGlobalJson, exists: false, version: state.resolved || '', rollForward: 'latestFeature', allowPrerelease: '', msbuildSdks: [] };
  }

  async function chooseName(index) {
    const values = await ui.prompt({
      title: s.otherTitle, id: 'sdk-other', fields: [{ name: 'name', label: s.otherName, value: sdks[index].name }],
      validate: v => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(v.name.trim()) ? undefined : s.otherName
    });
    if (values) sdks[index].name = values.name.trim();
    ui.draw();
  }

  async function addSdk(state) {
    const values = await ui.prompt({
      title: s.addSdk, id: 'add-sdk-dialog',
      fields: [{ name: 'name', label: s.otherName, type: 'select', value: state.known.find(k => !sdks.some(x => x.name === k.name))?.name || state.known[0].name,
        options: state.known.map(k => k.name) }, { name: 'version', label: s.version, value: '' }],
      validate: v => sdks.some(x => x.name.toLowerCase() === String(v.name).toLowerCase()) ? ui.format(s.duplicate, v.name) : undefined
    });
    if (values) {
      sdks.push({ name: values.name, version: values.version.trim() });
      ui.draw();
    }
  }

  async function addMsbuildSdk() {
    const values = await ui.prompt({
      title: s.addMsbuildSdk, id: 'msbuild-sdk-dialog',
      fields: [{ name: 'name', label: s.otherName, value: '' }, { name: 'version', label: s.version, value: '' }],
      validate: v => !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(v.name.trim()) ? s.otherName : !v.version.trim() ? s.version : undefined
    });
    if (values) {
      global.msbuildSdks = global.msbuildSdks.filter(([name]) => name.toLowerCase() !== values.name.trim().toLowerCase());
      global.msbuildSdks.push([values.name.trim(), values.version.trim()]);
      ui.draw();
    }
  }

  async function saveGlobal() {
    const any = global.version.trim() || global.rollForward || global.allowPrerelease;
    const sdk = any ? {
      version: global.version.trim() || null, rollForward: global.rollForward || null,
      allowPrerelease: global.allowPrerelease === '' ? null : global.allowPrerelease === 'true'
    } : null;
    const result = await ui.run('saveGlobalJson', { path: global.path, sdk, msbuildSdks: Object.fromEntries(global.msbuildSdks) });
    if (result) ui.showStatus(ui.format(s.saved, result.value.resolved || '?'), false);
  }

  async function deleteGlobal() {
    if (!await ui.confirm(ui.format(s.deleteConfirm, global.path), s.delete, s.deleteDetail)) return;
    const result = await ui.run('saveGlobalJson', { path: global.path, delete: true });
    if (result) ui.showStatus(ui.format(s.deleted, result.value.resolved || '?'), false);
  }

  function sdkSection(state) {
    const form = { attribute: s.formAttribute, element: s.formElement, import: s.formImport, none: s.formNone }[state.form];
    const editable = state.form !== 'none';
    const resolvedOf = name => state.resolvedSdks.find(r => r.name.toLowerCase() === name.toLowerCase());
    const describe = name => state.known.find(k => k.name.toLowerCase() === name.toLowerCase());
    const changed = JSON.stringify(sdks.map(x => [x.name, x.version || null])) !== JSON.stringify(state.sdks.map(x => [x.name, x.version || null]));
    return h('div', { class: 'section', id: 'sdks' },
      h('h2', { text: s.projectSdks }),
      h('div', { class: 'hint', id: 'form', text: form }),
      editable ? h('table', { class: 'table', id: 'sdk-table' },
        h('thead', {}, h('tr', {}, h('th', { text: s.sdk }), h('th', { text: s.version }), h('th', { text: s.description }), h('th', { text: s.resolvedPath }), h('th', {}))),
        h('tbody', {}, sdks.map((sdk, index) => {
          const known = describe(sdk.name);
          const options = [...state.known.map(k => ({ value: k.name, label: k.name })),
            ...known ? [] : [{ value: sdk.name, label: sdk.name }], { separator: true }, { value: OTHER, label: s.other }];
          const resolved = resolvedOf(sdk.name);
          return h('tr', {},
            h('td', {}, ui.select(options, sdk.name, value => {
              if (value === OTHER) void chooseName(index);
              else { sdk.name = value; ui.draw(); }
            }, { id: `sdk-name-${index}`, label: s.sdk })),
            h('td', {}, ui.textbox(sdk.version, null, {
              id: `sdk-version-${index}`, label: s.version, placeholder: known && known.bundled ? s.bundled : s.nuget, title: s.versionHint,
              onInput: value => { sdk.version = value.trim(); ui.draw(); }
            })),
            h('td', { class: 'wrap hint', text: known ? known.description : '' }),
            h('td', { class: 'wrap path', text: resolved ? `${resolved.version ? `${resolved.version} — ` : ''}${resolved.path}` : '' }),
            h('td', {}, ui.button(s.remove, () => { sdks.splice(index, 1); ui.draw(); },
              { id: `sdk-remove-${index}`, class: 'small', disabled: sdks.length < 2 || state.form === 'import' })));
        }))) : null,
      editable ? h('div', { class: 'row' },
        ui.button(s.addSdk, () => addSdk(state), { id: 'add-sdk', disabled: state.form === 'import' }),
        h('span', { class: 'spacer' }),
        ui.button(s.reset, () => { sdks = null; resetSdks(state); ui.draw(); }, { id: 'reset-sdks', disabled: !changed }),
        ui.button(s.applySdks, async () => {
          const result = await ui.run('setSdks', { sdks: sdks.map(x => ({ name: x.name, version: x.version || null })) });
          if (result) ui.showStatus(s.applied, false);
        }, { id: 'apply-sdks', primary: true, disabled: !changed || !sdks.length })) : null,
      state.sdks.length ? h('div', { class: 'hint' }, state.sdks.map(x => h('a', {
        href: '#', class: 'link', text: `${x.name}${x.version ? `/${x.version}` : ''} — ${ui.format(s.line, x.line)}  `,
        onclick: event => { event.preventDefault(); ui.run('open', { line: x.line }); }
      }))) : null);
  }

  function globalSection(state) {
    const g = state.globalJson;
    const locations = g ? [g.path] : [...new Set([state.defaultGlobalJson, `${directoryOf(state.file)}${separator(state.file)}global.json`])];
    const changedSdks = global.msbuildSdks;
    return h('div', { class: 'section', id: 'global-json' },
      h('h2', { text: s.globalJson }),
      g ? h('div', {}, h('span', { class: 'hint', text: `${s.path} ` }),
        h('a', { href: '#', class: 'link', id: 'global-path', text: g.path, onclick: event => { event.preventDefault(); ui.run('open', { file: g.path }); } }))
        : h('div', {}, h('div', { class: 'hint', id: 'no-global', text: s.noGlobalJson }),
          ui.field(s.createIn, ui.select(locations, global.path, value => { global.path = value; }, { id: 'global-location', label: s.createIn }))),
      g && g.error ? h('div', { class: 'warning-line', text: ui.format(s.parseError, g.error) }) : null,
      g && g.comments ? h('div', { class: 'warning-line', id: 'global-comments', text: s.comments }) : null,
      g && g.other.length ? h('div', { class: 'hint', text: ui.format(s.otherKeys, g.other.join(', ')) }) : null,
      h('div', { class: 'form' },
        ui.field(s.sdkVersion, ui.textbox(global.version, value => { global.version = value; }, { id: 'global-version', placeholder: s.notSet, onInput: value => { global.version = value; } })),
        ui.field(s.rollForward, ui.select([{ value: '', label: s.notSet }, ...state.rollForward], global.rollForward, value => { global.rollForward = value || ''; },
          { id: 'global-rollForward', label: s.rollForward })),
        ui.field(s.allowPrerelease, ui.select([{ value: '', label: s.notSet }, { value: 'true', label: s.true }, { value: 'false', label: s.false }],
          global.allowPrerelease, value => { global.allowPrerelease = value || ''; }, { id: 'global-allowPrerelease', label: s.allowPrerelease }))),
      h('div', { class: 'section-title', text: s.msbuildSdks }),
      changedSdks.length ? h('table', { class: 'table', id: 'msbuild-sdks' },
        h('tbody', {}, changedSdks.map((entry, index) => h('tr', {},
          h('td', { text: entry[0] }),
          h('td', {}, ui.textbox(entry[1], value => { entry[1] = value.trim(); }, { id: `msbuild-sdk-version-${entry[0]}`, label: s.version, onInput: value => { entry[1] = value.trim(); } })),
          h('td', {}, ui.button(s.remove, () => { changedSdks.splice(index, 1); ui.draw(); }, { id: `msbuild-sdk-remove-${entry[0]}`, class: 'small' }))))))
        : h('div', { class: 'hint', text: s.noMsbuildSdks }),
      h('div', { class: 'row' },
        ui.button(s.addMsbuildSdk, () => addMsbuildSdk(), { id: 'add-msbuild-sdk' }),
        h('span', { class: 'spacer' }),
        g ? ui.button(s.delete, () => deleteGlobal(), { id: 'delete-global' }) : null,
        ui.button(g ? s.save : s.create, () => saveGlobal(), { id: g ? 'save-global' : 'create-global', primary: true })));
  }

  function installedSection(state) {
    return h('div', { class: 'section', id: 'installed' },
      h('h2', { text: s.installed }),
      h('div', { class: state.resolved ? 'hint' : 'warning-line', id: 'resolved',
        text: state.resolved ? ui.format(s.resolvedSdk, state.resolved) : ui.format(s.resolveFailed, state.resolveError || '') }),
      state.installed.length ? h('table', { class: 'table', id: 'installed-sdks' },
        h('tbody', {}, state.installed.map(sdk => h('tr', { class: sdk.version === state.resolved && 'selected' },
          h('td', { class: 'moniker', text: sdk.version }), h('td', { class: 'wrap path', text: sdk.path }),
          h('td', {}, sdk.version === state.resolved ? h('span', { class: 'tag', text: s.resolved }) : null)))))
        : h('div', { class: 'hint', text: s.noInstalled }),
      state.resolvedSdks.length ? h('div', { class: 'section-title', text: s.resolvedSdks }) : null,
      state.resolvedSdks.length ? h('table', { class: 'table', id: 'resolved-sdks' },
        h('tbody', {}, state.resolvedSdks.map(sdk => h('tr', {},
          h('td', { text: sdk.name }), h('td', { text: sdk.version || '' }), h('td', { class: 'wrap path', text: sdk.path }))))) : null,
      state.msbuild ? h('div', { class: 'hint', text: ui.format(s.msbuild, state.msbuild) }) : null,
      state.evaluationError ? h('div', { class: 'warning-line', text: ui.format(s.evaluationError, state.evaluationError) }) : null);
  }

  function render(state) {
    resetSdks(state);
    resetGlobal(state);
    return h('div', { class: 'window project-sdk' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }), h('div', { class: 'subtitle', text: state.file }))),
      h('div', { class: 'body' }, h('div', { class: 'content scroll padded', id: 'content' },
        sdkSection(state), globalSection(state), installedSection(state))),
      ui.footer(null, ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
