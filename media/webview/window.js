// Shared runtime of the MS Solution Manager windows, loaded before each page script (media/webview/<page>.js).
// Messages from the extension: 'state' (render), 'failure' (load error), 'result' (reply to an action), 'busy' and
// 'command' (extension-side requests; `click`, `press` and `change` simulate user input for the integration tests).
// Messages to the extension: 'ready', 'rendered' (with the rendered text and focused element id), 'action', 'handled' and 'error'.
// Controls: buttons, drop-downs, check boxes, text boxes, tabs, a Visual Studio style property grid, a description
// pane and modal prompts, styled with the VS Code theme variables (window.css).
'use strict';
(() => {
  const api = acquireVsCodeApi();
  const data = JSON.parse(document.getElementById('ms-data').textContent);
  const strings = data.strings;
  const app = document.getElementById('app');
  const status = document.getElementById('status');
  const requests = new Map();
  // Drop-down values standing for "no value" (inherit) and for the <Edit...> entry that switches to a text box.
  const NULL = '\u0000null';
  const EDIT = '\u0000edit';
  // Grid editors switched to free text by <Edit...>, and collapsed categories, by element id (kept across renders).
  const editing = new Set();
  const collapsed = new Set();
  let nextId = 1;
  let busy = 0;
  let renderer;
  let commands;
  let last;

  /** Creates an element: props are applied after the children (so a select's value matches its options). */
  function h(tag, props, ...children) {
    const element = document.createElement(tag);
    for (const child of children.flat(Infinity)) {
      if (child !== null && child !== undefined && child !== false) element.append(child instanceof Node ? child : String(child));
    }
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false && !(key in element)) continue;
      if (key === 'class') element.className = [].concat(value).filter(Boolean).join(' ');
      else if (key === 'text') element.textContent = value;
      else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key in element && !key.includes('-')) element[key] = value;
      else element.setAttribute(key, value === true ? '' : value);
    }
    return element;
  }

  function report(error) {
    api.postMessage({ type: 'error', message: error && error.stack ? error.stack : String(error) });
  }

  function showStatus(message, error) {
    status.replaceChildren(h('span', { class: 'status-text', text: message }),
      h('button', { type: 'button', class: 'status-dismiss', title: strings.dismiss, 'aria-label': strings.dismiss, text: '✕', onclick: hideStatus }));
    status.classList.toggle('error', !!error);
    status.classList.add('visible');
  }

  function hideStatus() {
    status.classList.remove('visible', 'error');
    status.replaceChildren();
  }

  /** Redraws the page from the current state, keeping focus, caret and scroll positions (matched by element id). */
  function draw() {
    if (!renderer || ui.state === undefined) return;
    const active = document.activeElement;
    const focused = active && active !== document.body && active.id;
    let caret;
    try { caret = focused && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : undefined; } catch { caret = undefined; }
    const scrolls = Array.from(app.querySelectorAll('[id]')).filter(e => e.scrollTop || e.scrollLeft).map(e => [e.id, e.scrollTop, e.scrollLeft]);
    app.replaceChildren(...[].concat(renderer(ui.state)).filter(Boolean));
    for (const [id, top, left] of scrolls) {
      const element = document.getElementById(id);
      if (element) Object.assign(element, { scrollTop: top, scrollLeft: left });
    }
    const element = focused && document.getElementById(focused);
    if (element) {
      element.focus();
      if (caret && typeof element.setSelectionRange === 'function') try { element.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
    }
  }

  /**
   * Requests an extension action. Resolves to { value } on success, or undefined after showing the error,
   * so pages can keep their local changes when an action fails.
   */
  function run(name, args) {
    hideStatus();
    const id = nextId++;
    api.postMessage({ type: 'action', id, name, args });
    return new Promise(resolve => requests.set(id, resolve));
  }

  // Rendered text and focused element id, reported to the extension after renders and test commands.
  const snapshot = () => {
    const active = document.activeElement;
    return { text: app.innerText.slice(0, 50000), focused: active && active !== document.body ? active.id : '' };
  };

  window.addEventListener('message', event => {
    const message = event.data;
    switch (message.type) {
      case 'state': {
        const json = JSON.stringify(message.state);
        if (json !== last) {
          last = json;
          ui.state = message.state;
          try { draw(); } catch (error) { report(error); }
        }
        api.postMessage({ type: 'rendered', version: message.version, ...snapshot() });
        break;
      }
      case 'failure':
        showStatus(message.message, true);
        if (ui.state === undefined) app.replaceChildren(h('div', { class: 'empty', text: message.message }));
        api.postMessage({ type: 'rendered', version: message.version, ...snapshot() });
        break;
      case 'result': {
        const resolve = requests.get(message.id);
        requests.delete(message.id);
        if (message.error !== undefined) {
          showStatus(message.error, true);
          if (resolve) resolve(undefined);
        } else if (resolve) resolve({ value: message.value });
        break;
      }
      case 'busy':
        busy = Math.max(0, busy + (message.value ? 1 : -1));
        document.body.classList.toggle('busy', busy > 0);
        app.setAttribute('aria-busy', String(busy > 0));
        break;
      case 'command':
        try { command(message); } catch (error) { report(error); }
        api.postMessage({ type: 'handled', id: message.id, ...snapshot() });
        break;
    }
  });
  window.addEventListener('error', event => report(event.error || event.message));
  window.addEventListener('unhandledrejection', event => report(event.reason));

  // Test hooks simulate user input on elements by id; other commands go to the page.
  function command(message) {
    if (message.click) {
      const element = document.getElementById(message.click);
      if (!element) throw new Error(`No element #${message.click}`);
      element.click();
    } else if (message.press) {
      const element = document.getElementById(message.press);
      if (!element) throw new Error(`No element #${message.press}`);
      element.focus();
      element.dispatchEvent(new KeyboardEvent('keydown', { key: message.key, bubbles: true, cancelable: true }));
    } else if (message.change) {
      const element = document.getElementById(message.change);
      if (!element) throw new Error(`No element #${message.change}`);
      if (element.type === 'checkbox') element.checked = !!message.value;
      else if (element.tagName === 'SELECT') element.value = message.value === null ? NULL : message.value;
      else element.value = message.value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (commands) commands(message);
  }

  // ===== Controls =====

  function button(label, onClick, options = {}) {
    return h('button', {
      type: 'button', id: options.id, class: ['button', options.primary ? 'primary' : 'secondary', options.class],
      disabled: !!options.disabled, title: options.title || '', onclick: onClick
    }, options.icon ? h('span', { class: 'icon', 'aria-hidden': 'true', text: options.icon }) : null, label);
  }

  /** Drop-down: options are strings or { value, label, disabled, separator }; a null value is allowed (inherit). */
  function select(options, value, onChange, props = {}) {
    const list = options.map(o => typeof o === 'string' ? { value: o, label: o } : o);
    if ((value === null || value === undefined) && !list.some(o => o.value === null && !o.separator)) list.unshift({ value: null, label: '' });
    const element = h('select', { class: ['dropdown', props.class], id: props.id, disabled: !!props.disabled, title: props.title || '', 'aria-label': props.label },
      list.map(o => o.separator ? h('option', { disabled: true, text: '────────────' })
        : h('option', { value: o.value === null ? NULL : o.value, text: o.label === undefined ? o.value : o.label, disabled: !!o.disabled })));
    element.value = value === null || value === undefined ? NULL : value;
    element.addEventListener('change', () => onChange(element.value === NULL ? null : element.value));
    return element;
  }

  function checkbox(label, checked, onChange, props = {}) {
    const input = h('input', { type: 'checkbox', checked: !!checked, disabled: !!props.disabled, id: props.id, title: props.title || '', 'aria-label': label || props.label });
    input.addEventListener('change', () => onChange(input.checked));
    return label ? h('label', { class: ['checkbox', props.class] }, input, h('span', { text: label })) : input;
  }

  /** Text box committed on Enter or when it loses focus; Escape restores the original value. */
  function textbox(value, onCommit, props = {}) {
    const original = value === null || value === undefined ? '' : value;
    const input = h('input', {
      type: props.type || 'text', class: ['textbox', props.class], value: original, placeholder: props.placeholder || '', id: props.id,
      disabled: !!props.disabled, readOnly: !!props.readonly, spellcheck: false, title: props.title || '', 'aria-label': props.label
    });
    if (props.onInput) input.addEventListener('input', () => props.onInput(input.value));
    if (onCommit) input.addEventListener('change', () => onCommit(input.value));
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape' && input.value !== original) {
        input.value = original;
        event.stopPropagation();
      } else if (event.key === 'Enter' && props.onEnter) props.onEnter(input.value);
    });
    return input;
  }

  /** Tab strip: only the active tab is in the Tab order; arrow keys, Home and End select the other tabs. */
  function tabs(items, active, onSelect, id = 'tabs') {
    const current = Math.max(0, items.findIndex(item => item.id === active));
    const onkeydown = event => {
      const index = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: items.length - 1 }[event.key];
      if (index === undefined || !items.length || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const next = items[(index + items.length) % items.length];
      onSelect(next.id);
      const element = document.getElementById(`tab-${next.id}`);
      if (element) element.focus();
    };
    return h('div', { class: 'tabs', role: 'tablist', id, onkeydown },
      items.map((item, index) => h('button', {
        type: 'button', role: 'tab', id: `tab-${item.id}`, class: ['tab', item.id === active && 'active'], 'aria-selected': String(item.id === active),
        tabIndex: index === current ? 0 : -1, onclick: () => onSelect(item.id)
      }, item.label, item.badge !== undefined && item.badge !== null ? h('span', { class: 'badge', text: String(item.badge) }) : null)));
  }

  /**
   * Keyboard access for an element that is not a control but reacts to clicks (table row, list entry): it can be
   * focused, Space runs its click (select) and Enter its double-click (open), or its click when it has none. `current`
   * marks the selected entry for screen readers. Returns the props for h().
   */
  function clickable(props, current) {
    const { onclick, ondblclick, onkeydown } = props;
    return {
      tabIndex: 0, ...props, 'aria-current': current ? 'true' : undefined,
      onkeydown: event => {
        if (onkeydown) onkeydown(event);
        if (event.defaultPrevented || event.target !== event.currentTarget || event.altKey || event.metaKey) return;
        const action = event.key === 'Enter' ? ondblclick || onclick : event.key === ' ' ? onclick : undefined;
        if (!action) return;
        event.preventDefault();
        action(event);
      }
    };
  }

  function field(label, control, props = {}) {
    return h('label', { class: ['field', props.class] }, h('span', { class: 'field-label', text: label }), control);
  }

  function toolbar(...children) {
    return h('div', { class: 'toolbar', role: 'toolbar' }, children);
  }

  function footer(...children) {
    return h('div', { class: 'footer' }, h('div', { class: 'footer-left' }, children[0] || null), h('div', { class: 'footer-right' }, children.slice(1)));
  }

  /** Description pane under a property grid (selected property name and help text). */
  function description() {
    const title = h('div', { class: 'description-title' });
    const text = h('div', { class: 'description-text' });
    return {
      element: h('div', { class: 'description', 'aria-live': 'polite' }, title, text),
      show(name, help) {
        title.textContent = name || '';
        text.textContent = help || '';
      }
    };
  }

  /**
   * Visual Studio style property grid.
   * options: { id, categories: [{ name, rows }], selected, onSelect(row), onChange(row, value), flat, readonly }
   * row: { key, label, value (string | null), display, editor: 'text' | 'select' | 'readonly', options, custom (adds <Edit...>),
   *        inherit (adds <inherit ...>), modified (shown bold), description }
   */
  function propertyGrid(options) {
    const grid = h('div', { class: 'grid', role: 'grid', id: options.id, tabIndex: -1 });
    for (const category of options.categories) {
      const key = `${options.id}\u0000${category.name}`;
      const closed = collapsed.has(key);
      if (!options.flat) {
        grid.append(h('div', {
          class: 'grid-category', role: 'row', id: `${options.id}-category-${category.name}`, tabIndex: 0, 'aria-expanded': String(!closed),
          onclick: () => { closed ? collapsed.delete(key) : collapsed.add(key); draw(); },
          onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.currentTarget.click(); } }
        }, h('span', { class: 'twistie', 'aria-hidden': 'true', text: closed ? '▸' : '▾' }), category.name));
      }
      if (!closed) for (const row of category.rows) grid.append(gridRow(row, options));
    }
    if (!options.categories.some(c => c.rows.length)) grid.append(h('div', { class: 'grid-empty', text: options.empty || strings.none }));
    return grid;
  }

  function gridRow(row, options) {
    const element = h('div', {
      class: ['grid-row', options.selected === row.key && 'selected', row.modified && 'modified', (row.editor === 'readonly' || options.readonly) && 'readonly'],
      role: 'row', 'data-key': row.key
    }, h('div', { class: 'grid-name', role: 'gridcell', title: row.title || row.label, text: row.label }),
    h('div', { class: 'grid-value', role: 'gridcell' }, editor(row, options)));
    // Selection only updates classes and the description: redrawing here would swallow the click on the editor.
    const choose = () => {
      if (element.classList.contains('selected')) return;
      for (const other of element.parentElement ? element.parentElement.querySelectorAll('.grid-row.selected') : []) other.classList.remove('selected');
      element.classList.add('selected');
      if (options.onSelect) options.onSelect(row);
    };
    element.addEventListener('mousedown', choose);
    element.addEventListener('focusin', choose);
    return element;
  }

  function editor(row, options) {
    const id = `${options.id}-edit-${row.key}`;
    if (row.editor === 'readonly' || options.readonly) {
      const text = row.display !== undefined ? row.display : row.value;
      return h('span', { class: ['grid-text', !text && 'placeholder'], id, tabIndex: 0, title: text || '', text: text || '' });
    }
    if (row.editor === 'select' && !editing.has(id)) {
      const list = (row.options || []).map(o => typeof o === 'string' ? { value: o, label: o } : o);
      if (row.value !== null && row.value !== undefined && !list.some(o => o.value === row.value)) list.unshift({ value: row.value, label: row.value });
      if (row.custom) list.push({ value: EDIT, label: strings.edit });
      if (row.inherit) list.push({ value: null, label: strings.inherit });
      return select(list, row.value, value => {
        if (value === EDIT) {
          editing.add(id);
          draw();
          const input = document.getElementById(id);
          if (input) input.focus();
        } else options.onChange(row, value);
      }, { id, label: row.label });
    }
    return textbox(row.value, value => {
      editing.delete(id);
      options.onChange(row, value);
    }, { id, label: row.label, placeholder: row.placeholder || (row.inherit ? strings.inherit : '') });
  }

  /**
   * Modal dialog. fields: [{ name, label, type: 'text' | 'password' | 'select' | 'checkbox', value, options }].
   * Resolves to the field values, or undefined when cancelled. `validate(values)` returns an error message or nothing.
   */
  function prompt({ title, message, fields = [], ok = strings.ok, validate, id = 'prompt' }) {
    return new Promise(resolve => {
      const values = {};
      const error = h('div', { class: 'dialog-error', role: 'alert' });
      const finish = result => {
        dialog.close();
        dialog.remove();
        resolve(result);
      };
      const submit = () => {
        const problem = validate && validate(values);
        if (problem) error.textContent = problem;
        else finish(values);
      };
      const controls = fields.map(f => {
        values[f.name] = f.value !== undefined ? f.value : f.type === 'checkbox' ? false : '';
        const fieldId = `${id}-${f.name}`;
        if (f.type === 'checkbox') return checkbox(f.label, values[f.name], value => { values[f.name] = value; }, { id: fieldId, class: 'dialog-field' });
        const control = f.type === 'select'
          ? select(f.options, values[f.name], value => { values[f.name] = value; }, { id: fieldId, label: f.label })
          : textbox(values[f.name], null, { id: fieldId, label: f.label, placeholder: f.placeholder, type: f.type === 'password' ? 'password' : undefined,
            onInput: value => { values[f.name] = value; }, onEnter: submit });
        return field(f.label, control, { class: 'dialog-field' });
      });
      const dialog = h('dialog', { class: 'modal', id, 'aria-label': title },
        h('h2', { class: 'dialog-title', text: title }), message ? h('p', { class: 'dialog-message', text: message }) : null,
        controls, error,
        h('div', { class: 'dialog-buttons' }, button(ok, submit, { primary: true, id: `${id}-ok` }), button(strings.cancel, () => finish(undefined), { id: `${id}-cancel` })));
      dialog.addEventListener('cancel', event => {
        event.preventDefault();
        finish(undefined);
      });
      document.body.append(dialog);
      dialog.showModal();
      const first = dialog.querySelector('input, select');
      if (first) first.focus();
    });
  }

  async function confirm(message, ok, detail) {
    return !!await prompt({ title: message, message: detail, ok, id: 'confirm' });
  }

  const ui = window.ui = {
    strings, language: data.language, state: undefined, NULL,
    h, run, draw, button, select, checkbox, textbox, tabs, clickable, field, toolbar, footer, description, propertyGrid, prompt, confirm,
    showStatus, hideStatus,
    /** Registers the page renderer (state => element or elements) and the optional extension command handler. */
    page(render, onCommand) {
      renderer = render;
      commands = onCommand;
      api.postMessage({ type: 'ready' });
    },
    /** Formats a number with the display language's separators. */
    number(value) {
      return Number(value).toLocaleString(data.language);
    },
    /** Replaces {0}, {1}... in a localized template. */
    format(template, ...args) {
      return String(template).replace(/\{(\d+)\}/g, (match, index) => args[index] === undefined ? match : String(args[index]));
    }
  };
})();
