// Target Framework Manager: the frameworks the installed .NET SDK can target, checked when the project targets them,
// with their status on this machine; the ordered selection becomes TargetFramework (one) or TargetFrameworks (several).
// OS-specific frameworks (net9.0-windows10.0.19041.0...) are composed from a .NET version, a platform and its version.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  // Ordered selection, reset when the project's frameworks change (after Apply or an external edit).
  let selected;
  let baseline;
  let search = '';
  let showAll = false;
  let os = { base: '', platform: 'windows', version: '' };
  let custom = '';

  const statusLabel = support => ({ installed: s.installed, restore: s.restore, workload: s.workload, unsupported: s.unsupported })[support] || support;
  const statusClass = support => support === 'unsupported' ? 'error' : support === 'workload' ? 'warning' : support === 'installed' ? 'ok' : '';

  function toggle(moniker, value) {
    if (value && !selected.some(m => same(m, moniker))) selected.push(moniker);
    if (!value) selected = selected.filter(m => !same(m, moniker));
    ui.draw();
  }

  function move(index) {
    if (index <= 0) return;
    [selected[index - 1], selected[index]] = [selected[index], selected[index - 1]];
    ui.draw();
  }

  async function add(args) {
    const result = await ui.run('add', args);
    if (result && result.value) {
      if (!selected.some(m => same(m, result.value))) selected.push(result.value);
      custom = '';
      ui.draw();
    }
  }

  async function apply(state) {
    const result = await ui.run('apply', { frameworks: selected });
    if (result) ui.showStatus(s.applied, false);
    return result;
  }

  function frameworkList(state) {
    const term = search.trim().toLowerCase();
    const rows = state.rows.filter(r => (showAll || r.common || selected.some(m => same(m, r.moniker)))
      && (!term || r.moniker.toLowerCase().includes(term) || r.label.toLowerCase().includes(term)));
    const body = [];
    let group;
    for (const row of rows) {
      if (row.group !== group) {
        group = row.group;
        body.push(h('tr', { class: 'group-row' }, h('td', { colSpan: 4, text: group })));
      }
      const checked = selected.some(m => same(m, row.moniker));
      body.push(h('tr', { class: checked && 'selected', title: row.detail },
        h('td', { class: 'center' }, ui.checkbox(null, checked, value => toggle(row.moniker, value), { id: `framework-${row.moniker}`, label: row.moniker })),
        h('td', { class: 'moniker', text: row.moniker }),
        h('td', { text: row.label === row.moniker ? '' : row.label }),
        h('td', {}, h('span', { class: ['tag', statusClass(row.support)], text: statusLabel(row.support), title: row.detail }),
          row.eol ? h('span', { class: 'tag warning', text: s.eol, title: s.eolDetail }) : null)));
    }
    return h('div', { class: 'scroll list', id: 'frameworks' },
      h('table', { class: 'table', id: 'framework-table' },
        h('thead', {}, h('tr', {}, h('th', {}), h('th', { text: s.framework }), h('th', { text: s.description }), h('th', { text: s.status }))),
        h('tbody', {}, body.length ? body : h('tr', {}, h('td', { colSpan: 4, class: 'hint', text: s.empty })))));
  }

  function osComposer(state) {
    if (!state.bases.length) return null;
    if (!os.base || !state.bases.includes(os.base)) os.base = state.bases[0];
    const platforms = state.platforms.map(p => ({ value: p.name, label: p.installed ? p.displayName : `${p.displayName} (${s.workload})` }));
    const versions = state.windowsVersions.map(v => ({ value: v.version, label: v.version }));
    const version = os.platform === 'windows' && versions.length
      ? ui.select([{ value: '', label: s.osAny }, ...versions], os.version, value => { os.version = value || ''; }, { id: 'os-version', label: s.osVersion })
      : ui.textbox(os.version, value => { os.version = value.trim(); }, { id: 'os-version', label: s.osVersion, onInput: value => { os.version = value.trim(); } });
    return h('div', { class: 'section' },
      h('div', { class: 'section-title', text: s.osTitle }),
      h('div', { class: 'os-row' },
        ui.field(s.osBase, ui.select(state.bases, os.base, value => { os.base = value; }, { id: 'os-base', label: s.osBase })),
        ui.field(s.osPlatform, ui.select(platforms, os.platform, value => { os.platform = value; os.version = ''; ui.draw(); }, { id: 'os-platform', label: s.osPlatform })),
        ui.field(s.osVersion, version),
        ui.button(s.add, () => add({ base: os.base, platform: os.platform, version: os.version }), { id: 'add-os' })),
      h('div', { class: 'os-row' },
        ui.field(s.customTitle, ui.textbox(custom, value => { custom = value; }, {
          id: 'custom-moniker', placeholder: s.customPlaceholder, onInput: value => { custom = value; }, onEnter: value => add({ moniker: value })
        })),
        ui.button(s.add, () => add({ moniker: custom }), { id: 'add-custom', disabled: false })));
  }

  function details(state) {
    const property = selected.length > 1 ? 'TargetFrameworks' : 'TargetFramework';
    const rowOf = moniker => state.rows.find(r => same(r.moniker, moniker));
    const problems = selected.map(rowOf).filter(r => r && (r.support === 'unsupported' || r.support === 'workload'));
    const orphaned = state.conditioned.filter(c => c.frameworks.length && !c.frameworks.some(f => selected.some(m => same(m, f))));
    const conditioned = state.conditioned.filter(c => !orphaned.includes(c));
    const displayedRemoved = state.displayed && selected.length && !selected.some(m => same(m, state.displayed));
    return h('div', { class: 'details', id: 'details' },
      h('div', { class: 'section' },
        h('div', { class: 'section-title', text: s.selected }),
        selected.length ? h('ol', { class: 'selection', id: 'selection' }, selected.map((moniker, index) => h('li', {},
          h('span', { class: 'moniker', text: moniker }),
          h('span', { class: 'spacer' }),
          ui.button('↑', () => move(index), { id: `up-${moniker}`, class: 'small', disabled: index === 0, title: s.moveUp }),
          ui.button('✕', () => toggle(moniker, false), { id: `remove-${moniker}`, class: 'small', title: s.remove }))))
          : h('div', { class: 'hint', text: s.none }),
        h('div', { class: 'hint', text: selected.length > 1 ? s.multi : s.single }),
        h('div', { class: 'section-title', text: s.preview }),
        h('pre', { class: 'preview', id: 'preview', text: selected.length ? `<${property}>${selected.join(';')}</${property}>` : '' })),
      problems.length ? h('div', { class: 'section warnings', id: 'support-warnings' },
        problems.map(r => h('div', { class: 'warning-line', text: ui.format(s.unsupportedWarning, r.moniker, r.detail) }))) : null,
      displayedRemoved ? h('div', { class: 'warning-line', id: 'displayed-warning', text: ui.format(s.displayedRemoved, state.displayed) }) : null,
      state.inherited ? h('div', { class: 'warning-line', id: 'inherited', text: s.inherited }) : null,
      state.conditioned.length ? h('div', { class: 'section', id: 'conditioned' },
        h('div', { class: 'section-title', text: s.conditionedTitle }),
        [...orphaned, ...conditioned].map(c => h('div', { class: ['conditioned', orphaned.includes(c) && 'orphaned'] },
          h('a', { href: '#', class: 'link', text: `${c.element}${c.name ? ` ${c.name}` : ''} — ${ui.format(s.line, c.line)}`, onclick: event => { event.preventDefault(); ui.run('open', { line: c.line }); } }),
          h('div', { class: 'hint', text: ui.format(s.conditionLabel, c.condition) }),
          orphaned.includes(c) ? h('div', { class: 'warning-line', text: ui.format(s.orphaned, c.frameworks.join(', ')) })
            : c.frameworks.length ? h('div', { class: 'hint', text: ui.format(s.mentions, c.frameworks.join(', ')) }) : null))) : null,
      osComposer(state),
      state.declarations.length ? h('div', { class: 'section', id: 'declarations' },
        h('div', { class: 'section-title', text: s.declarations }),
        state.declarations.map(d => h('div', { class: 'declaration' },
          h('a', { href: '#', class: 'link', text: `<${d.name}>${d.value}</${d.name}>`, onclick: event => { event.preventDefault(); ui.run('open', { line: d.line }); } }),
          h('span', { class: 'hint', text: ` ${ui.format(s.line, d.line)}${d.condition ? ` — ${ui.format(s.conditionLabel, d.condition)}` : ''}` })))) : null);
  }

  function render(state) {
    const key = JSON.stringify(state.current);
    if (!selected || key !== baseline) {
      selected = [...state.current];
      baseline = key;
    }
    const changed = JSON.stringify(selected) !== JSON.stringify(state.current);
    const sdk = state.sdk.version
      ? ui.format(s.sdk, state.sdk.version, state.sdk.maximum || '?')
      : ui.format(s.noSdk, state.sdk.error || '');
    return h('div', { class: 'window project-frameworks' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }), h('div', { class: 'subtitle', text: state.file }),
          h('div', { class: 'subtitle', id: 'sdk', text: sdk, title: state.sdk.installed.length ? ui.format(s.installedSdks, state.sdk.installed.map(i => i.version).join(', ')) : '' }))),
      state.error ? h('div', { class: 'warning-line padded', id: 'error', text: ui.format(s.evaluationError, state.error) }) : null,
      ui.toolbar(
        ui.textbox(search, null, { id: 'search', class: 'search', placeholder: s.search, onInput: value => { search = value; ui.draw(); } }),
        ui.checkbox(s.showAll, showAll, value => { showAll = value; ui.draw(); }, { id: 'show-all' })),
      h('div', { class: 'body' }, h('div', { class: 'split' }, frameworkList(state), details(state))),
      ui.footer(h('span', { class: 'hint', id: 'summary', text: changed ? '' : s.unchanged }),
        ui.button(s.reset, () => { selected = [...state.current]; ui.draw(); }, { id: 'reset', disabled: !changed }),
        ui.button(s.apply, () => apply(state), { id: 'apply', primary: true, disabled: !changed || !selected.length }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
