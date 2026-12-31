// C++ Toolsets overview: Visual Studio / Build Tools instances with their VC targets versions (platform toolsets per
// platform), MSVC compiler versions (targets) and Clang; all platform toolsets with their platforms; Windows SDKs.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let tab = 'instances';

  const platformList = platforms => Object.entries(platforms || {}).map(([platform, toolsets]) => `${platform}: ${toolsets.join(', ')}`);

  function instances(tools) {
    if (!tools.instances.length && !tools.legacy.length) return h('div', { class: 'empty', text: s.none });
    return h('div', { class: 'toolset-instances' },
      tools.instances.map((instance, i) => h('div', { class: 'section toolset-instance', id: `instance-${i}` },
        h('h2', { text: instance.name }),
        h('dl', { class: 'properties' },
          h('dt', { text: s.version }), h('dd', { text: instance.version + (instance.productLine ? ` (${instance.productLine})` : '') }),
          h('dt', { text: s.path }), h('dd', { text: instance.path }),
          h('dt', { text: s.toolsets }), h('dd', {}, instance.vc.length ? instance.vc.map(vc => h('div', {},
            h('span', { class: 'tag', text: ui.format(s.vcTargets, vc.version) }), ' ', platformList(vc.platforms).join(' · '))) : s.none),
          h('dt', { text: s.msvc }), h('dd', {}, instance.msvc.length
            ? instance.msvc.map(msvc => h('div', { class: 'msvc-version', text: `${msvc.version} — ${s.targets}: ${msvc.targets.join(', ')}` })) : s.none),
          h('dt', { text: s.clang }), h('dd', { text: instance.clang || s.notInstalled })))),
      tools.legacy.length ? h('div', { class: 'section' }, h('h2', { text: s.legacy }),
        tools.legacy.map(vc => h('div', {}, h('span', { class: 'tag', text: vc.version }), ' ', platformList(vc.platforms).join(' · ')))) : null);
  }

  function toolsets(tools) {
    if (!tools.toolsets.length) return h('div', { class: 'empty', text: s.none });
    return h('table', { class: 'table', id: 'toolset-table' },
      h('thead', {}, h('tr', {}, h('th', { text: s.toolset }), h('th', { text: s.platforms }))),
      h('tbody', {}, tools.toolsets.map(t => h('tr', { id: `toolset-${t.name}` }, h('td', { text: t.label }), h('td', { class: 'wrap', text: t.platforms.join(', ') })))));
  }

  function sdks(tools) {
    return tools.sdks.length ? h('ul', { id: 'sdk-list' }, tools.sdks.map(sdk => h('li', { text: sdk }))) : h('div', { class: 'empty', text: s.none });
  }

  function render(state) {
    const tools = state.tools;
    const preferred = tools.preferred && Array.isArray(tools.preferred.toolsets) ? tools.preferred.toolsets[0] : undefined;
    const content = { instances, toolsets, sdks }[tab](tools);
    return h('div', { class: 'window cpp-toolsets' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.toolsetsTitle }),
        h('div', { class: 'subtitle', text: preferred ? ui.format(s.preferred, preferred) : '' })),
      ui.button(s.refreshTools, () => ui.run('refreshTools'), { id: 'refresh-tools', icon: '↻' })),
      ui.tabs([
        { id: 'instances', label: s.instances, badge: tools.instances.length },
        { id: 'toolsets', label: s.toolsets, badge: tools.toolsets.length },
        { id: 'sdks', label: s.sdks, badge: tools.sdks.length }
      ], tab, id => { tab = id; ui.draw(); }),
      h('div', { class: 'scroll padded' }, content));
  }

  ui.page(render);
})();
