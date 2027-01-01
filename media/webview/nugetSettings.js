// NuGet Package Manager Settings (Visual Studio: Tools > Options > NuGet Package Manager): package sources of every
// configuration file of the solution folder, Package Source Mapping and audit sources of a chosen nuget.config, NuGet
// Audit properties of Directory.Build.props and the configuration files themselves. Every change is an action of
// src/features/solution/nugetSettings.ts; edits of the user-level file (shared by every solution) are confirmed first.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'sources';

  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const basename = file => String(file).split(/[\\/]/).pop();
  const levelLabel = level => ({ folder: s.folder, user: s.user, machine: s.machine, new: s.newFile })[level] || level;
  const tag = (text, kind) => h('span', { class: ['tag', kind], text });

  async function run(state, file, action, args) {
    const entry = state.files.find(f => same(f.path, file));
    if (entry && entry.level === 'user' && !await ui.confirm(ui.format(s.confirmUser, file))) return;
    await ui.run(action, args);
  }

  // Machine-wide sources are disabled in the user-level file.
  const ownerOf = (state, source) => source.readOnly ? (state.files.find(f => f.level === 'user') || {}).path : source.file;

  // ---- Package Sources ----

  async function addSource(state) {
    const used = new Set(state.sources.map(x => x.name.toLowerCase()));
    let name = 'Package source';
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `Package source ${i}`;
    const values = await ui.prompt({
      title: s.addSource, ok: s.add, id: 'add-source-dialog',
      fields: [
        { name: 'name', label: s.name, value: name },
        { name: 'value', label: s.source, placeholder: s.sourcePlaceholder },
        { name: 'file', label: s.saveIn, type: 'select', value: state.solutionConfig.path,
          options: state.targets.map(t => ({ value: t.path, label: `${levelLabel(t.level)} — ${t.path}` })) }
      ],
      validate: v => v.name.trim() && v.value.trim() ? undefined : s.required
    });
    if (values) await run(state, values.file, 'addSource', values);
  }

  async function editSource(state, source) {
    const values = await ui.prompt({
      title: s.editSource, id: 'edit-source-dialog',
      fields: [{ name: 'newName', label: s.name, value: source.name }, { name: 'value', label: s.source, value: source.value }],
      validate: v => v.newName.trim() && v.value.trim() ? undefined : s.required
    });
    if (values) await run(state, source.file, 'updateSource', { name: source.name, ...values });
  }

  async function removeSource(state, source) {
    if (await ui.confirm(ui.format(s.confirmRemove, source.name), s.remove, ui.format(s.removeDetail, source.file)))
      await run(state, source.file, 'removeSource', { name: source.name });
  }

  async function credentials(state, source) {
    const values = await ui.prompt({
      title: ui.format(s.credentialsTitle, source.name), message: s.credentialsHint, id: 'credentials-dialog',
      fields: [
        { name: 'username', label: s.username },
        { name: 'password', label: s.password, type: 'password' },
        { name: 'clearText', label: s.clearText, type: 'checkbox' }
      ],
      validate: v => v.username.trim() && v.password ? undefined : s.required
    });
    if (values) await run(state, ownerOf(state, source), 'setCredentials', { name: source.name, ...values });
  }

  function sourcesTab(state) {
    const rows = state.sources.map((source, index) => h('tr', { id: `source-${index}`, class: source.enabled ? null : 'disabled' },
      h('td', { class: 'center' }, ui.checkbox('', source.enabled, value => run(state, value ? source.file : ownerOf(state, source), 'enableSource', { name: source.name, enabled: value }),
        { id: `enable-${index}`, label: `${s.enabled}: ${source.name}` })),
      h('td', { class: 'name' }, source.name, source.credentials ? tag(s.hasCredentials) : null, source.azure ? tag(s.azure) : null),
      h('td', { class: 'value', text: source.value, title: source.value }),
      h('td', { class: 'file', title: source.file }, `${levelLabel(source.level)} — ${basename(source.file)}`, source.readOnly ? tag(s.readOnly) : null),
      h('td', { class: 'actions' },
        ui.button('', () => run(state, source.file, 'moveSource', { name: source.name, offset: -1 }),
          { id: `up-${index}`, icon: '↑', title: s.moveUp, class: 'small', disabled: source.readOnly || !source.canMoveUp }),
        ui.button('', () => run(state, source.file, 'moveSource', { name: source.name, offset: 1 }),
          { id: `down-${index}`, icon: '↓', title: s.moveDown, class: 'small', disabled: source.readOnly || !source.canMoveDown }),
        ui.button(s.edit, () => editSource(state, source), { id: `edit-${index}`, class: 'small', disabled: source.readOnly }),
        ui.button(s.credentials, () => credentials(state, source), { id: `credentials-${index}`, class: 'small', disabled: source.local }),
        source.credentials ? ui.button(s.removeCredentials, () => run(state, source.file, 'removeCredentials', { name: source.name }),
          { id: `uncredential-${index}`, class: 'small' }) : null,
        ui.button(s.remove, () => removeSource(state, source), { id: `remove-${index}`, class: 'small', disabled: source.readOnly }))));
    return [
      ui.toolbar(
        ui.button(s.add, () => addSource(state), { id: 'add-source', primary: true, icon: '+' }),
        ui.button(s.signIn, () => ui.run('signIn'), { id: 'sign-in', title: s.signInHint }),
        h('span', { class: 'spacer' }),
        ui.checkbox(`${s.clear} — ${basename(state.target)}`, state.clear, value => run(state, state.target, 'setClear', { value }), { id: 'clear' })),
      h('div', { class: 'settings-info hint' },
        h('div', { text: s.sourcesHint }),
        state.azure ? h('div', { text: state.provider ? ui.format(s.provider, state.provider) : s.providerMissing }) : null),
      h('div', { class: 'scroll', id: 'sources' }, rows.length
        ? h('table', { class: 'table sources' },
          h('thead', {}, h('tr', {}, h('th', { class: 'center', text: s.enabled }), h('th', { text: s.name }), h('th', { text: s.source }),
            h('th', { text: s.definedIn }), h('th', { text: '' }))),
          h('tbody', {}, rows))
        : h('div', { class: 'empty', text: s.noSources }))
    ];
  }

  // ---- Package Source Mapping ----

  function targetPicker(state) {
    return ui.field(s.mappingFile, ui.select(state.targets.map(t => ({ value: t.path, label: `${levelLabel(t.level)} — ${t.path}` })), state.target,
      file => ui.run('setTarget', { file }), { id: 'target', label: s.mappingFile }));
  }

  async function addPattern(state) {
    const fields = [{ name: 'pattern', label: s.pattern, placeholder: s.patternPlaceholder },
      ...state.sources.map((source, index) => ({ name: `source${index}`, label: source.name, type: 'checkbox' }))];
    const values = await ui.prompt({
      title: s.addPattern, ok: s.add, id: 'add-pattern-dialog', fields,
      validate: v => !/^(\*|[A-Za-z0-9_.-]+\*?)$/.test(v.pattern.trim()) ? s.invalidPattern
        : state.sources.some((source, index) => v[`source${index}`]) ? undefined : s.pickSource
    });
    if (!values) return;
    const known = state.mappings.find(m => same(m.pattern, values.pattern.trim()));
    const sources = [...known ? known.sources : [], ...state.sources.filter((source, index) => values[`source${index}`]).map(x => x.name)];
    await run(state, state.target, 'setMapping', { pattern: values.pattern.trim(), sources: [...new Set(sources)] });
  }

  function mappingTab(state) {
    const names = state.sources.map(x => x.name);
    const rows = state.mappings.map((mapping, index) => {
      const all = [...names, ...mapping.sources.filter(n => !names.some(m => same(m, n)))];
      return h('tr', { id: `pattern-${index}` },
        h('td', { class: 'pattern', text: mapping.pattern }),
        h('td', { class: 'mapping-sources' }, all.map((name, j) => ui.checkbox(name, mapping.sources.some(n => same(n, name)), value => {
          const sources = value ? [...mapping.sources, name] : mapping.sources.filter(n => !same(n, name));
          return run(state, state.target, 'setMapping', { pattern: mapping.pattern, sources });
        }, { id: `map-${index}-${j}` }))),
        h('td', { class: 'actions' }, ui.button(s.remove, () => run(state, state.target, 'setMapping', { pattern: mapping.pattern, sources: [] }),
          { id: `unmap-${index}`, class: 'small' })));
    });
    return [
      ui.toolbar(
        targetPicker(state),
        ui.button(s.addPattern, () => addPattern(state), { id: 'add-pattern', primary: true, icon: '+', disabled: !state.sources.length }),
        ui.button(s.removeAll, async () => {
          if (await ui.confirm(s.confirmRemoveAll, s.removeAll)) await run(state, state.target, 'removeAllMappings');
        }, { id: 'remove-all', disabled: !state.mappings.length })),
      h('div', { class: 'settings-info hint' }, h('div', { text: s.mappingHint }),
        state.otherMappings.map(o => h('div', { text: ui.format(s.otherMappings, o.path, o.count) }))),
      h('div', { class: 'scroll', id: 'mappings' }, rows.length
        ? h('table', { class: 'table mappings' },
          h('thead', {}, h('tr', {}, h('th', { text: s.pattern }), h('th', { text: s.mappedSources }), h('th', { text: '' }))),
          h('tbody', {}, rows))
        : h('div', { class: 'empty', text: s.noMappings }))
    ];
  }

  // ---- Audit ----

  const auditLabels = { NuGetAudit: s.nugetAudit, NuGetAuditMode: s.auditMode, NuGetAuditLevel: s.auditLevel };
  const valueLabel = value => ({ direct: s.direct, all: s.all })[value] || value;

  function auditTab(state) {
    const audit = state.audit;
    const properties = Object.keys(auditLabels).map(name => h('div', { class: 'audit-row' }, ui.field(auditLabels[name],
      ui.select([{ value: null, label: s.default }, ...state.choices[name].map(value => ({ value, label: valueLabel(value) }))], audit.values[name],
        value => run(state, audit.file, 'setAudit', { name, value }), { id: `audit-${name}`, label: auditLabels[name] }))));
    const suppressions = audit.suppressions.map((url, index) => h('tr', { id: `suppression-${index}` },
      h('td', { class: 'value', text: url }),
      h('td', { class: 'actions' }, ui.button(s.remove, () => run(state, audit.file, 'suppress', { url, present: false }), { id: `unsuppress-${index}`, class: 'small' }))));
    const auditSources = state.auditSources.map((source, index) => h('tr', { id: `audit-source-${index}` },
      h('td', { text: source.name }), h('td', { class: 'value', text: source.value }),
      h('td', { class: 'file', title: source.file, text: basename(source.file) }),
      h('td', { class: 'actions' }, ui.button(s.remove, () => run(state, source.file, 'removeAuditSource', { name: source.name }),
        { id: `remove-audit-source-${index}`, class: 'small', disabled: source.readOnly }))));
    return [
      h('div', { class: 'settings-info hint' },
        h('div', {}, ui.format(s.auditFile, audit.file), audit.exists ? ui.button(s.open, () => ui.run('open', { file: audit.file }), { id: 'open-props', class: 'small' }) : null),
        audit.exists ? null : h('div', { text: s.auditCreate + (audit.parent ? ` ${ui.format(s.auditParent, audit.parent)}` : '') }),
        audit.error ? h('div', { class: 'error-text', text: ui.format(s.parseError, audit.error) }) : null,
        audit.shadowed.length ? h('div', { text: ui.format(s.auditShadowed, audit.shadowed.join(', ')) }) : null),
      h('div', { class: 'scroll', id: 'audit' },
        h('div', { class: 'section audit-properties' }, properties),
        h('h2', { text: s.suppressions }),
        ui.toolbar(ui.button(s.suppress, async () => {
          const values = await ui.prompt({
            title: s.suppress, id: 'suppress-dialog', fields: [{ name: 'url', label: s.advisory, placeholder: s.advisoryPlaceholder }],
            validate: v => /^https?:\/\/\S+$/i.test(v.url.trim()) ? undefined : s.advisoryPlaceholder
          });
          if (values) await run(state, audit.file, 'suppress', { url: values.url.trim(), present: true });
        }, { id: 'suppress', icon: '+' })),
        suppressions.length ? h('table', { class: 'table suppressions' }, h('tbody', {}, suppressions)) : h('div', { class: 'empty', text: s.noSuppressions }),
        h('h2', { text: s.auditSources }),
        h('div', { class: 'hint', text: s.auditSourcesHint }),
        ui.toolbar(ui.button(s.addAuditSource, async () => {
          const values = await ui.prompt({
            title: s.addAuditSource, ok: s.add, id: 'add-audit-source-dialog',
            fields: [{ name: 'name', label: s.name, value: 'nuget.org' }, { name: 'value', label: s.source, value: 'https://api.nuget.org/v3/index.json' }],
            validate: v => v.name.trim() && /^https?:\/\//i.test(v.value.trim()) ? undefined : s.required
          });
          if (values) await run(state, state.target, 'addAuditSource', values);
        }, { id: 'add-audit-source', icon: '+' }), h('span', { class: 'hint', text: basename(state.target) })),
        auditSources.length ? h('table', { class: 'table audit-sources' }, h('tbody', {}, auditSources)) : h('div', { class: 'empty', text: s.noAuditSources }))
    ];
  }

  // ---- Configuration files ----

  function filesTab(state) {
    const rows = state.files.map((file, index) => h('tr', { id: `file-${index}` },
      h('td', { text: levelLabel(file.level) }),
      h('td', { class: 'value', title: file.path }, file.path, file.readOnly ? tag(s.readOnly) : null,
        file.error ? tag(ui.format(s.parseError, file.error), 'error') : null),
      h('td', { class: 'actions' }, ui.button(s.open, () => ui.run('open', { file: file.path }), { id: `open-${index}`, class: 'small' }))));
    return [
      ui.toolbar(state.solutionConfig.exists ? null
        : ui.button(s.createConfig, () => ui.run('createConfig'), { id: 'create-config', primary: true, icon: '+' })),
      h('div', { class: 'settings-info hint', text: s.filesHint }),
      h('div', { class: 'scroll', id: 'files' }, h('table', { class: 'table files' },
        h('thead', {}, h('tr', {}, h('th', { text: s.level }), h('th', { text: s.path }), h('th', { text: '' }))),
        h('tbody', {}, rows)))
    ];
  }

  function render(state) {
    const tabs = [
      { id: 'sources', label: s.sources, badge: state.sources.length },
      { id: 'mapping', label: s.mapping, badge: state.mappings.length || null },
      { id: 'audit', label: s.audit },
      { id: 'files', label: s.files, badge: state.files.length }
    ];
    const content = { sources: sourcesTab, mapping: mappingTab, audit: auditTab, files: filesTab }[tab](state);
    return h('div', { class: 'window nuget-settings' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: s.title }), h('span', { class: 'subtitle', text: state.solution })),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      ui.tabs(tabs, tab, id => {
        tab = id;
        ui.draw();
      }),
      content);
  }

  ui.page(render);
})();
