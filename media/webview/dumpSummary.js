// Dump Summary (Visual Studio's Minidump File Summary): the dump's fields, its modules and threads, the .NET analyses of
// dotnet-dump, and the actions Debug with Native Only, Open in Visual Studio, Copy All and Reveal in File Explorer.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'summary';
  let filter = '';

  function actions(state) {
    return ui.toolbar(
      state.native ? ui.button(s.debugNative, () => ui.run('debugNative'), { id: 'debug-native', primary: true }) : null,
      state.visualStudio ? ui.button(s.visualStudio, () => ui.run('visualStudio'), { id: 'visual-studio' }) : null,
      ui.button(s.copy, () => ui.run('copy'), { id: 'copy-all' }),
      ui.button(s.reveal, () => ui.run('reveal'), { id: 'reveal' }),
      ui.button(s.refresh, () => ui.run('refresh'), { id: 'refresh' }));
  }

  function summaryTab(state) {
    const summary = state.summary;
    return h('div', { class: 'padded section' },
      h('table', { class: 'table fields' }, h('tbody', {}, state.rows.map(row => h('tr', { id: `row-${row.key}` },
        h('th', { text: row.label }), h('td', { class: ['file', 'process', 'commandLine'].includes(row.key) ? 'mono' : '', text: row.value }))))),
      summary.exception ? null : h('div', { class: 'hint', id: 'no-exception', text: s.noException }),
      summary.warnings.map(warning => h('div', { class: 'hint warning', text: warning })));
  }

  function modulesTab(state) {
    const body = h('tbody');
    const fill = () => {
      const needle = filter.toLowerCase();
      body.replaceChildren(...state.summary.modules.filter(m => !needle || m.path.toLowerCase().includes(needle) || m.version.includes(needle))
        .map(m => h('tr', {}, h('td', { text: m.name }), h('td', { text: m.version }), h('td', { class: 'mono', text: m.path }),
          h('td', { class: 'mono', text: m.base }), h('td', { class: 'mono', text: m.pdb, title: m.symbolKey }))));
    };
    fill();
    const unloaded = state.summary.unloaded;
    return h('div', { class: 'padded section' },
      ui.textbox(filter, null, { id: 'module-filter', placeholder: s.filter, label: s.filter, onInput: value => { filter = value; fill(); } }),
      h('table', { class: 'table modules', id: 'modules' },
        h('thead', {}, h('tr', {}, [s.name, s.version, s.path, s.base, s.symbols].map(text => h('th', { text })))), body),
      unloaded.length ? h('details', { class: 'section' }, h('summary', { text: `${s.unloaded} (${unloaded.length})` }),
        h('table', { class: 'table' }, h('tbody', {}, unloaded.map(m => h('tr', {}, h('td', { class: 'mono', text: m.path }), h('td', { class: 'mono', text: m.base })))))) : null);
  }

  function threadsTab(state) {
    const exception = state.summary.exception;
    return h('div', { class: 'padded section' }, h('table', { class: 'table threads', id: 'threads' },
      h('thead', {}, h('tr', {}, [s.id, s.name, s.priority, s.suspended].map(text => h('th', { text })))),
      h('tbody', {}, state.summary.threads.map(t => h('tr', { id: `thread-${t.id}`, class: exception && exception.thread === t.id ? 'faulting' : '' },
        h('td', { class: 'mono', text: `${t.id} (0x${t.id.toString(16)})` }),
        h('td', { text: exception && exception.thread === t.id ? [t.name, `⚠ ${s.exceptionThread}`].filter(Boolean).join(' — ') : t.name }),
        h('td', { text: String(t.priority) }), h('td', { text: String(t.suspendCount) }))))));
  }

  function managedTab(state) {
    const analysis = state.analysis;
    if (!state.dotnetDump) {
      return h('div', { class: 'padded section' },
        h('div', { class: 'hint', text: s.missing }),
        state.installing ? h('div', { class: 'status', text: s.installing })
          : h('div', {}, ui.button(s.install, () => ui.run('install'), { id: 'install-dotnet-dump', primary: true })));
    }
    const analyze = (name, label) => ui.button(label, () => ui.run('analyze', { name }), { id: `analyze-${name}`, disabled: !!analysis.running });
    return h('div', { class: 'padded section' },
      h('div', { class: 'hint', text: s.analyses }),
      state.summary.heap ? null : h('div', { class: 'hint warning', id: 'heap-missing', text: s.heapMissing }),
      ui.toolbar(analyze('exception', s.exception), analyze('threads', s.clrthreads), analyze('heap', s.heap),
        ui.button(s.terminal, () => ui.run('terminal'), { id: 'dotnet-dump-terminal' })),
      analysis.running ? h('div', { class: 'status', text: ui.format(s.running, analysis.name) }) : null,
      analysis.error ? h('div', { class: 'hint warning', text: analysis.error }) : null,
      analysis.output ? h('pre', { class: 'output', id: 'analysis-output', text: analysis.output }) : null);
  }

  function render(state) {
    const header = h('div', { class: 'header' }, h('div', { class: 'title' },
      h('h1', { text: state.name }), h('span', { class: 'subtitle mono', text: state.file })), state.summary ? actions(state) : null);
    if (!state.summary) {
      return h('div', { class: 'window dump-summary' }, header,
        h('div', { class: 'empty', id: 'unreadable', text: ui.format(s.unreadable, state.failure) }));
    }
    const summary = state.summary;
    const items = [
      { id: 'summary', label: s.summary },
      { id: 'modules', label: s.modules, badge: summary.modules.length },
      { id: 'threads', label: s.threads, badge: summary.threads.length },
      ...summary.runtimes.length ? [{ id: 'managed', label: s.managed }] : []
    ];
    if (!items.some(item => item.id === tab)) tab = 'summary';
    const body = { summary: summaryTab, modules: modulesTab, threads: threadsTab, managed: managedTab }[tab](state);
    return h('div', { class: 'window dump-summary' }, header,
      ui.tabs(items, tab, id => { tab = id; ui.draw(); }),
      h('div', { class: 'scroll body' }, body));
  }

  ui.page(render);
})();
