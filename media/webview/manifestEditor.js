// Manifest designer: the settings of the application manifest grouped like the comments of Visual Studio's template.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const set = change => ui.run('set', change);

  function render(state) {
    const subtitle = [state.project ? ui.format(s.project, state.project) : s.noProject,
      state.used === true ? s.used : state.used === false ? s.notUsed : ''].filter(Boolean).join(' · ');
    const header = h('div', { class: 'header' },
      h('div', { class: 'title' }, h('h1', { text: state.name }), h('span', { class: 'subtitle', text: subtitle })),
      ui.button(s.viewSource, () => ui.run('viewSource'), { id: 'view-source' }));
    if (state.error) return h('div', { class: 'window manifest' }, header, h('div', { class: 'empty', text: ui.format(s.invalid, state.error) }));
    const m = state.settings;
    const levels = state.executionLevels.map(value => ({ value, label: s[value] || value }));
    if (!m.executionLevel) levels.unshift({ value: '', label: s.notSet });
    const identity = m.identity;
    return h('div', { class: 'window manifest' }, header,
      h('div', { class: 'scroll' },
        identity ? h('section', { class: 'manifest-section' },
          h('h2', { text: s.identity }),
          ui.field(s.identityName, ui.textbox(identity.name, name => set({ setting: 'identity', name, version: identity.version }), { id: 'identity-name', label: s.identityName })),
          ui.field(s.identityVersion, ui.textbox(identity.version, version => set({ setting: 'identity', name: identity.name, version }), { id: 'identity-version', label: s.identityVersion }))) : null,
        h('section', { class: 'manifest-section' },
          h('h2', { text: s.security }),
          ui.field(s.executionLevel, ui.select(levels, m.executionLevel, value => set({ setting: 'executionLevel', value }), { id: 'execution-level', label: s.executionLevel })),
          ui.checkbox(s.uiAccess, m.uiAccess, value => set({ setting: 'uiAccess', value }), { id: 'ui-access', disabled: !m.executionLevel }),
          state.linkerUac ? h('div', { class: 'hint', text: s.linkerUac }) : null),
        h('section', { class: 'manifest-section' },
          h('h2', { text: s.compatibility }),
          h('div', { class: 'hint', text: s.compatibilityHint }),
          state.supportedOs.map(os => ui.checkbox(os.label, m.supportedOs.includes(os.id), value => set({ setting: 'supportedOs', id: os.id, value }), { id: `os-${os.id}` }))),
        h('section', { class: 'manifest-section' },
          h('h2', { text: s.windowsSettings }),
          ui.field(s.dpi, ui.select(state.dpiModes.map(value => ({ value, label: value ? s[value] : s.dpiDefault })), m.dpi,
            value => set({ setting: 'dpi', value }), { id: 'dpi', label: s.dpi })),
          ui.checkbox(s.longPathAware, m.longPathAware, value => set({ setting: 'longPathAware', value }), { id: 'long-path-aware' }),
          ui.checkbox(s.utf8, m.utf8, value => set({ setting: 'utf8', value }), { id: 'utf8' }),
          ui.checkbox(s.segmentHeap, m.segmentHeap, value => set({ setting: 'segmentHeap', value }), { id: 'segment-heap' })),
        h('section', { class: 'manifest-section' },
          h('h2', { text: s.dependencies }),
          ui.checkbox(s.commonControls, m.commonControls, value => set({ setting: 'commonControls', value }), { id: 'common-controls' }))));
  }

  ui.page(render);
})();
