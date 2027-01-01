// Design-Time Build Inspector: configuration and target framework selectors, then the evaluation as design-time builds
// see it (properties, items, item definitions, imports, targets) with search and navigation to definitions, and the
// Design-Time Build tab that runs the chosen design-time targets and shows their outputs, durations and errors.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'properties';
  let query = '';
  let showReserved = false;
  let showSkipped = false;
  let selectedProperty;
  let selectedType;
  let selectedTarget;
  let checked;
  let checkedFor;
  let custom = '';
  const LIMIT = 1000;

  const duration = ms => ms === null || ms === undefined ? '' : ms < 1000 ? `${ui.number(Math.round(ms))} ms` : `${(ms / 1000).toLocaleString(ui.language, { maximumFractionDigits: 2 })} s`;
  const tag = (text, kind) => h('span', { class: ['tag', kind], text });
  const open = (file, line, column) => file && ui.run('open', { file, line, column });
  const fileName = file => file ? file.split(/[\\/]/).pop() : '';
  const at = location => location && location.file ? `${fileName(location.file)}${location.line ? `(${location.line})` : ''}` : '';
  const locationLink = (location, id) => location && location.file
    ? h('a', { href: '#', class: 'link', id, title: `${location.file}(${location.line},${location.column})`, text: at(location),
      onclick: event => { event.preventDefault(); event.stopPropagation(); open(location.file, location.line, location.column); } })
    : '';
  const matches = (...values) => !query || values.some(v => v && String(v).toLowerCase().includes(query.toLowerCase()));
  const more = (count, shown) => count > shown ? h('div', { class: 'hint', text: ui.format(s.shown, ui.number(shown), ui.number(count)) }) : null;

  function properties(inspection) {
    const all = (inspection.properties || []).filter(p => (showReserved || !['global', 'environment', 'reserved', 'toolset'].includes(p.kind)) &&
      matches(p.name, p.value, p.unevaluated));
    const shown = all.slice(0, LIMIT);
    const selected = all.find(p => p.name === selectedProperty);
    return [
      ui.checkbox(s.showReserved, showReserved, value => { showReserved = value; ui.draw(); }, { id: 'show-reserved' }),
      h('div', { class: 'scroll', id: 'properties-scroll' }, h('table', { class: 'table inspector', id: 'properties' },
        h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.value }), h('th', { text: s.unevaluated }), h('th', { text: s.kind }), h('th', { text: s.definedIn }))),
        h('tbody', {}, shown.map(p => h('tr', ui.clickable({ id: `property-${p.name}`, class: ['clickable', p.name === selectedProperty && 'selected'], onclick: () => { selectedProperty = p.name; ui.draw(); } }, p.name === selectedProperty),
          h('td', { class: 'name', text: p.name }), h('td', { class: 'value', text: p.value }),
          h('td', { class: 'value hint', text: p.unevaluated !== null && p.unevaluated !== p.value ? p.unevaluated : '' }),
          h('td', {}, tag(s[`kind_${p.kind}`] || p.kind, p.kind === 'project' ? 'accent' : 'muted')),
          h('td', {}, locationLink(p.location, `property-location-${p.name}`))))))),
      more(all.length, shown.length),
      selected ? h('div', { class: 'section property-details', id: 'property-details' },
        h('div', { class: 'section-title', text: selected.name }),
        h('pre', { class: 'value-text', text: selected.value }),
        selected.condition ? h('div', { class: 'hint', text: `${s.condition}: ${selected.condition}` }) : null,
        selected.history && selected.history.length ? [h('div', { class: 'section-title', text: s.history }),
          h('ul', { class: 'values' }, selected.history.map((entry, index) => h('li', {}, locationLink(entry.location, `history-${index}`), ' ', h('code', { text: entry.unevaluated || '' }))))] : null)
        : null
    ];
  }

  function items(inspection) {
    const all = inspection.items || [];
    const types = [...new Set(all.map(i => i.type))].sort((a, b) => a.localeCompare(b));
    const counts = new Map();
    for (const item of all) if (matches(item.type, item.include, ...item.metadata.map(m => m.value))) counts.set(item.type, (counts.get(item.type) || 0) + 1);
    const visible = types.filter(t => counts.has(t));
    if (!visible.includes(selectedType)) selectedType = visible.includes('Compile') ? 'Compile' : visible[0];
    const list = all.filter(i => i.type === selectedType && matches(i.type, i.include, ...i.metadata.map(m => m.value)));
    const shown = list.slice(0, LIMIT);
    return h('div', { class: 'split inner' },
      h('div', { class: 'nav', id: 'item-types' }, visible.map(type => h('div', ui.clickable({
        id: `type-${type}`, class: ['nav-item', type === selectedType && 'active'], onclick: () => { selectedType = type; ui.draw(); }
      }, type === selectedType), type, h('span', { class: 'count', text: ui.number(counts.get(type)) })))),
      h('div', { class: 'scroll', id: 'items-scroll' },
        h('table', { class: 'table inspector', id: 'items' },
          h('thead', {}, h('tr', {}, h('th', { text: s.include }), h('th', { text: s.metadata }), h('th', { text: s.definedIn }))),
          h('tbody', {}, shown.map((item, index) => h('tr', { id: `item-${index}` },
            h('td', { class: 'value', title: item.unevaluated || '', text: item.include }),
            h('td', { class: 'metadata' }, item.metadata.map(m => h('div', { title: m.unevaluated || '' }, h('span', { class: 'hint', text: `${m.name} = ` }), m.value))),
            h('td', {}, locationLink(item.location, `item-location-${index}`)))))),
        more(list.length, shown.length)));
  }

  function definitions(inspection) {
    const all = (inspection.definitions || []).filter(d => matches(d.type, ...d.metadata.map(m => `${m.name} ${m.value}`)));
    return h('div', { class: 'scroll', id: 'definitions' }, all.length ? all.map(d => h('div', { class: 'section definition' },
      h('div', { class: 'section-title', text: d.type }),
      h('table', { class: 'table inspector' },
        h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.value }), h('th', { text: s.definedIn }))),
        h('tbody', {}, d.metadata.map(m => h('tr', {}, h('td', { class: 'name', text: m.name }), h('td', { class: 'value', title: m.unevaluated || '', text: m.value }),
          h('td', {}, locationLink(m.location)))))))) : h('div', { class: 'hint', text: s.none }));
  }

  function imports(inspection) {
    const list = inspection.imports || [];
    const byId = new Map(list.map(entry => [entry.id, entry]));
    const depth = entry => {
      let level = 0;
      for (let parent = byId.get(entry.parent); parent && level < 100; parent = byId.get(parent.parent)) level++;
      return level;
    };
    const shown = list.filter(e => (showSkipped || e.status === 'imported' || e.status === 'project') && matches(e.file, e.project, e.condition));
    return [
      ui.checkbox(s.showSkipped, showSkipped, value => { showSkipped = value; ui.draw(); }, { id: 'show-skipped' }),
      h('div', { class: 'scroll imports', id: 'imports' }, shown.map(entry => h('div', ui.clickable({
        id: `import-${entry.id}`, class: ['import', `depth-${Math.min(depth(entry), 30)}`, entry.status],
        title: [entry.file || entry.project, entry.importer ? `${s.importer}: ${entry.importer}(${entry.line})` : '', entry.condition ? `${s.condition}: ${entry.condition}` : '', entry.message || ''].filter(Boolean).join('\n'),
        onclick: () => entry.importer && entry.status !== 'project' ? open(entry.importer, entry.line, entry.column) : open(entry.file)
      }),
      h('span', { class: 'import-name', text: entry.file ? fileName(entry.file) : entry.project }),
      entry.sdk ? tag(entry.sdkVersion ? `${entry.sdk} ${entry.sdkVersion}` : entry.sdk, 'muted') : null,
      entry.status !== 'imported' && entry.status !== 'project' ? tag(s[`importStatus_${entry.status}`] || entry.status, entry.status === 'missing' ? 'error' : 'muted') : null,
      entry.condition ? h('span', { class: 'condition', text: entry.condition }) : null,
      h('span', { class: 'hint path', text: entry.file || entry.project }))))
    ];
  }

  function targets(inspection) {
    const all = (inspection.targets || []).filter(t => matches(t.name, t.dependsOn, t.before, t.after, t.condition)).sort((a, b) => a.name.localeCompare(b.name));
    const shown = all.slice(0, LIMIT);
    const selected = all.find(t => t.name === selectedTarget);
    return [
      h('div', { class: 'scroll', id: 'targets-scroll' }, h('table', { class: 'table inspector', id: 'targets' },
        h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.dependsOn }), h('th', { text: s.before }), h('th', { text: s.after }), h('th', { text: s.definedIn }))),
        h('tbody', {}, shown.map(t => h('tr', ui.clickable({ id: `target-row-${t.name}`, class: ['clickable', t.name === selectedTarget && 'selected'], onclick: () => { selectedTarget = t.name; ui.draw(); } }, t.name === selectedTarget),
          h('td', { class: 'name', text: t.name }), h('td', { class: 'value', text: t.dependsOn || '' }), h('td', { class: 'value', text: t.before || '' }),
          h('td', { class: 'value', text: t.after || '' }), h('td', {}, locationLink(t.location, `target-location-${t.name}`))))))),
      more(all.length, shown.length),
      selected ? h('div', { class: 'section property-details', id: 'target-details' },
        h('div', { class: 'section-title', text: selected.name }),
        h('dl', { class: 'properties' }, [[s.condition, selected.condition], [s.dependsOn, selected.dependsOn], [s.before, selected.before], [s.after, selected.after],
          [s.inputs, selected.inputs], [s.outputs, selected.outputs], [s.returns, selected.returns], [s.tasks, selected.tasks.join(', ')]]
          .filter(([, v]) => v).map(([n, v]) => [h('dt', { text: n }), h('dd', { class: 'value', text: v })]))) : null
    ];
  }

  function designTimeBuild(state) {
    const evaluation = state.evaluation;
    const key = `${evaluation.project}|${evaluation.candidates.join(';')}`;
    if (!checked || checkedFor !== key) {
      checked = new Set(evaluation.candidates);
      checkedFor = key;
    }
    const targetsToRun = () => [...checked, ...custom.split(/[;,\s]+/).filter(Boolean)];
    const b = state.build;
    const outputs = b && b.targets.find(t => t.name === selectedTarget);
    return h('div', { class: 'scroll design-time', id: 'design-time' },
      h('div', { class: 'section-title', text: s.runTargets }),
      evaluation.candidates.length ? h('div', { class: 'candidates', id: 'candidates' }, evaluation.candidates.map(name => ui.checkbox(name, checked.has(name), value => {
        if (value) checked.add(name);
        else checked.delete(name);
        ui.draw();
      }, { id: `run-${name}` }))) : h('div', { class: 'hint', text: s.noCandidates }),
      ui.field(s.customTargets, ui.textbox(custom, value => { custom = value; ui.draw(); }, { id: 'custom-targets', onInput: value => { custom = value; } })),
      h('div', { class: 'toolbar' }, ui.button(s.run, () => ui.run('run', { targets: targetsToRun() }), { id: 'run', primary: true, disabled: !targetsToRun().length })),
      state.buildFailure ? h('div', { class: 'error-text wrap', id: 'build-failure', text: state.buildFailure }) : null,
      b ? [
        h('div', { class: 'build-status', id: 'build-status' }, tag(b.succeeded ? s.succeeded : s.failed, b.succeeded ? 'success' : 'error'),
          h('span', { text: `${s.duration}: ${duration(b.duration)}` }), h('span', { class: 'hint', text: `${s.exitCode}: ${b.exitCode}` }),
          h('span', { class: 'hint', text: `${s.engine}: ${b.engine === 'native' ? s.native : s.inProcess}` }),
          b.log ? ui.button(s.openLog, () => ui.run('openLog'), { id: 'open-log', class: 'small' }) : null),
        b.problem ? h('div', { class: 'error-text wrap', text: b.problem }) : null,
        h('div', { class: 'section-title', text: s.requested }),
        h('table', { class: 'table inspector', id: 'requested' },
          h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.ran }), h('th', { text: s.duration }), h('th', { class: 'center', text: s.errors }),
            h('th', { class: 'center', text: s.warnings }), h('th', { class: 'center', text: s.outputCount }))),
          h('tbody', {}, b.targets.map(t => h('tr', ui.clickable({ id: `result-${t.name}`, class: ['clickable', t.name === selectedTarget && 'selected'], onclick: () => { selectedTarget = t.name; ui.draw(); } }, t.name === selectedTarget),
            h('td', { class: 'name', text: t.name }), h('td', {}, t.ran ? tag(t.failed ? s.failed : s.succeeded, t.failed ? 'error' : 'success') : tag(s.notRun, 'muted')),
            h('td', { text: duration(t.duration) }), h('td', { class: 'center', text: t.errors ? ui.number(t.errors) : '' }),
            h('td', { class: 'center', text: t.warnings ? ui.number(t.warnings) : '' }), h('td', { class: 'center', text: ui.number(t.outputCount) }))))),
        outputs ? h('div', { class: 'section', id: 'outputs' },
          h('div', { class: 'section-title', text: ui.format(s.targetOutputs, outputs.name) }),
          outputs.outputs.length ? h('table', { class: 'table inspector' },
            h('thead', {}, h('tr', {}, h('th', { text: s.type }), h('th', { text: s.include }), h('th', { text: s.metadata }))),
            h('tbody', {}, outputs.outputs.filter(o => matches(o.type, o.include)).slice(0, LIMIT).map(o => h('tr', {},
              h('td', { text: o.type }), h('td', { class: 'value', text: o.include }),
              h('td', { class: 'metadata' }, o.metadata.map(([n, v]) => h('div', {}, h('span', { class: 'hint', text: `${n} = ` }), v)))))))
            : h('div', { class: 'hint', text: s.noOutputs })) : null,
        h('div', { class: 'section-title', text: s.messages }),
        b.messages.length ? h('table', { class: 'table inspector', id: 'build-messages' },
          h('thead', {}, h('tr', {}, h('th', { text: s.severity }), h('th', { text: s.code }), h('th', { text: s.message }), h('th', { text: s.file }))),
          h('tbody', {}, b.messages.map((m, index) => h('tr', m.file ? ui.clickable({ id: `build-message-${index}`, class: 'clickable', onclick: () => open(m.file, m.line, m.column) }) : { id: `build-message-${index}` },
            h('td', {}, tag(s[`severity_${m.severity}`] || m.severity, m.severity)), h('td', { text: m.code || '' }), h('td', { class: 'value', text: m.message }),
            h('td', { text: m.file ? `${fileName(m.file)}(${m.line})` : '' })))))
          : h('div', { class: 'hint', id: 'no-build-messages', text: s.noMessages }),
        h('div', { class: 'section-title', text: s.executed }),
        h('div', { class: 'executed', id: 'executed' }, b.executed.map(t => h('span', { class: ['executed-target', t.failed && 'error-text'], title: t.file || '' },
          t.name, h('span', { class: 'hint', text: ` ${duration(t.duration)}` })))),
        h('div', { class: 'section-title', text: s.commandLine }), h('pre', { class: 'value-text', id: 'command-line', text: b.commandLine }),
        h('div', { class: 'section-title', text: s.globals }),
        h('table', { class: 'table inspector' }, h('tbody', {}, b.globals.map(([n, v]) => h('tr', {}, h('td', { class: 'name', text: n }), h('td', { class: 'value', text: v })))))
      ] : h('div', { class: 'hint', text: s.notRunYet }));
  }

  function render(state) {
    const evaluation = state.evaluation;
    const inspection = evaluation && evaluation.inspection;
    const frameworks = evaluation ? evaluation.frameworks : [];
    const frameworkOptions = [{ value: null, label: s.allFrameworks }, ...frameworks.map(f => ({ value: f, label: f }))];
    if (state.framework && !frameworks.includes(state.framework)) frameworkOptions.push({ value: state.framework, label: state.framework });
    const tabList = [
      { id: 'properties', label: s.properties, badge: inspection && inspection.properties ? inspection.properties.length : null },
      { id: 'items', label: s.items, badge: inspection && inspection.items ? inspection.items.length : null },
      { id: 'definitions', label: s.definitions }, { id: 'imports', label: s.imports },
      { id: 'targets', label: s.targets, badge: inspection && inspection.targets ? inspection.targets.length : null },
      { id: 'build', label: s.designTimeBuild }
    ];
    let content;
    if (!inspection) content = h('div', { class: state.failure ? 'error-text wrap' : 'hint', id: state.failure ? 'failure' : 'evaluating', text: state.failure || s.evaluating });
    else if (tab === 'items') content = items(inspection);
    else if (tab === 'definitions') content = definitions(inspection);
    else if (tab === 'imports') content = imports(inspection);
    else if (tab === 'targets') content = targets(inspection);
    else if (tab === 'build') content = designTimeBuild(state);
    else content = properties(inspection);
    const errors = inspection ? inspection.messages.filter(m => m.severity === 'error') : [];
    return h('div', { class: 'window design-time-inspector' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }),
          h('span', { class: 'subtitle', text: inspection ? ui.format(s.evaluated, ui.number(inspection.evaluationMs), inspection.engine === 'native' ? s.native : s.inProcess) : state.project })),
        ui.field(s.configuration, ui.select(state.configurations, state.scope.configurationName, value => ui.run('configure', { configurationName: value }), { id: 'configuration' })),
        ui.field(s.platform, ui.select(state.platforms, state.scope.platform, value => ui.run('configure', { platform: value }), { id: 'platform' })),
        ui.field(s.framework, ui.select(frameworkOptions, state.framework, value => ui.run('configure', { framework: value }), { id: 'framework', disabled: !frameworks.length && !state.framework })),
        ui.button(s.refresh, () => ui.run('refresh'), { id: 'refresh', class: 'small' })),
      errors.length ? h('div', { class: 'banner error-text', id: 'evaluation-errors' }, errors.map((m, index) => h('div', ui.clickable({ id: `evaluation-error-${index}`, class: 'clickable', onclick: () => open(m.file, m.line, m.column) }),
        `${m.code ? `${m.code}: ` : ''}${m.message}${m.file ? ` (${fileName(m.file)}(${m.line}))` : ''}`))) : null,
      h('div', { class: 'toolbar' }, ui.tabs(tabList, tab, id => { tab = id; ui.draw(); }),
        h('span', { class: 'spacer' }),
        ui.textbox(query, null, { id: 'filter', class: 'search', placeholder: s.filter, onInput: value => { query = value; ui.draw(); } })),
      h('div', { class: 'body' }, h('div', { class: 'content padded', id: `content-${tab}` }, content)),
      ui.footer(h('span', { class: 'hint', text: state.project }), ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
