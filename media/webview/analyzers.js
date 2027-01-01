// Analyzers: rule catalog with the severity configured in the chosen .editorconfig / .globalconfig (select
// "severity-<ID>"), analyzer assemblies (add a package or a DLL, remove an Analyzer item), and the project's code
// analysis switches per configuration (property grid "settings").
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'rules';
  let query = '';
  let show = 'all';
  let selectedRule;
  let selectedAssembly;
  const collapsed = new Set();
  const help = ui.description();

  function matches(rule, state) {
    if (show === 'configured' && rule.configured === null) return false;
    if (show === 'enabled' && rule.effective === 'none') return false;
    if (!query) return true;
    const q = query.toLowerCase();
    return rule.id.toLowerCase().includes(q) || rule.title.toLowerCase().includes(q) || rule.category.toLowerCase().includes(q)
      || state.assemblies[rule.assembly].name.toLowerCase().includes(q);
  }

  function severityClass(value) {
    return value === 'error' ? 'error' : value === 'warning' ? 'warning' : null;
  }

  function rulesTab(state) {
    const shown = state.rules.filter(r => matches(r, state));
    const ids = new Set();
    const options = [{ value: null, label: s.notSet }, ...state.severities];
    const rows = [];
    state.assemblies.forEach((assembly, index) => {
      const list = shown.filter(r => r.assembly === index);
      if (!list.length) return;
      const closed = collapsed.has(assembly.path) && !query;
      rows.push(h('tr', { class: 'group-row', id: `group-${index}` },
        h('td', { colSpan: 6 }, h('button', {
          type: 'button', class: 'group-toggle', 'aria-expanded': String(!closed),
          onclick: () => { closed ? collapsed.delete(assembly.path) : collapsed.add(assembly.path); ui.draw(); }
        }, h('span', { class: 'twistie', 'aria-hidden': 'true', text: closed ? '▸' : '▾' }), assembly.name,
        h('span', { class: 'hint', text: ` (${ui.format(s.ruleCount, ui.number(list.length))})` })))));
      if (closed) return;
      for (const rule of list) {
        const key = `${index}:${rule.id}`;
        const id = ids.has(rule.id) ? `severity-${rule.id}-${index}` : `severity-${rule.id}`;
        ids.add(rule.id);
        rows.push(h('tr', ui.clickable({
          class: ['rule-row', selectedRule === key && 'selected'], id: `rule-${rule.id}-${index}`,
          onclick: () => { if (selectedRule !== key) { selectedRule = key; ui.draw(); } }
        }, selectedRule === key),
        h('td', { class: 'rule-id', text: rule.id }),
        h('td', { class: 'wrap', text: rule.title }),
        h('td', { text: rule.category }),
        h('td', { text: rule.defaultSeverity }),
        h('td', {}, h('span', { class: ['severity', severityClass(rule.effective)], text: rule.effectiveLabel }),
          rule.source !== 'default' ? h('span', { class: 'hint', text: ` (${rule.sourceLabel})` }) : null),
        h('td', {}, ui.select(options, rule.configured, value => ui.run('severity', { id: rule.id, severity: value }),
          { id, label: `${s.severity} ${rule.id}`, disabled: !rule.configurable, title: rule.configurable ? '' : s.notConfigurable }))));
      }
    });
    const selected = state.rules.find(r => `${r.assembly}:${r.id}` === selectedRule);
    if (selected) help.show(`${selected.id}: ${selected.title}`, [selected.description, selected.message && selected.message !== selected.title
      ? ui.format(s.message, selected.message) : '', selected.configurable ? '' : s.notConfigurable].filter(Boolean).join('\n'));
    else help.show('', '');
    const info = [state.ruleSet ? ui.format(s.ruleSet, state.ruleSet) : null,
      state.noWarn.length ? ui.format(s.noWarn, state.noWarn.join(', ')) : null,
      state.warningsAsErrors.length ? ui.format(s.warningsAsErrors, state.warningsAsErrors.join(', ')) : null].filter(Boolean);
    return [
      ui.toolbar(
        ui.textbox(query, null, { id: 'search', class: 'search', placeholder: s.searchRules, label: s.search, onInput: value => { query = value; ui.draw(); } }),
        ui.field(s.show, ui.select([{ value: 'all', label: s.showAll }, { value: 'enabled', label: s.showEnabled }, { value: 'configured', label: s.showConfigured }],
          show, value => { show = value; ui.draw(); }, { id: 'show', label: s.show })),
        h('span', { class: 'spacer' }),
        ui.field(s.writeTo, ui.select(state.targets.map(t => ({ value: t.path, label: t.label })), state.target,
          value => ui.run('target', { path: value }), { id: 'target', label: s.writeTo, title: state.targetGlobal ? s.newGlobal : '' })),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      info.length ? h('div', { class: 'analyzers-info hint' }, info.map(text => h('div', { text }))) : null,
      h('div', { class: 'scroll', id: 'rules-scroll' },
        h('table', { class: 'table rules', id: 'rules' },
          h('thead', {}, h('tr', {},
            h('th', { text: s.id }), h('th', { text: s.ruleTitle }), h('th', { text: s.category }), h('th', { text: s.defaultSeverity }),
            h('th', { text: s.effective }), h('th', { text: s.severity }))),
          h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 6, class: 'hint', text: s.noRules }))))),
      h('div', { class: 'rule-help' }, help.element,
        selected && selected.helpLink ? ui.button(s.help, () => ui.run('help', { url: selected.helpLink }), { id: 'rule-help', class: 'small' }) : null)
    ];
  }

  function originText(assembly) {
    switch (assembly.origin) {
      case 'SDK': return s.originSDK;
      case 'Framework': return s.originFramework;
      case 'NuGet': return ui.format(s.originNuGet, [assembly.package, assembly.packageVersion].filter(Boolean).join(' '));
      case 'Project': return s.originProject;
      default: return s.originFile;
    }
  }

  async function addPackage() {
    const values = await ui.prompt({
      title: s.packageTitle, id: 'package', ok: s.addPackage.replace(/\.\.\.$/, ''),
      fields: [{ name: 'id', label: s.packageId }, { name: 'version', label: s.packageVersion }],
      validate: v => v.id.trim() ? '' : s.packageRequired
    });
    if (values) await ui.run('addPackage', values);
  }

  function assembliesTab(state) {
    const selected = state.assemblies.find(a => a.path === selectedAssembly);
    return [
      ui.toolbar(
        ui.button(s.addPackage, addPackage, { id: 'add-package' }),
        ui.button(s.addFile, () => ui.run('addFile', {}), { id: 'add-file' }),
        h('span', { class: 'spacer' }),
        ui.button(s.remove, async () => {
          if (selected && await ui.confirm(ui.format(s.removeConfirm, selected.name), s.remove)) await ui.run('remove', { path: selected.path });
        }, { id: 'remove', disabled: !selected || selected.origin !== 'Project' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      h('div', { class: 'scroll', id: 'assemblies-scroll' },
        h('table', { class: 'table', id: 'assemblies' },
          h('thead', {}, h('tr', {},
            h('th', { text: s.name }), h('th', { text: s.version }), h('th', { text: s.origin }), h('th', { class: 'center', text: s.analyzersCount }),
            h('th', { class: 'center', text: s.generatorsCount }), h('th', { class: 'center', text: s.rulesCount }), h('th', { text: s.file }))),
          h('tbody', {}, state.assemblies.map((assembly, index) => h('tr', ui.clickable({
            class: selectedAssembly === assembly.path && 'selected', id: `assembly-${index}`,
            onclick: () => { selectedAssembly = assembly.path; ui.draw(); }
          }, selectedAssembly === assembly.path),
          h('td', {}, assembly.name, assembly.errors.length ? h('span', { class: 'tag warning', title: assembly.errors.join('\n'), text: '!' }) : null),
          h('td', { text: assembly.version || '' }), h('td', { text: originText(assembly) }),
          h('td', { class: 'center', text: ui.number(assembly.analyzers) }), h('td', { class: 'center', text: ui.number(assembly.generators) }),
          h('td', { class: 'center', text: ui.number(assembly.rules) }), h('td', { class: 'path', title: assembly.path, text: assembly.path })))))),
      selected && selected.errors.length ? h('div', { class: 'analyzers-info hint', id: 'assembly-errors', text: ui.format(s.errors, selected.errors.join('\n')) }) : null
    ];
  }

  function settingsTab(state) {
    const categories = [];
    for (const setting of state.settings) {
      let category = categories.find(c => c.name === setting.category);
      if (!category) categories.push(category = { name: setting.category, rows: [] });
      category.rows.push({
        key: setting.name, label: setting.label, value: setting.value || null, editor: setting.values ? 'select' : 'text',
        options: setting.values || [], inherit: true, custom: !!setting.values, description: setting.description
      });
    }
    const scopes = [{ value: '', label: s.allConfigurations }, ...state.choices.map(c => ({ value: c.value, label: c.value }))];
    return [
      ui.toolbar(ui.field(s.configuration, ui.select(scopes, state.scope || '', value => {
        const choice = state.choices.find(c => c.value === value);
        ui.run('scope', { value: choice ? choice.configuration : null });
      }, { id: 'scope', label: s.configuration }))),
      h('div', { class: 'hint analyzers-info', text: ui.format(s.settingsHint, state.settingsEvaluated) }),
      h('div', { class: 'scroll' }, ui.propertyGrid({
        id: 'settings', categories,
        onSelect: row => help.show(row.label, row.description),
        onChange: (row, value) => ui.run('setting', { name: row.key, value })
      })),
      help.element
    ];
  }

  function render(state) {
    const content = tab === 'assemblies' ? assembliesTab(state) : tab === 'settings' ? settingsTab(state) : rulesTab(state);
    const shown = state.rules.filter(r => matches(r, state)).length;
    return h('div', { class: 'window analyzers' },
      h('div', { class: 'header' },
        ui.tabs([
          { id: 'rules', label: s.rules, badge: state.rules.length },
          { id: 'assemblies', label: s.assemblies, badge: state.assemblies.length },
          { id: 'settings', label: s.settings }
        ], tab, id => { tab = id; help.show('', ''); ui.draw(); }),
        h('span', { class: 'spacer' }),
        h('div', { class: 'title' }, h('h1', { text: state.title }),
          h('span', { class: 'subtitle', text: ui.format(s.subtitle, state.targetFramework, state.languageLabel, state.evaluated) }))),
      h('div', { class: 'body' }, h('div', { class: 'content' }, content)),
      ui.footer(h('span', { class: 'hint', id: 'count', text: tab === 'rules' ? ui.format(s.shownCount, ui.number(shown), ui.number(state.rules.length)) : '' }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
