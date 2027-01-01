// Rule set designer: name and description ("ruleset-name", "ruleset-description"), rules grouped by analyzer with
// their action ("action-<ID>", not set = no <Rule> element), includes ("include-all", "include-<index>-action",
// "add-include"), the projects using the rule set ("use-<project>", "stop-<project>", "scope") and "migrate".
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'rules';
  let query = '';
  let show = 'all';
  let selectedRule;
  let rulesRequested;
  let usageRequested = false;
  const collapsed = new Set();
  const help = ui.description();

  const actionOptions = state => [{ value: null, label: s.notSet }, ...state.actions.map(a => ({ value: a, label: a }))];

  async function migrate() {
    const state = ui.state;
    if (!state || state.invalid) return;
    const preview = await ui.run('preview');
    const values = await ui.prompt({
      title: s.migrateTitle, id: 'migration', ok: s.migrateTitle,
      message: [s.migrateMessage, preview && preview.value ? `${s.preview}\n${preview.value.split('\n').slice(0, 14).join('\n')}` : ''].filter(Boolean).join('\n\n'),
      fields: [{ name: 'target', label: s.migrateTarget, value: state.migrationTarget }, { name: 'overwrite', label: s.overwrite, type: 'checkbox' }],
      validate: v => v.target.trim() ? '' : s.targetRequired
    });
    if (values) await ui.run('migrate', { target: values.target.trim(), overwrite: values.overwrite });
  }

  function rulesTab(state) {
    if (state.project && !state.rulesLoaded && !state.rulesError && rulesRequested !== state.project) {
      rulesRequested = state.project;
      void ui.run('loadRules', {});
    }
    const q = query.toLowerCase();
    const options = actionOptions(state);
    const rows = [];
    let total = 0;
    let shown = 0;
    state.groups.forEach((group, index) => {
      total += group.rules.length;
      const list = group.rules.filter(r => (show !== 'configured' || r.action !== null)
        && (!q || r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)));
      shown += list.length;
      if (!list.length) return;
      const key = `${group.analyzerId}\u0000${group.ruleNamespace}`;
      const closed = collapsed.has(key) && !q;
      const configured = group.rules.filter(r => r.action !== null).length;
      rows.push(h('tr', { class: 'group-row', id: `group-${index}` }, h('td', { colSpan: 5 }, h('button', {
        type: 'button', class: 'group-toggle', 'aria-expanded': String(!closed), title: `AnalyzerId="${group.analyzerId}" RuleNamespace="${group.ruleNamespace}"`,
        onclick: () => { closed ? collapsed.delete(key) : collapsed.add(key); ui.draw(); }
      }, h('span', { class: 'twistie', 'aria-hidden': 'true', text: closed ? '▸' : '▾' }), group.analyzerId,
      h('span', { class: 'hint', text: ` (${ui.format(s.ruleCount, ui.number(list.length))}${configured ? ` · ${ui.format(s.configuredCount, ui.number(configured))}` : ''})` })))));
      if (closed) return;
      for (const rule of list) {
        rows.push(h('tr', ui.clickable({
          id: `rule-${rule.id}`, class: [selectedRule === rule.id && 'selected', rule.action !== null && 'modified'],
          onclick: () => { if (selectedRule !== rule.id) { selectedRule = rule.id; ui.draw(); } }
        }, selectedRule === rule.id),
        h('td', { class: 'rule-id', text: rule.id }), h('td', { class: 'wrap', text: rule.title }), h('td', { text: rule.category }),
        h('td', { text: rule.defaultSeverity }),
        h('td', {}, ui.select(options, rule.action, action => ui.run('action', { analyzerId: group.analyzerId, ruleNamespace: group.ruleNamespace, id: rule.id, action }),
          { id: `action-${rule.id}`, label: `${s.action} ${rule.id}` }))));
      }
    });
    const selected = state.groups.flatMap(g => g.rules).find(r => r.id === selectedRule);
    if (selected) help.show(`${selected.id}${selected.title ? `: ${selected.title}` : ''}`, selected.description);
    else help.show('', '');
    return [
      ui.toolbar(
        ui.textbox(query, null, { id: 'search', class: 'search', placeholder: s.searchRules, label: s.search, onInput: value => { query = value; ui.draw(); } }),
        ui.field(s.show, ui.select([{ value: 'all', label: s.showAll }, { value: 'configured', label: s.showConfigured }], show,
          value => { show = value; ui.draw(); }, { id: 'show', label: s.show })),
        h('span', { class: 'spacer' }),
        state.projects.length ? ui.field(s.project, ui.select(state.projects, state.project, value => {
          rulesRequested = undefined;
          ui.run('project', { value });
        }, { id: 'project', label: s.project })) : h('span', { class: 'hint', text: s.noProject }),
        state.projects.length ? ui.button('', () => ui.run('loadRules', { refresh: true }), { id: 'load-rules', icon: '↻', title: s.refresh, class: 'small' }) : null),
      state.rulesError ? h('div', { class: 'ruleset-info error-text', id: 'rules-error', text: state.rulesError }) : null,
      state.project && !state.rulesLoaded && !state.rulesError ? h('div', { class: 'ruleset-info hint', text: s.loadingRules }) : null,
      h('div', { class: 'scroll', id: 'rules-scroll' },
        h('table', { class: 'table rules', id: 'rules' },
          h('thead', {}, h('tr', {}, h('th', { text: s.id }), h('th', { text: s.ruleTitle }), h('th', { text: s.category }),
            h('th', { text: s.defaultSeverity }), h('th', { text: s.action }))),
          h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 5, class: 'hint', text: s.none }))))),
      h('div', { class: 'rule-help' }, help.element,
        selected && selected.helpLink ? ui.button(s.help, () => ui.run('help', { url: selected.helpLink }), { id: 'rule-help', class: 'small' }) : null),
      h('div', { class: 'ruleset-count hint', id: 'rules-count', text: ui.format(s.shownCount, ui.number(shown), ui.number(total)) })
    ];
  }

  function includesTab(state) {
    const options = actionOptions(state);
    return [
      ui.toolbar(
        ui.field(s.includeAll, ui.select(options, state.includeAll, action => ui.run('includeAll', { action }), { id: 'include-all', label: s.includeAll })),
        h('span', { class: 'spacer' }),
        ui.button(s.addInclude, async () => {
          const values = await ui.prompt({
            title: s.includeTitle, id: 'include', fields: [
              { name: 'path', label: s.includePath, placeholder: 'other.ruleset' },
              { name: 'action', label: s.action, type: 'select', value: 'Default', options: state.actions }],
            validate: v => v.path.trim() ? '' : s.pathRequired
          });
          if (values) await ui.run('include', { path: values.path.trim(), action: values.action });
        }, { id: 'add-include' })),
      h('div', { class: 'scroll', id: 'includes-scroll' },
        h('table', { class: 'table', id: 'includes' },
          h('thead', {}, h('tr', {}, h('th', { text: s.path }), h('th', { text: s.action }), h('th', {}))),
          h('tbody', {}, state.includes.length ? state.includes.map((include, index) => h('tr', { id: `include-${index}` },
            h('td', { title: include.resolved }, include.path, include.exists ? null : h('span', { class: 'tag warning', text: s.missing })),
            h('td', {}, ui.select(state.actions, include.action, action => ui.run('include', { path: include.path, action }),
              { id: `include-${index}-action`, label: `${s.action} ${include.path}` })),
            h('td', { class: 'buttons' },
              ui.button(s.open, () => ui.run('openInclude', { path: include.path }), { id: `include-${index}-open`, class: 'small', disabled: !include.exists }),
              ui.button(s.remove, () => ui.run('include', { path: include.path, action: null }), { id: `include-${index}-remove`, class: 'small' }))))
            : h('tr', {}, h('td', { colSpan: 3, class: 'hint', text: s.none })))))
    ];
  }

  function projectsTab(state) {
    if (!state.usageLoaded && !state.usageError && !usageRequested) {
      usageRequested = true;
      void ui.run('loadUsage');
    }
    const scopes = [{ value: '', label: s.allConfigurations }, ...state.scopes.map(c => ({ value: c.value, label: c.value }))];
    return [
      ui.toolbar(
        ui.field(s.configuration, ui.select(scopes, state.scope || '', value => {
          const choice = state.scopes.find(c => c.value === value);
          ui.run('scope', { value: choice ? choice.configuration : null });
        }, { id: 'scope', label: s.configuration })),
        h('span', { class: 'spacer' }),
        ui.button('', () => ui.run('loadUsage'), { id: 'load-usage', icon: '↻', title: s.refresh, class: 'small' })),
      h('div', { class: 'ruleset-info hint', text: s.projectsHint }),
      state.usageError ? h('div', { class: 'ruleset-info error-text', id: 'usage-error', text: state.usageError }) : null,
      h('div', { class: 'scroll', id: 'projects-scroll' },
        !state.usageLoaded ? h('div', { class: 'empty', text: s.loadingUsage })
          : h('table', { class: 'table', id: 'projects' },
            h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.evaluated }), h('th', { class: 'center', text: s.uses }), h('th', {}))),
            h('tbody', {}, state.usage.length ? state.usage.map(project => h('tr', { id: `project-${project.name}`, class: project.matches && 'modified' },
              h('td', { text: project.name }),
              h('td', { class: 'wrap' }, project.evaluated || '', project.uses.filter(u => u.condition).map(u => h('div', { class: 'hint', text: ui.format(s.condition, u.condition) }))),
              h('td', { class: 'center', text: project.matches ? '✓' : '' }),
              h('td', { class: 'buttons' },
                ui.button(s.use, () => ui.run('use', { solution: project.solution, project: project.project }), { id: `use-${project.name}`, class: 'small' }),
                ui.button(s.stopUsing, () => ui.run('stopUsing', { solution: project.solution, project: project.project }),
                  { id: `stop-${project.name}`, class: 'small', disabled: !project.uses.length }))))
              : h('tr', {}, h('td', { colSpan: 4, class: 'hint', text: s.noUsage })))))
    ];
  }

  function render(state) {
    if (state.invalid) {
      return h('div', { class: 'window rule-set' },
        h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: state.name })),
          ui.button(s.openText, () => ui.run('openText'), { id: 'open-text', class: 'small' })),
        h('div', { class: 'empty', id: 'invalid', text: ui.format(s.invalid, state.invalid) }));
    }
    const body = tab === 'includes' ? includesTab(state) : tab === 'projects' ? projectsTab(state) : rulesTab(state);
    return h('div', { class: 'window rule-set' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', title: state.file, text: state.file })),
        ui.button(s.migrate, migrate, { id: 'migrate' }),
        ui.button(s.openText, () => ui.run('openText'), { id: 'open-text', class: 'small' })),
      h('div', { class: 'ruleset-properties' },
        ui.field(s.name, ui.textbox(state.ruleSetName, value => ui.run('attribute', { name: 'Name', value }), { id: 'ruleset-name', label: s.name })),
        ui.field(s.description, ui.textbox(state.description, value => ui.run('attribute', { name: 'Description', value }),
          { id: 'ruleset-description', class: 'wide', label: s.description }))),
      ui.tabs([
        { id: 'rules', label: s.rules, badge: state.configuredCount || null },
        { id: 'includes', label: s.includes, badge: state.includes.length || null },
        { id: 'projects', label: s.projects }
      ], tab, id => { tab = id; ui.draw(); }, 'ruleset-tabs'),
      h('div', { class: 'body' }, h('div', { class: 'content' }, body)));
  }

  ui.page(render, message => {
    if (message.migrate) void migrate();
  });
})();
