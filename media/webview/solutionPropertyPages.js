// Solution Property Pages: Startup Project, Project Dependencies, Build Order and Configuration, with OK / Cancel /
// Apply. Startup and dependency changes stay in the page until applied.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const PAGES = ['startup', 'dependencies', 'buildOrder', 'configuration'];
  // Pending startup draft ({ mode, single, rows: [{ project, action }] }) and dependency lists by project path.
  let startup;
  const dependencies = new Map();
  let page;
  let selectedProject;
  let selectedRow;

  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const candidates = state => state.projects.filter(p => p.usable);
  const projectName = (state, file) => (state.projects.find(p => same(p.path, file)) || { name: file }).name;
  const pendingCount = () => (startup ? 1 : 0) + dependencies.size;

  // The current startup selection as a draft: startup projects first (launch order), then the other candidates.
  function draft(state) {
    if (startup) return startup;
    const list = candidates(state);
    const rows = state.startup.filter(e => list.some(p => same(p.path, e.project))).map(e => ({ project: e.project, action: e.action }));
    for (const p of list) if (!rows.some(r => same(r.project, p.path))) rows.push({ project: p.path, action: 'none' });
    return { mode: state.startup.length > 1 ? 'multiple' : 'single', single: state.startup.length ? state.startup[0].project : null, rows };
  }

  function editStartup(state, update) {
    const next = JSON.parse(JSON.stringify(draft(state)));
    update(next);
    startup = next;
    ui.draw();
  }

  function startupEntries(state) {
    if (startup.mode === 'single') {
      if (!startup.single) return [];
      const previous = state.startup.find(e => same(e.project, startup.single));
      return [{ project: startup.single, action: previous ? previous.action : 'start' }];
    }
    return startup.rows.filter(r => r.action !== 'none').map(r => ({ project: r.project, action: r.action }));
  }

  async function apply(close) {
    const state = ui.state;
    if (!pendingCount()) {
      if (close) await ui.run('close');
      return;
    }
    const changes = {
      startup: startup ? startupEntries(state) : undefined,
      dependencies: Array.from(dependencies, ([project, projects]) => ({ project, projects })),
      close
    };
    if (await ui.run('apply', changes)) {
      startup = undefined;
      dependencies.clear();
      ui.draw();
    }
  }

  async function cancel() {
    if (pendingCount() && !await ui.confirm(s.discard, s.discardAction)) return;
    await ui.run('close');
  }

  function navigation() {
    const item = (id, label, dirty) => h('button', {
      type: 'button', id: `page-${id}`, class: ['nav-item', 'nested', id === page && 'active'],
      onclick: () => {
        page = id;
        ui.draw();
      }
    }, label, dirty ? h('span', { class: 'count', text: '•' }) : null);
    const group = label => h('div', { class: 'nav-header' }, h('span', { class: 'twistie', 'aria-hidden': 'true', text: '▾' }), label);
    return h('nav', { class: 'nav', id: 'pages', 'aria-label': s.commonProperties },
      group(s.commonProperties),
      item('startup', s.startupProject, !!startup),
      item('dependencies', s.projectDependencies, dependencies.size > 0),
      item('buildOrder', s.buildOrder),
      group(s.configurationProperties),
      item('configuration', s.configuration));
  }

  function radio(id, label, checked, onChange) {
    return h('label', { class: 'option' },
      h('input', { type: 'radio', name: 'startup-mode', id, checked, onchange: onChange }), h('span', { text: label }));
  }

  function startupPage(state) {
    const current = draft(state);
    const list = candidates(state);
    if (!list.length) return h('div', { class: 'empty', text: s.noProjects });
    const label = p => p.executable === false ? ui.format(s.notExecutable, p.name) : p.name;
    const multiple = current.mode === 'multiple';
    if (!current.rows.some(r => same(r.project, selectedRow))) selectedRow = current.rows[0] && current.rows[0].project;
    const index = current.rows.findIndex(r => same(r.project, selectedRow));
    const move = offset => editStartup(state, next => {
      const [row] = next.rows.splice(index, 1);
      next.rows.splice(index + offset, 0, row);
    });
    const actions = [{ value: 'none', label: s.actionNone }, { value: 'start', label: s.actionStart }, { value: 'run', label: s.actionRun }];
    return h('div', { class: 'options padded' },
      radio('startup-single', s.single, !multiple, () => editStartup(state, next => { next.mode = 'single'; })),
      h('div', { class: 'indent' }, ui.select(list.map(p => ({ value: p.path, label: label(p) })), current.single,
        value => editStartup(state, next => { next.single = value; }), { id: 'startup-project', disabled: multiple, label: s.single })),
      radio('startup-multiple', s.multiple, multiple, () => editStartup(state, next => { next.mode = 'multiple'; })),
      h('div', { class: 'indent section' },
        h('table', { class: 'table', id: 'startup-table' },
          h('thead', null, h('tr', null, h('th', { text: s.project }), h('th', { text: s.action }))),
          h('tbody', null, current.rows.map(row => {
            const p = list.find(c => same(c.path, row.project));
            return h('tr', {
              id: `row-${p.name}`, class: same(row.project, selectedRow) && 'selected',
              onclick: event => {
                // Redrawing would close the drop-down the user just opened.
                if (event.target.tagName === 'SELECT' || event.target.tagName === 'OPTION' || same(selectedRow, row.project)) return;
                selectedRow = row.project;
                ui.draw();
              }
            }, h('td', { text: label(p) }),
            h('td', null, ui.select(actions, row.action, value => editStartup(state, next => {
              selectedRow = row.project;
              next.rows.find(r => same(r.project, row.project)).action = value;
            }), { id: `action-${p.name}`, disabled: !multiple, label: ui.format('{0} — {1}', p.name, s.action) })));
          }))),
        h('div', { class: 'toolbar' },
          ui.button(s.moveUp, () => move(-1), { id: 'move-up', disabled: !multiple || index <= 0 }),
          ui.button(s.moveDown, () => move(1), { id: 'move-down', disabled: !multiple || index < 0 || index >= current.rows.length - 1 }))));
  }

  function dependenciesPage(state) {
    if (!state.projects.length) return h('div', { class: 'empty', text: s.none });
    if (!state.projects.some(p => same(p.path, selectedProject))) selectedProject = state.projects[0].path;
    const project = state.projects.find(p => same(p.path, selectedProject));
    const checked = dependencies.get(project.path) || project.dependencies;
    const toggle = (other, value) => {
      const next = checked.filter(d => !same(d, other.path));
      if (value) next.push(other.path);
      const original = project.dependencies;
      const unchanged = next.length === original.length && next.every(d => original.some(o => same(o, d)));
      if (unchanged) dependencies.delete(project.path);
      else dependencies.set(project.path, next);
      ui.draw();
    };
    return h('div', { class: 'section padded' },
      ui.field(s.projects, ui.select(state.projects.map(p => ({ value: p.path, label: p.name })), project.path, value => {
        selectedProject = value;
        ui.draw();
      }, { id: 'dependency-project', label: s.projects })),
      h('div', { text: s.dependsOn }),
      h('div', { class: 'options indent', id: 'depends-on' }, state.projects.filter(p => p !== project).map(other => {
        const reference = project.references.some(r => same(r, other.path));
        return h('div', { class: 'option' },
          ui.checkbox(other.name, reference || checked.some(d => same(d, other.path)), value => toggle(other, value),
            { id: `depends-${other.name}`, disabled: reference }),
          reference ? h('span', { class: 'hint', text: `(${s.projectReference})` }) : null);
      })));
  }

  function buildOrderPage(state) {
    return h('div', { class: 'section padded' },
      h('div', { text: s.buildsInOrder }),
      state.orderError ? h('div', { class: 'empty', text: state.orderError }) : h('ol', { id: 'build-order' }, state.order.map(entry =>
        h('li', null, entry.name, entry.dependencies.length ? h('span', { class: 'hint', text: ` (${ui.format(s.after, entry.dependencies.join(', '))})` }) : null))),
      h('div', { class: 'hint', text: s.orderNote }));
  }

  function configurationPage(state) {
    return h('div', { class: 'section padded' },
      h('div', { class: 'toolbar' }, h('span', { text: ui.format(s.activeConfiguration, state.active) }), h('span', { class: 'spacer' }),
        ui.button(s.configurationManager, () => ui.run('configurationManager'), { id: 'configuration-manager' })),
      state.configurationError ? h('div', { class: 'empty', text: state.configurationError }) : h('table', { class: 'table', id: 'configurations' },
        h('thead', null, h('tr', null, [s.project, s.configuration, s.platform, s.build, s.deploy].map(text => h('th', { text })))),
        h('tbody', null, state.configurations.map(row => h('tr', null,
          h('td', { text: row.name }), h('td', { text: row.configuration }), h('td', { text: row.platform }),
          h('td', { class: 'center', text: row.build ? '✓' : '' }), h('td', { class: 'center', text: row.deploy ? '✓' : '' }))))));
  }

  function render(state) {
    if (!page) {
      page = PAGES.includes(state.page) ? state.page : 'startup';
      if (state.project) selectedProject = state.project;
    }
    const content = page === 'dependencies' ? dependenciesPage(state) : page === 'buildOrder' ? buildOrderPage(state)
      : page === 'configuration' ? configurationPage(state) : startupPage(state);
    return h('div', { class: 'window' },
      h('div', { class: 'body' },
        navigation(),
        h('div', { class: 'content' }, h('div', { class: 'scroll', id: 'page' }, content))),
      ui.footer(null,
        pendingCount() ? h('span', { class: 'hint', text: ui.format(s.unsaved, pendingCount()) }) : null,
        ui.button(s.ok, () => apply(true), { primary: true, id: 'ok' }),
        ui.button(s.cancel, cancel, { id: 'cancel' }),
        ui.button(s.apply, () => apply(false), { id: 'apply', disabled: !pendingCount() })));
  }

  ui.page(render, message => {
    if (message.page && PAGES.includes(message.page)) page = message.page;
    if (message.project) selectedProject = message.project;
    ui.draw();
  });
})();
