// CMake Presets editor: one tab per preset type (Configure, Build, Test, Package, Workflow) with the presets of the
// file (left, with Add / Duplicate / Rename / Remove) and the selected one (right): its fields in a property grid
// (the values it inherits are shown with the preset they come from), its cache and environment variables (own and
// inherited, with Override), the steps of a workflow, and the problems CMake would report. Presets read from
// CMakePresets.json or "include" files are shown read-only.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const stepTypes = ['configure', 'build', 'test', 'package'];
  let kind = 'configurePresets';
  const selected = {};
  let newVariable;

  const label = key => s[`label:${key}`] || key;
  const inheritedText = found => found && found.value !== null ? `${found.value} (${ui.format(s.inheritedFrom, found.source)})` : '';
  const withCurrent = (names, current) => current && !names.includes(current) ? [current, ...names] : names;
  const configureNames = state => state.kinds.find(k => k.kind === 'configurePresets').presets;
  const presetNames = (state, type) => {
    const group = state.kinds.find(k => k.kind === `${type}Presets`);
    return group ? group.presets.filter(p => !p.hidden).map(p => p.name) : [];
  };

  function choose(result) {
    if (result && typeof result.value === 'string') selected[kind] = result.value;
    newVariable = undefined;
    ui.draw();
  }

  function suggestion(group) {
    const base = group.kind === 'configurePresets' ? 'x64-debug' : group.kind.replace(/Presets$/, '');
    let name = base;
    for (let n = 2; group.presets.some(p => p.name === name); n++) name = `${base}-${n}`;
    return name;
  }

  async function askName(group, title, value) {
    const result = await ui.prompt({
      title, id: 'name-dialog', fields: [{ name: 'name', label: s.newName, value }],
      validate: values => {
        const name = values.name.trim();
        if (!name) return s.nameRequired;
        if (name !== value && group.presets.some(p => p.name === name)) return ui.format(s.nameUsed, name);
        return undefined;
      }
    });
    if (!result) ui.draw();
    return result && result.name.trim();
  }

  // ===== Fields =====

  function fieldRow(state, preset, field) {
    const own = preset.values[field.key];
    const found = preset.inherited[field.key];
    const inherited = inheritedText(found);
    const needs = field.version && state.version !== null && state.version < field.version ? ` (${ui.format(s.needsVersion, field.version)})` : '';
    const row = { key: field.key, label: label(field.key) + needs, title: field.key, value: own, modified: own !== null };
    if (!preset.local) return { ...row, display: own !== null ? own : inherited };
    const none = { value: null, label: inherited || s.notSet };
    switch (field.type) {
      case 'boolean':
        return { ...row, editor: 'select', options: [none, { value: 'true', label: s.yes }, { value: 'false', label: s.no }] };
      case 'choice':
        return { ...row, editor: 'select', options: [none, ...field.choices], custom: field.key === 'generator' };
      case 'configurePreset': {
        const presets = configureNames(state);
        return { ...row, editor: 'select', options: [none, ...presets.filter(p => !p.hidden).map(p => p.name),
          ...presets.filter(p => p.hidden).map(p => ({ value: p.name, label: `${p.name} (${s.hidden})` }))] };
      }
      default:
        return { ...row, editor: 'text', placeholder: inherited || (field.type === 'list' ? s.list : '') };
    }
  }

  function fields(state, group, preset) {
    const categories = [{ name: s.general, rows: group.fields.filter(f => !f.inherited).map(f => fieldRow(state, preset, f)) }];
    const settings = group.fields.filter(f => f.inherited);
    if (settings.length) categories.push({ name: s.settings, rows: settings.map(f => fieldRow(state, preset, f)) });
    return ui.propertyGrid({
      id: 'fields', categories, readonly: !preset.local,
      onChange: (row, value) => ui.run('set', { kind: group.kind, index: preset.index, key: row.key, value })
    });
  }

  // ===== Variables =====

  function variables(state, group, preset, map) {
    const cache = map === 'cacheVariables';
    const types = ['', ...state.cacheTypes].map(t => ({ value: t, label: t || '—' }));
    const at = { kind: group.kind, index: preset.index, map };
    const rows = preset.variables[map].map(v => {
      const id = `var-${map}-${v.name}`;
      const set = (value, type) => ui.run('setVariable', { ...at, name: v.name, value, type });
      if (!v.own || !preset.local) {
        return h('tr', { id, class: 'inherited' },
          h('td', { class: 'mono', text: v.name }),
          cache ? h('td', { text: v.type }) : null,
          h('td', { class: ['mono', v.value === null && 'placeholder'], text: v.value === null ? s.unset : v.value }),
          h('td', { class: 'source', text: v.source }),
          h('td', { class: 'actions' }, preset.local
            ? ui.button(s.override, () => set(v.value, v.type), { id: `${id}-override`, class: 'small', title: ui.format(s.inheritedFrom, v.source) }) : null));
      }
      return h('tr', { id },
        h('td', {}, ui.textbox(v.name, to => {
          if (to.trim() && to.trim() !== v.name) ui.run('renameVariable', { ...at, from: v.name, to: to.trim() });
          else ui.draw();
        }, { id: `${id}-name`, label: s.name, class: 'mono' })),
        cache ? h('td', {}, ui.select(types, v.type, type => set(v.value === null ? '' : v.value, type), { id: `${id}-type`, label: s.type })) : null,
        h('td', {}, ui.textbox(v.value, value => set(value, v.type), { id: `${id}-value`, label: v.name, placeholder: v.value === null ? s.unset : '', class: 'mono' })),
        h('td', { class: 'source', text: v.source }),
        h('td', { class: 'actions' }, ui.button(s.remove, () => ui.run('removeVariable', { ...at, name: v.name }), { id: `${id}-remove`, class: 'small' })));
    });
    if (newVariable && newVariable.map === map) {
      const save = async () => {
        const name = newVariable.name.trim();
        if (!name) {
          ui.showStatus(s.nameRequired, true);
          return;
        }
        if (await ui.run('setVariable', { ...at, name, value: newVariable.value, type: newVariable.type })) {
          newVariable = undefined;
          ui.draw();
        }
      };
      rows.push(h('tr', { class: 'editing' },
        h('td', {}, ui.textbox(newVariable.name, null, { id: `new-${map}-name`, label: s.name, placeholder: s.variableName, class: 'mono',
          onInput: v => { newVariable.name = v; }, onEnter: save })),
        cache ? h('td', {}, ui.select(types, newVariable.type, t => { newVariable.type = t; }, { id: `new-${map}-type`, label: s.type })) : null,
        h('td', {}, ui.textbox(newVariable.value, null, { id: `new-${map}-value`, label: s.value, placeholder: s.variableValue, class: 'mono',
          onInput: v => { newVariable.value = v; }, onEnter: save })),
        h('td', {}),
        h('td', { class: 'actions' },
          ui.button(s.ok, save, { id: `new-${map}-save`, primary: true, class: 'small' }),
          ui.button(s.cancel, () => { newVariable = undefined; ui.draw(); }, { id: `new-${map}-cancel`, class: 'small' }))));
    }
    return h('div', { class: 'section' },
      h('h2', { text: cache ? s.cacheVariables : s.environment }),
      rows.length
        ? h('table', { class: 'table variables', id: `table-${map}` },
          h('thead', {}, h('tr', {}, h('th', { text: s.name }), cache ? h('th', { text: s.type }) : null, h('th', { text: s.value }),
            h('th', { text: s.source }), h('th', { text: '' }))),
          h('tbody', {}, rows))
        : h('div', { class: 'hint', text: s.noVariables }),
      preset.local ? h('div', {}, ui.button(s.addVariable, () => {
        newVariable = { map, name: '', value: '', type: '' };
        ui.draw();
        const input = document.getElementById(`new-${map}-name`);
        if (input) input.focus();
      }, { id: `add-${map}`, icon: '+' })) : null);
  }

  // ===== Workflow steps =====

  function steps(state, preset) {
    const list = preset.steps;
    const save = next => ui.run('steps', { index: preset.index, steps: next });
    const replace = (i, step) => save(list.map((x, j) => j === i ? step : x));
    const move = (i, j) => {
      const next = list.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return save(next);
    };
    const rows = list.map((step, i) => h('tr', { id: `step-${i}` },
      h('td', { class: 'number', text: String(i + 1) }),
      h('td', {}, preset.local
        ? ui.select(stepTypes.map(t => ({ value: t, label: s[`${t}Presets`] })), step.type,
          type => replace(i, { type, name: presetNames(state, type)[0] || '' }), { id: `step-${i}-type`, label: s.type })
        : h('span', { text: step.type })),
      h('td', {}, preset.local
        ? ui.select(withCurrent(presetNames(state, step.type), step.name), step.name, name => replace(i, { type: step.type, name }),
          { id: `step-${i}-name`, label: s.name })
        : h('span', { class: 'mono', text: step.name })),
      h('td', { class: 'actions' }, preset.local ? [
        ui.button(s.up, () => move(i, i - 1), { id: `step-${i}-up`, class: 'small', disabled: i === 0 }),
        ui.button(s.down, () => move(i, i + 1), { id: `step-${i}-down`, class: 'small', disabled: i === list.length - 1 }),
        ui.button(s.remove, () => save(list.filter((x, j) => j !== i)), { id: `step-${i}-remove`, class: 'small' })
      ] : null)));
    return h('div', { class: 'section' },
      h('h2', { text: s.steps }),
      rows.length
        ? h('table', { class: 'table steps', id: 'steps' },
          h('thead', {}, h('tr', {}, h('th', { text: '#' }), h('th', { text: s.type }), h('th', { text: s.name }), h('th', { text: '' }))),
          h('tbody', {}, rows))
        : h('div', { class: 'hint', text: s.noSteps }),
      preset.local ? h('div', {}, ui.button(s.addStep, () => {
        const type = list.length ? 'build' : 'configure';
        save([...list, { type, name: presetNames(state, type)[0] || '' }]);
      }, { id: 'add-step', icon: '+' })) : null);
  }

  // ===== Layout =====

  function problems(id, list) {
    return list.length ? h('div', { class: 'problems', id, role: 'list' },
      list.map(p => h('div', { class: ['problem', p.severity || 'error'], role: 'listitem', text: p.message || p }))) : null;
  }

  function details(state, group, preset) {
    if (!preset) return h('div', { class: 'empty', text: group.presets.length ? s.select : s.noPresets });
    return [
      h('div', { class: 'preset-header' },
        h('h2', { text: preset.name }),
        preset.hidden ? h('span', { class: 'badge', text: s.hidden }) : null,
        preset.local ? null : h('span', { class: 'hint', id: 'read-only', text: ui.format(s.readOnly, preset.file) }),
        preset.local ? null : ui.button(ui.format(s.openFile, preset.file), () => ui.run('openFile', { file: preset.file }), { id: 'open-source', class: 'small' })),
      problems('preset-problems', preset.problems),
      fields(state, group, preset),
      group.maps.map(map => variables(state, group, preset, map)),
      group.kind === 'workflowPresets' ? steps(state, preset) : null
    ];
  }

  function listPane(state, group, preset) {
    const editable = !!preset && preset.local;
    const actions = ui.toolbar(
      ui.button(s.add, async () => {
        const name = await askName(group, ui.format(s.addTitle, s[group.kind]), suggestion(group));
        if (name) choose(await ui.run('add', { kind: group.kind, name }));
      }, { id: 'add-preset', class: 'small', icon: '+' }),
      ui.button(s.duplicate, async () => choose(await ui.run('duplicate', { kind: group.kind, index: preset.index })),
        { id: 'duplicate-preset', class: 'small', disabled: !editable }),
      ui.button(s.rename, async () => {
        const name = await askName(group, s.rename, preset.name);
        if (name && name !== preset.name) choose(await ui.run('rename', { kind: group.kind, index: preset.index, name }));
      }, { id: 'rename-preset', class: 'small', disabled: !editable }),
      ui.button(s.remove, async () => {
        if (await ui.confirm(ui.format(s.removeConfirm, preset.name), s.remove)) await ui.run('remove', { kind: group.kind, index: preset.index });
        else ui.draw();
      }, { id: 'remove-preset', class: 'small', disabled: !editable }));
    const current = preset && preset.name;
    return h('div', { class: 'list-pane' }, actions,
      state.version !== null && state.version < group.version ? h('div', { class: 'hint padded', id: 'kind-version', text: ui.format(s.kindVersion, group.version) }) : null,
      h('div', { class: 'list', id: 'presets', role: 'list' }, group.presets.map(p => h('div', ui.clickable({
        class: ['list-item', p.name === current && p.local === preset.local && 'selected', !p.local && 'external'], id: `preset-${p.name}`, role: 'listitem',
        title: p.local ? p.name : ui.format(s.readOnly, p.file),
        onclick: () => { selected[group.kind] = p.name; newVariable = undefined; ui.draw(); }
      }, p.name === current),
      h('span', { class: 'name', text: p.name }),
      h('span', { class: 'meta', text: [p.hidden && s.hidden, !p.local && p.file, p.problems.length && `⚠ ${p.problems.length}`].filter(Boolean).join(' · ') })))));
  }

  function render(state) {
    const group = state.kinds.find(k => k.kind === kind) || state.kinds[0];
    kind = group.kind;
    const wanted = selected[kind];
    const preset = group.presets.find(p => p.name === wanted && p.local) || group.presets.find(p => p.name === wanted)
      || group.presets.find(p => p.local) || group.presets[0];
    if (preset) selected[kind] = preset.name;
    const versions = Array.from({ length: Math.max(10, state.version || 0) }, (_, i) => String(i + 1));
    const header = h('div', { class: 'header' },
      h('div', { class: 'title' },
        h('h1', { text: `${s.title} — ${state.file}` }),
        state.others.length ? h('span', { class: 'subtitle', id: 'others', text: ui.format(s.alsoReads, state.others.join(', ')) }) : null),
      h('div', { class: 'header-actions' },
        ui.field(s.version, ui.select(versions, state.version === null ? null : String(state.version),
          version => { if (version) ui.run('version', { version: Number(version) }); }, { id: 'version', label: s.version })),
        ui.button(s.openText, () => ui.run('openText'), { id: 'open-text', class: 'small' })));
    const tabs = ui.tabs(state.kinds.map(k => ({ id: k.kind, label: s[k.kind], badge: k.presets.length || null })), kind, id => {
      kind = id;
      newVariable = undefined;
      ui.draw();
    });
    return h('div', { class: 'window cmake-presets' }, header,
      problems('problems', state.problems),
      tabs,
      h('div', { class: 'split body' },
        listPane(state, group, preset),
        h('div', { class: 'details scroll', id: 'details' }, details(state, group, preset))),
      ui.footer(h('span', { id: 'summary', text: state.count ? ui.format(s.problemCount, state.count) : s.noProblem })));
  }

  ui.page(render);
})();
