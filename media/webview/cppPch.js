// Precompiled Headers manager: C/C++ > Precompiled Headers settings of the project per configuration (or all at once),
// the per-file overrides of every source (Use / Create / Not Using, header file), which file creates the PCH, the
// sources that use it without including the header first, "Set Up Precompiled Header" and PCH Diagnostics.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ALL = '*';
  const DIFFERENT = '\u0001different';
  let configuration;

  const modes = () => [{ value: 'Use', label: s.use }, { value: 'Create', label: s.create }, { value: 'NotUsing', label: s.notUsing }];
  const modeLabel = value => (modes().find(m => m.value === value) || { label: value || s.notUsing }).label;
  const lower = value => String(value || '').toLowerCase();
  const fileName = file => file.replace(/^.*[\\/]/, '');
  const relative = (state, file) => lower(file).startsWith(lower(state.directory) + '\\') ? file.slice(state.directory.length + 1) : file;

  function selectedConfigurations(state) {
    return configuration === ALL ? state.configurations : state.configurations.filter(c => c.name === configuration);
  }

  // Common literal value across the selected configurations, DIFFERENT when they differ.
  function common(values) {
    const unique = [...new Set(values.map(v => v === undefined ? null : v))];
    return unique.length === 1 ? unique[0] : DIFFERENT;
  }

  function projectValue(state, name, kind) {
    return common(selectedConfigurations(state).map(c => (kind === 'evaluated' ? c.evaluated || {} : c.literal)[name] ?? null));
  }

  function fileValue(state, path, name, kind) {
    return common(selectedConfigurations(state).map(c => {
      const file = c.files.find(f => f.path === path);
      return file ? (kind === 'evaluated' ? file.evaluated || {} : file.literal)[name] ?? null : null;
    }));
  }

  const names = state => selectedConfigurations(state).map(c => c.name);

  function editProject(state, name, value) {
    if (value === DIFFERENT) return;
    void ui.run('edit', { scope: 'project', configurations: names(state), values: { [name]: value === '' ? null : value } });
  }

  function editFile(state, file, name, value) {
    if (value === DIFFERENT) return;
    void ui.run('edit', { scope: 'file', file, configurations: names(state), values: { [name]: value === '' ? null : value } });
  }

  async function setup(state) {
    const sources = new Set(state.configurations.flatMap(c => c.files.map(f => f.path)).filter(f => !/\.c$/i.test(f)));
    const values = await ui.prompt({
      title: s.setupTitle, message: s.setupMessage, id: 'pch-setup', ok: s.setup.replace(/\.\.\.$/, ''),
      fields: [
        { name: 'header', label: s.header, value: 'pch.h' },
        { name: 'source', label: s.source, value: 'pch.cpp' },
        { name: 'includes', label: ui.format(s.addIncludes, sources.size), type: 'checkbox', value: true }
      ],
      validate: v => /\.(h|hh|hpp|hxx)$/i.test(v.header.trim()) && /\.(cpp|cxx|cc)$/i.test(v.source.trim()) ? undefined : s.invalidHeader
    });
    if (!values) return;
    const result = await ui.run('setup', { header: values.header.trim(), source: values.source.trim(), includes: values.includes, configurations: names(state) });
    if (result && result.value) ui.showStatus(ui.format(s.setupDone, result.value.header));
  }

  async function fixIncludes(state) {
    const byHeader = new Map();
    for (const entry of state.missing) byHeader.set(entry.header, [...byHeader.get(entry.header) || [], entry.path]);
    for (const [header, files] of byHeader) if (!await ui.run('fixIncludes', { header, files })) return;
  }

  function projectGrid(state, description) {
    const row = (key, label, editor) => {
      const value = projectValue(state, key, 'literal');
      const evaluated = projectValue(state, key, 'evaluated');
      const placeholder = evaluated === DIFFERENT ? s.different : evaluated || '';
      return key === 'PrecompiledHeader'
        ? { key, label, editor: 'select', inherit: true, value: value === DIFFERENT ? DIFFERENT : value,
          options: [...modes(), ...value === DIFFERENT ? [{ value: DIFFERENT, label: s.different, disabled: true }] : []],
          description: `${s.effective}: ${evaluated === DIFFERENT ? s.different : modeLabel(evaluated)}` }
        : { key, label, editor, inherit: true, value: value === DIFFERENT ? '' : value, placeholder: value === DIFFERENT ? s.different : placeholder,
          description: `${s.effective}: ${placeholder}` };
    };
    return ui.propertyGrid({
      id: 'project', flat: true,
      categories: [{ name: s.projectSettings, rows: [
        row('PrecompiledHeader', s.precompiledHeader), row('PrecompiledHeaderFile', s.headerFile, 'text'),
        row('PrecompiledHeaderOutputFile', s.outputFile, 'text'), row('ForcedIncludeFiles', s.forced, 'text')
      ] }],
      onSelect: row => description.show(row.label, row.description),
      onChange: (row, value) => editProject(state, row.key, value)
    });
  }

  function filesTable(state) {
    const files = state.configurations.length ? state.configurations[0].files.map(f => f.path) : [];
    const missing = new Set(state.missing.map(m => lower(m.path)));
    if (!files.length) return h('div', { class: 'empty', text: s.none });
    return h('table', { class: 'table', id: 'files' },
      h('thead', {}, h('tr', {}, h('th', { text: s.file }), h('th', { text: s.precompiledHeader }), h('th', { text: s.headerFile }), h('th', { text: s.effective }), h('th', {}))),
      h('tbody', {}, files.map((file, i) => {
        const mode = fileValue(state, file, 'PrecompiledHeader', 'literal');
        const header = fileValue(state, file, 'PrecompiledHeaderFile', 'literal');
        const effectiveMode = fileValue(state, file, 'PrecompiledHeader', 'evaluated');
        const effectiveHeader = fileValue(state, file, 'PrecompiledHeaderFile', 'evaluated');
        const effective = effectiveMode === DIFFERENT ? s.different
          : effectiveMode === 'Use' || effectiveMode === 'Create' ? `${modeLabel(effectiveMode)} — ${effectiveHeader === DIFFERENT ? s.different : effectiveHeader || ''}`
            : modeLabel(effectiveMode);
        return h('tr', ui.clickable({ id: `file-row-${i}`, ondblclick: () => ui.run('open', { file }) }),
          h('td', { title: file, text: relative(state, file) }),
          h('td', {}, ui.select([{ value: null, label: s.inherit }, ...modes(), ...mode === DIFFERENT ? [{ value: DIFFERENT, label: s.different, disabled: true }] : []],
            mode, value => editFile(state, file, 'PrecompiledHeader', value), { id: `file-mode-${i}`, label: s.precompiledHeader })),
          h('td', {}, ui.textbox(header === DIFFERENT ? '' : header || '', value => editFile(state, file, 'PrecompiledHeaderFile', value.trim()),
            { id: `file-header-${i}`, placeholder: header === DIFFERENT ? s.different : s.inherit, label: s.headerFile })),
          h('td', { id: `file-effective-${i}`, text: effective }),
          h('td', {}, effectiveMode === 'Create' ? h('span', { class: 'tag', text: s.creates }) : null,
            missing.has(lower(file)) ? h('span', { class: 'tag warning', title: s.missingInclude, text: s.missingInclude }) : null));
      })));
  }

  function render(state) {
    if (configuration !== ALL && !state.configurations.some(c => c.name === configuration))
      configuration = state.configurations.length ? state.configurations[0].name : ALL;
    const evaluated = state.configurations.every(c => c.evaluated);
    const description = ui.description();
    const creators = [...new Set(selectedConfigurations(state).flatMap(c => c.files.filter(f => (f.evaluated || {}).PrecompiledHeader === 'Create').map(f => f.path)))];
    return h('div', { class: 'window cpp-pch' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: state.project })),
        ui.field(s.configuration, ui.select([...state.configurations.map(c => c.name), { value: ALL, label: s.all }], configuration, value => {
          configuration = value;
          ui.draw();
        }, { id: 'configuration', label: s.configuration }))),
      ui.toolbar(
        ui.button(s.setup, () => setup(state), { id: 'setup', primary: true }),
        state.missing.length ? ui.button(ui.format(s.fixIncludes, state.missing.length), () => fixIncludes(state), { id: 'fix-includes' }) : null,
        ui.button(s.diagnose, () => ui.run('diagnose'), { id: 'diagnose' }),
        h('span', { class: 'spacer' }),
        h('span', { class: 'hint', text: evaluated ? s.evaluating : s.notEvaluated }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      h('div', { class: 'scroll padded' },
        h('div', { class: 'section' }, projectGrid(state, description), description.element,
          h('div', { class: 'hint', id: 'creator', text: `${s.creator}: ${creators.length ? creators.map(fileName).join(', ') : s.none}` })),
        h('div', { class: 'section' }, h('h2', { text: s.files }), filesTable(state))));
  }

  ui.page(render);
})();
