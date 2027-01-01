// Project Load Diagnostics: projects of the solution with their load status (analyzed in the background) and, for the
// selected project, the overview (SDK resolution, global.json, MSBuild instance and toolset, restore state, suggested
// fixes), the import chain with conditions, the evaluation and restore messages, and the machine's build environment.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'overview';
  let showSkipped = false;
  let importFilter = '';
  const statusClass = { failed: 'error', error: 'error', partial: 'warning', missing: 'error', unloaded: 'muted', unsupported: 'muted', shared: 'muted' };
  const severityClass = { error: 'error', warning: 'warning' };

  const duration = ms => ms === null || ms === undefined ? '' : ms < 1000 ? ui.format(s.ms, ui.number(ms)) : ui.format(s.seconds, (ms / 1000).toLocaleString(ui.language, { maximumFractionDigits: 1 }));
  const open = (file, line, column) => file && ui.run('open', { file, line, column });
  const tag = (text, kind) => h('span', { class: ['tag', kind], text });
  const where = m => m.file ? `${m.file.split(/[\\/]/).pop()}${m.line ? `(${m.line}${m.column ? `,${m.column}` : ''})` : ''}` : '';
  const properties = rows => h('dl', { class: 'properties' }, rows.filter(r => r && r[1] !== undefined && r[1] !== null && r[1] !== '').map(([name, value]) =>
    [h('dt', { text: name }), h('dd', {}, value instanceof Node ? value : String(value))]));
  const link = (text, file, line, column, id) => h('a', { href: '#', id, class: 'link', title: file || '', text, onclick: event => { event.preventDefault(); open(file, line, column); } });

  function projectList(state) {
    return h('div', { class: 'list', id: 'projects' },
      h('table', { class: 'table load-projects' },
        h('thead', {}, h('tr', {}, h('th', { text: s.project }), h('th', { text: s.status }), h('th', { text: s.evaluation }),
          h('th', { class: 'center', text: s.errors }), h('th', { class: 'center', text: s.warnings }), h('th', { text: s.restore }))),
        h('tbody', {}, state.projects.map((row, index) => h('tr', ui.clickable({
          id: `project-${index}`, class: ['clickable', row.path === state.selected && 'selected'], title: row.message || row.path,
          onclick: () => ui.run('select', { project: row.path })
        }, row.path === state.selected),
        h('td', { text: row.name }),
        h('td', {}, tag(s[`status_${row.status}`] || row.status, statusClass[row.status])),
        h('td', { text: duration(row.evaluationMs) }),
        h('td', { class: 'center', text: row.errors ? ui.number(row.errors) : '' }),
        h('td', { class: 'center', text: row.warnings ? ui.number(row.warnings) : '' }),
        h('td', { text: row.restore ? s[`restore_${row.restore}`] : '' }))))));
  }

  function suggestions(state) {
    const list = state.suggestions;
    if (!list.length) return h('div', { class: 'hint', id: 'no-suggestions', text: s.noSuggestions });
    return h('div', { class: 'suggestions', id: 'suggestions' }, list.map((item, index) => h('div', { class: ['suggestion', item.severity] },
      h('div', { class: 'suggestion-text' }, tag(s[`severity_${item.severity}`], severityClass[item.severity]), h('span', { text: item.message })),
      item.detail ? h('div', { class: 'hint wrap', text: item.detail }) : null,
      item.action ? h('div', {}, ui.button(item.action.label, () => runSuggestion(state, item.action), { id: `suggestion-${index}`, class: 'small' })) : null)));
  }

  function runSuggestion(state, action) {
    switch (action.kind) {
      case 'restore': return ui.run('restore', { project: state.details.project });
      case 'download': return ui.run('download');
      default: return open(action.file, action.line, action.column);
    }
  }

  function overview(state) {
    const d = state.details;
    const i = d.inspection;
    const v = i.values;
    const r = d.restore;
    const engine = i.engine === 'native' ? s.native : s.inProcess;
    const global = d.globalJson
      ? h('span', {}, link(d.globalJson.path, d.globalJson.path, 1, 1, 'global-json'), state.globalJson ? h('div', { class: ['hint', 'wrap', !state.globalJson.ok && 'error-text'], text: state.globalJson.message }) : null)
      : h('span', { class: 'hint', text: s.noGlobalJson });
    return [
      h('div', { class: 'section-title', text: s.suggestions }), suggestions(state),
      h('div', { class: 'section-title', text: s.overview }),
      properties([
        [s.project, link(d.project, d.project, 1, 1, 'project-file')],
        [s.status, tag(s[`status_${i.status}`] || i.status, statusClass[i.status])],
        [s.configuration, `${d.configuration.configurationName} | ${d.configuration.platform}`],
        [s.language, d.language], [s.sdkStyle, d.sdkStyle ? s.yes : s.no],
        [s.evaluation, duration(i.evaluationMs)], [s.total, duration(d.totalMs)],
        [s.engine, `${engine}${i.msBuild ? ` — ${i.msBuild}` : ''}`],
        [s.msbuild, v.MSBuildVersion], [s.toolset, v.MSBuildToolsVersion], [s.vsVersion, v.VisualStudioVersion],
        [s.netSdk, v.NETCoreSdkVersion], [s.cliSdk, d.cliSdk || d.cliError],
        [s.globalJson, global],
        [s.frameworks, v.TargetFrameworks || v.TargetFramework || v.TargetFrameworkVersion],
        [s.platformToolset, v.PlatformToolset], [s.windowsSdk, v.WindowsTargetPlatformVersion]
      ]),
      h('div', { class: 'section-title', text: s.resolvedSdks }),
      i.sdks.length ? h('table', { class: 'table', id: 'sdks' },
        h('thead', {}, h('tr', {}, h('th', { text: s.name }), h('th', { text: s.version }), h('th', { text: s.location }))),
        h('tbody', {}, i.sdks.map(sdk => h('tr', {}, h('td', { text: sdk.name }), h('td', { text: sdk.version || '' }), h('td', { class: 'path', text: sdk.path || '' })))))
        : h('div', { class: 'hint', text: s.none }),
      h('div', { class: 'section-title', text: s.restore }),
      properties([
        [s.status, state.restoreStatus ? s[`restore_${state.restoreStatus}`] : ''], [s.restoreStyle, r.style],
        [s.assetsFile, r.assetsFile ? link(r.assetsFile, r.assetsExists ? r.assetsFile : null, 1, 1, 'assets-file') : null],
        [s.lastRestore, r.assetsTime ? new Date(r.assetsTime).toLocaleString(ui.language) : null],
        [s.restoreResult, r.cacheSuccess === null || r.cacheSuccess === undefined ? null : r.cacheSuccess ? s.succeeded : s.failed],
        [s.missingFrameworks, r.missingFrameworks.join(', ')], [s.newerInputs, r.newerInputs.join(', ')],
        [s.missingPackages, r.missingPackageCount ? `${r.missingPackageCount}: ${r.missingPackages.join(', ')}` : null],
        [s.packagesConfig, r.packagesConfig], [s.missingPackages, r.missingConfigPackages.join(', ')]
      ]),
      r.messages.length ? messageTable(r.messages, 'restore-message') : null
    ];
  }

  function messageTable(messages, prefix) {
    return h('table', { class: 'table messages', id: `${prefix}s` },
      h('thead', {}, h('tr', {}, h('th', { text: s.severity }), h('th', { text: s.code }), h('th', { text: s.message }), h('th', { text: s.file }))),
      h('tbody', {}, messages.map((m, index) => h('tr', m.file ? ui.clickable({ id: `${prefix}-${index}`, class: 'clickable', title: m.file, onclick: () => open(m.file, m.line, m.column) })
        : { id: `${prefix}-${index}`, title: '' },
        h('td', {}, tag(s[`severity_${m.severity}`] || m.severity, severityClass[m.severity])),
        h('td', { text: m.code || '' }), h('td', { class: 'wrap', text: m.message }), h('td', { text: where(m) })))));
  }

  function imports(state) {
    const list = state.details.inspection.imports;
    const byId = new Map(list.map(entry => [entry.id, entry]));
    const depth = entry => {
      let level = 0;
      for (let parent = byId.get(entry.parent); parent && level < 100; parent = byId.get(parent.parent)) level++;
      return level;
    };
    const filter = importFilter.toLowerCase();
    const shown = list.filter(entry => (showSkipped || entry.status === 'imported' || entry.status === 'project') &&
      (!filter || `${entry.file || ''} ${entry.project} ${entry.condition || ''}`.toLowerCase().includes(filter)));
    const imported = list.filter(e => e.status === 'imported').length;
    const special = entry => /[\\/](Directory\.(Build|Packages)\.(props|targets)|Directory\.Solution\.(props|targets))$/i.test(entry.file || entry.project);
    return [
      ui.toolbar(
        ui.checkbox(s.showSkipped, showSkipped, value => { showSkipped = value; ui.draw(); }, { id: 'show-skipped' }),
        h('span', { class: 'spacer' }),
        ui.textbox(importFilter, null, { id: 'imports-filter', class: 'search', placeholder: s.filter, onInput: value => { importFilter = value; ui.draw(); } })),
      h('div', { class: 'hint', text: ui.format(s.importsHint, ui.number(imported), ui.number(list.length - imported - 1)) }),
      state.details.inspection.importEvents ? null : h('div', { class: 'hint', text: s.noImportEvents }),
      h('div', { class: 'imports', id: 'imports' }, shown.map(entry => h('div', ui.clickable({
        id: `import-${entry.id}`, class: ['import', `depth-${Math.min(depth(entry), 30)}`, entry.status, special(entry) && 'special', entry.sdk && 'sdk'],
        title: [entry.file || entry.project, entry.importer ? `${s.importer}: ${entry.importer}(${entry.line})` : '', entry.condition ? `${s.condition}: ${entry.condition}` : '', entry.message || '']
          .filter(Boolean).join('\n'),
        onclick: () => entry.importer && entry.status !== 'project' ? open(entry.importer, entry.line, entry.column) : open(entry.file)
      }),
      h('span', { class: 'import-name', text: entry.file ? entry.file.split(/[\\/]/).pop() : entry.project }),
      entry.sdk ? h('span', { class: 'tag', text: entry.sdkVersion ? `${entry.sdk} ${entry.sdkVersion}` : entry.sdk }) : null,
      entry.status !== 'imported' && entry.status !== 'project' ? tag(s[`importStatus_${entry.status}`] || entry.status, entry.status === 'missing' ? 'error' : 'muted') : null,
      entry.condition ? h('span', { class: 'condition', text: entry.condition }) : null,
      h('span', { class: 'hint path', text: entry.file || entry.project }))))
    ];
  }

  function messages(state) {
    const all = [...state.details.inspection.messages, ...state.details.restore.messages];
    return all.length ? messageTable(all, 'message') : h('div', { class: 'hint', text: s.noMessages });
  }

  function environment(state) {
    const e = state.environment;
    if (!e) return h('div', { class: 'hint', text: state.environmentError || s.loading });
    const list = (title, values, id) => [h('div', { class: 'section-title', text: title }),
      values.length ? h('ul', { class: 'values', id }, values.map(value => h('li', { text: value }))) : h('div', { class: 'hint', text: s.notFound })];
    return [
      list(s.installedSdks, e.sdks.map(sdk => `${sdk.version}  ${sdk.path}`), 'installed-sdks'),
      h('div', { class: 'section-title', text: s.msbuildInstances }),
      properties([[s.inProcess, e.inProcess || s.notFound], [s.native, e.native || s.notFound], [s.cliSdk, e.cliSdk || e.cliError]]),
      list(s.frameworkPacks, e.frameworkPacks, 'framework-packs'), list(s.toolsets, e.toolsets, 'toolsets'),
      list(s.windowsSdks, e.windowsSdks, 'windows-sdks'), list(s.platforms, e.platforms, 'platforms')
    ];
  }

  function details(state) {
    const row = state.projects.find(p => p.path === state.selected);
    if (!row) return h('div', { class: 'hint', text: s.selectProject });
    let content;
    if (tab === 'environment') content = environment(state);
    else if (state.details && state.details.project.toLowerCase() === row.path.toLowerCase()) {
      content = tab === 'imports' ? imports(state) : tab === 'messages' ? messages(state) : overview(state);
    } else if (!row.loadable) content = h('div', { class: 'hint', text: ui.format(s.notLoadable, s[`status_${row.status}`]) });
    else if (state.failure) content = h('div', { class: 'error-text wrap', id: 'failure', text: state.failure });
    else content = h('div', { class: 'hint', text: s.analyzing });
    const count = state.details ? state.details.inspection.messages.length + state.details.restore.messages.length : null;
    return h('div', { class: 'details', id: 'details' },
      h('div', { class: 'details-title' }, h('h2', { text: row.name }),
        row.loadable ? ui.button(s.reanalyze, () => ui.run('analyze', { project: row.path }), { id: 'reanalyze', class: 'small' }) : null),
      ui.tabs([
        { id: 'overview', label: s.overview }, { id: 'imports', label: s.imports },
        { id: 'messages', label: s.messages, badge: count || null }, { id: 'environment', label: s.environment }
      ], tab, id => { tab = id; ui.draw(); }),
      h('div', { class: 'section tab-content', id: `content-${tab}` }, content));
  }

  function render(state) {
    return h('div', { class: 'window load-diagnostics' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: s.title }), h('span', { class: 'subtitle', text: `${state.solution} — ${state.configuration}` })),
        state.analyzing ? h('span', { class: 'hint', id: 'analyzing', text: s.analyzing }) : null,
        ui.button(s.analyzeAll, () => ui.run('analyzeAll'), { id: 'analyze-all' })),
      h('div', { class: 'body' }, h('div', { class: 'split' }, projectList(state), details(state))),
      ui.footer(h('span', { class: 'hint', text: ui.format('{0} {1}', ui.number(state.projects.length), s.projects) }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
