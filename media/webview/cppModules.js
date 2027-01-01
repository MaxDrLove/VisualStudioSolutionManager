// C++ Modules: module dependency view (modules with their primary interface, partitions, implementation units,
// imports and importers, build order, header units), sources with their unit kind and Compile As, the module settings
// of the selected configuration(s), problems, and "New Module Interface Unit".
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ALL = '*';
  const DIFFERENT = '\u0001different';
  let configuration;
  let tab = 'modules';
  let selectedModule;

  const fileName = file => file.replace(/^.*[\\/]/, '');
  const lower = value => String(value || '').toLowerCase();
  const relative = (state, file) => lower(file).startsWith(lower(state.directory) + '\\') ? file.slice(state.directory.length + 1) : file;
  const icons = { error: '⛔', warning: '⚠', info: 'ℹ' };

  const selected = state => configuration === ALL ? state.configurations : state.configurations.filter(c => c.name === configuration);
  const current = state => selected(state)[0] || state.configurations[0];
  const names = state => selected(state).map(c => c.name);

  function common(values) {
    const unique = [...new Set(values.map(v => v === undefined ? null : v))];
    return unique.length === 1 ? unique[0] : DIFFERENT;
  }

  const kindLabel = kind => ({ interface: s.interface, interfacePartition: s.interfacePartition, internalPartition: s.internalPartition, implementation: s.implementation })[kind] || s.plain;

  const link = (file, line, label) => h('a', {
    href: '#', class: 'link', title: file, text: label || fileName(file),
    onclick: event => {
      event.preventDefault();
      void ui.run('open', { file, line: line || 0 });
    }
  });

  function modulesTab(state) {
    const config = current(state);
    if (!config) return h('div', { class: 'empty', text: s.noModules });
    const graph = config.graph;
    if (!graph.modules.length && !graph.headerUnits.length) return h('div', { class: 'empty', id: 'no-modules', text: s.noModules });
    if (!graph.modules.some(m => m.name === selectedModule)) selectedModule = graph.modules.length ? graph.modules[0].name : undefined;
    const module = graph.modules.find(m => m.name === selectedModule);
    const unitLine = file => (config.sources.find(src => src.path === file) || { unit: { line: 0 } }).unit.line;
    return h('div', { class: 'split' },
      h('div', { class: 'list', id: 'modules', role: 'listbox' },
        graph.modules.map(m => h('div', {
          class: ['list-item', m.name === selectedModule && 'selected'], id: `module-${m.name}`, tabIndex: 0, role: 'option',
          onclick: () => { selectedModule = m.name; ui.draw(); },
          onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectedModule = m.name; ui.draw(); } }
        }, h('span', { class: 'name', text: m.name }),
        h('span', { class: 'meta', text: m.interface ? fileName(m.interface) : s.none }),
        h('span', { class: 'summary', text: m.imports.length ? `${s.imports}: ${m.imports.join(', ')}` : '' }))),
        graph.order.length ? h('div', { class: 'padded hint', id: 'build-order', text: `${s.buildOrder}: ${graph.order.join(' → ')}` }) : null,
        graph.headerUnits.length ? h('div', { class: 'padded' }, h('h3', { text: s.headerUnits }),
          h('ul', { id: 'header-units' }, graph.headerUnits.map(unit => h('li', { title: unit.files.join('\n'), text: `${unit.name} (${unit.files.map(fileName).join(', ')})` })))) : null),
      h('div', { class: 'details', id: 'module-details' }, module ? [
        h('h2', { text: module.name }),
        h('dl', { class: 'properties' },
          h('dt', { text: s.primary }), h('dd', {}, module.interface ? link(module.interface, unitLine(module.interface)) : s.none),
          h('dt', { text: s.partitions }), h('dd', {}, module.partitions.length
            ? module.partitions.map(p => h('div', {}, link(p.path, unitLine(p.path), `${module.name}${p.name}`), h('span', { class: 'hint', text: ` ${kindLabel(p.kind)}` }))) : s.none),
          h('dt', { text: s.implementations }), h('dd', {}, module.implementations.length ? module.implementations.map(file => h('div', {}, link(file, unitLine(file)))) : s.none),
          h('dt', { text: s.imports }), h('dd', { id: 'module-imports', text: module.imports.join(', ') || s.none }),
          h('dt', { text: s.importedBy }), h('dd', { id: 'module-imported-by', text: module.importedBy.join(', ') || s.none }))
      ] : null));
  }

  const compileOptions = () => [
    { value: 'Default', label: s.compileDefault }, { value: 'CompileAsC', label: s.compileC }, { value: 'CompileAsCpp', label: s.compileCpp },
    { value: 'CompileAsCppModule', label: s.compileModule }, { value: 'CompileAsCppModuleInternalPartition', label: s.compilePartition },
    { value: 'CompileAsHeaderUnit', label: s.compileHeaderUnit }
  ];

  function sourcesTab(state) {
    const config = current(state);
    const sources = config ? config.sources.filter(src => src.type === 'ClCompile') : [];
    if (!sources.length) return h('div', { class: 'empty', text: s.none });
    return h('div', { class: 'scroll' }, h('table', { class: 'table', id: 'sources' },
      h('thead', {}, h('tr', {}, h('th', { text: s.file }), h('th', { text: s.kind }), h('th', { text: s.module }), h('th', { text: s.compileAs }), h('th', { text: s.imports }))),
      h('tbody', {}, sources.map((source, i) => {
        const literal = common(selected(state).map(c => (c.sources.find(other => other.path === source.path) || {}).compileAs ?? null));
        const unit = source.unit;
        return h('tr', ui.clickable({ id: `source-${i}`, ondblclick: () => ui.run('open', { file: source.path, line: unit.line }) }),
          h('td', { title: source.path, text: relative(state, source.path) }),
          h('td', { text: kindLabel(unit.kind) }),
          h('td', { text: unit.module ? `${unit.module}${unit.partition ? `:${unit.partition}` : ''}` : '' }),
          h('td', {}, ui.select([{ value: null, label: s.compileDefault }, ...compileOptions().slice(1),
            ...literal === DIFFERENT ? [{ value: DIFFERENT, label: '', disabled: true }] : []], literal === 'Default' ? null : literal,
          value => value !== DIFFERENT && ui.run('compileAs', { file: source.path, value, configurations: names(state) }), { id: `compile-as-${i}`, label: s.compileAs })),
          h('td', { class: 'wrap', text: unit.imports.map(i => i.name).join(', ') }));
      }))));
  }

  function settingsTab(state) {
    const description = ui.description();
    const flag = [{ value: 'true', label: s.yes }, { value: 'false', label: s.no }];
    const row = (key, label, options) => {
      const value = common(selected(state).map(c => c.literal[key] ?? null));
      const effective = common(selected(state).map(c => (c.evaluated || {})[key] ?? null));
      const display = effective === DIFFERENT ? '' : (options.find(o => o.value === effective) || { label: effective || s.default }).label;
      return {
        key, label, editor: 'select', inherit: true, value, description: `${s.effective}: ${display}`,
        options: [...options, ...value === DIFFERENT ? [{ value: DIFFERENT, label: '', disabled: true }] : []]
      };
    };
    const standards = [{ value: 'Default', label: s.default }, { value: 'stdcpp14', label: s.cpp14 }, { value: 'stdcpp17', label: s.cpp17 },
      { value: 'stdcpp20', label: s.cpp20 }, { value: 'stdcpp23', label: s.cpp23 }, { value: 'stdcpplatest', label: s.latest }];
    const toolsets = [...new Set(selected(state).map(c => c.toolset).filter(Boolean))].join(', ');
    return h('div', { class: 'scroll padded' }, h('div', { class: 'section' },
      ui.propertyGrid({
        id: 'settings', flat: true,
        categories: [{ name: s.settings, rows: [
          row('LanguageStandard', s.languageStandard, standards), row('ScanSourceForModuleDependencies', s.scan, flag),
          row('BuildStlModules', s.buildStl, flag), row('EnableModules', s.enableModules, flag), row('TranslateIncludes', s.translate, flag),
          { key: 'toolset', label: s.toolset, editor: 'readonly', value: toolsets }
        ] }],
        onSelect: r => description.show(r.label, r.description),
        onChange: (r, value) => value !== DIFFERENT && ui.run('settings', { configurations: names(state), values: { [r.key]: value } })
      }), description.element));
  }

  function problemsTab(state) {
    if (!state.diagnostics.length) return h('div', { class: 'empty', id: 'no-problems', text: s.noProblems });
    return h('div', { class: 'scroll' }, h('table', { class: 'table', id: 'problems' },
      h('thead', {}, h('tr', {}, h('th', {}), h('th', { text: s.code }), h('th', { text: s.description }), h('th', { text: s.file }), h('th', { text: s.line }), h('th', { text: s.configurations }))),
      h('tbody', {}, state.diagnostics.map((item, i) => h('tr', {
        id: `problem-${i}`, class: ['diagnostic', item.severity], tabIndex: 0, title: item.file,
        ondblclick: () => ui.run('open', { file: item.file, line: item.line }),
        onkeydown: event => { if (event.key === 'Enter') void ui.run('open', { file: item.file, line: item.line }); }
      }, h('td', { class: 'center', text: icons[item.severity] }), h('td', { text: item.code }), h('td', { class: 'wrap', text: item.message }),
      h('td', { text: fileName(item.file) }), h('td', { text: item.line ? String(item.line) : '' }), h('td', { class: 'wrap', text: item.configurations.join(', ') }))))));
  }

  async function newModule(state) {
    const values = await ui.prompt({
      title: s.newTitle, id: 'new-module-dialog', ok: s.create,
      fields: [
        { name: 'name', label: s.moduleName, value: '' },
        { name: 'file', label: s.fileName, value: '', placeholder: 'name.ixx' },
        { name: 'standard', label: s.setStandard, type: 'checkbox', value: true }
      ],
      validate: v => /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*(:[A-Za-z_]\w*(\.[A-Za-z_]\w*)*)?$/.test(v.name.trim()) ? undefined : s.invalidModule
    });
    if (!values) return;
    const result = await ui.run('newModule', {
      name: values.name.trim(), file: values.file.trim() || undefined, standard: values.standard ? 'stdcpp20' : undefined,
      configurations: state.configurations.map(c => c.name)
    });
    if (result && result.value) {
      selectedModule = values.name.trim().split(':')[0];
      ui.showStatus(ui.format(s.created, fileName(result.value)));
    }
  }

  function render(state) {
    if (configuration !== ALL && !state.configurations.some(c => c.name === configuration))
      configuration = state.configurations.length ? state.configurations[0].name : ALL;
    const config = current(state);
    const tabs = [
      { id: 'modules', label: s.modules, badge: config ? config.graph.modules.length : 0 },
      { id: 'sources', label: s.sources },
      { id: 'settings', label: s.settings },
      { id: 'problems', label: s.problems, badge: state.diagnostics.length || null }
    ];
    const content = { modules: modulesTab, sources: sourcesTab, settings: settingsTab, problems: problemsTab }[tab](state);
    return h('div', { class: 'window cpp-modules' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: state.project })),
        ui.field(s.configuration, ui.select([...state.configurations.map(c => c.name), { value: ALL, label: s.all }], configuration, value => {
          configuration = value;
          ui.draw();
        }, { id: 'configuration', label: s.configuration }))),
      ui.toolbar(
        ui.button(s.newModule, () => newModule(state), { id: 'new-module', primary: true }),
        h('span', { class: 'spacer' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      ui.tabs(tabs, tab, id => { tab = id; ui.draw(); }),
      h('div', { class: 'content' }, content));
  }

  ui.page(render);
})();
