// Project Compatibility Checker: findings grouped by severity, project or category, filtered by text; the selected
// finding shows its explanation, its location and its quick fixes. Without selection, the machine's environment.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let severity = 'all';
  let groupBy = 'severity';
  let query = '';
  let selectedKey;
  const order = { error: 0, warning: 1, info: 2 };
  const keyOf = f => `${f.code}|${f.project}|${f.reference || ''}|${f.message}`;
  const tag = (text, kind) => h('span', { class: ['tag', kind], text });
  const open = (file, line, column) => file && ui.run('open', { file, line, column });
  const fileName = file => file ? file.split(/[\\/]/).pop() : '';

  function groups(state) {
    const text = query.toLowerCase();
    const list = state.findings.map((finding, index) => ({ finding, index }))
      .filter(({ finding }) => (severity === 'all' || finding.severity === severity) &&
        (!text || [finding.code, finding.message, finding.projectName, finding.reference, finding.title].some(v => v && v.toLowerCase().includes(text))));
    const label = f => groupBy === 'project' ? f.projectName : groupBy === 'category' ? s[`category_${f.category}`] || f.category : s[`severity_${f.severity}`];
    const result = new Map();
    for (const entry of list) {
      const name = label(entry.finding);
      if (!result.has(name)) result.set(name, []);
      result.get(name).push(entry);
    }
    return [...result.entries()].sort((a, b) => groupBy === 'severity'
      ? order[a[1][0].finding.severity] - order[b[1][0].finding.severity] : a[0].localeCompare(b[0]));
  }

  function list(state) {
    const grouped = groups(state);
    if (!state.findings.length) {
      return h('div', { class: 'list', id: 'findings' }, h('div', { class: 'empty', id: 'no-findings', text: state.checking && !state.checked ? s.checking : ui.format(s.noFindings, ui.number(state.projects)) }));
    }
    return h('div', { class: 'list', id: 'findings' }, grouped.map(([name, entries]) => h('div', { class: 'group' },
      h('div', { class: 'group-title', text: `${name} (${ui.number(entries.length)})` }),
      entries.map(({ finding, index }) => h('div', {
        id: `finding-${index}`, class: ['finding', finding.severity, keyOf(finding) === selectedKey && 'selected'], tabIndex: 0,
        onclick: () => { selectedKey = keyOf(finding); ui.draw(); },
        ondblclick: () => open(finding.file, finding.line, finding.column),
        onkeydown: event => { if (event.key === 'Enter') open(finding.file, finding.line, finding.column); }
      },
      h('span', { class: ['severity-icon', finding.severity], text: finding.severity === 'error' ? '✖' : finding.severity === 'warning' ? '⚠' : 'ℹ' }),
      h('span', { class: 'code', text: finding.code }),
      h('span', { class: 'finding-text', text: finding.title }),
      h('span', { class: 'hint finding-project', text: finding.projectName }))))));
  }

  function environment(state) {
    const e = state.environment;
    if (!e) return h('div', { class: 'hint', text: state.failure ? '' : s.checking });
    const values = (title, items, id) => [h('div', { class: 'section-title', text: title }),
      items.length ? h('div', { class: 'values', id }, items.join(', ')) : h('div', { class: 'hint', text: s.notFound })];
    return h('div', { class: 'section', id: 'environment' }, h('h2', { text: s.environment }),
      values(s.installedSdks, e.sdks, 'environment-sdks'), values(s.frameworkPacks, e.frameworkPacks, 'environment-packs'),
      values(s.toolsets, e.toolsets, 'environment-toolsets'), values(s.windowsSdks, e.windowsSdks, 'environment-windows-sdks'));
  }

  async function applyFix(index, fixIndex) {
    const result = await ui.run('fix', { finding: index, fix: fixIndex });
    if (result && result.value) ui.showStatus(ui.format(s.fixApplied, result.value), false);
  }

  function details(state) {
    const index = state.findings.findIndex(f => keyOf(f) === selectedKey);
    if (index < 0) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: state.findings.length ? s.selectFinding : '' }), environment(state));
    const f = state.findings[index];
    return h('div', { class: 'details', id: 'details' },
      h('div', { class: 'finding-title' }, tag(s[`severity_${f.severity}`], f.severity), h('span', { class: 'code', text: f.code }), h('h2', { text: f.title })),
      h('dl', { class: 'properties' },
        h('dt', { text: s.project }), h('dd', { text: f.projectName, title: f.project }),
        f.reference ? [h('dt', { text: s.reference }), h('dd', { text: f.reference })] : null,
        h('dt', { text: s.category }), h('dd', { text: s[`category_${f.category}`] || f.category })),
      h('div', { class: 'wrap', id: 'finding-message', text: f.message }),
      h('div', { class: 'section-title', text: s.explanation }),
      h('div', { class: 'wrap hint', id: 'finding-explanation', text: f.explanation }),
      h('div', { class: 'toolbar' },
        ui.button(`${s.goTo} — ${fileName(f.file)}${f.line ? `(${f.line})` : ''}`, () => open(f.file, f.line, f.column), { id: 'goto', class: 'small' }),
        f.category === 'sdk' ? ui.button(s.download, () => ui.run('download'), { id: 'download', class: 'small' }) : null),
      h('div', { class: 'section-title', text: s.fixes }),
      f.fixes.length ? h('div', { class: 'fixes', id: 'fixes' }, f.fixes.map((fix, n) => ui.button(fix.label, () => applyFix(index, n), { id: `fix-${index}-${n}`, primary: n === 0 })))
        : h('div', { class: 'hint', text: s.noFix }));
  }

  function render(state) {
    const c = state.counts;
    return h('div', { class: 'window compatibility' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: s.title }),
          h('span', { class: 'subtitle', text: [state.solution, ui.format(s.projectsChecked, ui.number(state.projects)),
            state.checked ? ui.format(s.checkedAt, new Date(state.checked).toLocaleTimeString(ui.language)) : ''].filter(Boolean).join(' — ') })),
        state.checking ? h('span', { class: 'hint', id: 'checking', text: s.checking }) : null,
        ui.button(s.recheck, () => ui.run('recheck'), { id: 'recheck', disabled: state.checking })),
      state.failure ? h('div', { class: 'banner error-text wrap', id: 'failure', text: state.failure }) : null,
      h('div', { class: 'toolbar' },
        ui.tabs([
          { id: 'all', label: s.all, badge: state.findings.length },
          { id: 'error', label: s.errors, badge: c.error }, { id: 'warning', label: s.warnings, badge: c.warning }, { id: 'info', label: s.messages, badge: c.info }
        ], severity, id => { severity = id; ui.draw(); }, 'severity'),
        h('span', { class: 'spacer' }),
        ui.field(s.groupBy, ui.select([{ value: 'severity', label: s.bySeverity }, { value: 'project', label: s.byProject }, { value: 'category', label: s.byCategory }],
          groupBy, value => { groupBy = value; ui.draw(); }, { id: 'group-by' })),
        ui.textbox(query, null, { id: 'filter', class: 'search', placeholder: s.filter, onInput: value => { query = value; ui.draw(); } })),
      h('div', { class: 'body' }, h('div', { class: 'split' }, list(state), details(state))),
      ui.footer(h('span', { class: 'hint', text: `${ui.number(c.error)} ${s.errors} · ${ui.number(c.warning)} ${s.warnings} · ${ui.number(c.info)} ${s.messages}` }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
