// Design-Time Build Inspector on Lib: evaluated and unevaluated properties with their defining file:line, items by
// type, targets with their dependencies, imports, another configuration (Release), and
// "Run Design-Time Build" with the design-time targets (no compilation), their outputs and binary log.
module.exports = async ({ assert, vscode, Window, file, open, click, change, press, project, until }) => {
  const lib = file('Lib', 'Lib.csproj');
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const key = `designTime:${lib.toLowerCase()}`;
  const window = await open('designTimeInspector', key, await project('Lib'));
  const evaluated = async (what, check) => until(async () => {
    await window.idle();
    return window.state.evaluation && !window.state.evaluating && check(window.state.evaluation);
  }, what, 120000);
  await evaluated('Lib evaluated', () => true);
  assert.equal(window.state.failure, null);
  let { inspection, frameworks, configuration } = window.state.evaluation;
  assert.equal(configuration.configurationName, 'Debug');
  assert.deepEqual(frameworks, []);
  assert.ok(window.state.evaluation.candidates.includes('ResolveAssemblyReferencesDesignTime'), window.state.evaluation.candidates.join());

  // Properties: TargetFramework is defined by Lib.csproj line 5; derived properties keep their unevaluated value;
  // global properties (design-time build) are listed with their kind.
  const property = name => inspection.properties.find(p => p.name === name);
  const targetFramework = property('TargetFramework');
  assert.equal(targetFramework.kind, 'project');
  assert.ok(same(targetFramework.location.file, lib) && targetFramework.location.line === 5, JSON.stringify(targetFramework));
  assert.match(targetFramework.value, /^net\d+\.0$/);
  assert.ok(inspection.properties.some(p => p.kind === 'imported' && p.unevaluated?.includes('$(') && p.value !== p.unevaluated), 'unevaluated values');
  assert.equal(property('DesignTimeBuild')?.kind, 'global');
  assert.equal(property('DesignTimeBuild')?.value, 'true');
  assert.ok(inspection.properties.some(p => p.kind === 'environment'), 'environment properties');
  // Items by type with metadata and location; targets with their dependencies.
  const compile = () => window.state.evaluation.inspection.items.filter(i => i.type === 'Compile').map(i => i.include);
  assert.deepEqual(compile(), ['Class1.cs']);
  assert.ok(inspection.items.some(i => i.type === 'PackageReference' || i.metadata.length), 'metadata');
  const check = inspection.targets.find(t => t.name === 'CheckSelection');
  assert.ok(check && check.after === 'Build' && same(check.location.file, lib) && check.tasks.includes('WriteLinesToFile'), JSON.stringify(check));
  assert.ok(inspection.targets.find(t => t.name === 'Build')?.dependsOn, 'DependsOnTargets');
  assert.ok(inspection.imports.some(i => i.sdk === 'Microsoft.NET.Sdk'), 'imports');
  assert.ok(inspection.definitions.length > 0, 'item definitions');

  // The page: search a property and show its details, item types, targets and imports.
  await click(window, 'tab-properties');
  await change(window, 'filter', 'TargetFramework');
  await click(window, 'property-TargetFramework');
  assert.ok(window.text.includes('Lib.csproj(5)'), 'defining file:line rendered');
  await click(window, 'property-location-TargetFramework');
  await until(() => same(vscode.window.activeTextEditor?.document.uri.fsPath, lib) && vscode.window.activeTextEditor.selection.active.line === 4,
    'Lib.csproj opened at line 5');
  await change(window, 'filter', '');
  // Keyboard: the arrow keys, Home and End move along the tabs (a single Tab stop); Space and Enter select an entry.
  await press(window, 'tab-properties', 'ArrowRight');
  assert.equal(window.focused, 'tab-items', 'ArrowRight focuses the next tab');
  assert.ok(window.text.includes('Class1.cs'), 'Items tab shown with Compile selected');
  assert.ok(inspection.items.some(i => i.type === 'ProjectCapability'), 'ProjectCapability items');
  await press(window, 'type-ProjectCapability', ' ');
  assert.equal(window.focused, 'type-ProjectCapability', 'focus kept on the selected entry');
  assert.ok(!window.text.includes('Class1.cs'), 'Space selects the item type');
  await press(window, 'type-Compile', 'Enter');
  assert.ok(window.text.includes('Class1.cs'), 'Enter selects the item type');
  await press(window, 'tab-items', 'End');
  assert.equal(window.focused, 'tab-build', 'End focuses the last tab');
  await press(window, 'tab-build', 'ArrowRight');
  assert.equal(window.focused, 'tab-properties', 'ArrowRight wraps to the first tab');
  await click(window, 'tab-items');
  await click(window, 'type-Compile');
  assert.ok(window.text.includes('Class1.cs'));
  await click(window, 'tab-targets');
  await change(window, 'filter', 'CheckSelection');
  await click(window, 'target-row-CheckSelection');
  assert.ok(window.text.includes('WriteLinesToFile'), 'target details');
  await change(window, 'filter', '');
  await click(window, 'tab-imports');
  await click(window, 'tab-definitions');

  // Another solution configuration: Release is evaluated with its own properties (Optimize), then back to Debug.
  await change(window, 'configuration', 'Release');
  await evaluated('Release evaluated', e => e.configuration.configurationName === 'Release');
  assert.equal(window.state.evaluation.inspection.properties.find(p => p.name === 'Optimize')?.value, 'true');
  assert.equal(window.state.evaluation.inspection.properties.find(p => p.name === 'Configuration')?.value, 'Release');
  await change(window, 'configuration', 'Debug');
  await evaluated('Debug evaluated', e => e.configuration.configurationName === 'Debug');
  assert.deepEqual(compile(), ['Class1.cs']);
  inspection = window.state.evaluation.inspection;

  // Run Design-Time Build: the default design-time targets plus one custom target.
  await click(window, 'tab-build');
  await click(window, 'run-ResolveAssemblyReferencesDesignTime');
  await click(window, 'run-ResolveAssemblyReferencesDesignTime');
  await change(window, 'custom-targets', 'GetTargetPath');
  await click(window, 'run');
  const build = window.state.build;
  assert.equal(window.state.buildFailure, null);
  assert.ok(build && build.succeeded, JSON.stringify(build && { ...build, targets: undefined, executed: undefined }));
  assert.deepEqual(Object.fromEntries(build.globals.filter(([n]) => ['DesignTimeBuild', 'BuildingProject', 'SkipCompilerExecution'].includes(n))),
    { DesignTimeBuild: 'true', BuildingProject: 'false', SkipCompilerExecution: 'true' });
  const requested = build.targets.map(t => t.name);
  assert.ok(requested.includes('ResolveAssemblyReferencesDesignTime') && requested.includes('GetTargetPath'), requested.join());
  assert.ok(build.targets.every(t => t.ran && !t.failed), JSON.stringify(build.targets.map(t => [t.name, t.ran, t.failed])));
  const references = build.targets.find(t => t.name === 'ResolveAssemblyReferencesDesignTime');
  assert.ok(references.outputCount > 10 && references.outputs.some(o => /System\.Runtime\.dll$/i.test(o.include)), `${references.outputCount} outputs`);
  assert.ok(build.executed.some(t => t.name === 'ResolveAssemblyReferences'), 'executed targets');
  await click(window, 'result-GetTargetPath');
  assert.ok(window.text.includes('Lib.dll'), 'outputs of GetTargetPath');
  // Its binary log opens in the structured log viewer.
  await click(window, 'open-log');
  const logKey = `editor:ms.binlog:${build.log.toLowerCase()}`;
  let log;
  await until(() => (log = Window.all.get(logKey)), 'design-time log opened');
  await until(async () => { await log.idle(); return log.state?.summary; }, 'design-time log read');
  assert.equal(log.state.summary.succeeded, true);
  log.close();

  await click(window, 'close');
  assert.ok(window.closed, 'Close closes the window');
};
