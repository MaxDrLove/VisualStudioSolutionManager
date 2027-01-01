// MSBuild Structured Log Viewer: build summary, search box, lazily loaded tree (Build > Project > Target > Task >
// messages; children are loaded by pages from the extension) and the details of the selected node (message, source
// location, evaluation properties and items, global properties, target outputs, environment).
'use strict';
(() => {
  const { h, strings: s } = ui;
  let view = 'tree';
  let detailTab = 'message';
  let filter = '';
  let query = '';
  let shownSelection;
  const icons = { build: '▣', folder: '▤', project: '◆', target: '◎', task: '⚙', message: '·', command: '>', import: '↳', skipped: '○', error: '✖', warning: '⚠', parameter: '▫', item: '▪', metadata: '▫', evaluation: '◇', property: '▫' };

  const duration = ms => ms === null || ms === undefined ? '' : ms < 1000 ? ui.format(s.ms, ui.number(Math.round(ms))) : ui.format(s.seconds, (ms / 1000).toLocaleString(ui.language, { maximumFractionDigits: 2 }));
  const tag = (text, kind) => h('span', { class: ['tag', kind], text });
  const open = (file, line, column) => file && ui.run('open', { file, line, column });
  const select = (id, reveal) => ui.run('select', { id, reveal: !!reveal });

  function summary(state) {
    const sum = state.summary;
    const status = sum.problem ? tag(s.incomplete, 'warning') : sum.succeeded === false ? tag(s.failed, 'error') : sum.succeeded ? tag(s.succeeded, 'success') : null;
    const count = (label, value, kind, folder, id) => h('button', {
      type: 'button', id, class: ['counter', value && kind], disabled: !value || folder < 0, title: label,
      onclick: async () => { view = 'tree'; await ui.run('expand', { id: folder }); await select(folder, true); }
    }, h('span', { class: 'counter-value', text: ui.number(value) }), ' ', label);
    return h('div', { class: 'log-summary', id: 'summary' }, status,
      count(s.errors, sum.errors, 'error', sum.errorsFolder, 'errors'), count(s.warnings, sum.warnings, 'warning', sum.warningsFolder, 'warnings'),
      h('span', { class: 'hint', text: [
        `${s.projects}: ${ui.number(sum.projects)}`, `${s.targets}: ${ui.number(sum.targets)}`, `${s.tasks}: ${ui.number(sum.tasks)}`,
        `${s.evaluations}: ${ui.number(sum.evaluations)}`, sum.duration ? `${s.duration}: ${duration(sum.duration)}` : '',
        sum.start ? `${s.started}: ${new Date(sum.start).toLocaleString(ui.language)}` : ''
      ].filter(Boolean).join('   ') }),
      sum.problem ? h('div', { class: 'error-text wrap', id: 'problem', text: ui.format(s.problem, sum.problem) }) : null);
  }

  function row(state, entry) {
    if (entry.moreOf !== undefined) {
      return h('div', { class: ['log-row', 'more', `depth-${Math.min(entry.depth + 1, 40)}`] },
        ui.button(ui.format(s.more, ui.number(Math.min(entry.remaining, 500))), () => ui.run('more', { id: entry.moreOf }), { id: `more-${entry.moreOf}`, class: 'small' }),
        h('span', { class: 'hint', text: ` (${ui.number(entry.remaining)})` }));
    }
    const twistie = entry.count
      ? h('span', { class: 'twistie clickable', id: `toggle-${entry.id}`, text: entry.expanded ? '▾' : '▸', onclick: event => { event.stopPropagation(); ui.run('toggle', { id: entry.id }); } })
      : h('span', { class: 'twistie' });
    return h('div', {
      id: `node-${entry.id}`, class: ['log-row', `depth-${Math.min(entry.depth, 40)}`, `kind-${entry.kind}`, entry.failed && 'failed', entry.id === state.selected && 'selected'],
      title: entry.detail || entry.file || '',
      onclick: () => select(entry.id),
      ondblclick: () => entry.count ? ui.run('toggle', { id: entry.id }) : entry.file && open(entry.file, entry.line, entry.column)
    },
    twistie,
    h('span', { class: ['kind-icon', entry.kind], text: icons[entry.kind] || '·', title: s[`kind_${entry.kind}`] || entry.kind }),
    entry.code ? h('span', { class: 'code', text: entry.code }) : null,
    h('span', { class: 'log-text', text: entry.text }),
    entry.detail ? h('span', { class: 'hint log-detail', text: entry.detail }) : null,
    entry.errors ? tag(ui.number(entry.errors), 'error') : null,
    entry.warnings ? tag(ui.number(entry.warnings), 'warning') : null,
    h('span', { class: 'spacer' }),
    entry.duration ? h('span', { class: 'hint duration', text: duration(entry.duration) }) : null);
  }

  function keyboard(state, event) {
    const nodes = state.rows.filter(r => r.moreOf === undefined);
    const index = nodes.findIndex(r => r.id === state.selected);
    const current = nodes[index];
    let handled = true;
    if (event.key === 'ArrowDown') select((nodes[index + 1] || nodes[index] || nodes[0]).id);
    else if (event.key === 'ArrowUp') select((nodes[Math.max(0, index - 1)] || nodes[0]).id);
    else if (event.key === 'ArrowRight' && current && current.count && !current.expanded) ui.run('expand', { id: current.id });
    else if (event.key === 'ArrowLeft' && current && current.expanded) ui.run('collapse', { id: current.id });
    else if (event.key === 'ArrowLeft' && current && index > 0) {
      const parent = nodes.slice(0, index).reverse().find(r => r.depth < current.depth);
      if (parent) select(parent.id);
    } else if (event.key === 'Enter' && current && current.file) open(current.file, current.line, current.column);
    else handled = false;
    if (handled) event.preventDefault();
  }

  function tree(state) {
    return h('div', { class: 'log-tree', id: 'tree', tabIndex: 0, onkeydown: event => keyboard(state, event) },
      state.rows.map(entry => row(state, entry)));
  }

  function results(state) {
    const search = state.search;
    return h('div', { class: 'log-results', id: 'results' },
      h('div', { class: 'hint', id: 'result-count', text: search.total > search.results.length ? ui.format(s.searchLimited, ui.number(search.total), ui.number(search.results.length)) : ui.format(s.searchCount, ui.number(search.total)) }),
      search.results.length ? search.results.map((result, index) => h('div', ui.clickable({
        id: `result-${index}`, class: ['log-row', 'result', result.failed && 'failed', result.id === state.selected && 'selected'],
        onclick: async () => { await select(result.id, true); view = 'tree'; ui.draw(); }
      }, result.id === state.selected),
      h('span', { class: ['kind-icon', result.kind], text: icons[result.kind] || '·' }),
      h('span', { class: 'log-text', text: result.text }),
      h('span', { class: 'hint log-detail', text: result.context })))
        : h('div', { class: 'hint', text: s.noResults }));
  }

  function pairs(list, id) {
    const text = filter.toLowerCase();
    const shown = (list || []).filter(([name, value]) => !text || name.toLowerCase().includes(text) || String(value).toLowerCase().includes(text));
    return h('table', { class: 'table pairs', id },
      h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.value }))),
      h('tbody', {}, shown.map(([name, value]) => h('tr', {}, h('td', { class: 'name', text: name }), h('td', { class: 'wrap', text: value })))));
  }

  function itemList(items, id) {
    const text = filter.toLowerCase();
    const match = item => !text || item.include.toLowerCase().includes(text) || item.metadata.some(([n, v]) => `${n}=${v}`.toLowerCase().includes(text));
    return h('div', { class: 'items', id }, items.filter(match).map(item => h('div', { class: 'item' },
      h('div', { class: 'item-include', text: item.include }),
      item.metadata.length ? h('div', { class: 'item-metadata' }, item.metadata.map(([n, v]) => h('div', {}, h('span', { class: 'hint', text: `${n} = ` }), v))) : null)));
  }

  function details(state) {
    const d = state.details;
    if (!d) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: s.selectNode }));
    const node = d.node;
    const tabs = [{ id: 'message', label: s.message }];
    if (d.properties) tabs.push({ id: 'properties', label: s.properties, badge: d.properties.length });
    if (d.items) tabs.push({ id: 'items', label: s.items, badge: d.items.reduce((n, g) => n + g.items.length, 0) });
    if (d.globals && d.globals.length) tabs.push({ id: 'globals', label: s.globals, badge: d.globals.length });
    if (d.outputs) tabs.push({ id: 'outputs', label: s.outputs, badge: d.outputs.length });
    if (d.environment && d.environment.length) tabs.push({ id: 'environment', label: s.environment, badge: d.environment.length });
    const active = tabs.some(t => t.id === detailTab) ? detailTab : 'message';
    const filterBox = active === 'message' ? null : ui.textbox(filter, null, { id: 'details-filter', class: 'search', placeholder: s.filter, onInput: value => { filter = value; ui.draw(); } });
    let content;
    switch (active) {
      case 'properties': content = pairs(d.properties, 'properties'); break;
      case 'globals': content = pairs(d.globals, 'globals'); break;
      case 'environment': content = pairs(d.environment, 'environment'); break;
      case 'outputs': content = itemList(d.outputs, 'outputs'); break;
      case 'items': content = h('div', { id: 'item-groups' }, d.items.map(group => h('div', { class: 'section' },
        h('div', { class: 'section-title', text: `${group.type} (${ui.number(group.items.length)})` }), itemList(group.items)))); break;
      default: content = h('div', { class: 'section' },
        h('pre', { class: 'message', id: 'message', text: d.message }),
        d.evaluationFile && !d.properties ? h('div', { class: 'hint', text: s.noEvaluation }) : null);
    }
    return h('div', { class: 'details', id: 'details' },
      h('div', { class: 'breadcrumbs', id: 'breadcrumbs' }, d.path.map((step, index) => [index ? h('span', { class: 'hint', text: ' › ' }) : null,
        h('a', { href: '#', id: `path-${step.id}`, class: 'link', text: step.text || s[`kind_${step.kind}`], onclick: event => { event.preventDefault(); select(step.id, true); } })])),
      h('dl', { class: 'properties' },
        h('dt', { text: s.kind }), h('dd', { text: s[`kind_${node.kind}`] || node.kind }),
        node.code ? [h('dt', { text: s.code }), h('dd', { text: node.code })] : null,
        node.duration ? [h('dt', { text: s.duration }), h('dd', { text: duration(node.duration) })] : null,
        node.file ? [h('dt', { text: s.location }), h('dd', {}, h('a', { href: '#', class: 'link', id: 'location', text: `${node.file}${d.line ? `(${d.line}${node.column ? `,${node.column}` : ''})` : ''}`,
          onclick: event => { event.preventDefault(); open(node.file, d.line, node.column); } }))] : null,
        d.evaluationFile ? [h('dt', { text: s.kind_evaluation }), h('dd', { text: d.evaluationFile })] : null),
      h('div', { class: 'toolbar' },
        node.file ? ui.button(s.openLocation, () => open(node.file, d.line, node.column), { id: 'goto-source', class: 'small' }) : null,
        node.id !== state.selected ? ui.button(s.goToOriginal, () => select(node.id, true), { id: 'show-in-tree', class: 'small' }) : null),
      ui.tabs(tabs, active, id => { detailTab = id; ui.draw(); }, 'detail-tabs'),
      filterBox, content);
  }

  function render(state) {
    if (!state.summary) {
      return h('div', { class: 'window binlog' }, h('div', { class: 'empty error-text wrap', id: 'failure', text: state.failure || s.loading }),
        h('div', { class: 'padded' }, ui.button(s.reload, () => ui.run('reload'), { id: 'reload' })));
    }
    if (!state.search && view === 'search') view = 'tree';
    if (state.selected !== shownSelection) {
      shownSelection = state.selected;
      setTimeout(() => {
        const element = document.getElementById(`node-${state.selected}`);
        if (element) element.scrollIntoView({ block: 'nearest' });
      });
    }
    const runSearch = text => {
      query = text;
      view = text.trim() ? 'search' : 'tree';
      return ui.run('search', { text });
    };
    return h('div', { class: 'window binlog' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', text: state.file })),
        ui.textbox(query || (state.search ? state.search.text : ''), null, { id: 'search', class: 'search', placeholder: s.searchPlaceholder, onInput: value => { query = value; }, onEnter: runSearch }),
        ui.button(s.searchResults, () => runSearch(query), { id: 'search-button', class: 'small' }),
        ui.button(s.reload, () => ui.run('reload'), { id: 'reload', class: 'small' })),
      summary(state),
      h('div', { class: 'body' }, h('div', { class: 'split' },
        h('div', { class: 'list log-list' },
          state.search ? ui.tabs([{ id: 'tree', label: s.tree }, { id: 'search', label: s.searchResults, badge: state.search.total }], view, id => { view = id; ui.draw(); }, 'view-tabs') : null,
          view === 'search' && state.search ? results(state) : tree(state)),
        details(state))));
  }

  ui.page(render);
})();
