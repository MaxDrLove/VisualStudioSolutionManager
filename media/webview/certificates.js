// Certificate Manager: development certificate status and commands (Trust, Clean, Create, Export) and the certificates
// of the project (files and Kestrel configuration) with subject, names and validity.
'use strict';
(() => {
  const { h, strings: s } = ui;
  let exporting;
  let inspected;
  let exported;

  const date = value => {
    const d = new Date(value);
    return isNaN(d.getTime()) ? value : d.toLocaleString(ui.language);
  };

  function validity(notAfter) {
    const days = Math.floor((new Date(notAfter).getTime() - Date.now()) / 86400000);
    if (isNaN(days)) return null;
    if (days < 0) return h('span', { class: 'tag error', text: s.expired });
    return h('span', { class: ['tag', days < 30 ? 'warning' : ''], text: ui.format(s.expires, days) });
  }

  function details(info) {
    return h('dl', { class: 'properties' },
      h('dt', { text: s.subject }), h('dd', { text: info.subject }),
      info.issuer !== undefined ? [h('dt', { text: s.issuer }), h('dd', { text: info.issuer })] : null,
      h('dt', { text: s.thumbprint }), h('dd', { class: 'mono', text: info.thumbprint }),
      h('dt', { text: s.validFrom }), h('dd', { text: date(info.notBefore) }),
      h('dt', { text: s.validTo }), h('dd', {}, date(info.notAfter), ' ', validity(info.notAfter)),
      (info.dnsNames || info.names) ? [h('dt', { text: s.names }), h('dd', { text: (info.dnsNames || info.names).join(', ') || s.none })] : null,
      info.hasPrivateKey !== undefined ? [h('dt', { text: s.privateKey }), h('dd', { text: info.hasPrivateKey ? s.yes : s.no })] : null,
      info.trustLevel ? [h('dt', { text: s.trustLevel }), h('dd', { text: info.trustLevel })] : null,
      info.version ? [h('dt', { text: s.version }), h('dd', { text: String(info.version) })] : null);
  }

  async function confirmed(action, message, detail, label) {
    if (await ui.confirm(message, label, detail)) await ui.run(action);
  }

  function exportPanel() {
    const submit = async () => {
      if (!exporting.file.trim()) return ui.showStatus(s.pathRequired, true);
      if (exporting.format === 'Pfx' && !exporting.password) return ui.showStatus(s.passwordRequired, true);
      if (exporting.password !== exporting.confirm) return ui.showStatus(s.passwordMismatch, true);
      const result = await ui.run('export', { file: exporting.file.trim(), format: exporting.format, password: exporting.password });
      if (result) {
        exported = result.value;
        exporting = undefined;
        ui.draw();
      }
    };
    return h('div', { class: 'section export', id: 'export-panel' },
      h('h3', { text: s.exportTitle }),
      ui.field(s.format, ui.select([{ value: 'Pfx', label: 'PFX (.pfx)' }, { value: 'Pem', label: 'PEM (.pem + .key)' }], exporting.format, value => {
        exporting.format = value;
        exporting.file = exporting.file.replace(/\.(pfx|pem)$/i, value === 'Pem' ? '.pem' : '.pfx');
        ui.draw();
      }, { id: 'export-format', label: s.format })),
      ui.field(s.exportPath, h('span', { class: 'path-row' },
        ui.textbox(exporting.file, null, { id: 'export-path', label: s.exportPath, onInput: v => { exporting.file = v; } }),
        ui.button(s.browse, async () => {
          const result = await ui.run('browseExport', { format: exporting.format });
          if (result && result.value) {
            exporting.file = result.value;
            ui.draw();
          }
        }, { id: 'export-browse', class: 'small' }))),
      ui.field(s.password, ui.textbox(exporting.password, null, { id: 'export-password', type: 'password', label: s.password, onInput: v => { exporting.password = v; } })),
      ui.field(s.confirmPassword, ui.textbox(exporting.confirm, null, { id: 'export-confirm', type: 'password', label: s.confirmPassword, onInput: v => { exporting.confirm = v; }, onEnter: submit })),
      exporting.format === 'Pem' ? h('div', { class: 'hint', text: s.pemHint }) : null,
      h('div', { class: 'package-actions' },
        ui.button(s.export.replace(/\.\.\.$|…$/, ''), submit, { id: 'export-ok', primary: true }),
        ui.button(s.cancel, () => { exporting = undefined; ui.draw(); }, { id: 'export-cancel' })));
  }

  function devSection(state) {
    const dev = state.dev;
    const label = { trusted: s.trusted, untrusted: s.untrusted, missing: s.missing, unknown: s.unknown }[dev.status];
    return h('div', { class: 'section card', id: 'dev-certificate' },
      h('h2', { text: s.development }),
      h('div', { class: 'status-line' },
        h('span', { text: `${s.status}: ` }),
        h('span', { id: 'dev-status', class: ['tag', dev.status === 'trusted' ? '' : dev.status === 'untrusted' ? 'warning' : 'error'], 'data-status': dev.status, text: label }),
        h('span', { class: 'hint', text: ui.format(s.checkedAt, date(dev.checked)) })),
      dev.certificates.map(c => details(c)),
      dev.message && dev.status !== 'trusted' ? h('div', { class: 'hint message', text: dev.message }) : null,
      h('div', { class: 'package-actions' },
        ui.button(s.refresh, () => ui.run('refresh'), { id: 'dev-refresh', icon: '↻' }),
        dev.status === 'missing' ? ui.button(s.create, () => ui.run('create'), { id: 'dev-create', primary: true }) : null,
        dev.status !== 'trusted' && dev.status !== 'missing'
          ? ui.button(s.trust, () => confirmed('trust', s.confirmTrust, s.trustDetail, s.trust), { id: 'dev-trust', primary: true }) : null,
        dev.status !== 'missing' ? ui.button(s.export, () => {
          exporting = { format: 'Pfx', file: 'aspnetapp.pfx', password: '', confirm: '' };
          exported = undefined;
          ui.draw();
        }, { id: 'dev-export' }) : null,
        dev.status !== 'missing' ? ui.button(s.clean, () => confirmed('clean', s.confirmClean, s.cleanDetail, s.clean), { id: 'dev-clean' }) : null),
      exported ? h('div', { class: 'hint', id: 'export-result', text: ui.format(s.exported, exported) }) : null,
      exporting ? exportPanel() : null);
  }

  function fileSection(state) {
    const items = state.files.map((f, index) => h('div', { class: 'section card file', id: `certificate-${index}` },
      h('div', { class: 'file-title' },
        h('strong', { class: 'mono', text: f.relative }),
        f.source ? h('span', { class: 'hint', text: ui.format(s.source, f.source, f.key) }) : null,
        f.info && f.info.development ? h('span', { class: 'tag', text: s.development2 }) : null,
        f.protected ? h('span', { class: 'tag', text: s.protectedFile }) : null),
      f.store ? h('div', { class: 'hint', text: ui.format(s.store, f.store) }) : null,
      f.info ? details(f.info) : null,
      f.error ? h('div', { class: 'hint error-text', text: f.error }) : null,
      f.file ? h('div', { class: 'package-actions' },
        f.error && /\.(pfx|p12)$/i.test(f.file) ? ui.button(s.unlock, async () => {
          const pending = ui.prompt({ title: ui.format(s.unlockTitle, f.relative), id: 'unlock', fields: [{ name: 'password', label: s.password }] });
          // The dialog is created synchronously: mask its text box.
          const input = document.getElementById('unlock-password');
          if (input) input.type = 'password';
          const result = await pending;
          if (result) await ui.run('unlock', { file: f.file, password: result.password });
        }, { id: `unlock-${index}`, class: 'small' }) : null,
        /\.(pem|crt|cer)$/i.test(f.file) ? ui.button(s.open, () => ui.run('open', { file: f.file }), { id: `open-${index}`, class: 'small' }) : null) : null));
    return h('div', { class: 'section', id: 'project-certificates' },
      h('h2', { text: s.project }),
      items.length ? items : h('div', { class: 'hint', text: s.noFiles }),
      h('div', {}, ui.button(s.inspect, async () => {
        const result = await ui.run('inspect');
        if (result && result.value) {
          inspected = result.value;
          ui.draw();
        }
      }, { id: 'inspect-file' })),
      inspected ? h('div', { class: 'section card', id: 'inspected' },
        h('strong', { class: 'mono', text: inspected.file }),
        inspected.info ? details(inspected.info) : h('div', { class: 'hint error-text', text: inspected.error })) : null);
  }

  function render(state) {
    return h('div', { class: 'window certificates' },
      h('div', { class: 'header' }, h('div', { class: 'title' }, h('h1', { text: ui.format(s.title, state.name) }))),
      h('div', { class: 'scroll padded body' }, devSection(state), fileSection(state)));
  }

  ui.page(render);
})();
