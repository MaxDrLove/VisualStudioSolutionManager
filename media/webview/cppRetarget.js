// Retarget Projects: Windows SDK Version ("10.0 (latest installed version)", an installed SDK or No Upgrade) and
// Platform Toolset (an installed toolset or No Upgrade) for the checked C++ projects, with their current values.
// OK applies and closes, Apply keeps the dialog open; "C++ Toolsets..." opens the installed toolsets overview.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const unchecked = new Set();
  let sdk;
  let toolset;
  let initialized = false;

  const lower = value => String(value || '').toLowerCase();
  const usable = project => project.exists && !project.error;

  function initialize(state) {
    if (initialized) return;
    initialized = true;
    sdk = '10.0';
    const installed = state.tools ? state.tools.toolsets.filter(t => /^v\d+$/i.test(t.name)) : [];
    toolset = installed.length ? installed[0].name : null;
  }

  function checkedProjects(state) {
    return state.projects.filter(p => usable(p) && !unchecked.has(lower(p.path))).map(p => p.path);
  }

  async function apply(state, close) {
    const projects = checkedProjects(state);
    const result = await ui.run(close ? 'ok' : 'apply', { projects, sdk, toolset });
    if (result && !close) ui.showStatus(ui.format(s.retargeted, (result.value || []).length));
  }

  const values = list => [...new Set(list.filter(v => v !== null && v !== undefined && v !== ''))];

  function render(state) {
    initialize(state);
    const toolsets = state.tools ? state.tools.toolsets : [];
    const sdkOptions = [{ value: null, label: s.noUpgrade }, { value: '10.0', label: s.latest }, ...state.sdks];
    const toolsetOptions = [{ value: null, label: s.noUpgrade }, ...toolsets.map(t => ({ value: t.name, label: t.label }))];
    const projects = checkedProjects(state);
    return h('div', { class: 'window cpp-retarget' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: s.subtitle }))),
      ui.toolbar(h('span', { class: 'hint', text: s.intro }), h('span', { class: 'spacer' }),
        ui.button(s.toolsetsButton, () => ui.run('toolsets'), { id: 'toolsets' })),
      h('div', { class: 'scroll padded' },
        h('div', { class: 'section retarget-fields' },
          ui.field(s.sdk, ui.select(sdkOptions, sdk, value => { sdk = value; ui.draw(); }, { id: 'sdk', label: s.sdk })),
          ui.field(s.toolset, ui.select(toolsetOptions, toolset, value => { toolset = value; ui.draw(); }, { id: 'toolset', label: s.toolset })),
          state.tools ? null : h('span', { class: 'hint', text: s.loadingTools })),
        h('div', { class: 'section' }, h('h2', { text: s.projects }),
          state.projects.length ? h('table', { class: 'table', id: 'projects' },
            h('thead', {}, h('tr', {}, h('th', { class: 'center' }), h('th', { text: s.project }), h('th', { text: s.currentSdk }),
              h('th', { text: s.currentToolset }), h('th', { text: s.platforms }))),
            h('tbody', {}, state.projects.map((project, i) => {
              const sdks = values(project.windowsTargetPlatformVersion || []);
              const current = values(Object.values(project.toolsets || {}));
              const missing = toolsets.length ? current.filter(name => !toolsets.some(t => lower(t.name) === lower(name))) : [];
              return h('tr', { title: project.error || project.path },
                h('td', { class: 'center' }, ui.checkbox('', usable(project) && !unchecked.has(lower(project.path)), value => {
                  value ? unchecked.delete(lower(project.path)) : unchecked.add(lower(project.path));
                  ui.draw();
                }, { id: `project-${i}`, label: project.name, disabled: !usable(project) })),
                h('td', { text: project.name }),
                h('td', { id: `project-sdk-${i}`, text: !usable(project) ? project.error || s.notFound : sdks.join(', ') || s.default }),
                h('td', { id: `project-toolset-${i}` }, usable(project) ? current.join(', ') || s.default : '',
                  missing.length ? h('span', { class: 'tag warning rt-tag', text: s.toolsetMissing }) : null),
                h('td', { text: (project.platforms || []).join(', ') }));
            })))
            : h('div', { class: 'empty', text: s.nothing }))),
      ui.footer(h('span', {}, ui.button(s.selectAll, () => { unchecked.clear(); ui.draw(); }, { id: 'select-all' }),
        ui.button(s.selectNone, () => { for (const p of state.projects) unchecked.add(lower(p.path)); ui.draw(); }, { id: 'select-none' })),
      ui.button(s.ok, () => apply(state, true), { id: 'ok', primary: true, disabled: !projects.length || !sdk && !toolset }),
      ui.button(s.cancel, () => ui.run('cancel'), { id: 'cancel' }),
      ui.button(s.apply, () => apply(state, false), { id: 'apply', disabled: !projects.length || !sdk && !toolset })));
  }

  ui.page(render);
})();
