// Legacy .NET Framework project using packages.config in VS Code (test/fixture.js legacyFixture): the References node
// and packages.config carry the migration menu flag; Manage NuGet Packages proposes the migration first; "Migrate
// packages.config to PackageReference..." preselects what Visual Studio installs as top-level packages, migrates after
// confirmation, opens the report and refreshes the tree; its Restore button restores the new package references.
// "Convert to SDK-Style Project..." then shows the converted project file in a diff editor and converts it after
// confirmation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const separator = vscode.QuickPickItemKind.Separator;

// Scripted dialogs: each expected dialog (kind and title) is answered by its step; unexpected quick picks, modal
// confirmations and errors fail the command. Information messages without a step are only recorded.
const queue = [];
const errors = [];
const infos = [];
function next(kind, title, payload) {
  const step = queue.shift();
  if (!step) {
    errors.push(`Unexpected ${kind}: "${title}"`);
    return undefined;
  }
  if (step.kind !== kind || !step.title.test(title ?? '')) {
    errors.push(`Expected ${step.kind} ${step.title}, got ${kind} "${title}"`);
    queue.length = 0;
    return undefined;
  }
  const fail = error => {
    errors.push(`${kind} "${title}": ${error.message}`);
    queue.length = 0;
    return undefined;
  };
  try {
    const answer = step.answer(payload);
    return answer instanceof Promise ? answer.catch(fail) : answer;
  } catch (error) {
    return fail(error);
  }
}
vscode.window.showQuickPick = async (items, options) => next('pick', options?.title, { items: await items, options });
vscode.window.showErrorMessage = async message => { errors.push(message); return undefined; };
vscode.window.showWarningMessage = async (message, ...rest) => {
  if (rest[0] && typeof rest[0] === 'object' && rest[0].modal) return next('confirm', message, { detail: rest[0].detail, actions: rest.slice(1) });
  errors.push(`Warning: ${message}`);
  return undefined;
};
vscode.window.showInformationMessage = async (message, ...actions) => {
  infos.push(message);
  return queue[0]?.kind === 'info' && queue[0].title.test(message) ? next('info', message, { actions }) : undefined;
};

async function run(command, ...args) {
  await vscode.commands.executeCommand(`ms.${command}`, ...args);
  const failures = errors.splice(0);
  if (queue.length) failures.push(`dialogs not shown: ${queue.splice(0).map(s => `${s.kind} ${s.title}`).join(', ')}`);
  if (failures.length) throw new Error(`${command}: ${failures.join(' | ')}`);
}
async function until(check, message, timeout = 120000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(200)) if (await check()) return;
  throw new Error(message);
}

