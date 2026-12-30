// Project Property Pages: Configuration / Platform selectors, page list, property grid with description pane,
// Edit Project File / Add Property, and OK / Cancel / Apply. Unsaved changes are kept per configuration
// (global properties once for all) and highlighted in bold until applied.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ALL = '\u0000all';
  const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
  const pending = new Map();
  let page;
  let selected;
  let search = '';

  const scopeKey = scope => scope ? `${scope.configurationName}|${scope.platform}` : ALL;
  const changeKey = (state, property) => `${property.global ? ALL : scopeKey(state.scope)}\u0001${property.key}`;
  const isBool = values => !!values && values.length === 2 && values[0] === 'true' && values[1] === 'false';

  function describe(state, property) {
    const lines = [ui.format(property.kind ? s.metadata : s.msbuildProperty, property.kind ? `${property.kind}.${property.name}` : property.name)];
    lines.push(property.global ? s.global : state.scope ? s.perConfiguration : s.allScopes);
    if (property.values) lines.push(ui.format(s.suggested, property.values.join(', ')));
    return lines.join('\n');
  }

  function row(state, property) {
    const change = pending.get(changeKey(state, property));
    return {
      key: property.key, label: property.label, property, modified: !!change,
      value: change ? change.value : property.value,
      editor: property.values ? 'select' : 'text',
      options: property.values && property.values.map(value => ({
        value, label: isBool(property.values) ? `${value === 'true' ? s.yes : s.no} (${value})` : value
      })),
      custom: !!property.values, inherit: true
    };
  }

  function change(state, property, value) {
    // An empty text removes the local definition, like choosing <inherit from parent or project defaults>.
    const next = value === null || value === '' ? null : value;
    const key = changeKey(state, property);
    if (next === (property.value === '' ? null : property.value)) pending.delete(key);
    else pending.set(key, { scope: property.global ? null : state.scope, key: property.key, value: next });
    ui.draw();
  }

  async function setScope(scope) {
    await ui.run('scope', scope);
  }

  async function apply(close) {
    const changes = Array.from(pending.values());
    if (!changes.length) {
      if (close) await ui.run('close');
      return;
    }
    if (await ui.run('apply', { changes, close })) {
      pending.clear();
      ui.draw();
    }
  }

  async function cancel() {
    if (pending.size && !await ui.confirm(s.discard, s.discardAction)) return;
    await ui.run('close');
  }

  async function addProperty() {
    const values = await ui.prompt({
      title: s.addProperty.replace(/(\.\.\.|…)$/, ''), id: 'add-property', fields: [{ name: 'name', label: s.propertyName }],
      validate: v => NAME.test(v.name.trim()) ? undefined : s.invalidName
    });
    if (!values) return;
    const result = await ui.run('addProperty', { name: values.name.trim() });
    if (!result) return;
    selected = result.value;
    search = '';
    const found = ui.state.pages.find(p => p.properties.some(property => property.key === selected));
    if (found) page = found.name;
    ui.draw();
    const editor = document.getElementById(`properties-edit-${selected}`);
    if (editor) editor.focus();
  }

  function header(state) {
    const platforms = state.scope ? state.choices.filter(c => c.configurationName === state.scope.configurationName).map(c => c.platform) : [];
    return h('div', { class: 'header' },
      ui.field(s.configuration, ui.select([{ value: ALL, label: s.allConfigurations }, ...state.configurations],
        state.scope ? state.scope.configurationName : ALL, value => {
          if (value === ALL) return setScope(null);
          const candidates = state.choices.filter(c => c.configurationName === value);
          return setScope(candidates.find(c => state.scope && c.platform === state.scope.platform) || candidates[0]);
        }, { id: 'configuration', label: s.configuration })),
      ui.field(s.platform, ui.select(state.scope ? platforms : [{ value: ALL, label: s.allPlatforms }], state.scope ? state.scope.platform : ALL,
        value => setScope({ configurationName: state.scope.configurationName, platform: value }),
        { id: 'platform', disabled: !state.scope, label: s.platform })),
      h('span', { class: 'hint', text: ui.format(s.evaluated, state.evaluated) }),
      h('span', { class: 'spacer' }),
      ui.button(s.configurationManager, () => ui.run('configurationManager'), { id: 'configuration-manager' }));
  }

  function navigation(state) {
    const dirty = new Set(Array.from(pending.values()).map(c => c.key));
    return h('nav', { class: 'nav', id: 'pages', 'aria-label': state.cpp ? s.configurationProperties : s.commonProperties },
      h('div', { class: 'nav-header' }, h('span', { class: 'twistie', 'aria-hidden': 'true', text: '▾' }),
        state.cpp ? s.configurationProperties : s.commonProperties),
      state.pages.map(p => h('button', {
        type: 'button', id: `page-${p.name}`, class: ['nav-item', p.name === page && !search && 'active'],
        onclick: () => {
          page = p.name;
          search = '';
          selected = undefined;
          ui.draw();
        }
      }, p.name, p.properties.some(property => dirty.has(property.key)) ? h('span', { class: 'count', text: '•' }) : null)),
      // Feature windows for this project (Target Frameworks, Build Events, Signing...): open beside the pages.
      state.tools && state.tools.length ? [
        h('div', { class: 'nav-header' }, h('span', { class: 'twistie', 'aria-hidden': 'true', text: '▾' }), s.tools),
        state.tools.map(tool => h('button', {
          type: 'button', id: `tool-${tool.command}`, class: 'nav-item',
          onclick: () => ui.run('tool', { command: tool.command })
        }, tool.label))
      ] : null);
  }

  function render(state) {
    if (!page || !state.pages.some(p => p.name === page)) page = state.pages.some(p => p.name === state.page) ? state.page : state.pages[0] && state.pages[0].name;
    const term = search.trim().toLowerCase();
    const matches = property => !term || property.label.toLowerCase().includes(term) || property.name.toLowerCase().includes(term);
    const categories = (term ? state.pages : state.pages.filter(p => p.name === page))
      .map(p => ({ name: p.name, rows: p.properties.filter(matches).map(property => row(state, property)) }))
      .filter(c => !term || c.rows.length);
    const rows = categories.flatMap(c => c.rows);
    if (!rows.some(r => r.key === selected)) selected = rows[0] && rows[0].key;
    const description = ui.description();
    const current = rows.find(r => r.key === selected);
    if (current) description.show(current.label, describe(state, current.property));
    const grid = ui.propertyGrid({
      id: 'properties', categories, selected, empty: term ? s.noMatch : s.none,
      onSelect: r => {
        selected = r.key;
        description.show(r.label, describe(state, r.property));
      },
      onChange: (r, value) => change(state, r.property, value)
    });
    return h('div', { class: 'window' },
      header(state),
      h('div', { class: 'body' },
        navigation(state),
        h('div', { class: 'content' },
          h('div', { class: 'toolbar' }, ui.textbox(search, null, {
            id: 'search', class: 'search', placeholder: s.searchProperties, label: s.searchProperties,
            onInput: value => {
              search = value;
              ui.draw();
            }
          })),
          grid,
          description.element)),
      ui.footer(
        [ui.button(s.editProjectFile, () => ui.run('openProjectFile'), { id: 'edit-project-file' }),
          ui.button(s.addProperty, addProperty, { id: 'add-property-button' })],
        pending.size ? h('span', { class: 'hint', text: ui.format(s.unsaved, pending.size) }) : null,
        ui.button(s.ok, () => apply(true), { primary: true, id: 'ok' }),
        ui.button(s.cancel, cancel, { id: 'cancel' }),
        ui.button(s.apply, () => apply(false), { id: 'apply', disabled: !pending.size })));
  }

  ui.page(render, message => {
    if (message.page) {
      page = message.page;
      search = '';
      ui.draw();
    }
  });
})();
