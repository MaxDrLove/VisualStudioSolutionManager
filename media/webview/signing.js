// Signing page: Sign the assembly, strong name key file (<New...>, <Browse...>), Delay sign only, public key display.
'use strict';
(() => {
  const { h, strings: s } = ui;
  const NEW = '\u0000new';
  const BROWSE = '\u0000browse';

  async function newKey() {
    const pending = ui.prompt({
      title: s.createTitle, id: 'newkey', ok: s.ok,
      fields: [
        { name: 'name', label: s.keyName, value: 'key' },
        { name: 'protect', label: s.protect, type: 'checkbox', value: false },
        { name: 'password', label: s.password },
        { name: 'confirm', label: s.confirmPassword }
      ],
      validate: v => {
        const name = (v.name || '').trim();
        if (!name || /[<>:"/\\|?*;%$@]/.test(name) || name.startsWith('.')) return s.invalidName;
        if (v.protect && (v.password || '').length < 6) return s.passwordShort;
        if (v.protect && v.password !== v.confirm) return s.passwordMismatch;
        return '';
      }
    });
    for (const id of ['newkey-password', 'newkey-confirm']) {
      const input = document.getElementById(id);
      if (input) input.type = 'password';
    }
    const values = await pending;
    if (values) await ui.run('newKey', { name: values.name.trim(), password: values.protect ? values.password : undefined });
    else ui.draw();
  }

  async function unlock() {
    const pending = ui.prompt({ title: s.unlockTitle, id: 'unlock', ok: s.ok, fields: [{ name: 'password', label: s.password }] });
    const input = document.getElementById('unlock-password');
    if (input) input.type = 'password';
    const values = await pending;
    if (values) await ui.run('unlock', { password: values.password });
  }

  function chooseKey(value) {
    if (value === NEW) return newKey();
    if (value === BROWSE) return ui.run('browse').then(result => { if (!result) ui.draw(); });
    return ui.run('set', { keyFile: value || '' });
  }

  function keyDetails(state) {
    const key = state.key;
    if (!key) return null;
    if (key.locked) {
      return h('div', { class: 'signing-key' },
        h('div', { class: 'hint', text: s.locked }),
        key.error ? h('div', { class: 'tag error', text: key.error }) : null,
        ui.button(s.unlock, unlock, { id: 'unlock' }));
    }
    if (key.error) return h('div', { class: 'signing-key' }, h('div', { class: 'tag error', id: 'key-error', text: key.error }));
    return h('div', { class: 'signing-key' },
      h('dl', { class: 'properties' },
        key.subject ? [h('dt', { text: s.subject }), h('dd', { text: key.subject })] : null,
        h('dt', { text: s.keySize }), h('dd', { text: ui.format(s.bits, key.bits) }),
        h('dt', { text: s.privateKey }), h('dd', { text: key.hasPrivateKey ? s.yes : s.no }),
        h('dt', { text: s.token }), h('dd', { id: 'token', class: 'mono', text: key.token }),
        h('dt', { text: s.publicKey }), h('dd', { id: 'public-key', class: 'mono wrap', text: key.publicKey })),
      !key.hasPrivateKey && !state.delaySign ? h('div', { class: 'tag warning', text: s.publicOnly }) : null,
      /\.pfx$/i.test(state.keyFile) ? h('div', { class: 'hint', text: s.pfxHint }) : null);
  }

  function render(state) {
    const options = [{ value: '', label: s.none }, ...state.keyFiles.map(k => ({ value: k, label: k })),
      { separator: true }, { value: NEW, label: s.newKey }, { value: BROWSE, label: s.browse }];
    return h('div', { class: 'window signing' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: s.title }), h('span', { class: 'subtitle', text: state.project }))),
      h('div', { class: 'scroll signing-body' },
        ui.checkbox(s.sign, state.sign, sign => ui.run('set', { sign }), { id: 'sign' }),
        ui.field(s.chooseKey, ui.select(options, state.keyFile, chooseKey, { id: 'key-file', label: s.chooseKey, disabled: !state.sign })),
        ui.checkbox(s.delaySign, state.delaySign, delaySign => ui.run('set', { delaySign }), { id: 'delay-sign', disabled: !state.sign }),
        h('div', { class: 'hint', text: s.delayHint }),
        keyDetails(state)));
  }

  ui.page(render);
})();
