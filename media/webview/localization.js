// Localization Manager: one row per string of the neutral .resx and one column per culture file; missing and empty
// translations are highlighted, cells are edited in place, cultures are added and removed from the column headers.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let filter = '';
  let onlyMissing = false;

  async function addCulture(state) {
    const values = await ui.prompt({
      title: s.addCulture.replace(/(\.\.\.|…)$/, ''), id: 'culture', ok: s.addCulture.replace(/(\.\.\.|…)$/, ''),
      fields: [{ name: 'culture', label: s.culture, placeholder: s.culturePlaceholder }],
      validate: v => {
        const value = (v.culture || '').trim();
        let canonical;
        try { canonical = Intl.getCanonicalLocales(value)[0]; } catch { canonical = undefined; }
        if (!value || !canonical) return ui.format(s.invalidCulture, value);
        if (state.cultures.some(c => c.culture.toLowerCase() === canonical.toLowerCase())) return ui.format(s.cultureExists, canonical);
        return undefined;
      }
    });
    if (values) await ui.run('addCulture', { culture: values.culture.trim() });
  }

  async function removeCulture(culture) {
    if (await ui.confirm(ui.format(s.confirmRemove, culture.file.split(/[\\/]/).pop()), s.delete, s.confirmDetail)) {
      await ui.run('removeCulture', { culture: culture.culture });
    }
  }

  function cell(culture, key, value) {
    const missing = culture && value === undefined;
    const empty = culture && value !== undefined && !value.trim();
    const original = value || '';
    const element = h('textarea', {
      class: ['textbox', 'cell'], id: `cell-${culture ? culture.culture : 'default'}-${key.name}`, spellcheck: false,
      rows: Math.min(Math.max(original.split('\n').length, 1), 4), value: original, placeholder: missing ? s.missing : '',
      title: missing ? s.missing : empty ? s.emptyValue : '', 'aria-label': `${key.name} ${culture ? culture.culture : s.neutral}`
    });
    element.addEventListener('change', () => ui.run('set', { culture: culture ? culture.culture : '', name: key.name, value: element.value }));
    element.addEventListener('keydown', event => {
      if (event.key === 'Escape' && element.value !== original) {
        element.value = original;
        event.stopPropagation();
      }
    });
    return h('td', { class: ['loc-cell', missing && 'loc-missing', empty && 'loc-empty'] }, element);
  }

  function header(state, culture) {
    const total = state.keys.length;
    const percent = total ? Math.floor(culture.translated * 100 / total) : 100;
    const counts = [culture.missing ? ui.format(s.missingCount, culture.missing) : '', culture.empty ? ui.format(s.emptyCount, culture.empty) : '',
      culture.extra ? ui.format(s.extraCount, culture.extra) : ''].filter(Boolean).join(', ');
    const progress = h('div', { class: 'loc-progress' }, h('div', { class: 'loc-progress-bar' }));
    progress.firstChild.style.width = `${percent}%`;
    return h('th', { class: 'loc-culture', id: `culture-${culture.culture}` },
      h('div', { class: 'loc-culture-title' },
        h('span', { class: 'loc-culture-name', text: culture.culture, title: culture.file }),
        h('span', { class: 'spacer' }),
        ui.button('', () => ui.run('open', { culture: culture.culture }), { id: `open-${culture.culture}`, icon: '↗', title: s.open, class: 'small' }),
        ui.button('', () => removeCulture(culture), { id: `remove-${culture.culture}`, icon: '✕', title: s.removeCulture, class: 'small' })),
      h('div', { class: 'loc-culture-display', text: culture.name }),
      h('div', { class: ['loc-completion', percent < 100 && 'incomplete'], id: `completion-${culture.culture}`, text: ui.format(s.completion, culture.translated, total, percent) }),
      progress,
      counts ? h('div', { class: 'hint', text: counts }) : null,
      culture.error ? h('div', { class: 'tag error', title: culture.error, text: culture.error }) : null);
  }

  function render(state) {
    const term = filter.trim().toLowerCase();
    const rows = state.keys.filter(key => (!term || key.name.toLowerCase().includes(term) || key.value.toLowerCase().includes(term) ||
      state.cultures.some(c => (c.values[key.name] || '').toLowerCase().includes(term))) &&
      (!onlyMissing || state.cultures.some(c => !(c.values[key.name] || '').trim())));
    return h('div', { class: 'window localization' },
      h('div', { class: 'header' },
        h('div', { class: 'title' }, h('h1', { text: s.title }), h('span', { class: 'subtitle', text: state.file }))),
      ui.toolbar(
        ui.button(s.addCulture, () => addCulture(state), { id: 'add-culture', icon: '+' }),
        ui.checkbox(s.onlyMissing, onlyMissing, value => { onlyMissing = value; ui.draw(); }, { id: 'only-missing' }),
        h('span', { class: 'spacer' }),
        ui.textbox(filter, null, { id: 'filter', class: 'search', placeholder: s.filter, label: s.filter, onInput: value => { filter = value; ui.draw(); } })),
      state.error ? h('div', { class: 'empty', text: state.error })
        : h('div', { class: 'scroll', id: 'grid' },
          h('table', { class: 'table loc-table' },
            h('thead', {}, h('tr', {},
              h('th', { class: 'loc-key', text: s.name }),
              h('th', { class: 'loc-culture' }, h('div', { class: 'loc-culture-name', text: s.neutral }), h('div', { class: 'loc-culture-display', text: state.name })),
              state.cultures.map(c => header(state, c)),
              h('th', { text: s.comment }))),
            h('tbody', {}, rows.map(key => h('tr', { id: `row-${key.name}` },
              h('td', { class: 'loc-key', text: key.name, title: key.name }),
              cell(undefined, key, key.value),
              state.cultures.map(c => cell(c, key, c.values[key.name])),
              h('td', { class: 'loc-comment wrap', text: key.comment }))))),
          !state.keys.length ? h('div', { class: 'empty', text: s.noStrings }) : null,
          !state.cultures.length ? h('div', { class: 'empty', text: s.noCultures }) : null));
  }

  ui.page(render);
})();
