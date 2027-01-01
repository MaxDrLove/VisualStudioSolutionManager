// NuGet Package Manager, like Visual Studio's: Browse / Installed / Updates / Consolidate tabs, a search box with
// Refresh and "Include prerelease", the package list on the left and the details pane on the right (versions,
// Install / Update / Uninstall and, for the solution, the project checklist). The extension owns the data; the
// selection, checked rows, chosen versions and loaded version lists are page state.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const name = file => file.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  let tab = 'installed';
  let query = '';
  let prerelease = false;
  let searching = false;
  let updatesRequested = false;
  const selected = {};
  // Version lists by "id|prerelease": 'loading' or { versions, error }.
  const versions = new Map();
  // Chosen version and checked projects (solution mode) by tab and package id.
  const chosen = new Map();
  const checked = new Map();
  // Packages unchecked in the Updates tab (all are selected by default, like Visual Studio).
  const skipped = new Set();

  const versionKey = id => `${id.toLowerCase()}|${prerelease}`;
  const itemKey = id => `${tab}|${id.toLowerCase()}`;

  function loadVersions(id) {
    const key = versionKey(id);
    if (versions.has(key)) return;
    versions.set(key, 'loading');
    setTimeout(async () => {
      const result = await ui.run('versions', { id, prerelease });
      versions.set(key, result ? result.value : { versions: [], error: '' });
      ui.draw();
    }, 0);
  }

  async function search() {
    searching = true;
    ui.draw();
    try {
      await ui.run('search', { term: query, prerelease });
    } finally {
      searching = false;
      ui.draw();
    }
  }

  function loadUpdates() {
    updatesRequested = true;
    setTimeout(() => ui.run('updates'), 0);
  }

  async function refresh() {
    if (tab === 'browse') return search();
    if (tab === 'updates') return ui.run('updates');
    return ui.run('refresh');
  }

  function selectTab(id) {
    tab = id;
    ui.draw();
  }

  // Everything known about a package: installed entries, search result, available update, vulnerabilities.
  function info(state, id) {
    const installed = state.installed.find(g => eq(g.id, id));
    const update = state.updates && state.updates.items.find(g => eq(g.id, id));
    return {
      id,
      installed: installed ? installed.entries : [],
      result: state.browse && state.browse.results.find(r => eq(r.id, id)),
      update,
      vulnerable: !!state.vulnerabilities && state.vulnerabilities.items.some(v => eq(v.id, id))
    };
  }

  function matches(id, description) {
    const term = query.trim().toLowerCase();
    return !term || id.toLowerCase().includes(term) || (description || '').toLowerCase().includes(term);
  }

  // Package ids listed by the current tab, with the list text (version and summary).
  function entries(state) {
    const describe = id => {
      const result = state.browse && state.browse.results.find(r => eq(r.id, id));
      return result && result.description;
    };
    const versionsOf = group => Array.from(new Set(group.entries.map(e => e.version || '?'))).join(', ');
    switch (tab) {
      case 'browse':
        return state.browse && !searching ? state.browse.results.map(r => ({ id: r.id, version: r.version, summary: r.description, downloads: r.downloads })) : [];
      case 'installed':
        return state.installed.filter(g => matches(g.id, describe(g.id))).map(g => ({ id: g.id, version: versionsOf(g), summary: describe(g.id) }));
      case 'updates':
        return state.updates && state.updates.status === 'loaded'
          ? state.updates.items.filter(g => matches(g.id)).map(g => ({ id: g.id, version: `${Array.from(new Set(g.entries.map(e => e.current))).join(', ')} → ${g.entries[0].latest}`, summary: describe(g.id), update: g }))
          : [];
      case 'consolidate':
        return state.installed.filter(g => state.consolidate.includes(g.id) && matches(g.id)).map(g => ({ id: g.id, version: versionsOf(g), summary: describe(g.id) }));
    }
    return [];
  }

  function emptyText(state) {
    switch (tab) {
      case 'browse':
        if (searching) return ui.format(s.searching, query.trim());
        if (!state.browse) return s.searchHint;
        return state.browse.error || s.noResults;
      case 'installed':
        return s.noInstalled;
      case 'updates':
        if (!state.updates || state.updates.status === 'loading') return s.checkingUpdates;
        return [s.upToDate, ...state.updates.errors].join('\n');
      case 'consolidate':
        return s.consolidated;
    }
    return '';
  }

  function listItem(state, entry) {
    const known = info(state, entry.id);
    const tags = [];
    if (tab === 'browse' && known.installed.length) tags.push(h('span', { class: 'tag', text: `✓ ${Array.from(new Set(known.installed.map(e => e.version))).join(', ')}` }));
    if (known.vulnerable) tags.push(h('span', { class: 'tag error', text: s.vulnerable }));
    if (known.update && tab !== 'updates') tags.push(h('span', { class: 'tag warning', text: s.updateAvailable }));
    const summary = (entry.summary || '').split(/\r?\n/).slice(0, 2).join(' ');
    return h('div', {
      class: ['list-item', eq(selected[tab] || '', entry.id) && 'selected'], id: `package-${entry.id}`, tabIndex: 0, role: 'option',
      onclick: () => {
        selected[tab] = entry.id;
        ui.draw();
      },
      onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.currentTarget.click(); } }
    },
    h('div', { class: 'name' },
      tab === 'updates' ? h('input', {
        type: 'checkbox', id: `update-check-${entry.id}`, checked: !skipped.has(entry.id.toLowerCase()), 'aria-label': entry.id, class: 'package-check',
        onclick: event => event.stopPropagation(),
        onchange: event => {
          if (event.target.checked) skipped.delete(entry.id.toLowerCase());
          else skipped.add(entry.id.toLowerCase());
          ui.draw();
        }
      }) : null,
      entry.id, ' ', tags),
    h('div', { class: 'meta', text: entry.version || '' }),
    summary ? h('div', { class: 'summary', text: summary }) : null,
    entry.downloads !== undefined && entry.downloads !== null ? h('div', { class: 'summary', text: ui.format(s.downloadsCount, ui.number(entry.downloads)) }) : null);
  }

  // Versions offered by the drop-down: the loaded list, else what is already known about the package.
  function versionOptions(known) {
    const loaded = versions.get(versionKey(known.id));
    const list = loaded && loaded !== 'loading' && loaded.versions.length ? loaded.versions.slice() : [];
    const extra = [known.result && known.result.version, known.update && known.update.entries[0].latest, ...known.installed.map(e => e.version)];
    for (const version of extra) if (version && !list.some(v => eq(v, version))) list.push(version);
    return { list, loading: loaded === 'loading', error: loaded && loaded !== 'loading' && loaded.error };
  }

  function defaultVersion(known, list) {
    if (tab === 'updates' && known.update) return known.update.entries[0].latest;
    if (tab === 'browse' && known.result) return known.result.version;
    if (tab === 'consolidate') return list[0];
    return known.installed.length ? known.installed[0].version : list[0];
  }

  function checkedProjects(state, known) {
    const key = itemKey(known.id);
    if (!checked.has(key)) checked.set(key, new Set(tab === 'browse' ? [] : known.installed.map(e => e.project.toLowerCase())));
    return checked.get(key);
  }

  async function operate(action, known, version, projects) {
    if (action === 'uninstall' && !await ui.confirm(ui.format(s.confirmUninstall, known.id), s.uninstall)) return;
    const result = await ui.run(action, { id: known.id, version: version || '', projects });
    if (result) checked.delete(itemKey(known.id));
  }

  function details(state) {
    const id = selected[tab];
    if (!id) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: s.selectPackage }));
    const known = info(state, id);
    loadVersions(id);
    const { list, loading, error } = versionOptions(known);
    const key = itemKey(id);
    const version = chosen.get(key) || defaultVersion(known, list) || '';
    const options = list.map((v, index) => ({ value: v, label: index === 0 && !loading && !error ? `${v} (${s.latestLabel})` : v }));
    if (loading) options.push({ value: '\u0000loading', label: ui.format(s.loadingVersions, id), disabled: true });
    const versionSelect = ui.select(options, version || null, value => {
      chosen.set(key, value);
      ui.draw();
    }, { id: 'version', label: s.version });
    const installedVersions = Array.from(new Set(known.installed.map(e => e.version || '?')));
    const buttons = [];
    let projectList = null;
    if (state.mode === 'project') {
      const current = known.installed[0];
      if (!current) buttons.push(ui.button(s.install, () => operate('install', known, version), { primary: true, id: 'install' }));
      else {
        buttons.push(ui.button(s.update, () => operate('update', known, version), { primary: true, id: 'update', disabled: !version || eq(version, current.version) }));
        buttons.push(ui.button(s.uninstall, () => operate('uninstall', known), { id: 'uninstall' }));
      }
    } else {
      const set = checkedProjects(state, known);
      const targets = state.projects.filter(p => set.has(p.path.toLowerCase())).map(p => p.path);
      const removable = targets.filter(p => known.installed.some(e => eq(e.project, p)));
      const allChecked = state.projects.length > 0 && state.projects.every(p => set.has(p.path.toLowerCase()));
      projectList = h('table', { class: 'table', id: 'projects' },
        h('thead', {}, h('tr', {},
          h('th', { class: 'center' }, ui.checkbox('', allChecked, value => {
            for (const p of state.projects) value ? set.add(p.path.toLowerCase()) : set.delete(p.path.toLowerCase());
            ui.draw();
          }, { id: 'project-all', label: s.projectColumn })),
          h('th', { text: s.projectColumn }), h('th', { text: s.versionColumn }))),
        h('tbody', {}, state.projects.map(p => {
          const entry = known.installed.find(e => eq(e.project, p.path));
          return h('tr', {},
            h('td', { class: 'center' }, ui.checkbox('', set.has(p.path.toLowerCase()), value => {
              value ? set.add(p.path.toLowerCase()) : set.delete(p.path.toLowerCase());
              ui.draw();
            }, { id: `project-${p.name}`, label: p.name })),
            h('td', { text: p.name }), h('td', { class: entry ? '' : 'placeholder', text: entry ? entry.version || '?' : s.notInstalled }));
        })));
      buttons.push(ui.button(tab === 'updates' ? s.update : s.install, () => operate(tab === 'updates' ? 'update' : 'install', known, version, targets),
        { primary: true, id: tab === 'updates' ? 'update' : 'install', disabled: !targets.length }));
      buttons.push(ui.button(s.uninstall, () => operate('uninstall', known, version, removable), { id: 'uninstall', disabled: !removable.length }));
    }
    const result = known.result;
    const properties = [];
    const add = (label, value) => { if (value !== undefined && value !== null && value !== '') properties.push(h('dt', { text: label }), h('dd', { text: value })); };
    if (result && result.downloads !== undefined && result.downloads !== null) add(s.downloads, ui.number(result.downloads));
    if (result) add(s.source, result.source);
    return h('div', { class: 'details', id: 'details' },
      h('h2', { class: 'package-title', text: id }),
      installedVersions.length ? h('div', {}, h('span', { class: 'hint', text: `${s.installedVersion} ` }), installedVersions.join(', ')) : null,
      known.vulnerable ? h('div', {}, h('span', { class: 'tag error', text: s.vulnerable })) : null,
      projectList,
      h('div', { class: 'package-actions' }, ui.field(s.version, versionSelect), buttons),
      error ? h('div', { class: 'hint', text: ui.format(s.versionsError, error) }) : null,
      result && result.description ? h('div', { class: 'section' }, h('h3', { text: s.description }), h('div', { class: 'package-description', text: result.description })) : null,
      properties.length ? h('dl', { class: 'properties' }, properties) : null);
  }

  function updatesBar(state, items) {
    const all = items.length > 0 && items.every(e => !skipped.has(e.id.toLowerCase()));
    const picked = items.filter(e => !skipped.has(e.id.toLowerCase()));
    return h('div', { class: 'toolbar' },
      ui.checkbox(s.selectAll, all, value => {
        for (const e of items) value ? skipped.delete(e.id.toLowerCase()) : skipped.add(e.id.toLowerCase());
        ui.draw();
      }, { id: 'select-all' }),
      h('span', { class: 'spacer' }),
      ui.button(s.updateSelected, () => ui.run('updateAll', {
        items: picked.flatMap(e => e.update.entries.map(u => ({ id: e.id, project: u.project, version: u.latest })))
      }), { primary: true, id: 'update-selected', disabled: !picked.length }));
  }

  function auditLine(state) {
    const audit = state.vulnerabilities;
    if (!audit) return null;
    if (audit.status === 'checking') return h('div', { class: 'audit hint', id: 'audit', text: s.auditing });
    const lines = audit.items.map(v => `${state.mode === 'solution' ? `${name(v.project)}: ` : ''}${v.transitive ? `${s.transitive} ` : ''}${v.id} ${v.version}`);
    return h('div', { class: ['audit', audit.items.length && 'warning'], id: 'audit' },
      h('div', { text: audit.items.length ? `${ui.format(s.vulnerableCount, audit.items.length)} ${s.seeOutput}` : s.noVulnerabilities }),
      lines.length ? h('div', { class: 'hint', text: lines.join('\n') }) : null,
      audit.error ? h('div', { class: 'hint', text: audit.error }) : null);
  }

  function render(state) {
    if (tab === 'consolidate' && state.mode !== 'solution') tab = 'installed';
    if (tab === 'updates' && !state.updates && !updatesRequested) loadUpdates();
    const items = entries(state);
    if (!items.some(e => eq(e.id, selected[tab] || ''))) selected[tab] = items[0] && items[0].id;
    const tabs = [
      { id: 'browse', label: s.browse },
      { id: 'installed', label: s.installed, badge: state.installed.length },
      { id: 'updates', label: s.updates, badge: state.updates && state.updates.status === 'loaded' ? state.updates.items.length : null },
      ...state.mode === 'solution' ? [{ id: 'consolidate', label: s.consolidate, badge: state.consolidate.length }] : []
    ];
    return h('div', { class: 'window nuget' },
      h('div', { class: 'header' },
        ui.tabs(tabs, tab, selectTab),
        h('span', { class: 'spacer' }),
        h('h1', { class: 'title', text: state.mode === 'solution' ? s.solutionTitle : ui.format(s.projectTitle, state.name) })),
      ui.toolbar(
        ui.textbox(query, null, {
          id: 'search', class: 'search', placeholder: s.searchPlaceholder, label: s.search,
          onInput: value => {
            query = value;
            if (tab !== 'browse') ui.draw();
          },
          onEnter: value => {
            query = value;
            if (tab === 'browse') void search();
          }
        }),
        ui.button('', () => refresh(), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' }),
        ui.checkbox(s.prerelease, prerelease, value => {
          prerelease = value;
          if (tab === 'browse' && state.browse) void search();
          else ui.draw();
        }, { id: 'prerelease' }),
        h('span', { class: 'spacer' }),
        ui.button(s.vulnerabilities, () => ui.run('vulnerabilities'), { id: 'vulnerabilities', icon: '⛨' }),
        ui.button('', () => ui.run('settings'), { id: 'settings', icon: '⚙', title: s.settings, class: 'small' })),
      auditLine(state),
      h('div', { class: 'split' },
        h('div', { class: 'list', id: 'packages', role: 'listbox' },
          tab === 'updates' && items.length ? updatesBar(state, items) : null,
          items.length ? items.map(e => listItem(state, e)) : h('div', { class: 'empty', text: emptyText(state) })),
        details(state)));
  }

  ui.page(render);
})();
