// Object Browser: browse scope (a C# or Visual Basic project), objects pane (the project's assembly and the assemblies it
// references > namespaces > types, or the results of a search), members of the selected type and description of the
// selected member or type. Rows: "assembly-<a>", "namespace-<a>-<n>", "type-<a>-<n>-<t>", "hit-<i>", "member-<i>";
// description links "base-<i>" and "derived-<i>"; a double click or Enter on a member goes to its definition.
'use strict';
(() => {
  const { h, strings: s } = ui;
  // Text typed in the search box (kept across renders until a search runs or is cleared).
  let query;

  const glyphs = {
    class: 'C', record: 'R', struct: 'S', recordStruct: 'S', interface: 'I', enum: 'E', delegate: 'D', module: 'M', constructor: 'ƒ',
    destructor: 'ƒ', method: 'ƒ', operator: '±', property: 'P', indexer: 'P', field: 'F', constant: 'K', enumMember: 'e', event: 'ϟ',
    type: 'C', namespace: '{}', assembly: '▣'
  };
  const glyph = kind => h('span', { class: ['glyph', `kind-${kind}`], 'aria-hidden': 'true', text: glyphs[kind] || '•' });

  // Accessibility keywords of the project's language (public symbols have none).
  const keywords = {
    cs: { protected: 'protected', internal: 'internal', protectedInternal: 'protected internal', privateProtected: 'private protected', private: 'private' },
    vb: { protected: 'Protected', internal: 'Friend', protectedInternal: 'Protected Friend', privateProtected: 'Private Protected', private: 'Private' }
  };
  const access = (state, value) => {
    const word = keywords[state.language][value];
    return word ? h('span', { class: 'access', text: word }) : null;
  };

  const twistie = open => h('span', { class: 'twistie', 'aria-hidden': 'true', text: open ? '▾' : '▸' });

  function row(props, ...children) {
    return h('div', ui.clickable({ role: 'treeitem', ...props, class: ['tree-row', props.class] }, props['aria-selected'] === 'true'), children);
  }

  function objects(state) {
    if (state.search) return results(state);
    const rows = [];
    state.assemblies.forEach((assembly, a) => {
      const open = state.open.includes(assembly.id);
      rows.push(row({
        id: `assembly-${a}`, class: ['level-0', assembly.source && 'source'], title: assembly.path, 'aria-expanded': String(open),
        onclick: () => ui.run('toggle', { key: assembly.id })
      }, twistie(open), glyph('assembly'), h('span', { class: 'name', text: assembly.name }),
      h('span', { class: 'hint', text: assembly.source ? ` ${s.project}` : assembly.version ? ` ${assembly.version}` : '' })));
      if (!open) return;
      (state.namespaces[assembly.id] || []).forEach((namespace, n) => {
        const key = `${assembly.id}\u0000${namespace.name}`;
        const expanded = state.open.includes(key);
        rows.push(row({ id: `namespace-${a}-${n}`, class: 'level-1', 'aria-expanded': String(expanded), onclick: () => ui.run('toggle', { key }) },
          twistie(expanded), glyph('namespace'), h('span', { class: 'name', text: namespace.name || s.globalNamespace })));
        if (!expanded) return;
        namespace.types.forEach((type, t) => {
          const selected = !!state.selected && state.selected.assembly === assembly.id && state.selected.type === type.id;
          rows.push(row({
            id: `type-${a}-${n}-${t}`, class: ['level-2', selected && 'selected'], 'aria-selected': String(selected),
            onclick: () => ui.run('select', { assembly: assembly.id, type: type.id })
          }, glyph(type.kind), h('span', { class: 'name', text: type.name }), access(state, type.access)));
        });
      });
    });
    return rows;
  }

  function results(state) {
    const { hits, more, text } = state.search;
    const rows = [h('div', { class: 'search-info hint', id: 'search-info',
      text: hits.length ? ui.format(s.results, ui.number(hits.length), text) : ui.format(s.noResults, text) })];
    if (more) rows.push(h('div', { class: 'search-info hint', id: 'search-more', text: ui.format(s.more, ui.number(hits.length)) }));
    hits.forEach((hit, i) => {
      const selected = !!state.selected && state.selected.assembly === hit.assembly && state.selected.type === hit.type &&
        (hit.member ? state.member === hit.member : !state.member);
      rows.push(row({
        id: `hit-${i}`, class: ['level-0', selected && 'selected'], 'aria-selected': String(selected), title: `${hit.container} · ${hit.assemblyName}`,
        onclick: () => ui.run('select', { assembly: hit.assembly, type: hit.type, member: hit.member })
      }, glyph(hit.kind), h('span', { class: 'name', text: hit.name }), h('span', { class: 'hint', text: ` ${hit.container} · ${hit.assemblyName}` })));
    });
    return rows;
  }

  function members(state) {
    const type = state.type;
    if (!type) return h('div', { class: 'empty', text: s.selectType });
    if (!type.members || !type.members.length) return h('div', { class: 'empty', text: s.noMembers });
    return type.members.map((member, i) => {
      const selected = state.member === member.id;
      return row({
        id: `member-${i}`, class: ['level-0', selected && 'selected'], 'aria-selected': String(selected), title: member.signature,
        onclick: () => ui.run('member', { id: member.id }),
        ondblclick: member.location ? () => ui.run('goTo', member.location) : undefined
      }, glyph(member.kind), h('span', { class: 'name', text: member.name }), member.type ? h('span', { class: 'hint', text: ` : ${member.type}` }) : null,
      access(state, member.access));
    });
  }

  function links(kind, label, list) {
    if (!list.length) return null;
    return h('div', { class: 'links', id: `${kind}-types` }, h('span', { class: 'label', text: label }),
      list.map((link, i) => link.id && link.assembly
        ? h('a', ui.clickable({ id: `${kind}-${i}`, class: 'link', href: '#', text: link.name,
          onclick: event => { event.preventDefault(); ui.run('select', { assembly: link.assembly, type: link.id }); } }))
        : h('span', { class: 'link-text', text: link.name })));
  }

  function description(state) {
    const type = state.type;
    if (!type) return null;
    const member = state.member ? type.members.find(m => m.id === state.member) : undefined;
    const typeName = type.namespace ? `${type.namespace}.${type.name}` : type.name;
    const symbol = member || type;
    const location = symbol.location;
    return [
      h('pre', { class: 'signature', id: 'signature', text: symbol.signature }),
      h('div', { class: 'member-of', id: 'member-of', text: ui.format(s.memberOf, member ? typeName : type.namespace || s.globalNamespace) }),
      symbol.summary ? h('p', { class: 'summary', id: 'summary', text: symbol.summary }) : null,
      member && member.returns ? h('p', { class: 'returns', id: 'returns' }, h('span', { class: 'label', text: s.returns }), ` ${member.returns}`) : null,
      member ? null : links('base', s.baseTypes, type.baseTypes),
      member ? null : links('derived', s.derivedTypes, type.derived),
      h('div', { class: 'description-buttons' },
        location ? ui.button(s.goToDefinition, () => ui.run('goTo', location), { id: 'go-to-definition' }) : null,
        location ? ui.button(s.findReferences, () => ui.run('findReferences', location), { id: 'find-references' }) : null,
        ui.button(s.copyName, () => ui.run('copy', { text: member ? `${typeName}.${member.name}` : typeName }), { id: 'copy-name' }))
    ];
  }

  function render(state) {
    const search = text => {
      query = undefined;
      return ui.run('search', { text });
    };
    const source = state.assemblies.find(a => a.source);
    return h('div', { class: 'window object-browser' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: state.title }),
        h('span', { class: 'subtitle', text: source ? source.path : state.project }))),
      ui.toolbar(
        h('label', { class: 'browse' }, h('span', { text: s.browse }),
          ui.select(state.projects.map(p => ({ value: p.path, label: p.name })), state.project, value => {
            query = undefined;
            return ui.run('project', { project: value });
          }, { id: 'browse', label: s.browse })),
        ui.textbox(query !== undefined ? query : state.search ? state.search.text : '', null, {
          id: 'search', class: 'search', placeholder: s.searchPlaceholder, label: s.search,
          onInput: value => { query = value; }, onEnter: value => search(value)
        }),
        ui.button(s.search, () => search(query !== undefined ? query : state.search ? state.search.text : ''), { id: 'search-go' }),
        state.search ? ui.button('', () => search(''), { id: 'search-clear', icon: '✕', title: s.clear, class: 'small' }) : null,
        h('span', { class: 'spacer' }),
        ui.button('', () => ui.run('refresh'), { id: 'refresh', icon: '↻', title: s.refresh, class: 'small' })),
      state.errors.length ? h('div', { class: 'browser-info hint', id: 'errors', text: ui.format(s.loadErrors, state.errors.join('\n')) }) : null,
      h('div', { class: 'panes' },
        h('div', { class: 'objects', id: 'objects', role: 'tree', 'aria-label': s.objects }, objects(state)),
        h('div', { class: 'right' },
          h('div', { class: 'pane-title', text: state.type ? `${s.members} — ${state.type.name}` : s.members }),
          h('div', { class: 'members', id: 'members', role: 'tree', 'aria-label': s.members }, members(state)),
          h('div', { class: 'details', id: 'description', 'aria-live': 'polite' }, description(state)))),
      ui.footer(h('span', { class: 'hint', id: 'summary-line',
        text: `${ui.format(s.assemblyCount, ui.number(state.assemblies.filter(a => !a.source).length))} — ${s.readOnly}` }),
      ui.button(s.close, () => ui.run('close'), { id: 'close' })));
  }

  ui.page(render);
})();
