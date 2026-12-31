// Property Manager: configurations of the project with the property sheets they import (top = highest precedence),
// the sheets each sheet imports, and Add Existing / Add New / Remove / Move Up / Move Down / Open. Operations apply to
// the checked configurations, or to the selected one when none is checked.
'use strict';
(() => {
  const { h, strings: s } = ui;
  // Selection: configuration name and, for a sheet, its Project attribute value.
  let selected = { configuration: undefined, sheet: undefined };
  const checked = new Set();

  // Name of the sheet like Visual Studio (macros expanded: Microsoft.Cpp.x64.user).
  const display = sheet => (sheet.path || sheet.project).replace(/^.*[\\/]/, '').replace(/\.props$/i, '');

  function targets(state) {
    const names = state.configurations.map(c => c.name).filter(name => checked.has(name));
    return names.length ? names : selected.configuration ? [selected.configuration] : [];
  }

  // Configurations (among the targets) importing the selected sheet.
  function sheetTargets(state) {
    return targets(state).filter(name => state.configurations.find(c => c.name === name)?.sheets.some(sheet => sheet.project === selected.sheet));
  }

  function selectedSheet(state) {
    const configuration = state.configurations.find(c => c.name === selected.configuration);
    return configuration && configuration.sheets.find(sheet => sheet.project === selected.sheet);
  }

  async function addNew(state) {
    const values = await ui.prompt({
      title: s.newTitle, id: 'new-sheet', ok: s.add,
      fields: [{ name: 'name', label: s.sheetName, value: 'PropertySheet.props' }, { name: 'folder', label: s.sheetFolder, value: state.directory }],
      validate: v => /^[^\\/:*?"<>|;%$@]+\.props$/i.test(v.name.trim()) && v.folder.trim() ? undefined : s.invalidName
    });
    if (!values) return;
    const folder = values.folder.trim().replace(/[\\/]+$/, '');
    const file = `${folder}\\${values.name.trim()}`;
    const configurations = targets(state);
    if (await ui.run('addNew', { file, configurations })) {
      selected = { configuration: configurations[0], sheet: undefined };
      ui.draw();
    }
  }

  async function remove(state) {
    const sheet = selectedSheet(state);
    const configurations = sheetTargets(state);
    if (!sheet || !configurations.length) return;
    if (await ui.confirm(ui.format(s.confirmRemove, display(sheet), configurations.length), s.remove, s.removeDetail)) {
      if (await ui.run('remove', { sheet: sheet.project, configurations })) {
        selected.sheet = undefined;
        ui.draw();
      }
    }
  }

  function move(state, direction) {
    const sheet = selectedSheet(state);
    const configurations = sheetTargets(state);
    if (sheet && configurations.length) void ui.run('move', { sheet: sheet.project, configurations, direction });
  }

  function select(configuration, sheet) {
    selected = { configuration, sheet };
    ui.draw();
  }

  const key = handler => event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handler();
    }
  };

  function children(list, depth) {
    return list.map(child => h('div', { class: ['pm-row', 'pm-nested', !child.exists && 'missing'], title: child.path || child.project },
      h('span', { class: 'pm-indent', 'data-depth': String(depth) }), h('span', { class: 'pm-icon', 'aria-hidden': 'true', text: '▫' }),
      h('span', { text: display(child) }), child.exists ? null : h('span', { class: 'hint', text: ` ${s.missing}` }),
      child.children && child.children.length ? children(child.children, depth + 1) : null));
  }

  function tree(state) {
    if (!state.configurations.length) return h('div', { class: 'empty', text: s.noConfigurations });
    return state.configurations.map((configuration, i) => {
      // Highest precedence first: the last import overrides the previous ones.
      const sheets = [...configuration.sheets].reverse();
      const isSelected = selected.configuration === configuration.name && !selected.sheet;
      return h('div', { class: 'pm-configuration' },
        h('div', {
          class: ['pm-row', 'pm-config', isSelected && 'selected'], id: `config-${i}`, tabIndex: 0, role: 'treeitem',
          onclick: () => select(configuration.name, undefined), onkeydown: key(() => select(configuration.name, undefined))
        },
        ui.checkbox('', checked.has(configuration.name), value => {
          value ? checked.add(configuration.name) : checked.delete(configuration.name);
          ui.draw();
        }, { id: `config-check-${i}`, label: configuration.name }),
        h('span', { class: 'pm-icon', 'aria-hidden': 'true', text: '⚙' }), h('span', { class: 'name', text: configuration.name.replace('|', ' | ') })),
        sheets.length ? sheets.map((sheet, j) => h('div', {},
          h('div', {
            class: ['pm-row', 'pm-sheet', selected.configuration === configuration.name && selected.sheet === sheet.project && 'selected', !sheet.exists && 'missing'],
            id: `sheet-${i}-${j}`, tabIndex: 0, role: 'treeitem', title: sheet.path || sheet.project,
            onclick: () => select(configuration.name, sheet.project), onkeydown: key(() => select(configuration.name, sheet.project)),
            ondblclick: () => sheet.exists && ui.run('open', { file: sheet.path })
          }, h('span', { class: 'pm-indent', 'data-depth': '1' }), h('span', { class: 'pm-icon', 'aria-hidden': 'true', text: '▪' }),
          h('span', { text: display(sheet) }), sheet.user ? h('span', { class: 'tag', text: s.userSheet }) : null,
          sheet.exists ? null : h('span', { class: 'hint', text: ` ${s.missing}` })),
          children(sheet.children || [], 2)))
          : h('div', { class: 'pm-row hint' }, h('span', { class: 'pm-indent', 'data-depth': '1' }), s.noSheets));
    });
  }

  function details(state) {
    const configuration = state.configurations.find(c => c.name === selected.configuration);
    if (!configuration) return h('div', { class: 'details', id: 'details' }, h('div', { class: 'hint', text: s.selectHint }));
    const sheet = selectedSheet(state);
    if (!sheet) {
      return h('div', { class: 'details', id: 'details' },
        h('h2', { text: configuration.name }),
        h('dl', { class: 'properties' }, h('dt', { text: s.configuration }), h('dd', { text: configuration.configuration }),
          h('dt', { text: s.platform }), h('dd', { text: configuration.platform })),
        h('div', { class: 'hint', text: s.precedence }));
    }
    const importers = state.configurations.filter(c => c.sheets.some(other => other.project === sheet.project)).map(c => c.name);
    return h('div', { class: 'details', id: 'details' },
      h('h2', { text: display(sheet) }),
      h('dl', { class: 'properties' },
        h('dt', { text: s.path }), h('dd', { id: 'sheet-path', text: sheet.path || s.missing }),
        h('dt', { text: s.importedAs }), h('dd', { text: sheet.project }),
        sheet.condition ? [h('dt', { text: s.condition }), h('dd', { text: sheet.condition })] : null,
        h('dt', { text: s.importedBy }), h('dd', { text: importers.join(', ') })),
      sheet.children && sheet.children.length
        ? h('div', { class: 'section' }, h('h3', { text: s.nested }), h('ul', {}, sheet.children.map(child => h('li', { text: child.project }))))
        : null);
  }

  function render(state) {
    if (selected.configuration && !state.configurations.some(c => c.name === selected.configuration)) selected = { configuration: undefined, sheet: undefined };
    if (!selected.configuration && state.configurations.length) selected.configuration = state.configurations[0].name;
    if (selected.sheet && !selectedSheet(state)) selected.sheet = undefined;
    for (const name of [...checked]) if (!state.configurations.some(c => c.name === name)) checked.delete(name);
    const sheet = selectedSheet(state);
    const configuration = state.configurations.find(c => c.name === selected.configuration);
    const index = sheet ? configuration.sheets.indexOf(sheet) : -1;
    const hasTargets = targets(state).length > 0;
    return h('div', { class: 'window cpp-property-manager' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('div', { class: 'subtitle', text: state.project }))),
      ui.toolbar(
        ui.button(s.addExisting, () => ui.run('addExisting', { configurations: targets(state) }), { id: 'add-existing', disabled: !hasTargets }),
        ui.button(s.addNew, () => addNew(state), { id: 'add-new', disabled: !hasTargets }),
        ui.button(s.remove, () => remove(state), { id: 'remove', disabled: !sheet }),
        // Up = higher precedence = later in the project file.
        ui.button(s.moveUp, () => move(state, 'up'), { id: 'move-up', disabled: !sheet || index === configuration.sheets.length - 1 }),
        ui.button(s.moveDown, () => move(state, 'down'), { id: 'move-down', disabled: !sheet || index <= 0 }),
        ui.button(s.open, () => ui.run('open', { file: sheet.path }), { id: 'open', disabled: !sheet || !sheet.exists }),
        h('span', { class: 'spacer' }),
        h('span', { class: 'hint', id: 'targets', text: ui.format(s.applyTo, targets(state).join(', ')) }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      h('div', { class: 'split' }, h('div', { class: 'list pm-tree', id: 'tree', role: 'tree' }, tree(state)), details(state)));
  }

  ui.page(render);
})();
