// Diagnostic Tools window: the .NET process to diagnose, then five tools like Visual Studio's Diagnostic Tools and
// Performance Profiler: .NET Counters (key figures with live graphs and every counter value), CPU Usage (functions by
// total and self CPU time, Just My Code, filter, Go to Source), Memory Usage (GC heap snapshots with their objects by type
// and the differences with the previous snapshot), .NET Async (asynchronous activities by operation or one by one on a
// timeline) and Database (database commands by query or one by one).
'use strict';
(() => {
  const { h, strings: s } = ui;
  const SVG = 'http://www.w3.org/2000/svg';
  let tab;
  let stateTab;
  let providers;
  const cpu = { duration: undefined, filter: '', external: false, selected: undefined };
  const heap = { filter: '', external: false, sort: 'size', descending: true };
  const activity = { duration: undefined, filter: '', view: 'operations', selected: undefined };
  const database = { duration: undefined, filter: '', view: 'queries', selected: undefined };
  const cards = [
    { key: 'cpu', digits: 1 }, { key: 'workingSet', digits: 1 }, { key: 'gcHeap', digits: 1 }, { key: 'allocationRate', digits: 2 },
    { key: 'gcCount', digits: 0 }, { key: 'exceptions', digits: 0 }, { key: 'threadPoolThreads', digits: 0 }
  ];

  const fixed = (value, digits) => typeof value === 'number' && isFinite(value)
    ? value.toLocaleString(ui.language, { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
  const signed = value => value === null || value === undefined ? '' : value > 0 ? `+${ui.number(value)}` : ui.number(value);
  function bytes(value) {
    const units = ['B', 'KB', 'MB', 'GB'];
    let index = 0;
    for (; Math.abs(value) >= 1024 && index < units.length - 1; index++) value /= 1024;
    return `${fixed(value, index ? 1 : 0)} ${units[index]}`;
  }
  const matches = (filter, ...texts) => !filter || texts.some(text => String(text || '').toLowerCase().includes(filter.toLowerCase()));

  // Graph of the last values, newest on the right; samples without a value break the line.
  function sparkline(values, capacity) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 120 32');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'sparkline');
    svg.setAttribute('aria-hidden', 'true');
    const max = Math.max(0, ...values.filter(v => typeof v === 'number')) || 1;
    const step = 120 / Math.max(1, capacity - 1);
    const offset = 120 - (values.length - 1) * step;
    const segments = [[]];
    values.forEach((value, index) => {
      if (typeof value !== 'number') segments.push([]);
      else segments[segments.length - 1].push([offset + index * step, 30 - value / max * 28]);
    });
    for (const points of segments.filter(p => p.length)) {
      const line = document.createElementNS(SVG, points.length > 1 ? 'polyline' : 'circle');
      if (points.length > 1) line.setAttribute('points', points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
      else {
        line.setAttribute('cx', points[0][0].toFixed(1));
        line.setAttribute('cy', points[0][1].toFixed(1));
        line.setAttribute('r', '1.5');
      }
      svg.append(line);
    }
    return svg;
  }

  function banner(text, kind, id) {
    return text ? h('div', { class: ['banner', kind], id, text }) : null;
  }

  function counters(state) {
    const c = state.counters;
    if (providers === undefined) providers = c.providers;
    const usable = state.pid !== null && !state.exited && !state.missing.includes('dotnet-counters');
    const name = (state.processes.find(p => p.pid === state.pid) || {}).name || '';
    return h('div', { class: 'section padded', id: 'counters' },
      ui.toolbar(
        ui.field(s.providers, ui.textbox(providers, null, { id: 'providers', label: s.providers, title: s.providersHint, placeholder: 'System.Runtime',
          onInput: v => { providers = v; }, onEnter: v => { if (usable) ui.run('startCounters', { providers: v }); } })),
        c.running
          ? ui.button(s.stop, () => ui.run('stopCounters'), { id: 'stop-counters' })
          : ui.button(s.start, () => ui.run('startCounters', { providers }), { id: 'start-counters', primary: true, disabled: !usable })),
      c.running ? h('div', { class: 'banner', id: 'counters-status', 'data-status': 'running', text: c.values.length ? ui.format(s.collecting, name) : s.waiting }) : null,
      banner(c.error, 'error', 'counters-error'),
      !c.running && !c.values.length && !c.error ? h('div', { class: 'hint', text: s.startHint }) : null,
      h('div', { class: 'cards' }, cards.map(card => h('div', { class: 'card', id: `card-${card.key}` },
        h('div', { class: 'card-title', text: s[card.key] }),
        h('div', { class: 'card-value', id: `value-${card.key}`, text: fixed(c.summary[card.key], card.digits) }),
        sparkline(c.history[card.key] || [], c.capacity)))),
      c.values.length ? h('table', { class: 'table', id: 'counter-values' },
        h('thead', {}, h('tr', {}, h('th', { text: s.provider }), h('th', { text: s.counter }), h('th', { text: s.tags }), h('th', { class: 'number', text: s.value }))),
        h('tbody', {}, c.values.map(v => h('tr', {},
          h('td', { text: v.provider }), h('td', { text: v.name }), h('td', { class: 'muted', text: v.tags }),
          h('td', { class: 'number', text: fixed(v.value, Number.isInteger(v.value) ? 0 : 2) }))))) : null);
  }

  function cpuTab(state) {
    const c = state.cpu;
    if (cpu.duration === undefined) cpu.duration = String(c.seconds);
    const usable = state.pid !== null && !state.exited && !state.missing.includes('dotnet-trace');
    const report = c.report;
    const functions = report ? report.functions.filter(f => (cpu.external || !f.external) && matches(cpu.filter, f.name, f.module)) : [];
    const selected = functions.find(f => `${f.module}!${f.name}` === cpu.selected);
    const percent = value => report && report.cpuTime ? fixed(value / report.cpuTime * 100, 1) : '—';
    const go = f => ui.run('goToSource', { name: f.name });
    return h('div', { class: 'section padded', id: 'cpu' },
      ui.toolbar(
        ui.field(s.duration, ui.select(c.durations.map(d => ({ value: String(d), label: ui.format(s.seconds, d) })), cpu.duration,
          v => { cpu.duration = v; }, { id: 'cpu-duration', label: s.duration, disabled: c.running })),
        c.running
          ? ui.button(s.cancel, () => ui.run('cancelCpu'), { id: 'cancel-cpu' })
          : ui.button(s.collect, () => ui.run('collectCpu', { seconds: Number(cpu.duration) }), { id: 'collect-cpu', primary: true, disabled: !usable }),
        ui.checkbox(s.showExternal, cpu.external, v => { cpu.external = v; ui.draw(); }, { id: 'show-external' }),
        ui.textbox(cpu.filter, null, { id: 'cpu-filter', label: s.filter, placeholder: s.filter, onInput: v => { cpu.filter = v; ui.draw(); } }),
        h('span', { class: 'spacer' }),
        ui.button(s.goToSource, () => go(selected), { id: 'go-to-source', disabled: !selected }),
        ui.button(s.saveTrace, () => ui.run('saveTrace'), { id: 'save-trace', disabled: !report })),
      c.running ? h('div', { class: 'banner', id: 'cpu-status', 'data-status': 'running', text: ui.format(s.collectingCpu, c.elapsed, c.seconds) }) : null,
      banner(c.error, 'error', 'cpu-error'),
      report ? h('div', { class: 'hint', id: 'cpu-summary', text: ui.format(s.cpuSummary, report.threads, fixed(report.duration / 1000, 1), ui.number(Math.round(report.cpuTime)),
        ui.number(Math.round(report.unmanagedTime))) }) : c.running ? null : h('div', { class: 'hint', text: s.cpuHint }),
      report ? h('table', { class: 'table', id: 'cpu-functions' },
        h('thead', {}, h('tr', {}, h('th', { text: s.function }), h('th', { class: 'number', text: s.totalCpu }), h('th', { class: 'number', text: s.totalPercent }),
          h('th', { class: 'number', text: s.selfCpu }), h('th', { class: 'number', text: s.selfPercent }), h('th', { text: s.module }))),
        h('tbody', {}, functions.length ? functions.map((f, index) => h('tr', {
          id: `function-${index}`, class: [`${f.module}!${f.name}` === cpu.selected && 'selected', f.external && 'external'], tabIndex: 0, title: `${f.module}!${f.name}`,
          onclick: () => { cpu.selected = `${f.module}!${f.name}`; ui.draw(); },
          ondblclick: () => go(f),
          onkeydown: event => { if (event.key === 'Enter') go(f); }
        }, h('td', { class: 'function', text: f.name }), h('td', { class: 'number', text: fixed(f.total, 1) }), h('td', { class: 'number', text: percent(f.total) }),
        h('td', { class: 'number', text: fixed(f.self, 1) }), h('td', { class: 'number', text: percent(f.self) }), h('td', { class: 'muted', text: f.module })))
          : h('tr', {}, h('td', { colSpan: 6, class: 'muted', text: s.noFunctions })))) : null);
  }

  function memoryTab(state) {
    const m = state.memory;
    const usable = state.pid !== null && !state.exited && !state.missing.includes('dotnet-gcdump');
    const snapshot = m.snapshots.find(x => x.id === m.selected);
    const columns = [
      { key: 'type', label: s.objectType }, { key: 'count', label: s.count, number: true }, { key: 'countDiff', label: s.countDiff, number: true },
      { key: 'size', label: s.size, number: true }, { key: 'sizeDiff', label: s.sizeDiff, number: true }, { key: 'module', label: s.module }
    ];
    const value = (row, key) => row[key] === undefined || row[key] === null ? -Infinity : row[key];
    const rows = m.types.filter(t => (heap.external || !t.external) && matches(heap.filter, t.type, t.module)).sort((a, b) => {
      const order = heap.sort === 'type' || heap.sort === 'module' ? String(a[heap.sort]).localeCompare(String(b[heap.sort])) : value(a, heap.sort) - value(b, heap.sort);
      return heap.descending ? -order : order;
    });
    const sortBy = key => {
      heap.descending = heap.sort === key ? !heap.descending : key !== 'type' && key !== 'module';
      heap.sort = key;
      ui.draw();
    };
    return h('div', { class: 'section padded', id: 'memory' },
      ui.toolbar(
        m.running
          ? ui.button(s.cancel, () => ui.run('cancelSnapshot'), { id: 'cancel-snapshot' })
          : ui.button(s.takeSnapshot, () => ui.run('takeSnapshot'), { id: 'take-snapshot', primary: true, disabled: !usable }),
        ui.checkbox(s.showExternalTypes, heap.external, v => { heap.external = v; ui.draw(); }, { id: 'show-external-types' }),
        ui.textbox(heap.filter, null, { id: 'heap-filter', label: s.filter, placeholder: s.filter, onInput: v => { heap.filter = v; ui.draw(); } }),
        h('span', { class: 'spacer' }),
        ui.button(s.saveSnapshot, () => ui.run('saveSnapshot', { id: m.selected }), { id: 'save-snapshot', disabled: !snapshot })),
      m.running ? h('div', { class: 'banner', id: 'memory-status', 'data-status': 'running', text: s.takingSnapshot }) : null,
      banner(m.error, 'error', 'memory-error'),
      h('div', { class: 'hint', text: m.snapshots.length ? s.snapshotHint : `${s.noSnapshots} ${s.snapshotHint}` }),
      m.snapshots.length ? h('div', { class: 'snapshots', role: 'listbox' }, m.snapshots.map(x => h('div', {
        class: ['snapshot', x.id === m.selected && 'selected'], id: `snapshot-${x.id}`, role: 'option', tabIndex: 0, 'aria-selected': String(x.id === m.selected),
        onclick: () => ui.run('selectSnapshot', { id: x.id }),
        onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') ui.run('selectSnapshot', { id: x.id }); }
      }, h('div', { class: 'snapshot-title' }, h('span', { text: ui.format(s.snapshot, x.id) }), h('span', { class: 'muted', text: new Date(x.time).toLocaleTimeString(ui.language) })),
      h('div', { text: ui.format(s.objects, ui.number(x.objects)) }, x.objectsDiff !== null ? h('span', { class: ['diff', x.objectsDiff > 0 && 'up'], text: ` (${signed(x.objectsDiff)})` }) : null),
      h('div', { text: ui.format(s.heapSize, bytes(x.size)) }, x.sizeDiff !== null ? h('span', { class: ['diff', x.sizeDiff > 0 && 'up'], text: ` (${x.sizeDiff > 0 ? '+' : ''}${bytes(x.sizeDiff)})` }) : null)))) : null,
      snapshot && !m.sizes ? banner(s.countsOnly, 'warning', 'counts-only') : null,
      snapshot ? h('table', { class: 'table', id: 'heap-types' },
        h('thead', {}, h('tr', {}, columns.map(column => h('th', { class: column.number && 'number' },
          h('button', { type: 'button', class: 'sort', id: `sort-${column.key}`, onclick: () => sortBy(column.key) },
            column.label, heap.sort === column.key ? (heap.descending ? ' ▼' : ' ▲') : ''))))),
        h('tbody', {}, rows.length ? rows.map(t => h('tr', { class: t.external && 'external' },
          h('td', { class: 'type', text: t.type, title: t.type }), h('td', { class: 'number', text: ui.number(t.count) }),
          h('td', { class: ['number', t.countDiff > 0 && 'up'], text: signed(t.countDiff) }), h('td', { class: 'number', text: t.size === undefined ? '' : ui.number(t.size) }),
          h('td', { class: ['number', t.sizeDiff > 0 && 'up'], text: signed(t.sizeDiff) }), h('td', { class: 'muted', text: t.module })))
          : h('tr', {}, h('td', { colSpan: 6, class: 'muted', text: s.noTypes })))) : null);
  }

  // Duration and Collect / Cancel of the .NET Async and Database tools, then their other controls.
  function traceToolbar(name, c, local, usable, ...controls) {
    if (local.duration === undefined) local.duration = String(c.seconds);
    return ui.toolbar(
      ui.field(s.duration, ui.select(c.durations.map(d => ({ value: String(d), label: ui.format(s.seconds, d) })), local.duration,
        v => { local.duration = v; }, { id: `${name}-duration`, label: s.duration, disabled: c.running })),
      c.running
        ? ui.button(s.cancel, () => ui.run('cancelEvents', { tool: name }), { id: `cancel-${name}` })
        : ui.button(s.collect, () => ui.run('collectEvents', { tool: name, seconds: Number(local.duration) }), { id: `collect-${name}`, primary: true, disabled: !usable }),
      ...controls);
  }

  function viewSelect(id, local, views) {
    return ui.field(s.view, ui.select(views, local.view, v => { local.view = v; local.selected = undefined; ui.draw(); }, { id, label: s.view }));
  }

  // Header cells, then the rows (or a single row saying there is none).
  function table(id, columns, rows, empty) {
    return h('table', { class: 'table', id },
      h('thead', {}, h('tr', {}, columns.map(([label, number]) => h('th', { class: number && 'number', text: label })))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: columns.length, class: 'muted', text: empty }))));
  }

  // Row that can be selected (click, Space) and opened (double-click, Enter).
  function row(id, selected, onSelect, onOpen, props, ...cells) {
    return h('tr', { id, class: [selected && 'selected', props.class], tabIndex: 0, title: props.title, 'aria-selected': String(!!selected),
      onclick: () => { onSelect(); ui.draw(); },
      ondblclick: onOpen,
      onkeydown: event => {
        if (event.key === 'Enter') onOpen();
        else if (event.key === ' ') { event.preventDefault(); onSelect(); ui.draw(); }
      } }, cells);
  }

  const ms = value => value === null || value === undefined ? '—' : fixed(value, 1);
  const statusLabel = status => ({ completed: s.completed, canceled: s.canceled, faulted: s.faulted, running: s.stillRunning })[status] || status;

  // Where an activity ran within the trace.
  function timeline(a, duration) {
    const total = duration > 0 ? duration : 1;
    const end = a.duration === null ? total : a.start + a.duration;
    const bar = h('span', { class: ['bar', a.status] });
    bar.style.left = `${Math.min(100, Math.max(0, a.start / total * 100))}%`;
    bar.style.width = `${Math.min(100, Math.max(0.5, (end - a.start) / total * 100))}%`;
    return h('div', { class: 'timeline', 'aria-hidden': 'true' }, bar);
  }

  function asyncTab(state) {
    const c = state.async;
    const usable = state.pid !== null && !state.exited && !state.missing.includes('dotnet-trace');
    const report = c.report;
    const operations = report ? report.operations.filter(o => matches(activity.filter, o.name, o.operation)) : [];
    const activities = report ? report.activities.filter(a => matches(activity.filter, a.name, a.operation)) : [];
    const chosen = activity.view === 'activities' ? activities.find(a => `task-${a.task}` === activity.selected) : operations.find(o => o.operation === activity.selected);
    // Go to Source: async methods only (Task.Delay, Task.WhenAll... have no source in the workspace).
    const method = item => !!item && item.operation.startsWith('Async: ');
    const go = item => { if (method(item)) ui.run('goToSource', { name: item.operation.slice('Async: '.length), label: item.name }); };
    const totals = report && report.totals;
    return h('div', { class: 'section padded', id: 'async' },
      traceToolbar('async', c, activity, usable,
        viewSelect('async-view', activity, [{ value: 'operations', label: s.operationsView }, { value: 'activities', label: s.activitiesView }]),
        ui.textbox(activity.filter, null, { id: 'async-filter', label: s.filter, placeholder: s.filter, onInput: v => { activity.filter = v; ui.draw(); } }),
        h('span', { class: 'spacer' }),
        ui.button(s.goToSource, () => go(chosen), { id: 'go-to-async-source', disabled: !method(chosen) }),
        ui.button(s.saveTrace, () => ui.run('saveEvents', { tool: 'async' }), { id: 'save-async', disabled: !report })),
      c.running ? h('div', { class: 'banner', id: 'async-status', 'data-status': 'running', text: ui.format(s.collectingAsync, c.elapsed, c.seconds) }) : null,
      banner(c.error, 'error', 'async-error'),
      report && report.truncated ? banner(ui.format(s.truncatedEvents, ui.number(report.truncated)), 'warning', 'async-truncated') : null,
      report ? h('div', { class: 'hint', id: 'async-summary', text: ui.format(s.asyncSummary, ui.number(report.count), fixed(report.duration / 1000, 1),
        ui.number(totals.completed), ui.number(totals.canceled), ui.number(totals.faulted), ui.number(totals.running)) })
        : c.running ? null : h('div', { class: 'hint', text: s.asyncHint }),
      report && activity.view === 'activities' && report.count > report.activities.length
        ? h('div', { class: 'hint', id: 'async-limit', text: ui.format(s.longestActivities, ui.number(report.activities.length)) }) : null,
      !report ? null : activity.view === 'activities'
        ? table('async-activities', [[s.nameColumn], [s.startMs, true], [s.durationMs, true], [s.statusColumn], [s.threadColumn, true], [s.timeline]],
          activities.map((a, index) => row(`activity-${index}`, `task-${a.task}` === activity.selected, () => { activity.selected = `task-${a.task}`; }, () => go(a),
            { title: a.operation, class: a.status },
            h('td', { class: 'function', text: a.name }), h('td', { class: 'number', text: ms(a.start) }), h('td', { class: 'number', text: ms(a.duration) }),
            h('td', { class: ['outcome', a.status], text: statusLabel(a.status) }), h('td', { class: 'number', text: String(a.thread) }),
            h('td', { class: 'timeline-cell' }, timeline(a, report.duration)))), s.noActivities)
        : table('async-operations', [[s.nameColumn], [s.count, true], [s.totalMs, true], [s.averageMs, true], [s.maximumMs, true], [s.canceled, true],
          [s.faulted, true], [s.stillRunning, true]],
          operations.map((o, index) => row(`operation-${index}`, o.operation === activity.selected, () => { activity.selected = o.operation; }, () => go(o),
            { title: o.operation },
            h('td', { class: 'function', text: o.name }), h('td', { class: 'number', text: ui.number(o.count) }), h('td', { class: 'number', text: ms(o.total) }),
            h('td', { class: 'number', text: ms(o.average) }), h('td', { class: 'number', text: ms(o.max) }),
            h('td', { class: ['number', o.canceled && 'up'], text: ui.number(o.canceled) }), h('td', { class: ['number', o.faulted && 'up'], text: ui.number(o.faulted) }),
            h('td', { class: 'number', text: ui.number(o.running) }))), s.noActivities));
  }

  function databaseTab(state) {
    const c = state.database;
    const usable = state.pid !== null && !state.exited && !state.missing.includes('dotnet-trace');
    const report = c.report;
    const queries = report ? report.queries.filter(q => matches(database.filter, q.text)) : [];
    const commands = report ? report.commands.map((x, index) => Object.assign({ key: `command-${index}` }, x))
      .filter(x => matches(database.filter, x.text, x.database, x.server, x.source, x.error)) : [];
    const chosen = database.view === 'commands' ? commands.find(x => x.key === database.selected) : queries.find(q => q.text === database.selected);
    const open = item => { if (item) ui.run('openQuery', { text: item.text }); };
    const query = text => h('td', { class: 'query', title: text }, h('div', { class: 'query-text', text }));
    return h('div', { class: 'section padded', id: 'database' },
      traceToolbar('database', c, database, usable,
        viewSelect('database-view', database, [{ value: 'queries', label: s.queriesView }, { value: 'commands', label: s.commandsView }]),
        ui.textbox(database.filter, null, { id: 'database-filter', label: s.filter, placeholder: s.filter, onInput: v => { database.filter = v; ui.draw(); } }),
        h('span', { class: 'spacer' }),
        ui.button(s.openQuery, () => open(chosen), { id: 'open-query', disabled: !chosen }),
        ui.button(s.saveTrace, () => ui.run('saveEvents', { tool: 'database' }), { id: 'save-database', disabled: !report })),
      c.running ? h('div', { class: 'banner', id: 'database-status', 'data-status': 'running', text: ui.format(s.collectingDatabase, c.elapsed, c.seconds) }) : null,
      banner(c.error, 'error', 'database-error'),
      report && report.truncated ? banner(ui.format(s.truncatedEvents, ui.number(report.truncated)), 'warning', 'database-truncated') : null,
      report ? h('div', { class: 'hint', id: 'database-summary', text: ui.format(s.databaseSummary, ui.number(report.count), fixed(report.duration / 1000, 1),
        ui.number(Math.round(report.total)), ui.number(report.errors)) }) : c.running ? null : h('div', { class: 'hint', text: s.databaseHint }),
      report && !report.count ? banner(s.noDatabaseCommands, 'warning', 'no-database-commands') : null,
      report && database.view === 'commands' && report.count > report.commands.length
        ? h('div', { class: 'hint', id: 'database-limit', text: ui.format(s.firstCommands, ui.number(report.commands.length)) }) : null,
      !report || !report.count ? null : database.view === 'commands'
        ? table('database-commands', [[s.queryColumn], [s.startMs, true], [s.durationMs, true], [s.databaseColumn], [s.serverColumn], [s.sourceColumn],
          [s.threadColumn, true], [s.errorColumn]],
          commands.map(x => row(x.key, x.key === database.selected, () => { database.selected = x.key; }, () => open(x),
            { class: x.error && 'failed' },
            query(x.text), h('td', { class: 'number', text: ms(x.start) }), h('td', { class: 'number', text: ms(x.duration) }),
            h('td', { text: x.database }), h('td', { class: 'muted', text: x.server }), h('td', { class: 'muted', text: x.source }),
            h('td', { class: 'number', text: String(x.thread) }), h('td', { class: 'error-text', text: x.error || '' }))), s.noCommands)
        : table('database-queries', [[s.queryColumn], [s.count, true], [s.totalMs, true], [s.averageMs, true], [s.maximumMs, true], [s.errorsColumn, true]],
          queries.map((q, index) => row(`query-${index}`, q.text === database.selected, () => { database.selected = q.text; }, () => open(q),
            { class: q.errors && 'failed' },
            query(q.text), h('td', { class: 'number', text: ui.number(q.count) }), h('td', { class: 'number', text: ms(q.total) }),
            h('td', { class: 'number', text: ms(q.average) }), h('td', { class: 'number', text: ms(q.max) }),
            h('td', { class: ['number', q.errors && 'up'], text: ui.number(q.errors) }))), s.noCommands));
  }

  function render(state) {
    // The extension chooses the tab when it changes it (command arguments); the page keeps the user's choice otherwise.
    if (!tab || state.tab !== stateTab) tab = state.tab;
    stateTab = state.tab;
    const current = state.processes.find(p => p.pid === state.pid);
    const label = p => `${ui.format(s.processLabel, p.name || '?', p.pid)}${p.runtime ? ` — ${ui.format(s.runtime, p.runtime)}` : ''}${p.exited ? ` (${s.exited})` : ''}`;
    const header = h('div', { class: 'header' },
      h('div', { class: 'title' }, h('h1', { text: s.title }), current ? h('div', { class: 'subtitle', id: 'process-detail', title: current.commandLine, text: current.commandLine || label(current) }) : null),
      ui.field(s.process, ui.select(state.processes.map(p => ({ value: String(p.pid), label: label(p) })), state.pid === null ? null : String(state.pid),
        v => ui.run('select', { pid: v === null ? null : Number(v) }), { id: 'process', label: s.process })),
      ui.button(s.refresh, () => ui.run('refresh'), { id: 'refresh', icon: '↻' }));
    const install = state.install;
    const notice = install.running ? h('div', { class: 'banner', id: 'install-status', 'data-status': 'running', text: ui.format(s.installing, install.tool || '…') })
      : state.missing.length ? h('div', { class: 'banner warning', id: 'missing-tools' }, h('span', { text: ui.format(s.missing, state.missing.join(', ')) }), ' ',
        ui.button(s.install, () => ui.run('install'), { id: 'install', class: 'small', primary: true })) : null;
    const processNotice = !state.processes.length ? banner(s.noProcess, 'warning', 'no-process')
      : state.pid === null ? banner(s.selectProcess, 'warning', 'no-selection')
        : state.exited ? banner(s.processExited, 'warning', 'process-exited') : null;
    const body = tab === 'cpu' ? cpuTab(state) : tab === 'memory' ? memoryTab(state) : tab === 'async' ? asyncTab(state)
      : tab === 'database' ? databaseTab(state) : counters(state);
    return h('div', { class: 'window diagnostics' }, header, notice, banner(install.error, 'error', 'install-error'), processNotice,
      ui.tabs([{ id: 'counters', label: s.counters }, { id: 'cpu', label: s.cpuUsage }, { id: 'memory', label: s.memoryUsage },
        { id: 'async', label: s.asyncTab }, { id: 'database', label: s.databaseTab }], tab,
        id => { tab = id; ui.run('tab', { tab: id }); ui.draw(); }),
      h('div', { class: 'scroll body', id: 'diagnostics-body' }, body));
  }

  ui.page(render);
})();
