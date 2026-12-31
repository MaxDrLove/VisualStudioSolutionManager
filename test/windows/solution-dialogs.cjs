// Scripted dialogs of the "solution" area window tests (not a test module: the harness only runs *.js files).
// Quick picks, input boxes, open/save dialogs and modal confirmations are answered from a queue of expected steps
// (kind and title); unexpected dialogs and steps left unanswered fail the command, like test/ui.test.js.
const fs = require('node:fs');
const vscode = require('vscode');

const labelOf = item => typeof item === 'string' ? item : item.label;
const matches = (matcher, item) => typeof matcher === 'function' ? matcher(item) : matcher.test(labelOf(item));

/** Scripted dialogs: queue the expected steps (pick, pickMany, input, confirm, open, save), then run the command. */
exports.dialogs = ({ check, errors }) => {
  const window = vscode.window;
  const saved = ['showQuickPick', 'showInputBox', 'showOpenDialog', 'showSaveDialog', 'showWarningMessage'].map(name => [name, window[name]]);
  const queue = [];
  const failures = [];
  const next = (kind, title, payload) => {
    const step = queue.shift();
    if (!step) {
      failures.push(`Unexpected dialog: ${kind} "${title}"`);
      return undefined;
    }
    if (step.kind !== kind || !step.title.test(title ?? '')) {
      failures.push(`Expected ${step.kind} ${step.title}, got ${kind} "${title}"`);
      queue.length = 0;
      return undefined;
    }
    try {
      return step.answer(payload);
    } catch (error) {
      failures.push(`${kind} "${title}": ${error.message}`);
      queue.length = 0;
      return undefined;
    }
  };
  const separator = vscode.QuickPickItemKind.Separator;
  window.showQuickPick = async (items, options) => next('pick', options?.title, { items: (await items).filter(i => i.kind !== separator), options });
  window.showInputBox = async options => next('input', options?.title, options ?? {});
  window.showOpenDialog = async options => next('open', options?.title ?? options?.openLabel, options);
  window.showSaveDialog = async options => next('save', options?.title ?? options?.saveLabel, options);
  const warning = saved.find(([name]) => name === 'showWarningMessage')[1];
  window.showWarningMessage = async (message, ...rest) => rest[0] && typeof rest[0] === 'object' && rest[0].modal
    ? next('confirm', message, { actions: rest.slice(1) }) : warning(message, ...rest);

  const find = (items, matcher) => {
    const found = items.find(item => matches(matcher, item));
    if (!found) throw new Error(`${matcher} not found in: ${items.map(labelOf).join(' | ')}`);
    return found;
  };
  const dialogs = {
    /** Picks one item; `inspect(items, options)` can check what is offered. */
    pick: (title, matcher, inspect) => queue.push({ kind: 'pick', title, answer: ({ items, options }) => {
      inspect?.(items, options);
      const found = find(items, matcher);
      return options?.canPickMany ? [found] : found;
    } }),
    /** Answers a multiple selection with exactly the matched items (none clears every check). */
    pickMany: (title, matchers, inspect) => queue.push({ kind: 'pick', title, answer: ({ items, options }) => {
      if (!options?.canPickMany) throw new Error('multiple selection expected');
      inspect?.(items, options);
      return matchers.map(matcher => find(items, matcher));
    } }),
    /** Types a value (undefined keeps the proposed one), checked by the input box validation. */
    input: (title, value) => queue.push({ kind: 'input', title, answer: options => {
      const text = value === undefined ? options.value : value;
      const problem = options.validateInput?.(text);
      const message = typeof problem === 'string' ? problem : problem?.message;
      if (message) throw new Error(`input "${text}" rejected: ${message}`);
      return text;
    } }),
    confirm: (message, action) => queue.push({ kind: 'confirm', title: message, answer: ({ actions }) => {
      if (!actions.includes(action)) throw new Error(`action "${action}" not offered: ${actions.join(', ')}`);
      return action;
    } }),
    open: (title, files) => queue.push({ kind: 'open', title, answer: () => files.map(file => vscode.Uri.file(file)) }),
    save: (title, file) => queue.push({ kind: 'save', title, answer: () => vscode.Uri.file(file) }),
    /** Fails when dialogs were unexpected or not shown, or (unless `expected` matches it) when an error was shown. */
    settle(what, expected) {
      const problems = failures.splice(0);
      if (queue.length) problems.push(`dialogs not shown: ${queue.splice(0).map(s => `${s.kind} ${s.title}`).join(', ')}`);
      if (expected) {
        const index = errors.findIndex(message => expected.test(message));
        if (index < 0) problems.push(`expected error ${expected}, got: ${errors.join(' | ') || 'none'}`);
        else errors.splice(index, 1);
      }
      if (problems.length) throw new Error(`${what}: ${problems.join(' | ')}`);
      check(what);
    },
    /** Runs drlove.<command> with its arguments, then settles the dialogs; returns the command result. */
    async run(command, ...args) {
      const result = await vscode.commands.executeCommand(`drlove.${command}`, ...args);
      dialogs.settle(command);
      return result;
    },
    /** Runs a command that must fail with an error message matching `expected`. */
    async fails(expected, command, ...args) {
      await vscode.commands.executeCommand(`drlove.${command}`, ...args);
      dialogs.settle(command, expected);
    },
    restore() {
      for (const [name, value] of saved) window[name] = value;
    }
  };
  return dialogs;
};

/** Saves files (absent ones are deleted again) and lists directories to delete; the returned function restores them. */
exports.snapshot = (files, directories = []) => {
  const saved = files.map(file => [file, fs.existsSync(file) ? fs.readFileSync(file) : null]);
  // The .NET helper and the file watchers may hold a file for a moment (EBUSY / EPERM on Windows).
  const retry = action => {
    for (let attempt = 0; ; attempt++) {
      try {
        return action();
      } catch (error) {
        if (attempt >= 50 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
  };
  return () => {
    for (const directory of directories) retry(() => fs.rmSync(directory, { recursive: true, force: true }));
    for (const [file, content] of saved) {
      if (content === null) retry(() => fs.rmSync(file, { force: true }));
      else retry(() => fs.writeFileSync(file, content));
    }
  };
};

/** First node of a solution's structure (solution folders are searched) matching `match`. */
exports.find = async ({ children, solutionNode }, match, solution = 'Demo.slnx') => {
  const pending = [await solutionNode(solution)];
  while (pending.length) {
    const list = await children(pending.shift());
    const found = list.find(match);
    if (found) return found;
    pending.push(...list.filter(n => n.kind === 'solutionFolder'));
  }
  return undefined;
};

/** Solution folder node by path ("/Sources/Applications/"). */
exports.folder = (helpers, folder, solution) => exports.find(helpers, n => n.kind === 'solutionFolder' && n.folder === folder, solution);

/** Case-insensitive path comparison (drive letters differ between VS Code and the .NET helper). */
exports.same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/** Drags nodes and drops them onto a target, like the tree does (errors are shown as error messages). */
exports.drop = async (explorer, nodes, target) => {
  const { DragAndDrop } = require('../../out/commands');
  const controller = new DragAndDrop(explorer);
  const transfer = new vscode.DataTransfer();
  controller.handleDrag(nodes, transfer);
  await controller.handleDrop(target, transfer);
};