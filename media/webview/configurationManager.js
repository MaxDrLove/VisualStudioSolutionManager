// Configuration Manager: active solution configuration / platform drop-downs (with <New...> and <Edit...>), the
// project contexts grid (Configuration, Platform, Build, Deploy) of the active configuration, and Close.
// Changes are applied immediately by the extension; <New...> opens a modal, <Edit...> a Rename / Remove list.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const NEW = '\u0001new';
  const EDIT = '\u0001edit';
  const OTHER = '\u0001other';
  const RESERVED = /[\\/:*?"<>|;%$@]/;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const unique = values => values.filter((value, index) => values.findIndex(v => same(v, value)) === index);
  // Edit dialog currently open (kind and selected value), refreshed after each action.
  let editor;

  const kindValues = (state, kind) => kind === 'platform' ? state.platforms : state.buildTypes;

  function validate(name, existing) {
    const value = (name || '').trim();
    if (!value) return s.nameRequired;
    if (RESERVED.test(value)) return s.reserved;
    if (existing.some(e => same(e, value))) return ui.format(s.exists, value);
    return undefined;
  }

  async function addValue(kind) {
    const state = ui.state;
    const platform = kind === 'platform';
    const existing = kindValues(state, kind);
    const fields = [];
    if (platform && state.known.length) {
      fields.push({ name: 'known', label: s.newPlatformName, type: 'select', value: state.known[0], options: [...state.known, { value: OTHER, label: s.other }] });
      fields.push({ name: 'name', label: s.otherName });
    } else fields.push({ name: 'name', label: s.name, value: platform ? '' : 'Test' });
    fields.push({ name: 'source', label: s.copyFrom, type: 'select', value: null, options: [{ value: null, label: s.empty }, ...existing] });
    fields.push({ name: 'create', label: platform ? s.createPlatforms : s.createConfigurations, type: 'checkbox', value: true });
    const resolve = values => values.known && values.known !== OTHER ? values.known : values.name.trim();
    const values = await ui.prompt({
      title: platform ? s.newPlatform : s.newConfiguration, id: platform ? 'new-platform' : 'new-configuration', fields,
      validate: v => validate(resolve(v), existing)
    });
    if (values) await ui.run('add', { kind, name: resolve(values), source: values.source, create: values.create });
  }

  // ===== Edit dialog (list of values with Rename and Remove) =====

  function closeEditor() {
    const dialog = document.getElementById('edit');
    if (dialog) {
      dialog.close();
      dialog.remove();
    }
    editor = undefined;
  }

  function drawEditor() {
    const dialog = document.getElementById('edit');
    if (!editor || !dialog) return;
    const values = kindValues(ui.state, editor.kind);
    if (!values.includes(editor.selected)) editor.selected = values[0];
    dialog.replaceChildren(
      h('h2', { class: 'dialog-title', text: editor.kind === 'platform' ? s.editPlatforms : s.editConfigurations }),
      h('div', { class: 'edit-list', role: 'listbox', id: 'edit-list' }, values.map(value => h('button', {
        type: 'button', role: 'option', id: `edit-item-${value}`, class: ['list-item', 'edit-item', value === editor.selected && 'selected'],
        'aria-selected': String(value === editor.selected), text: value,
        onclick: () => { editor.selected = value; drawEditor(); }
      }))),
      h('div', { class: 'dialog-buttons' },
        ui.button(s.rename, rename, { id: 'edit-rename', disabled: !editor.selected }),
        ui.button(s.remove, remove, { id: 'edit-remove', disabled: !editor.selected || values.length < 2, title: values.length < 2 ? s.keepOne : '' }),
        ui.button(s.close, closeEditor, { id: 'edit-close', primary: true })));
  }

  function openEditor(kind) {
    closeEditor();
    editor = { kind, selected: kindValues(ui.state, kind)[0] };
    const dialog = h('dialog', { class: 'modal edit-dialog', id: 'edit' });
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      closeEditor();
    });
    document.body.append(dialog);
    drawEditor();
    dialog.showModal();
  }

  async function rename() {
    const { kind, selected } = editor;
    const existing = kindValues(ui.state, kind).filter(v => v !== selected);
    const values = await ui.prompt({
      title: `${s.rename} — ${selected}`, id: 'rename', fields: [{ name: 'name', label: s.newName, value: selected }], ok: s.rename,
      validate: v => validate(v.name, existing)
    });
    if (!values || values.name.trim() === selected) return;
    const result = await ui.run('rename', { kind, source: selected, name: values.name.trim() });
    if (result && result.value && editor) editor.selected = values.name.trim();
    drawEditor();
  }

  async function remove() {
    const { kind, selected } = editor;
    if (!await ui.confirm(ui.format(s.removeQuestion, selected), s.remove, s.removeDetail)) return;
    await ui.run('remove', { kind, name: selected });
    drawEditor();
  }

  // ===== Main page =====

  function activeSelect(state, kind) {
    const platform = kind === 'platform';
    const values = kindValues(state, kind);
    const current = platform ? state.active.platform : state.active.configurationName;
    const options = [...values.includes(current) ? [] : [current], ...values, { separator: true }, { value: NEW, label: s.newEntry }, { value: EDIT, label: s.edit }];
    const label = platform ? s.activePlatform : s.activeConfiguration;
    return ui.field(label, ui.select(options, current, value => {
      if (value === NEW || value === EDIT) {
        ui.draw();
        if (value === NEW) return addValue(kind);
        return openEditor(kind);
      }
      return ui.run('setActive', platform ? { configurationName: state.active.configurationName, platform: value }
        : { configurationName: value, platform: state.active.platform });
    }, { id: platform ? 'active-platform' : 'active-configuration', label }));
  }

  function projectRow(project, index) {
    const row = project.row;
    const id = suffix => `project-${index}-${suffix}`;
    const mapping = row && row.project;
    const disabled = !project.editable;
    const configurations = unique([...mapping ? [mapping.configurationName] : [], ...project.choices.map(c => c.configurationName)]);
    const platformsOf = name => project.choices.filter(c => same(c.configurationName, name)).map(c => c.platform);
    const platforms = mapping ? unique([...platformsOf(mapping.configurationName).some(p => same(p, mapping.platform)) ? [] : [mapping.platform], ...platformsOf(mapping.configurationName)]) : [];
    const setMapping = value => ui.run('setProject', { project: project.path, mapping: value });
    return h('tr', { title: disabled ? s.notLoaded : project.path },
      h('td', { text: project.name }),
      h('td', {}, mapping ? ui.select(configurations, mapping.configurationName, value => {
        const candidates = project.choices.filter(c => same(c.configurationName, value));
        const choice = candidates.find(c => same(c.platform, mapping.platform)) || candidates[0];
        if (choice) return setMapping(choice);
      }, { id: id('configuration'), disabled, label: `${project.name} — ${s.configuration}` }) : h('span', { class: 'hint', text: s.notMapped })),
      h('td', {}, mapping ? ui.select(platforms, mapping.platform, value => setMapping({ configurationName: mapping.configurationName, platform: value }),
        { id: id('platform'), disabled, label: `${project.name} — ${s.platform}` }) : null),
      h('td', { class: 'center' }, row ? ui.checkbox(null, row.build, value => ui.run('setProject', { project: project.path, build: value }),
        { id: id('build'), disabled, label: `${project.name} — ${s.build}` }) : null),
      h('td', { class: 'center' }, row ? ui.checkbox(null, row.deploy, value => ui.run('setProject', { project: project.path, deploy: value }),
        { id: id('deploy'), disabled, label: `${project.name} — ${s.deploy}` }) : null));
  }

  function render(state) {
    if (editor) setTimeout(drawEditor);
    return h('div', { class: 'window' },
      h('div', { class: 'header' }, activeSelect(state, 'configuration'), activeSelect(state, 'platform')),
      h('div', { class: 'content padded configuration-manager' },
        h('div', { class: 'section-title', text: s.contexts }),
        h('div', { class: 'scroll', id: 'contexts' },
          h('table', { class: 'table', id: 'projects' },
            h('thead', {}, h('tr', {},
              h('th', { text: s.project }), h('th', { text: s.configuration }), h('th', { text: s.platform }),
              h('th', { class: 'center', text: s.build }), h('th', { class: 'center', text: s.deploy }))),
            h('tbody', {}, state.projects.length ? state.projects.map(projectRow)
              : h('tr', {}, h('td', { colSpan: 5, class: 'hint', text: s.noProjects })))))),
      ui.footer(null, ui.button(s.close, () => ui.run('close'), { id: 'close', primary: true })));
  }

  ui.page(render);
})();
