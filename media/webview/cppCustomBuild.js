// Custom Build Tool: files of the project (search box), the item type of the selected file ("Custom Build Tool" =
// CustomBuild item) and its Custom Build Tool settings per configuration (or all at once): Command Line, Description,
// Outputs, Additional Dependencies, Link Objects, Treat Output As Content, Execute in Parallel.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ALL = '*';
  const DIFFERENT = '\u0001different';
  const TYPES = ['ClCompile', 'ClInclude', 'CustomBuild', 'None', 'Text', 'ResourceCompile', 'Image', 'MASM', 'Natvis', 'CopyFileToFolders'];
  let selected;
  let configuration = ALL;
  let search = '';

  const lower = value => String(value || '').toLowerCase();
  const directory = state => state.project.replace(/[\\/][^\\/]*$/, '');
  const relative = (state, file) => lower(file).startsWith(lower(directory(state)) + '\\') ? file.slice(directory(state).length + 1) : file;
  const configurations = state => configuration === ALL ? state.configurations : [configuration];

  function common(values) {
    const unique = [...new Set(values.map(v => v === undefined ? null : v))];
    return unique.length === 1 ? unique[0] : DIFFERENT;
  }

  function details(state, description) {
    const file = state.files.find(f => lower(f.path) === lower(selected));
    if (!file) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: s.selectHint }));
    const types = TYPES.includes(file.type) ? TYPES : [file.type, ...TYPES];
    const custom = file.type === 'CustomBuild';
    const set = data => ui.run('set', { file: file.path, ...data });
    const value = name => common(configurations(state).map(c => (file.settings && file.settings[c] || {})[name] ?? null));
    const flag = [{ value: 'true', label: s.yes }, { value: 'false', label: s.no }];
    const row = (key, label, help, options) => {
      const current = value(key);
      return options
        ? { key, label, editor: 'select', inherit: true, value: current, description: help, options: [...options, ...current === DIFFERENT ? [{ value: DIFFERENT, label: s.different, disabled: true }] : []] }
        : { key, label, editor: 'text', value: current === DIFFERENT ? '' : current || '', placeholder: current === DIFFERENT ? s.different : '', description: help };
    };
    return h('div', { class: 'details', id: 'details' },
      h('h2', { text: relative(state, file.path) }),
      ui.field(s.itemType, ui.select(types.map(type => ({ value: type, label: type === 'CustomBuild' ? `${s.customBuild} (CustomBuild)` : type })), file.type,
        type => set({ type }), { id: 'item-type', label: s.itemType })),
      custom ? [
        ui.field(s.configuration, ui.select([{ value: ALL, label: s.all }, ...state.configurations], configuration, next => {
          configuration = next;
          ui.draw();
        }, { id: 'configuration', label: s.configuration })),
        ui.propertyGrid({
          id: 'custom', flat: true,
          categories: [{ name: s.general, rows: [
            row('Command', s.command, s.commandHelp), row('Message', s.message, s.messageHelp), row('Outputs', s.outputs, s.outputsHelp),
            row('AdditionalInputs', s.additionalInputs, s.inputsHelp), row('LinkObjects', s.linkObjects, s.linkHelp, flag),
            row('TreatOutputAsContent', s.treatOutputAsContent, '', flag), row('BuildInParallel', s.buildInParallel, '', flag)
          ] }],
          onSelect: r => description.show(r.label, r.description),
          onChange: (r, next) => next !== DIFFERENT && set({ configurations: configurations(state), values: { [r.key]: next } })
        }),
        description.element
      ] : h('div', { class: 'hint', id: 'not-custom' }, s.notCustom, ' ', ui.button(s.useCustomBuild, () => set({ type: 'CustomBuild' }), { id: 'use-custom-build' })),
      ui.button(s.open, () => ui.run('open', { file: file.path }), { id: 'open' }));
  }

  function render(state) {
    if (configuration !== ALL && !state.configurations.includes(configuration)) configuration = ALL;
    const description = ui.description();
    const files = state.files.filter(f => !search || lower(relative(state, f.path)).includes(lower(search)));
    return h('div', { class: 'window cpp-custom-build' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: state.project })),
        ui.textbox(search, value => { search = value; ui.draw(); }, { id: 'search', class: 'search', placeholder: s.search, onInput: value => { search = value; ui.draw(); } })),
      h('div', { class: 'split' },
        h('div', { class: 'list', id: 'files', role: 'listbox' }, files.map(file => h('div', {
          class: ['list-item', lower(file.path) === lower(selected) && 'selected'], id: `file-${state.files.indexOf(file)}`, tabIndex: 0, role: 'option',
          onclick: () => { selected = file.path; ui.draw(); },
          onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selected = file.path; ui.draw(); } }
        }, h('span', { class: 'name', text: relative(state, file.path) }), h('span', { class: ['meta', file.type === 'CustomBuild' && 'cb-custom'], text: file.type })))),
        details(state, description)));
  }

  // { select: file path } selects a file (context menu of a file, tests).
  ui.page(render, message => {
    if (message.select) {
      selected = message.select;
      search = '';
      ui.draw();
    }
  });
})();
