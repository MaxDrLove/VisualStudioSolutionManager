// Add Docker Support / Container Orchestrator Support dialog: target OS, options and a preview of the files written.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const options = { overwrite: false, toolsPackage: false, solutionItems: true };
  let tab = 'dockerfile';

  function render(state) {
    const compose = state.mode === 'compose';
    const files = [{ id: 'dockerfile', label: 'Dockerfile', text: state.dockerfile }];
    if (compose) files.push({ id: 'compose', label: 'docker-compose.yml', text: state.compose }, { id: 'override', label: 'docker-compose.override.yml', text: state.override });
    if (!files.some(f => f.id === tab)) tab = 'dockerfile';
    const current = files.find(f => f.id === tab);
    return h('div', { class: 'window docker-support' },
      h('div', { class: 'header' }, h('div', { class: 'title' },
        h('h1', { text: ui.format(compose ? s.composeTitle : s.dockerTitle, state.name) }),
        h('span', { class: 'subtitle', text: ui.format(s.framework, state.framework) }))),
      h('div', { class: 'scroll padded body' },
        h('div', { class: 'section' },
          compose ? ui.field(s.orchestrator, ui.select(['Docker Compose'], 'Docker Compose', () => undefined, { id: 'orchestrator', label: s.orchestrator })) : null,
          ui.field(s.targetOs, ui.select([{ value: 'Linux', label: s.linux }, { value: 'Windows', label: s.windows }], state.os,
            value => ui.run('setOs', { value }), { id: 'target-os', label: s.targetOs })),
          state.dockerfileExists ? [
            h('div', { class: 'hint', text: ui.format(s.exists, state.dockerfilePath) }),
            ui.checkbox(s.overwrite, options.overwrite, v => { options.overwrite = v; }, { id: 'overwrite' })
          ] : null,
          ui.checkbox(ui.format(s.toolsPackage, state.toolsPackage), options.toolsPackage, v => { options.toolsPackage = v; }, { id: 'tools-package' }),
          h('div', { class: 'hint indent', text: s.toolsHint }),
          compose ? ui.checkbox(s.solutionItems, options.solutionItems, v => { options.solutionItems = v; }, { id: 'solution-items' }) : null),
        h('div', { class: 'section' },
          h('h2', { text: s.summary }),
          h('ul', { class: 'summary', id: 'summary' },
            h('li', { text: ui.format(s.dockerfile, state.dockerfilePath) }),
            h('li', { text: state.ignoreExists ? s.ignoreKept : s.ignore }),
            h('li', { text: ui.format(s.profile, state.profile) }),
            h('li', { text: ui.format(s.properties, state.os, state.context) }),
            compose ? [h('li', { text: 'docker-compose.yml' }), h('li', { text: 'docker-compose.override.yml' })] : null)),
        h('div', { class: 'section' },
          h('h2', { text: s.preview }),
          ui.tabs(files.map(f => ({ id: f.id, label: f.label })), tab, id => { tab = id; ui.draw(); }, 'preview-tabs'),
          h('pre', { class: 'preview', id: `preview-${tab}`, text: current.text }))),
      ui.footer(null,
        ui.button(s.ok, () => ui.run('apply', { ...options }), { id: 'ok', primary: true }),
        ui.button(s.cancel, () => ui.run('cancel'), { id: 'cancel' })));
  }

  ui.page(render);
})();
