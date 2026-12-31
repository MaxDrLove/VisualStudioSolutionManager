// Build Events: pre-build/post-build command lines (.NET) or pre-build/pre-link/post-build commands and messages per
// configuration (C++), "Run the post-build event", and the Macros >> panel with the evaluated values, which inserts
// $(Name) at the caret of the last focused command and previews the evaluated commands.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const ALL = '\u0001all';
  let values;
  let baseline;
  let showMacros = false;
  let filter = '';
  let focused = 'pre';
  const carets = {};

  const expand = (command, macros) => String(command).replace(/\$\(([A-Za-z_][A-Za-z0-9_.-]*)\)/g, (match, name) => {
    const macro = macros.find(m => m.name.toLowerCase() === name.toLowerCase());
    return macro ? macro.value : match;
  });

  function initial(state) {
    if (state.kind === 'cpp') {
      const result = {};
      for (const event of state.events) {
        result[`${event.kind}.Command`] = event.command;
        result[`${event.kind}.Message`] = event.message;
      }
      return result;
    }
    return { pre: state.pre.command, post: state.post.command, run: state.runPostBuildEvent };
  }

  function commandBox(id, key, value, readonly, rows = 5) {
    const area = h('textarea', { class: 'textarea', id, rows, spellcheck: false, readOnly: !!readonly, value: value || '' });
    const remember = () => {
      focused = key;
      carets[key] = [area.selectionStart, area.selectionEnd];
    };
    // Redrawn on every keystroke (focus and caret are kept), so Apply is up to date without a blur that would
    // replace the button under the mouse.
    area.addEventListener('input', () => { values[key] = area.value; remember(); ui.draw(); });
    area.addEventListener('focus', remember);
    area.addEventListener('keyup', remember);
    area.addEventListener('click', remember);
    return area;
  }

  function insert(name) {
    const text = values[focused] || '';
    const [start, end] = carets[focused] || [text.length, text.length];
    values[focused] = `${text.slice(0, start)}$(${name})${text.slice(end)}`;
    carets[focused] = [start + name.length + 3, start + name.length + 3];
    ui.draw();
  }

  function macrosPanel(state) {
    if (!showMacros) return null;
    const term = filter.trim().toLowerCase();
    const list = state.macros.filter(m => !term || m.name.toLowerCase().includes(term) || m.value.toLowerCase().includes(term));
    return h('div', { class: 'macros', id: 'macro-panel' },
      ui.textbox(filter, null, { id: 'macro-filter', class: 'search', placeholder: s.filter, onInput: value => { filter = value; ui.draw(); } }),
      h('div', { class: 'scroll' }, h('table', { class: 'table', id: 'macro-table' },
        h('thead', {}, h('tr', {}, h('th', { text: s.macro }), h('th', { text: s.value }), h('th', {}))),
        h('tbody', {}, list.map(m => h('tr', { id: `macro-${m.name}` },
          h('td', { class: 'name', text: `$(${m.name})` }), h('td', { class: 'wrap value', text: m.value }),
          h('td', {}, ui.button(s.insert, () => insert(m.name), { id: `insert-${m.name}`, class: 'small' }))))))));
  }

  function preview(state, key) {
    const text = values[key];
    if (!text || !/\$\(/.test(text)) return null;
    return h('div', { class: 'expanded' }, h('span', { class: 'hint', text: s.expanded }), h('pre', { id: `${key}-expanded`, text: expand(text, state.macros) }));
  }

  function dotnet(state) {
    const event = (name, label, info) => h('div', { class: 'section' },
      h('div', { class: 'section-title', text: label }),
      commandBox(`${name}-command`, name, values[name], !info.editable),
      !info.editable ? h('div', { class: 'warning-line', id: `${name}-customized` },
        h('span', { text: ui.format(s.customized, name === 'pre' ? 'PreBuild' : 'PostBuild', info.line) }), ' ',
        h('a', { href: '#', class: 'link', text: s.openLine, onclick: e => { e.preventDefault(); ui.run('open', { line: info.line }); } })) : null,
      preview(state, name));
    const policies = [{ value: 'Always', label: s.always }, { value: 'OnBuildSuccess', label: s.onBuildSuccess }, { value: 'OnOutputUpdated', label: s.onOutputUpdated }];
    return [
      h('div', { class: 'hint', text: state.sdkStyle ? s.sdkHint : s.legacy }),
      event('pre', s.pre, state.pre),
      event('post', s.post, state.post),
      ui.field(s.runPost, ui.select(policies, values.run, value => { values.run = value; ui.draw(); }, { id: 'run-post', label: s.runPost }))
    ];
  }

  function cpp(state) {
    const labels = { PreBuildEvent: s.pre, PreLinkEvent: s.preLink, PostBuildEvent: s.post };
    const scopes = [{ value: ALL, label: s.allConfigurations }, ...state.configurations.map(c => ({ value: `${c.configurationName}|${c.platform}`, label: `${c.configurationName}|${c.platform}` }))];
    const current = state.scope ? `${state.scope.configurationName}|${state.scope.platform}` : ALL;
    return [
      ui.field(s.configuration, ui.select(scopes, current, value => {
        const [configurationName, platform] = value === ALL ? [] : value.split('|');
        values = undefined;
        ui.run('scope', { value: value === ALL ? null : { configurationName, platform } });
      }, { id: 'scope', label: s.configuration })),
      h('div', { class: 'hint', text: s.cppHint }),
      state.events.map(event => h('div', { class: 'section' },
        h('div', { class: 'section-title', text: labels[event.kind] }),
        commandBox(`${event.kind}-command`, `${event.kind}.Command`, values[`${event.kind}.Command`], false, 4),
        ui.field(s.message, ui.textbox(values[`${event.kind}.Message`], null,
          { id: `${event.kind}-message`, label: s.message, onInput: value => { values[`${event.kind}.Message`] = value; ui.draw(); } })),
        event.useInBuild ? null : h('div', { class: 'warning-line', text: s.useInBuild }),
        preview(state, `${event.kind}.Command`)))
    ];
  }

  function changes(state) {
    const original = initial(state);
    const data = {};
    if (state.kind === 'cpp') {
      for (const event of state.events) {
        const entry = {};
        for (const name of ['Command', 'Message']) {
          const key = `${event.kind}.${name}`;
          if ((values[key] || '') !== (original[key] || '')) entry[name] = values[key] || '';
        }
        if (Object.keys(entry).length) data[event.kind] = entry;
      }
    } else {
      for (const name of ['pre', 'post']) if (state[name].editable && (values[name] || '') !== (original[name] || '')) data[name] = values[name] || '';
      if (values.run !== original.run) data.runPostBuildEvent = values.run;
    }
    return data;
  }

  function render(state) {
    const key = JSON.stringify(initial(state)) + JSON.stringify(state.scope);
    if (!values || key !== baseline) {
      values = initial(state);
      baseline = key;
    }
    const data = changes(state);
    const changed = Object.keys(data).length > 0;
    return h('div', { class: 'window build-events' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: `${s.title} — ${state.name}` }), h('div', { class: 'subtitle', text: state.file }))),
      state.error ? h('div', { class: 'warning-line padded', id: 'error', text: ui.format(s.evaluationError, state.error) }) : null,
      h('div', { class: 'body' }, h('div', { class: ['events-layout', showMacros && 'with-macros'] },
        h('div', { class: 'content scroll padded events', id: 'events' }, state.kind === 'cpp' ? cpp(state) : dotnet(state)),
        macrosPanel(state))),
      ui.footer(
        ui.button(showMacros ? s.hideMacros : s.macros, () => { showMacros = !showMacros; ui.draw(); }, { id: 'macros' }),
        h('span', { class: 'hint', id: 'summary', text: changed ? '' : s.unchanged }),
        ui.button(s.reset, () => { values = initial(state); ui.draw(); }, { id: 'reset', disabled: !changed }),
        ui.button(s.apply, async () => {
          const result = await ui.run('apply', changes(state));
          if (result) ui.showStatus(s.applied, false);
        }, { id: 'apply', primary: true, disabled: !changed }),
        ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