exports.run = async () => {
  const explorer = await vscode.extensions.getExtension('drlove.ms-solution-manager').activate();
  await vscode.workspace.getConfiguration('ms').update('dialogStyle', 'quickPick', vscode.ConfigurationTarget.Global);
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const file = (...parts) => path.join(root, ...parts);
  const project = file('LegacyApp', 'LegacyApp.csproj');
  const config = file('LegacyApp', 'packages.config');
  const same = (a, b) => a?.toLowerCase() === b.toLowerCase();
  const label = node => typeof node.label === 'string' ? node.label : node.label?.label;
  const flags = node => node.contextValue.split(' ');
  const children = parent => explorer.getChildren(parent);
  const child = async (parent, name) => {
    const list = await children(parent);
    const found = list.find(node => label(node) === name);
    assert.ok(found, `${name} not found in: ${list.map(label).join(', ')}`);
    return found;
  };
  const projectNode = async () => child(await child(undefined, 'Legacy.sln'), 'LegacyApp');

  // ===== Tree =====
  let node = await projectNode();
  assert.ok(flags(await child(node, 'Dependencies')).includes('packagesConfig'));
  const configNode = await child(node, 'packages.config');
  assert.ok(flags(configNode).includes('packagesConfig'));

  // ===== Manage NuGet Packages proposes the migration; "Open packages.config" opens the file =====
  queue.push({ kind: 'confirm', title: /^LegacyApp\.csproj manages its NuGet packages with packages\.config\.$/, answer: ({ actions, detail }) => {
    assert.deepEqual(actions, ['Migrate...', 'Open packages.config']);
    assert.match(detail, /supports PackageReference only/);
    return 'Open packages.config';
  } });
  await run('manageNuGet', node);
  assert.ok(same(vscode.window.activeTextEditor?.document.uri.fsPath, config));

  // ===== Migration from the packages.config node =====
  queue.push({ kind: 'pick', title: /^Migrate packages\.config to PackageReference: LegacyApp$/, answer: ({ items, options }) => {
    assert.equal(options.canPickMany, true);
    assert.deepEqual(items.filter(i => i.kind === separator).map(i => i.label), ['Top-level dependencies', 'Transitive dependencies']);
    const packages = items.filter(i => i.kind !== separator);
    assert.deepEqual(packages.map(i => `${i.label}${i.picked ? ' (selected)' : ''}`),
      ['Contoso.Analyzers (selected)', 'Contoso.Core (selected)', 'Contoso.Web (selected)', 'Contoso.Base', 'Contoso.Build (selected)']);
    assert.match(packages.find(i => i.label === 'Contoso.Analyzers').description, /^3\.0\.0 · development dependency$/);
    assert.match(packages.find(i => i.label === 'Contoso.Base').detail, /^Dependency of Contoso\.Core  \$\(warning\) NU5101: /);
    assert.match(packages.find(i => i.label === 'Contoso.Web').detail, /NU5120: .*NU5121: .*NU5122: /);
    return packages.filter(i => i.picked);
  } });
  queue.push({ kind: 'confirm', title: /^Migrate LegacyApp to PackageReference\?$/, answer: ({ actions, detail }) => {
    assert.deepEqual(actions, ['Migrate']);
    assert.match(detail, /^4 packages become PackageReference items and 1 are left to transitive restore\.\n\n4 package compatibility issues were found/);
    return 'Migrate';
  } });
  queue.push({ kind: 'info', title: /^LegacyApp now uses PackageReference\./, answer: ({ actions }) => {
    assert.deepEqual(actions, ['Restore']);
    return 'Restore';
  } });
  await run('migratePackagesConfig', configNode);

  assert.ok(!fs.existsSync(config));
  const xml = fs.readFileSync(project, 'utf8');
  assert.match(xml, /<PackageReference Include="Contoso\.Core">\r\n      <Version>1\.0\.0<\/Version>/);
  assert.doesNotMatch(xml, /HintPath|packages\.config|EnsureNuGetPackageBuildImports/);
  const report = vscode.window.activeTextEditor?.document.uri.fsPath ?? '';
  assert.match(report, /[\\/]MigrationBackup[\\/][0-9a-f]{8}[\\/]LegacyApp[\\/]NuGetUpgradeLog\.md$/);
  assert.ok(fs.existsSync(path.join(path.dirname(report), 'packages.config')));
  assert.ok(fs.existsSync(path.join(path.dirname(report), 'LegacyApp.csproj')));

  // The Restore button restores the package references from the local package source (NuGet.config of the fixture).
  const assets = file('LegacyApp', 'obj', 'project.assets.json');
  await until(() => fs.existsSync(assets) && !explorer.building, 'The packages were not restored.');
  assert.deepEqual(errors.splice(0), []);

  // ===== The refreshed tree shows the restored packages and no packages.config =====
  await until(async () => {
    node = await projectNode();
    return !(await children(node)).some(n => label(n) === 'packages.config');
  }, 'packages.config is still shown.', 30000);
  const dependencies = await child(node, 'Dependencies');
  assert.ok(!flags(dependencies).includes('packagesConfig'));
  const groups = await children(dependencies);
  const packagesGroup = groups.find(g => flags(g).includes('PackageReference'));
  assert.ok(packagesGroup, `no package group in: ${groups.map(label).join(', ')}`);
  assert.deepEqual((await children(packagesGroup)).map(label).sort(), ['Contoso.Analyzers', 'Contoso.Build', 'Contoso.Core', 'Contoso.Web']);

  // ===== Manage NuGet Packages now opens the package manager directly, listing the migrated packages =====
  queue.push({ kind: 'pick', title: /^NuGet — LegacyApp$/, answer: ({ items }) => {
    const installed = items.filter(i => i.id).map(i => `${i.id} ${i.description}`).sort();
    assert.deepEqual(installed, ['Contoso.Analyzers 3.0.0', 'Contoso.Build 2.1.0', 'Contoso.Core 1.0.0', 'Contoso.Web 1.2.0']);
    return undefined;
  } });
  await run('manageNuGet', node);

  // ===== Convert to SDK-Style Project...: diff preview, confirmation, project file, report and tree =====
  node = await projectNode();
  assert.ok(flags(node).includes('classic'), flags(node).join(' '));
  let preview = '';
  queue.push({ kind: 'confirm', title: /^Convert LegacyApp to an SDK-style project \(net472\)\?$/, answer: async ({ actions, detail }) => {
    assert.deepEqual(actions, ['Convert']);
    assert.match(detail, /^• TargetFrameworkVersion v4\.7\.2 becomes TargetFramework net472\.\n/);
    assert.match(detail, /\n• MSBuild evaluates the converted project like the legacy one in Debug\|AnyCPU, Release\|AnyCPU\.\n\n/);
    assert.match(detail, /\n\nLegacyApp\.csproj is backed up in the MigrationBackup folder of the solution, with the conversion report\.$/);
    // The converted project file is shown next to the current one.
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputTextDiff, 'no diff editor');
    assert.ok(same(input.original.fsPath, project));
    assert.equal(input.modified.scheme, 'ms-sdk-conversion');
    preview = (await vscode.workspace.openTextDocument(input.modified)).getText();
    return 'Convert';
  } });
  queue.push({ kind: 'info', title: /^LegacyApp is now an SDK-style project\./, answer: ({ actions }) => {
    assert.deepEqual(actions, ['Restore']);
    return undefined;
  } });
  await run('convertToSdkStyle', node);
  assert.match(preview, /^<Project Sdk="Microsoft\.NET\.Sdk">\r?\n/);
  const converted = fs.readFileSync(project, 'utf8');
  assert.equal(converted.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'), preview.replace(/\r\n/g, '\n'));
  assert.match(converted, /<TargetFramework>net472<\/TargetFramework>/);
  assert.match(converted, /<PackageReference Include="Contoso\.Core">\r\n      <Version>1\.0\.0<\/Version>/);
  const conversionReport = vscode.window.activeTextEditor?.document.uri.fsPath ?? '';
  assert.match(conversionReport, /[\\/]MigrationBackup[\\/][0-9a-f]{8}[\\/]LegacyApp[\\/]SdkConversionReport\.md$/);
  assert.match(fs.readFileSync(path.join(path.dirname(conversionReport), 'LegacyApp.csproj'), 'utf8'), /<TargetFrameworkVersion>v4\.7\.2<\/TargetFrameworkVersion>/);
  assert.ok(!vscode.window.tabGroups.all.flatMap(group => group.tabs)
    .some(tab => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.scheme === 'ms-sdk-conversion'), 'the preview is still open');
  await until(async () => !flags(await projectNode()).includes('classic'), 'LegacyApp is still shown as a legacy project.', 30000);
  assert.deepEqual(errors.splice(0), []);
  console.log(`MS legacy: migration verified (${infos.length} notifications).`);
};
