// EditorConfig designer: sections on the left ("section-<index>", add/rename/remove), preamble switches ("root",
// "is-global", "global-level") and, for the selected section, the tabs Whitespace (property grid "whitespace"),
// Code Style ("value-<key>", "severity-<key>"), Naming Style ("rule-<name>-<field>", "symbols-<name>-<field>",
// "style-<name>-<field>"), Analyzers ("severity-<ID>", "bulk", "project") and Other ("other-<key>").
'use strict';
(() => {
  const { h, strings: s } = ui;
  const EDIT = '\u0000edit';
  let tab = 'whitespace';
  let query = '';
  let ruleQuery = '';
  const requested = new Set();
  const help = ui.description();

  const matches = row => !query || row.label.toLowerCase().includes(query.toLowerCase()) || row.key.toLowerCase().includes(query.toLowerCase());

  async function askSection(title, value) {
    const values = await ui.prompt({
      title, message: s.sectionPrompt, id: 'section', fields: [{ name: 'name', label: s.sectionTitle, value: value || '' }],
      validate: v => /^[^\r\n\]]+$/.test(v.name.trim()) ? '' : s.sectionRequired
    });
    return values && values.name.trim();
  }

  function sectionsPane(state) {
    const current = state.sections.find(x => x.index === state.selected);
    return h('div', { class: 'nav sections', id: 'sections', role: 'listbox', 'aria-label': s.sections },
      h('div', { class: 'nav-header', text: s.sections }),
      state.sections.map(section => h('button', {
        type: 'button', role: 'option', class: ['nav-item', section.index === state.selected && 'active'], id: `section-${section.index}`,
        'aria-selected': String(section.index === state.selected), title: section.name === null ? s.globalSection : `[${section.name}]`,
        onclick: () => { if (section.index !== state.selected) ui.run('select', { index: section.index }); }
      }, section.name === null ? s.globalSection : `[${section.name}]`, h('span', { class: 'count', text: ui.number(section.count) }))),
      h('div', { class: 'section-buttons' },
        ui.button(s.addSection, async () => {
          const name = await askSection(s.addSection.replace(/\.\.\.$/, ''));
          if (name) await ui.run('addSection', { name });
        }, { id: 'add-section', class: 'small' }),
        ui.button(s.renameSection, async () => {
          const name = await askSection(s.renameSection.replace(/\.\.\.$/, ''), current && current.name);
          if (name && current) await ui.run('renameSection', { index: current.index, name });
        }, { id: 'rename-section', class: 'small', disabled: !current || current.name === null }),
        ui.button(s.removeSection, async () => {
          if (current && await ui.confirm(ui.format(s.removeSectionConfirm, current.name), s.removeSection)) await ui.run('removeSection', { index: current.index });
        }, { id: 'remove-section', class: 'small', disabled: !current || current.name === null })));
  }

  function preamble(state) {
    if (state.global) {
      return h('div', { class: 'toolbar preamble' },
        ui.checkbox(s.isGlobal, state.isGlobalKey, value => ui.run('preamble', { key: 'is_global', value: value ? 'true' : null }), { id: 'is-global' }),
        ui.field(s.globalLevel, ui.textbox(state.globalLevel, value => ui.run('preamble', { key: 'global_level', value: value.trim() || null }),
          { id: 'global-level', class: 'level', label: s.globalLevel })),
        h('span', { class: 'hint', text: s.globalHint }));
    }
    return h('div', { class: 'toolbar preamble' },
      ui.checkbox(s.root, state.root, value => ui.run('preamble', { key: 'root', value: value ? 'true' : null }), { id: 'root' }));
  }

  // ---- Whitespace: property grid of the core and formatting options ----
  function whitespaceTab(state) {
    const categories = [];
    for (const row of state.whitespace.filter(matches)) {
      let category = categories.find(c => c.name === row.group);
      if (!category) categories.push(category = { name: row.group, rows: [] });
      category.rows.push({
        key: row.key, label: row.label, title: row.key, value: row.value, editor: 'select', options: row.values, custom: row.custom, inherit: true,
        modified: row.value !== null, description: `${row.key}\n${ui.format(s.defaultValue, row.defaultValue)}`
      });
    }
    return [
      ui.toolbar(ui.textbox(query, null, { id: 'search', class: 'search', placeholder: s.search, label: s.search, onInput: value => { query = value; ui.draw(); } })),
      h('div', { class: 'scroll', id: 'whitespace-scroll' }, ui.propertyGrid({
        id: 'whitespace', categories,
        onSelect: row => help.show(row.label, row.description),
        onChange: (row, value) => ui.run('set', { key: row.key, value })
      })),
      help.element
    ];
  }

  // ---- Code Style: value and severity of each option ----
  async function customValue(row) {
    const values = await ui.prompt({ title: ui.format(s.customValue, row.key), id: 'custom', fields: [{ name: 'value', label: s.value, value: row.value || '' }] });
    return values ? values.value.trim() : undefined;
  }

  function codeStyleTab(state) {
    const rows = [];
    let group;
    const severityOptions = [{ value: null, label: s.notSet }, ...state.severities.filter(x => x.value !== 'default')];
    for (const row of state.codeStyle.filter(matches)) {
      if (row.group !== group) {
        group = row.group;
        rows.push(h('tr', { class: 'group-row' }, h('td', { colSpan: 3, class: 'group-title', text: group })));
      }
      const values = [{ value: null, label: s.notSet }, ...row.values.map(v => ({ value: v, label: v }))];
      if (row.value !== null && !row.values.includes(row.value)) values.push({ value: row.value, label: row.value });
      if (row.custom) values.push({ value: EDIT, label: s.editValue });
      const setValue = async value => {
        if (value === EDIT) {
          const typed = await customValue(row);
          if (typed === undefined) return ui.draw();
          value = typed || null;
        }
        if (row.hasSeverity) await ui.run('option', { key: row.key, value, severity: value === null ? null : row.severity });
        else await ui.run('set', { key: row.key, value });
      };
      rows.push(h('tr', ui.clickable({
        class: ['option-row', row.value !== null && 'modified'], id: `option-${row.key}`,
        onclick: () => help.show(row.label, `${row.key}\n${ui.format(s.defaultValue, row.defaultSeverity ? `${row.defaultValue}:${row.defaultSeverity}` : row.defaultValue)}`)
      }),
      h('td', { class: 'wrap', title: row.key, text: row.label }),
      h('td', {}, ui.select(values, row.value, setValue, { id: `value-${row.key}`, label: `${s.value} ${row.label}` })),
      h('td', {}, row.hasSeverity ? ui.select(severityOptions, row.severity, severity =>
        ui.run('option', { key: row.key, value: row.value === null ? row.defaultValue : row.value, severity }),
      { id: `severity-${row.key}`, label: `${s.severity} ${row.label}` }) : null)));
    }
    return [
      ui.toolbar(ui.textbox(query, null, { id: 'search', class: 'search', placeholder: s.search, label: s.search, onInput: value => { query = value; ui.draw(); } })),
      h('div', { class: 'scroll', id: 'code-style-scroll' },
        h('table', { class: 'table options', id: 'code-style' },
          h('thead', {}, h('tr', {}, h('th', { text: s.option }), h('th', { text: s.value }), h('th', { text: s.severity }))),
          h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 3, class: 'hint', text: s.empty }))))),
      help.element
    ];
  }

  // ---- Naming Style: rules, symbol specifications and styles ----
  async function addNaming(state, kind) {
    const names = new Set((kind === 'rule' ? state.naming.rules : kind === 'symbols' ? state.naming.symbols : state.naming.styles).map(x => x.name));
    const fields = [{ name: 'name', label: s.namingName }];
    if (kind === 'rule') {
      fields.push({ name: 'symbols', label: s.ruleSymbols, type: 'select', value: state.naming.symbols[0] ? state.naming.symbols[0].name : null,
        options: state.naming.symbols.map(x => x.name) });
      fields.push({ name: 'style', label: s.ruleStyle, type: 'select', value: state.naming.styles[0] ? state.naming.styles[0].name : null,
        options: state.naming.styles.map(x => x.name) });
      fields.push({ name: 'severity', label: s.severity, type: 'select', value: 'suggestion', options: state.severities.filter(x => x.value !== 'default') });
    }
    const title = kind === 'rule' ? s.addRule : kind === 'symbols' ? s.addSymbols : s.addStyle;
    const values = await ui.prompt({
      title: title.replace(/\.\.\.$/, ''), id: 'naming', fields,
      validate: v => !/^[\w.-]+$/.test(v.name.trim()) ? s.nameRequired : names.has(v.name.trim()) ? s.nameExists : ''
    });
    if (values) await ui.run('namingAdd', { kind, ...values, name: values.name.trim() });
  }

  function namingSet(kind, name, field) {
    return value => ui.run('namingSet', { kind, name, field, value });
  }

  function removeButton(kind, name) {
    return ui.button('✕', () => ui.run('namingRemove', { kind, name }), { id: `${kind}-${name}-remove`, class: 'small', title: s.remove });
  }

  function namingTab(state) {
    const naming = state.naming;
    const severityOptions = state.severities.filter(x => x.value !== 'default');
    const text = (kind, name, field, value, placeholder) => ui.textbox(value, namingSet(kind, name, field),
      { id: `${kind}-${name}-${field}`, label: `${name} ${field}`, placeholder });
    const table = (id, headers, rows) => h('table', { class: 'table naming', id },
      h('thead', {}, h('tr', {}, headers.map(text => h('th', { text })), h('th', {}))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: headers.length + 1, class: 'hint', text: s.none }))));
    return [
      ui.toolbar(
        ui.button(s.addRule, () => addNaming(state, 'rule'), { id: 'add-rule' }),
        ui.button(s.addSymbols, () => addNaming(state, 'symbols'), { id: 'add-symbols' }),
        ui.button(s.addStyle, () => addNaming(state, 'style'), { id: 'add-style' })),
      h('div', { class: 'scroll padded naming-tab', id: 'naming-scroll' },
        h('h2', { class: 'section-title', text: s.rules }),
        table('naming-rules-table', [s.name, s.ruleSymbols, s.ruleStyle, s.severity, s.priority], naming.rules.map(rule => h('tr', { id: `rule-${rule.name}` },
          h('td', { class: 'rule-id', text: rule.name }),
          h('td', {}, ui.select(naming.symbols.map(x => x.name), rule.symbols, namingSet('rule', rule.name, 'symbols'), { id: `rule-${rule.name}-symbols`, label: s.ruleSymbols })),
          h('td', {}, ui.select(naming.styles.map(x => x.name), rule.style, namingSet('rule', rule.name, 'style'), { id: `rule-${rule.name}-style`, label: s.ruleStyle })),
          h('td', {}, ui.select(severityOptions, rule.severity, namingSet('rule', rule.name, 'severity'), { id: `rule-${rule.name}-severity`, label: s.severity })),
          h('td', {}, text('rule', rule.name, 'priority', rule.priority, '')),
          h('td', {}, removeButton('rule', rule.name))))),
        h('h2', { class: 'section-title', text: s.symbols }),
        table('naming-symbols-table', [s.name, s.kinds, s.accessibilities, s.modifiers], naming.symbols.map(symbols => h('tr', { id: `symbols-${symbols.name}` },
          h('td', { class: 'rule-id', text: symbols.name }),
          h('td', {}, text('symbols', symbols.name, 'applicable_kinds', symbols.kinds, ui.format(s.commaList, state.namingValues.kinds.join(', ')))),
          h('td', {}, text('symbols', symbols.name, 'applicable_accessibilities', symbols.accessibilities, ui.format(s.commaList, state.namingValues.accessibilities.join(', ')))),
          h('td', {}, text('symbols', symbols.name, 'required_modifiers', symbols.modifiers, ui.format(s.commaList, state.namingValues.modifiers.join(', ')))),
          h('td', {}, removeButton('symbols', symbols.name))))),
        h('h2', { class: 'section-title', text: s.styles }),
        table('naming-styles-table', [s.name, s.capitalization, s.prefix, s.suffix, s.separator], naming.styles.map(style => h('tr', { id: `style-${style.name}` },
          h('td', { class: 'rule-id', text: style.name }),
          h('td', {}, ui.select(state.namingValues.capitalizations, style.capitalization, namingSet('style', style.name, 'capitalization'),
            { id: `style-${style.name}-capitalization`, label: s.capitalization })),
          h('td', {}, text('style', style.name, 'required_prefix', style.prefix, '')),
          h('td', {}, text('style', style.name, 'required_suffix', style.suffix, '')),
          h('td', {}, text('style', style.name, 'word_separator', style.separator, '')),
          h('td', {}, removeButton('style', style.name))))))
    ];
  }

  // ---- Analyzers: dotnet_diagnostic.<ID>.severity with the rule catalog of a project ----
  function analyzersTab(state) {
    if (state.project && !state.rulesLoaded && !state.rulesError && !requested.has(state.project)) {
      requested.add(state.project);
      void ui.run('loadRules', {});
    }
    const options = [{ value: null, label: s.notSet }, ...state.severities];
    const q = ruleQuery.toLowerCase();
    const shown = state.rules.filter(r => !q || r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.category.toLowerCase().includes(q));
    return [
      ui.toolbar(
        state.projects.length ? ui.field(s.project, ui.select(state.projects, state.project, value => {
          requested.delete(value);
          ui.run('project', { value });
        }, { id: 'project', label: s.project })) : h('span', { class: 'hint', text: s.noProject }),
        state.projects.length ? ui.button('', () => ui.run('loadRules', { refresh: true }), { id: 'load-rules', icon: '↻', title: s.refresh, class: 'small' }) : null,
        h('span', { class: 'spacer' }),
        ui.field(s.bulk, ui.select(options, state.bulk, severity => ui.run('bulk', { severity }), { id: 'bulk', label: s.bulk }))),
      ui.toolbar(ui.textbox(ruleQuery, null, { id: 'rule-search', class: 'search', placeholder: s.searchRules, label: s.search,
        onInput: value => { ruleQuery = value; ui.draw(); } }), h('span', { class: 'hint', text: s.rulesHint })),
      state.rulesError ? h('div', { class: 'editorconfig-info error-text', id: 'rules-error', text: state.rulesError }) : null,
      state.project && !state.rulesLoaded && !state.rulesError ? h('div', { class: 'editorconfig-info hint', text: s.loadingRules }) : null,
      h('div', { class: 'scroll', id: 'analyzers-scroll' },
        h('table', { class: 'table rules', id: 'rules' },
          h('thead', {}, h('tr', {}, h('th', { text: s.id }), h('th', { text: s.ruleTitle }), h('th', { text: s.category }),
            h('th', { text: s.defaultSeverity }), h('th', { text: s.severity }))),
          h('tbody', {}, shown.map(rule => h('tr', ui.clickable({
            id: `rule-${rule.id}`, class: rule.configured !== null && 'modified',
            onclick: () => help.show(`${rule.id}${rule.title ? `: ${rule.title}` : ''}`, [rule.assembly, rule.description].filter(Boolean).join('\n'))
          }),
          h('td', { class: 'rule-id', text: rule.id }), h('td', { class: 'wrap', text: rule.title }), h('td', { text: rule.category }),
          h('td', { text: rule.defaultSeverity }),
          h('td', {}, ui.select(options, rule.configured, severity => ui.run('severity', { id: rule.id, severity }),
            { id: `severity-${rule.id}`, label: `${s.severity} ${rule.id}` }))))))),
      h('div', { class: 'footer-left hint rules-count', id: 'rules-count', text: ui.format(s.shownCount, ui.number(shown.length), ui.number(state.rules.length)) }),
      help.element
    ];
  }

  // ---- Other keys ----
  function otherTab(state) {
    return [
      ui.toolbar(ui.button(s.addKey, async () => {
        const values = await ui.prompt({
          title: s.addKey.replace(/\.\.\.$/, ''), id: 'key', fields: [{ name: 'key', label: s.key }, { name: 'value', label: s.value }],
          validate: v => /^[\w.-]+$/.test(v.key.trim()) ? '' : s.keyRequired
        });
        if (values) await ui.run('set', { key: values.key.trim(), value: values.value.trim() || null });
      }, { id: 'add-key' }), h('span', { class: 'hint', text: s.otherHint })),
      h('div', { class: 'scroll', id: 'other-scroll' },
        h('table', { class: 'table', id: 'other' },
          h('thead', {}, h('tr', {}, h('th', { text: s.key }), h('th', { text: s.value }), h('th', {}))),
          h('tbody', {}, state.other.length ? state.other.map(entry => h('tr', { id: `key-${entry.key}` },
            h('td', { class: 'rule-id', text: entry.key }),
            h('td', { class: 'value-cell' }, ui.textbox(entry.value, value => ui.run('set', { key: entry.key, value: value.trim() || null }),
              { id: `other-${entry.key}`, label: entry.key })),
            h('td', {}, ui.button('✕', () => ui.run('set', { key: entry.key, value: null }), { id: `other-remove-${entry.key}`, class: 'small', title: s.remove }))))
            : h('tr', {}, h('td', { colSpan: 3, class: 'hint', text: s.none })))))
    ];
  }

  function noSection() {
    return h('div', { class: 'padded no-section' },
      h('p', { class: 'hint', text: s.noSection }),
      h('div', { class: 'section-buttons' },
        ui.button(s.addAll, () => ui.run('addSection', { name: '*' }), { id: 'add-all', primary: true }),
        ui.button(s.addCs, () => ui.run('addSection', { name: '*.cs' }), { id: 'add-cs' }),
        ui.button(s.addVb, () => ui.run('addSection', { name: '*.vb' }), { id: 'add-vb' })));
  }

  function render(state) {
    let content;
    if (!state.editable) content = noSection();
    else {
      const counts = { whitespace: state.whitespace.filter(r => r.value !== null).length, codeStyle: state.codeStyle.filter(r => r.value !== null).length };
      const body = tab === 'codeStyle' ? codeStyleTab(state) : tab === 'naming' ? namingTab(state) : tab === 'analyzers' ? analyzersTab(state)
        : tab === 'other' ? otherTab(state) : whitespaceTab(state);
      content = [
        ui.tabs([
          { id: 'whitespace', label: s.whitespace, badge: counts.whitespace || null },
          { id: 'codeStyle', label: s.codeStyle, badge: counts.codeStyle || null },
          { id: 'naming', label: s.naming, badge: state.naming.rules.length || null },
          { id: 'analyzers', label: s.analyzers, badge: state.rules.filter(r => r.configured !== null).length || null },
          { id: 'other', label: s.other, badge: state.other.length || null }
        ], tab, id => { tab = id; help.show('', ''); ui.draw(); }, 'editor-tabs'),
        body
      ];
    }
    return h('div', { class: 'window editor-config' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', title: state.file, text: state.file })),
        ui.button(s.openText, () => ui.run('openText'), { id: 'open-text', class: 'small' })),
      preamble(state),
      h('div', { class: 'body' }, sectionsPane(state), h('div', { class: 'content' }, content)));
  }

  ui.page(render);
})();
