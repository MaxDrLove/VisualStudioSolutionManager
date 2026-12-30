// Interactive managers built on quick picks: Configuration Manager, project dependencies and build order,
// project/file property pages (.NET and C++), assembly/framework/COM references, NuGet, vcpkg, dotnet new
// templates, the detected tools report and the solution reference analysis.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { check } from './core/Cli';
import {
  addPackage, addPort, compareVersions, createManifest, findVcpkg, listPackages, packageVersions, portName, readManifest, removePackage, removePort, searchPackages, searchPorts
} from './core/Packages';
import {
  buildOrder, comLibraries, Configuration, configurationTable, evaluateProject, evaluateProperties, projectChoices, toolReport
} from './core/SolutionParser';
import { identifier, installedTemplatePackages, installTemplatePackage, uninstallTemplatePackage } from './core/Templates';
import { configurationLabel, isUnloaded, same, SolutionExplorer, SolutionNode } from './views/SolutionExplorer';
import { applyEdit, askName, checkSaved, confirm, currentSolution, errorText, need, register } from './ui';

type Item<T = Record<string, unknown>> = vscode.QuickPickItem & T;
const separator = (label: string): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });
const bool = ['true', 'false'];

/** One entry of the project property pages, grouped by page like Visual Studio. */
interface PropertyDefinition {
  /** Property page name (Visual Studio wording). */
  group: string;
  /** MSBuild property name, or item definition metadata name when `kind` is set. */
  name: string;
  label: string;
  /** Suggested values; the user can still type any other value. */
  values?: string[];
  /** Item definition group (C++ tools: compiler, linker, librarian) that holds the metadata. */
  kind?: 'ClCompile' | 'Link' | 'Lib';
  /** Written without a configuration condition, whatever the selected configuration. */
  global?: boolean;
}

const dotnetProperties: PropertyDefinition[] = [
  { group: 'Application', name: 'AssemblyName', label: 'Assembly name', global: true },
  { group: 'Application', name: 'RootNamespace', label: 'Default namespace', global: true },
  { group: 'Application', name: 'OutputType', label: 'Output type', values: ['Exe', 'WinExe', 'Library'], global: true },
  { group: 'Application', name: 'TargetFramework', label: 'Target framework', global: true,
    values: ['net11.0', 'net10.0', 'net9.0', 'net8.0', 'net10.0-windows', 'net8.0-windows', 'netstandard2.1', 'netstandard2.0', 'net481', 'net48', 'net472'] },
  { group: 'Application', name: 'TargetFrameworks', label: 'Target frameworks (multi-targeting)', global: true },
  { group: 'Application', name: 'StartupObject', label: 'Startup object' },
  { group: 'Application', name: 'ApplicationIcon', label: 'Icon' },
  { group: 'Application', name: 'Nullable', label: 'Nullable', values: ['enable', 'disable', 'warnings', 'annotations'] },
  { group: 'Application', name: 'ImplicitUsings', label: 'Implicit global usings', values: ['enable', 'disable'] },
  { group: 'Application', name: 'LangVersion', label: 'Language version', values: ['default', 'latest', 'latestMajor', 'preview', '14.0', '13.0', '12.0'] },
  { group: 'Application', name: 'UseWindowsForms', label: 'Windows Forms', values: bool },
  { group: 'Application', name: 'UseWPF', label: 'WPF', values: bool },
  { group: 'Build', name: 'DefineConstants', label: 'Conditional compilation symbols' },
  { group: 'Build', name: 'PlatformTarget', label: 'Platform target', values: ['AnyCPU', 'x86', 'x64', 'ARM64'] },
  { group: 'Build', name: 'Optimize', label: 'Optimize code', values: bool },
  { group: 'Build', name: 'DebugType', label: 'Debug symbols', values: ['portable', 'embedded', 'full', 'pdbonly', 'none'] },
  { group: 'Build', name: 'AllowUnsafeBlocks', label: 'Allow unsafe code', values: bool },
  { group: 'Build', name: 'WarningLevel', label: 'Warning level', values: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9999'] },
  { group: 'Build', name: 'TreatWarningsAsErrors', label: 'Treat warnings as errors', values: bool },
  { group: 'Build', name: 'NoWarn', label: 'Suppress specific warnings' },
  { group: 'Build', name: 'OutputPath', label: 'Output path' },
  { group: 'Build', name: 'GenerateDocumentationFile', label: 'XML documentation file', values: bool },
  { group: 'Build', name: 'Deterministic', label: 'Deterministic', values: bool },
  { group: 'Build', name: 'InvariantGlobalization', label: 'Invariant globalization', values: bool },
  { group: 'Code Analysis', name: 'EnableNETAnalyzers', label: 'Enable .NET analyzers', values: bool },
  { group: 'Code Analysis', name: 'AnalysisLevel', label: 'Analysis level', values: ['latest', 'latest-recommended', 'latest-all', 'latest-minimum', 'preview', 'none'] },
  { group: 'Package', name: 'PackageId', label: 'Package ID', global: true },
  { group: 'Package', name: 'Version', label: 'Version', global: true },
  { group: 'Package', name: 'Authors', label: 'Authors', global: true },
  { group: 'Package', name: 'Company', label: 'Company', global: true },
  { group: 'Package', name: 'Product', label: 'Product', global: true },
  { group: 'Package', name: 'Description', label: 'Description', global: true },
  { group: 'Package', name: 'Copyright', label: 'Copyright', global: true },
  { group: 'Package', name: 'PackageLicenseExpression', label: 'License expression (SPDX)', global: true },
  { group: 'Package', name: 'RepositoryUrl', label: 'Repository URL', global: true },
  { group: 'Package', name: 'PackageTags', label: 'Tags', global: true },
  { group: 'Package', name: 'IsPackable', label: 'Packable', values: bool, global: true },
  { group: 'Package', name: 'GeneratePackageOnBuild', label: 'Generate NuGet package on build', values: bool },
  { group: 'Publish', name: 'RuntimeIdentifier', label: 'Target runtime',
    values: ['win-x64', 'win-x86', 'win-arm64', 'linux-x64', 'linux-arm64', 'osx-x64', 'osx-arm64'] },
  { group: 'Publish', name: 'SelfContained', label: 'Self-contained', values: bool },
  { group: 'Publish', name: 'PublishSingleFile', label: 'Produce single file', values: bool },
  { group: 'Publish', name: 'PublishTrimmed', label: 'Trim unused code', values: bool },
  { group: 'Publish', name: 'PublishReadyToRun', label: 'ReadyToRun', values: bool },
  { group: 'Publish', name: 'PublishAot', label: 'Publish native AOT', values: bool },
  { group: 'Signing', name: 'SignAssembly', label: 'Sign the assembly', values: bool, global: true },
  { group: 'Signing', name: 'AssemblyOriginatorKeyFile', label: 'Strong name key file', global: true }
];

const cppProperties: PropertyDefinition[] = [
  { group: 'General', name: 'ConfigurationType', label: 'Configuration Type', values: ['Application', 'DynamicLibrary', 'StaticLibrary', 'Makefile', 'Utility'] },
  { group: 'General', name: 'PlatformToolset', label: 'Platform Toolset', values: ['v145', 'v143', 'v142', 'v141', 'ClangCL'] },
  { group: 'General', name: 'WindowsTargetPlatformVersion', label: 'Windows SDK Version', values: ['10.0'], global: true },
  { group: 'General', name: 'CharacterSet', label: 'Character Set', values: ['Unicode', 'MultiByte', 'NotSet'] },
  { group: 'General', name: 'UseDebugLibraries', label: 'Use Debug Libraries', values: bool },
  { group: 'General', name: 'WholeProgramOptimization', label: 'Whole Program Optimization', values: bool },
  { group: 'General', name: 'OutDir', label: 'Output Directory' },
  { group: 'General', name: 'IntDir', label: 'Intermediate Directory' },
  { group: 'General', name: 'TargetName', label: 'Target Name' },
  { group: 'General', name: 'TargetExt', label: 'Target File Extension' },
  { group: 'General', name: 'LinkIncremental', label: 'Enable Incremental Linking', values: bool },
  { group: 'General', name: 'EnableASAN', label: 'Enable Address Sanitizer', values: bool },
  { group: 'Debugging', name: 'LocalDebuggerCommand', label: 'Command' },
  { group: 'Debugging', name: 'LocalDebuggerCommandArguments', label: 'Command Arguments' },
  { group: 'Debugging', name: 'LocalDebuggerWorkingDirectory', label: 'Working Directory' },
  { group: 'Debugging', name: 'LocalDebuggerEnvironment', label: 'Environment' },
  { group: 'VC++ Directories', name: 'IncludePath', label: 'Include Directories' },
  { group: 'VC++ Directories', name: 'ExternalIncludePath', label: 'External Include Directories' },
  { group: 'VC++ Directories', name: 'LibraryPath', label: 'Library Directories' },
  { group: 'vcpkg', name: 'VcpkgEnableManifest', label: 'Use Vcpkg Manifest', values: bool },
  { group: 'vcpkg', name: 'VcpkgTriplet', label: 'Triplet', values: ['x64-windows', 'x86-windows', 'arm64-windows', 'x64-windows-static', 'x86-windows-static'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'AdditionalIncludeDirectories', label: 'Additional Include Directories' },
  { group: 'C/C++', kind: 'ClCompile', name: 'PreprocessorDefinitions', label: 'Preprocessor Definitions' },
  { group: 'C/C++', kind: 'ClCompile', name: 'LanguageStandard', label: 'C++ Language Standard', values: ['stdcpp14', 'stdcpp17', 'stdcpp20', 'stdcpplatest'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'LanguageStandard_C', label: 'C Language Standard', values: ['stdc11', 'stdc17', 'stdclatest'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'WarningLevel', label: 'Warning Level',
    values: ['TurnOffAllWarnings', 'Level1', 'Level2', 'Level3', 'Level4', 'EnableAllWarnings'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'TreatWarningAsError', label: 'Treat Warnings As Errors', values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'SDLCheck', label: 'SDL checks', values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'ConformanceMode', label: 'Conformance mode', values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'Optimization', label: 'Optimization', values: ['Disabled', 'MinSpace', 'MaxSpeed', 'Full'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'RuntimeLibrary', label: 'Runtime Library',
    values: ['MultiThreaded', 'MultiThreadedDebug', 'MultiThreadedDLL', 'MultiThreadedDebugDLL'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'PrecompiledHeader', label: 'Precompiled Header', values: ['NotUsing', 'Use', 'Create'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'PrecompiledHeaderFile', label: 'Precompiled Header File' },
  { group: 'C/C++', kind: 'ClCompile', name: 'MultiProcessorCompilation', label: 'Multi-processor Compilation', values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'DebugInformationFormat', label: 'Debug Information Format',
    values: ['None', 'OldStyle', 'ProgramDatabase', 'EditAndContinue'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'FunctionLevelLinking', label: 'Enable Function-Level Linking', values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'IntrinsicFunctions', label: 'Enable Intrinsic Functions', values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'AdditionalOptions', label: 'Additional Options' },
  { group: 'Linker', kind: 'Link', name: 'SubSystem', label: 'SubSystem', values: ['Console', 'Windows', 'Native'] },
  { group: 'Linker', kind: 'Link', name: 'AdditionalDependencies', label: 'Additional Dependencies' },
  { group: 'Linker', kind: 'Link', name: 'AdditionalLibraryDirectories', label: 'Additional Library Directories' },
  { group: 'Linker', kind: 'Link', name: 'GenerateDebugInformation', label: 'Generate Debug Info',
    values: ['true', 'false', 'DebugFastLink', 'DebugFull'] },
  { group: 'Linker', kind: 'Link', name: 'EnableCOMDATFolding', label: 'Enable COMDAT Folding', values: bool },
  { group: 'Linker', kind: 'Link', name: 'OptimizeReferences', label: 'Optimize References', values: bool },
  { group: 'Linker', kind: 'Link', name: 'AdditionalOptions', label: 'Additional Options' },
  { group: 'Librarian', kind: 'Lib', name: 'AdditionalDependencies', label: 'Additional Dependencies' },
  { group: 'Librarian', kind: 'Lib', name: 'AdditionalLibraryDirectories', label: 'Additional Library Directories' },
  { group: 'Librarian', kind: 'Lib', name: 'AdditionalOptions', label: 'Additional Options' }
];

// Build Action choices offered in the file properties, per project language.
const itemTypes = {
  dotnet: ['Compile', 'None', 'Content', 'EmbeddedResource', 'Resource', 'Page', 'ApplicationDefinition', 'AdditionalFiles'],
  cpp: ['ClCompile', 'ClInclude', 'None', 'ResourceCompile', 'CustomBuild', 'Natvis', 'Image', 'Text', 'Midl', 'MASM', 'CopyFileToFolders', 'Font', 'Xml', 'Manifest']
};
// Display names of CopyToOutputDirectory/CopyToPublishDirectory values; an absent value means "Never".
const copyLabels: Record<string, string> = { '': 'Do not copy', Never: 'Do not copy', PreserveNewest: 'Copy if newer', Always: 'Copy always' };

/**
 * Asks for a property value: a list of suggested values (when known) or free text.
 * Resolves to `{ value: undefined }` to remove the local definition, or `undefined` when cancelled.
 */
async function pickValue(title: string, current: string, values?: string[]): Promise<{ value: string | undefined } | undefined> {
  if (values?.length) {
    const choice = await vscode.window.showQuickPick<Item<{ value?: string; other?: boolean }>>([
      ...values.map(value => ({ label: value, value, description: value === current ? 'Current' : '' })),
      { label: '$(edit) Other value...', other: true },
      { label: '$(discard) <inherit from parent or project defaults>', value: undefined }
    ], { title });
    if (!choice) return undefined;
    if (!choice.other) return { value: choice.value };
  }
  const text = await vscode.window.showInputBox({ title, value: current, prompt: 'Leave empty to remove the local definition and inherit the value.' });
  return text === undefined ? undefined : { value: text.trim() || undefined };
}

/** Renders the tools report (nested objects and arrays) as a Markdown bullet list. */
function markdown(value: unknown, depth = 0): string {
  const indent = '  '.repeat(depth);
  if (value === null || value === undefined || value === '') return `${indent}- _not detected_\n`;
  if (Array.isArray(value)) return value.length ? value.map(entry =>
    typeof entry === 'object' && entry ? `${indent}-\n${markdown(entry, depth + 1)}` : `${indent}- ${String(entry)}\n`).join('') : `${indent}- _none_\n`;
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>).map(([key, entry]) =>
    typeof entry === 'object' && entry !== null ? `${indent}- **${key}**\n${markdown(entry, depth + 1)}` : `${indent}- **${key}**: ${entry === '' || entry === null ? '_not detected_' : String(entry)}\n`).join('');
  return `${indent}- ${String(value)}\n`;
}

export function registerManagers(context: vscode.ExtensionContext, explorer: SolutionExplorer): void {
  const r = (name: string, handler: Parameters<typeof register>[3], exclusive = true) => register(context, explorer, name, handler, exclusive);
  const output = vscode.window.createOutputChannel('Dr.Love — Packages');
  const analysis = vscode.languages.createDiagnosticCollection('drlove-analysis');
  context.subscriptions.push(output, analysis);

  // Runs a dotnet CLI package operation on a trusted project and logs its output to the Packages channel.
  const cli = async (project: string, title: string, work: () => Promise<string>) => {
    if (!await explorer.approve(project)) return false;
    checkSaved([project]);
    const text = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, work);
    output.appendLine(`> ${title}`);
    output.appendLine(text.trim());
    explorer.refresh();
    return true;
  };

  // ===== Configuration Manager =====
  // Loops on the main quick pick so several changes can be made in a row, like the Visual Studio dialog.
  r('configurationManager', async node => {
    const solution = await currentSolution(explorer, node);
    for (;;) {
      const settings = explorer.settings(solution);
      const info = await explorer.info(solution);
      const table = await configurationTable(solution, settings);
      const active = settings.active ?? info.active;
      const key = configurationLabel(active);
      type Choice = Item<{ action?: string; project?: typeof table.projects[number] }>;
      const items: Choice[] = [
        { label: `$(gear) Active solution configuration: ${key}`, action: 'active' },
        separator(`Project contexts for ${key}`),
        ...table.projects.map(project => {
          const row = project.rows.find(r => configurationLabel(r.solution) === key);
          return {
            label: `$(project) ${project.name}`, project,
            description: row ? configurationLabel(row.project) : 'not mapped',
            detail: row ? `${row.build ? '$(check) Build' : '$(close) Do not build'}${row.deploy ? ' · $(rocket) Deploy' : ''}` : ''
          };
        }),
        separator('Solution configurations and platforms'),
        { label: '$(add) New configuration...', action: 'addConfiguration', description: info.buildTypes.join(', ') },
        { label: '$(edit) Rename configuration...', action: 'renameConfiguration' },
        { label: '$(trash) Remove configuration...', action: 'removeConfiguration' },
        { label: '$(add) New platform...', action: 'addPlatform', description: info.platforms.join(', ') },
        { label: '$(edit) Rename platform...', action: 'renamePlatform' },
        { label: '$(trash) Remove platform...', action: 'removePlatform' }
      ];
      const choice = await vscode.window.showQuickPick(items, { title: `Configuration Manager — ${path.basename(solution)}` });
      if (!choice) return;
      try {
        if (choice.action === 'active') {
          const picked = await vscode.window.showQuickPick(info.buildTypes.flatMap(configurationName => info.platforms.map(platform => ({
            label: configurationLabel({ configurationName, platform }), value: { configurationName, platform }
          }))), { title: 'Active solution configuration' });
          if (picked) await explorer.configure(solution, { ...settings, active: picked.value });
        } else if (choice.project) {
          // Project context row: change the mapped project configuration or the Build/Deploy flags.
          const project = choice.project;
          const row = project.rows.find(r => configurationLabel(r.solution) === key);
          if (!row) continue;
          const action = await vscode.window.showQuickPick<Item<{ action: string }>>([
            { label: `Project configuration: ${configurationLabel(row.project)}`, action: 'mapping' },
            { label: row.build ? '$(close) Do not build in this configuration' : '$(check) Build in this configuration', action: 'build' },
            { label: row.deploy ? '$(close) Do not deploy' : '$(rocket) Deploy', action: 'deploy' }
          ], { title: `${project.name} — ${key}` });
          if (!action) continue;
          const edit = { action: 'setProjectConfiguration', project: project.path, scope: active } as Parameters<typeof applyEdit>[2];
          if (action.action === 'mapping') {
            if (!await explorer.approve(project.path)) continue;
            const { choices } = await projectChoices(solution, project.path, settings);
            const mapping = await vscode.window.showQuickPick(choices.map(value => ({ label: configurationLabel(value), value })),
              { title: `${project.name} — project configuration for ${key}` });
            if (!mapping) continue;
            edit.mapping = mapping.value;
          } else if (action.action === 'build') edit.flag = !row.build;
          else edit.deploy = !row.deploy;
          await applyEdit(explorer, solution, edit);
        } else if (choice.action === 'addConfiguration' || choice.action === 'addPlatform') {
          const platform = choice.action === 'addPlatform';
          const existing = platform ? info.platforms : info.buildTypes;
          let name: string | undefined;
          if (platform) {
            const known = ['x64', 'x86', 'ARM64', 'Any CPU', 'ARM'].filter(p => !existing.some(e => e.toLowerCase() === p.toLowerCase()));
            const picked = await vscode.window.showQuickPick([...known.map(label => ({ label })), { label: '$(edit) Other...' }], { title: 'New solution platform' });
            if (!picked) continue;
            name = picked.label.startsWith('$(') ? await askName('Platform name') : picked.label;
          } else name = await askName('New configuration name', 'Test');
          if (!name) continue;
          const source = await vscode.window.showQuickPick([{ label: '<Empty>', value: undefined as string | undefined },
            ...existing.map(value => ({ label: value, value: value as string | undefined }))], { title: 'Copy settings from' });
          if (!source) continue;
          const create = await vscode.window.showQuickPick([
            { label: 'Yes', description: 'Also adds the value to <Configurations>/<Platforms> in .NET SDK projects', value: true },
            { label: 'No', description: 'Projects will use the closest matching configuration', value: false }
          ], { title: platform ? 'Create new project platforms?' : 'Create new project configurations?' });
          if (!create) continue;
          await applyEdit(explorer, solution, { action: choice.action, name, source: source.value, flag: create.value }, [], { allProjects: true });
        } else if (choice.action?.startsWith('rename') || choice.action?.startsWith('remove')) {
          const platform = choice.action.endsWith('Platform');
          const existing = platform ? info.platforms : info.buildTypes;
          const picked = await vscode.window.showQuickPick(existing, { title: platform ? 'Platform' : 'Configuration' });
          if (!picked) continue;
          if (choice.action.startsWith('rename')) {
            const name = await askName('New name', picked);
            if (!name || name === picked) continue;
            await applyEdit(explorer, solution, { action: choice.action, source: picked, name });
            // Keep the stored active configuration pointing at the renamed value.
            const current = (platform ? active.platform : active.configurationName) === picked;
            if (current && settings.active) await explorer.configure(solution, {
              ...settings, active: platform ? { ...settings.active, platform: name } : { ...settings.active, configurationName: name }
            });
          } else {
            if (existing.length < 2) throw new Error('The solution must keep at least one value.');
            if (!await confirm(`Remove "${picked}" from the solution?`, 'Project configurations are not changed.', 'Remove')) continue;
            await applyEdit(explorer, solution, { action: choice.action, name: picked });
            // The removed value can no longer be active: fall back to the solution default.
            if ((platform ? active.platform : active.configurationName) === picked && settings.active)
              await explorer.configure(solution, { ...settings, active: undefined });
          }
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  // ===== Dependencies and build order =====
  r('projectDependencies', async node => {
    const solution = await currentSolution(explorer, node);
    const info = await explorer.info(solution);
    let project = node?.kind === 'project' || node?.kind === 'unloaded' ? info.projects.find(p => same(p.path, node.project!.path)) : undefined;
    if (!project) {
      const picked = await vscode.window.showQuickPick(info.projects.map(p => ({ label: p.name, description: p.path, project: p })),
        { title: 'Project Dependencies' });
      if (!picked) return;
      project = picked.project;
    }
    // Project references always build first; show them so the user knows the dependency is implicit.
    const evaluation = project.exists && project.supported && await explorer.approve(project.path)
      ? await explorer.evaluation(solution, project.path).catch(() => undefined) : undefined;
    const references = (evaluation?.references ?? []).filter(r => r.kind === 'ProjectReference').map(r => r.path ?? '');
    const picked = await vscode.window.showQuickPick(info.projects.filter(p => !same(p.path, project!.path)).map(p => ({
      label: p.name, description: references.some(r => same(r, p.path)) ? 'project reference (always built first)' : p.path,
      path: p.path, picked: project!.dependencies.some(d => same(d, p.path))
    })), { title: `${project.name} depends on...`, canPickMany: true });
    if (!picked) return;
    await applyEdit(explorer, solution, { action: 'setDependencies', project: project.path, projects: picked.map(p => p.path) });
  });

  r('buildOrder', async node => {
    const solution = await currentSolution(explorer, node);
    const order = await buildOrder(solution, explorer.settings(solution));
    const picked = await vscode.window.showQuickPick(order.map((entry, index) => ({
      label: `${index + 1}. ${entry.name}`, description: entry.dependencies.length ? `after ${entry.dependencies.map(d => path.basename(d, path.extname(d))).join(', ')}` : '',
      detail: entry.path, path: entry.path
    })), { title: `Project Build Order — ${path.basename(solution)}` });
    if (picked) await vscode.window.showTextDocument(vscode.Uri.file(picked.path));
  });

  // ===== Project properties =====
  // Property pages: values are evaluated by MSBuild for the selected configuration (C++ starts on the
  // active one, .NET on "All Configurations") and written back through the core editor.
  r('projectProperties', async node => {
    const target = need(node, 'project');
    const solution = target.solution;
    const project = target.project!.path;
    if (!await explorer.approve(project)) return;
    const settings = explorer.settings(solution);
    const base = await projectChoices(solution, project, settings);
    if (base.engine === 'folder') throw new Error('This project type is read-only.');
    const cpp = base.language === 'cpp';
    const current = await explorer.evaluation(solution, project);
    let scope: Configuration | undefined = cpp ? { configurationName: current.configuration, platform: current.platform } : undefined;
    for (;;) {
      const all = cpp ? cppProperties : dotnetProperties;
      const extra = all.filter(d => !d.kind).map(d => d.name);
      const evaluation = await evaluateProperties(solution, project, settings, extra, scope);
      const type = evaluation.properties.ConfigurationType;
      // Static libraries use the Librarian page instead of the Linker page.
      const definitions = all.filter(d => d.kind !== (type === 'StaticLibrary' ? 'Link' : 'Lib'));
      const value = (d: PropertyDefinition) => (d.kind ? evaluation.definitions[d.kind]?.[d.name] : evaluation.properties[d.name]) ?? '';
      type Choice = Item<{ action?: string; definition?: PropertyDefinition }>;
      const items: Choice[] = [
        { label: `$(filter) Configuration: ${scope ? configurationLabel(scope) : 'All Configurations'}`, action: 'scope',
          description: `values evaluated for ${evaluation.configuration} | ${evaluation.platform}` },
        { label: '$(go-to-file) Edit Project File', action: 'open' }
      ];
      let group = '';
      for (const definition of definitions) {
        if (definition.group !== group) items.push(separator(group = definition.group));
        items.push({ label: definition.label, description: value(definition) || '(empty)', detail: definition.kind ? `${definition.kind}.${definition.name}` : definition.name, definition });
      }
      items.push(separator('Other'), { label: '$(add) Other MSBuild property...', action: 'custom' });
      const choice = await vscode.window.showQuickPick(items, { title: `Properties — ${target.name}`, matchOnDescription: true, matchOnDetail: true });
      if (!choice) return;
      try {
        if (choice.action === 'open') {
          await vscode.window.showTextDocument(vscode.Uri.file(project));
          return;
        }
        if (choice.action === 'scope') {
          const picked = await vscode.window.showQuickPick([{ label: 'All Configurations', value: undefined as Configuration | undefined },
            ...base.choices.map(value => ({ label: configurationLabel(value), value: value as Configuration | undefined }))], { title: 'Configuration to edit' });
          if (picked) scope = picked.value;
          continue;
        }
        let definition = choice.definition;
        if (choice.action === 'custom') {
          const name = await vscode.window.showInputBox({ title: 'MSBuild property name',
            validateInput: text => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(text) ? undefined : 'Invalid property name.' });
          if (!name) continue;
          // Evaluate the custom property so the input box starts from its current value.
          const evaluated = await evaluateProperties(solution, project, settings, [name], scope);
          definition = { group: 'Other', name, label: name };
          evaluation.properties[name] = evaluated.properties[name] ?? '';
        }
        if (!definition) continue;
        const effectiveScope = definition.global ? undefined : scope;
        const picked = await pickValue(`${definition.label} — ${effectiveScope ? configurationLabel(effectiveScope) : 'All Configurations'}`,
          value(definition) || (evaluation.properties[definition.name] ?? ''), definition.values);
        if (!picked) continue;
        await applyEdit(explorer, solution, {
          action: 'setProperty', project, property: definition.name, value: picked.value, scope: effectiveScope, kind: definition.kind
        });
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  // ===== File properties =====
  // C++ files expose a per-configuration "Excluded From Build"; .NET files expose the copy/generator metadata.
  r('fileProperties', async node => {
    const target = need(node, 'file');
    const solution = target.solution;
    const project = target.project!.path;
    const file = target.file!;
    for (;;) {
      const evaluation = await evaluateProject(solution, project, explorer.settings(solution));
      const entries = evaluation.files.filter(f => same(f.path, file));
      if (!entries.length) throw new Error('This file is no longer part of the project.');
      const item = entries[0];
      const cpp = evaluation.language === 'cpp';
      const metadata = item.metadata;
      const excluded = metadata.ExcludedFromBuild?.toLowerCase() === 'true';
      const scope = { configurationName: evaluation.configuration, platform: evaluation.platform };
      type Choice = Item<{ action?: string }>;
      // The text before ': ' in each label doubles as the title of the editor opened for that entry.
      const items: Choice[] = [
        { label: `Build Action: ${entries.map(e => e.kind).join(', ')}`, action: 'type' },
        ...cpp ? [{ label: `Excluded From Build (${configurationLabel(scope)}): ${excluded ? 'Yes' : 'No'}`, action: 'exclude' }] : [
          { label: `Copy to Output Directory: ${copyLabels[metadata.CopyToOutputDirectory ?? ''] ?? metadata.CopyToOutputDirectory}`, action: 'CopyToOutputDirectory' },
          { label: `Copy to Publish Directory: ${copyLabels[metadata.CopyToPublishDirectory ?? ''] ?? metadata.CopyToPublishDirectory}`, action: 'CopyToPublishDirectory' },
          { label: `Custom Tool: ${metadata.Generator || '(none)'}`, action: 'Generator' }
        ],
        { label: `Depends Upon: ${metadata.DependentUpon || '(none)'}`, action: 'DependentUpon' },
        separator('Information'),
        { label: '$(copy) Full Path', description: file, action: 'copy' },
        { label: '$(link) Link', description: item.link ? item.logicalPath : 'no', action: 'none' }
      ];
      const choice = await vscode.window.showQuickPick(items, { title: `Properties — ${path.basename(file)}` });
      if (!choice) return;
      try {
        switch (choice.action) {
          case 'copy':
            await vscode.env.clipboard.writeText(file);
            break;
          case 'type': {
            const types = cpp ? itemTypes.cpp : itemTypes.dotnet;
            const picked = await vscode.window.showQuickPick(types.map(label => ({ label, description: entries.some(e => e.kind === label) ? 'Current' : '' })),
              { title: 'Build Action' });
            if (picked) await applyEdit(explorer, solution, { action: 'setItemType', project, files: [file], item: picked.label });
            break;
          }
          case 'exclude':
            await applyEdit(explorer, solution, { action: 'excludeFromConfiguration', project, files: [file], scope, flag: !excluded });
            break;
          case 'CopyToOutputDirectory':
          case 'CopyToPublishDirectory': {
            const picked = await vscode.window.showQuickPick([
              { label: 'Do not copy', value: undefined as string | undefined }, { label: 'Copy if newer', value: 'PreserveNewest' },
              { label: 'Copy always', value: 'Always' }
            ], { title: choice.label.split(': ')[0] });
            if (picked) await applyEdit(explorer, solution, { action: 'setMetadata', project, files: [file], metadata: choice.action, value: picked.value });
            break;
          }
          case 'Generator':
          case 'DependentUpon': {
            const value = await vscode.window.showInputBox({ title: choice.label.split(': ')[0], value: metadata[choice.action] ?? '',
              prompt: 'Leave empty to remove.' });
            if (value !== undefined)
              await applyEdit(explorer, solution, { action: 'setMetadata', project, files: [file], metadata: choice.action, value: value.trim() || undefined });
            break;
          }
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  // ===== Other references =====
  r('addAssemblyReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    const project = target.project!.path;
    const mode = await vscode.window.showQuickPick([
      { label: '$(folder-opened) Browse...', description: 'Local assembly (.dll, .exe, .winmd)', browse: true },
      { label: '$(symbol-namespace) Framework assembly...', description: 'By name, for example System.Windows.Forms', browse: false }
    ], { title: 'Add Assembly Reference' });
    if (!mode) return;
    if (mode.browse) {
      const files = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { Assemblies: ['dll', 'exe', 'winmd'] }, openLabel: 'Add Reference' });
      for (const file of files ?? []) await applyEdit(explorer, target.solution, { action: 'addAssemblyReference', project, file: file.fsPath });
    } else {
      const name = await vscode.window.showInputBox({ title: 'Assembly name', placeHolder: 'System.Windows.Forms' });
      if (name?.trim()) await applyEdit(explorer, target.solution, { action: 'addAssemblyReference', project, name: name.trim() });
    }
  });

  r('addFrameworkReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    const picked = await vscode.window.showQuickPick([
      'Microsoft.AspNetCore.App', 'Microsoft.WindowsDesktop.App', 'Microsoft.WindowsDesktop.App.WPF', 'Microsoft.WindowsDesktop.App.WindowsForms', '$(edit) Other...'
    ], { title: 'Add Shared Framework Reference' });
    if (!picked) return;
    const name = picked.startsWith('$(') ? (await vscode.window.showInputBox({ title: 'Shared framework name' }))?.trim() : picked;
    if (name) await applyEdit(explorer, target.solution, { action: 'addFrameworkReference', project: target.project!.path, name });
  });

  // COM references are read from the registered type libraries (Windows registry) by the core.
  r('addComReference', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    if (target.language === 'cpp') throw new Error('In C++, use #import or the header files generated by MIDL.');
    const libraries = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading COM libraries...' },
      () => comLibraries(target.solution));
    if (!libraries.length) throw new Error('No registered COM type libraries found (Windows only).');
    const picked = await vscode.window.showQuickPick(libraries.map(library => ({
      label: library.name, description: `${library.version} · ${library.guid}`, library
    })), { title: 'Add COM Reference', matchOnDescription: true });
    if (!picked) return;
    const { library } = picked;
    await applyEdit(explorer, target.solution, {
      action: 'addComReference', project: target.project!.path, name: identifier(library.name), value: library.guid, metadata: library.version, kind: library.lcid
    });
  });

  // ===== NuGet =====
  // Typing " -pre" after the search term includes prerelease versions (search and version list).
  const choosePackage = async (cwd: string) => {
    const term = await vscode.window.showInputBox({ title: 'Search NuGet packages', placeHolder: 'Newtonsoft.Json' });
    if (!term?.trim()) return undefined;
    const prerelease = term.includes(' -pre');
    const results = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Searching for "${term}"...` },
      () => searchPackages(term.replace(' -pre', '').trim(), cwd, prerelease));
    if (!results.length) throw new Error('No packages found.');
    const picked = await vscode.window.showQuickPick(results.map(result => ({
      label: result.id, description: `${result.version}${result.downloads ? ` · ${result.downloads.toLocaleString('en-US')} downloads` : ''}`,
      detail: result.description, result
    })), { title: 'NuGet results', matchOnDetail: true });
    if (!picked) return undefined;
    const version = await chooseVersion(picked.result.id, cwd, prerelease, picked.result.version);
    return version && { id: picked.result.id, version };
  };
  // Versions are listed newest first; falls back to the known version when the feed returns nothing.
  const chooseVersion = async (id: string, cwd: string, prerelease: boolean, current?: string) => {
    const versions = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Loading versions of ${id}...` },
      () => packageVersions(id, cwd, prerelease));
    const picked = await vscode.window.showQuickPick((versions.length ? versions : current ? [current] : []).map((label, index) => ({
      label, description: index === 0 ? 'Latest' : label === current ? 'Current' : ''
    })), { title: `Version of ${id}` });
    return picked?.label;
  };

  r('manageNuGet', async node => {
    const target = need(node, 'project', 'dependencies', 'group', 'package');
    const project = target.project!.path;
    const solution = target.solution;
    if (target.language === 'cpp') throw new Error('For C++ projects, use the vcpkg manager.');
    const cwd = path.dirname(project);
    for (;;) {
      const evaluation = await explorer.evaluation(solution, project);
      const installed = evaluation.references.filter(r => r.kind === 'PackageReference' && !r.implicit);
      type Choice = Item<{ action?: string; id?: string; version?: string }>;
      const choice = await vscode.window.showQuickPick<Choice>([
        { label: '$(search) Browse...', action: 'browse', description: 'Add "-pre" to include prerelease versions' },
        { label: '$(arrow-up) Updates...', action: 'updates' },
        { label: '$(shield) Vulnerabilities...', action: 'vulnerable' },
        separator(`Installed (${installed.length})`),
        ...installed.map(r => ({ label: `$(package) ${r.name}`, description: r.version ?? '', id: r.name, version: r.version ?? undefined }))
      ], { title: `NuGet — ${target.project!.name}` });
      if (!choice) return;
      try {
        if (choice.action === 'browse') {
          const selected = await choosePackage(cwd);
          if (selected) await cli(project, `Installing ${selected.id} ${selected.version}...`, () => addPackage(project, selected.id, selected.version));
        } else if (choice.action === 'updates') {
          if (!await explorer.approve(project)) continue;
          const outdated = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking for updates...' },
            () => listPackages(project, { outdated: true }));
          const updates = outdated.filter(p => !p.transitive && p.latest && p.requested !== p.latest);
          if (!updates.length) {
            void vscode.window.showInformationMessage('All packages are up to date.');
            continue;
          }
          const picked = await vscode.window.showQuickPick(updates.map(p => ({
            label: p.id, description: `${p.requested ?? p.resolved} → ${p.latest}`, detail: p.framework, entry: p, picked: true
          })), { title: 'Update', canPickMany: true });
          for (const update of picked ?? [])
            await cli(project, `Updating ${update.entry.id} to ${update.entry.latest}...`, () => addPackage(project, update.entry.id, update.entry.latest));
        } else if (choice.action === 'vulnerable') {
          if (!await explorer.approve(project)) continue;
          const list = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Auditing vulnerabilities...' },
            () => listPackages(project, { vulnerable: true, transitive: true }));
          const vulnerable = list.filter(p => p.vulnerable);
          output.appendLine(`Vulnerabilities — ${project}`);
          for (const p of vulnerable) output.appendLine(`  ${p.transitive ? '(transitive) ' : ''}${p.id} ${p.resolved} [${p.framework}]`);
          output.show(true);
          void vscode.window.showInformationMessage(vulnerable.length ? `${vulnerable.length} vulnerable package(s). See the Dr.Love — Packages output for details.`
            : 'No known vulnerabilities.');
        } else if (choice.id) {
          const id = choice.id;
          const action = await vscode.window.showQuickPick([
            { label: '$(versions) Change version...', value: 'version' }, { label: '$(trash) Uninstall', value: 'remove' }
          ], { title: id });
          if (action?.value === 'version') {
            // A '-' in the installed version means a prerelease: list prerelease versions too.
            const version = await chooseVersion(id, cwd, /-/.test(choice.version ?? ''), choice.version);
            if (version) await cli(project, `Installing ${id} ${version}...`, () => addPackage(project, id, version));
          } else if (action?.value === 'remove' && await confirm(`Uninstall ${id}?`, project, 'Uninstall'))
            await cli(project, `Uninstalling ${id}...`, () => removePackage(project, id));
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  r('manageSolutionNuGet', async node => {
    const solution = await currentSolution(explorer, node);
    const info = await explorer.info(solution);
    const settings = explorer.settings(solution);
    const dotnet = info.projects.filter(p => p.exists && /\.(cs|vb|fs)proj$/i.test(p.path) && !isUnloaded(settings, p));
    const cwd = path.dirname(info.path);
    // Lists the packages of every loaded .NET project; projects that fail to list are skipped.
    const list = async (options: Parameters<typeof listPackages>[1], title: string) => {
      for (const project of dotnet) if (!await explorer.approve(project.path)) throw new Error('Operation cancelled.');
      return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, async () =>
        (await Promise.all(dotnet.map(p => listPackages(p.path, options).catch(() => [])))).flat());
    };
    for (;;) {
      const choice = await vscode.window.showQuickPick([
        { label: '$(search) Browse and install...', action: 'browse' },
        { label: '$(arrow-up) Updates...', action: 'updates' },
        { label: '$(merge) Consolidate versions...', action: 'consolidate' },
        { label: '$(shield) Vulnerabilities...', action: 'vulnerable' },
        { label: '$(list-tree) Package sources', action: 'sources' }
      ], { title: `NuGet for Solution — ${path.basename(solution)}` });
      if (!choice) return;
      try {
        if (choice.action === 'browse') {
          const selected = await choosePackage(cwd);
          if (!selected) continue;
          const projects = await vscode.window.showQuickPick(dotnet.map(p => ({ label: p.name, description: p.path, path: p.path })),
            { title: `Install ${selected.id} ${selected.version} into...`, canPickMany: true });
          for (const project of projects ?? [])
            await cli(project.path, `${selected.id} → ${project.label}...`, () => addPackage(project.path, selected.id, selected.version));
        } else if (choice.action === 'updates') {
          const updates = (await list({ outdated: true }, 'Checking for updates...')).filter(p => !p.transitive && p.latest && p.requested !== p.latest);
          if (!updates.length) {
            void vscode.window.showInformationMessage('All packages are up to date.');
            continue;
          }
          const picked = await vscode.window.showQuickPick(updates.map(p => ({
            label: p.id, description: `${path.basename(p.project)}: ${p.requested ?? p.resolved} → ${p.latest}`, entry: p, picked: true
          })), { title: 'Update', canPickMany: true });
          // A multi-targeted project lists the same package once per framework: update it only once.
          const done = new Set<string>();
          for (const { entry } of picked ?? []) {
            const key = `${entry.project}\0${entry.id}`.toLowerCase();
            if (done.has(key)) continue;
            done.add(key);
            await cli(entry.project, `${entry.id} ${entry.latest} → ${path.basename(entry.project)}...`, () => addPackage(entry.project, entry.id, entry.latest));
          }
        } else if (choice.action === 'consolidate') {
          // Packages referenced with different versions across projects; the user picks the common version.
          const packages = (await list({}, 'Reading packages...')).filter(p => !p.transitive);
          const byId = new Map<string, typeof packages>();
          for (const p of packages) byId.set(p.id.toLowerCase(), [...byId.get(p.id.toLowerCase()) ?? [], p]);
          const divergent = Array.from(byId.values()).filter(entries => new Set(entries.map(e => e.requested ?? e.resolved)).size > 1);
          if (!divergent.length) {
            void vscode.window.showInformationMessage('All versions are already consolidated.');
            continue;
          }
          const picked = await vscode.window.showQuickPick(divergent.map(entries => ({
            label: entries[0].id, description: Array.from(new Set(entries.map(e => e.requested ?? e.resolved))).join(', '), entries
          })), { title: 'Packages with multiple versions' });
          if (!picked) continue;
          const versions = Array.from(new Set(picked.entries.map(e => e.requested ?? e.resolved ?? ''))).filter(Boolean).sort(compareVersions).reverse();
          const version = await vscode.window.showQuickPick(versions, { title: `Common version for ${picked.label}` });
          if (!version) continue;
          for (const entry of picked.entries.filter(e => (e.requested ?? e.resolved) !== version))
            await cli(entry.project, `${entry.id} ${version} → ${path.basename(entry.project)}...`, () => addPackage(entry.project, entry.id, version));
        } else if (choice.action === 'vulnerable') {
          const vulnerable = (await list({ vulnerable: true, transitive: true }, 'Auditing vulnerabilities...')).filter(p => p.vulnerable);
          output.appendLine(`Vulnerabilities — ${solution}`);
          for (const p of vulnerable) output.appendLine(`  ${path.basename(p.project)}: ${p.transitive ? '(transitive) ' : ''}${p.id} ${p.resolved}`);
          output.show(true);
          void vscode.window.showInformationMessage(vulnerable.length ? `${vulnerable.length} vulnerable package(s).` : 'No known vulnerabilities.');
        } else if (choice.action === 'sources') {
          output.appendLine(await check('dotnet', ['nuget', 'list', 'source'], cwd, 60000));
          output.show(true);
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  // ===== vcpkg =====
  // Manifest mode only: ports are edited directly in vcpkg.json and installed by MSBuild at build time.
  r('manageVcpkg', async node => {
    const target = need(node, 'project', 'dependencies', 'group');
    if (target.language !== 'cpp') throw new Error('vcpkg applies to C++ projects only.');
    const solution = target.solution;
    const project = target.project!.path;
    const tool = findVcpkg();
    for (;;) {
      const evaluation = await explorer.evaluation(solution, project);
      const manifest = evaluation.vcpkg ?? path.join(path.dirname(project), 'vcpkg.json');
      const ports = fs.existsSync(manifest) ? (readManifest(manifest).dependencies ?? []).map(portName) : [];
      const enabled = evaluation.properties.VcpkgEnableManifest?.toLowerCase() === 'true';
      type Choice = Item<{ action?: string; port?: string }>;
      const choice = await vscode.window.showQuickPick<Choice>([
        { label: '$(add) Add port...', action: 'add', description: tool ? tool : 'vcpkg not detected: manual entry' },
        ...fs.existsSync(manifest) ? [{ label: '$(go-to-file) Open vcpkg.json', action: 'open', description: manifest }] : [],
        ...enabled ? [] : [{ label: '$(check) Enable manifest mode in the project', action: 'enable', description: 'VcpkgEnableManifest=true' }],
        separator(`Ports (${ports.length})`),
        ...ports.map(port => ({ label: `$(package) ${port}`, port }))
      ], { title: `vcpkg — ${target.project!.name}` });
      if (!choice) return;
      try {
        if (choice.action === 'open') await vscode.window.showTextDocument(vscode.Uri.file(manifest));
        else if (choice.action === 'enable')
          await applyEdit(explorer, solution, { action: 'setProperty', project, property: 'VcpkgEnableManifest', value: 'true' });
        else if (choice.action === 'add') {
          let port: string | undefined;
          if (!fs.existsSync(manifest)) {
            if (!await explorer.approve(project)) continue;
            await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Creating vcpkg manifest...' },
              () => createManifest(tool, path.dirname(manifest), path.basename(project, path.extname(project))));
          }
          // Without a vcpkg executable the port cannot be searched: the name is typed by hand.
          if (tool) {
            const term = await vscode.window.showInputBox({ title: 'Search vcpkg ports', placeHolder: 'fmt' });
            if (!term?.trim()) continue;
            const results = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `vcpkg search ${term}...` },
              () => searchPorts(tool, term.trim(), path.dirname(manifest)));
            const picked = await vscode.window.showQuickPick(results.map(r => ({ label: r.name, description: r.version, detail: r.description })),
              { title: 'vcpkg ports', matchOnDetail: true });
            port = picked?.label;
          } else {
            port = (await vscode.window.showInputBox({ title: 'vcpkg port name', placeHolder: 'fmt or fmt[feature]',
              prompt: 'vcpkg is not installed: the manifest will be updated and the port installed at build time.' }))?.trim();
          }
          if (!port) continue;
          checkSaved([manifest]);
          addPort(manifest, port, path.basename(project, path.extname(project)));
          explorer.refresh();
        } else if (choice.port && await confirm(`Remove port ${choice.port}?`, manifest, 'Remove')) {
          checkSaved([manifest]);
          removePort(manifest, choice.port);
          explorer.refresh();
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  // ===== Templates =====
  // Installs and uninstalls dotnet new template packages; works without an open solution.
  r('manageTemplates', async node => {
    const cwd = node?.solution ? path.dirname(node.solution) : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    for (;;) {
      const installed = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Reading templates...' },
        () => installedTemplatePackages(cwd));
      const choice = await vscode.window.showQuickPick<Item<{ id?: string; install?: boolean }>>([
        { label: '$(cloud-download) Install template package...', install: true, description: 'NuGet ID, folder or .nupkg file' },
        separator(`Installed (${installed.length})`),
        ...installed.map(id => ({ label: id, id }))
      ], { title: 'Project and Item Templates (dotnet new)' });
      if (!choice) return;
      try {
        if (choice.install) {
          const id = await vscode.window.showInputBox({ title: 'Template package', placeHolder: 'Microsoft.DotNet.Web.ProjectTemplates.9.0' });
          if (!id?.trim()) continue;
          output.appendLine(await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${id}...` },
            () => installTemplatePackage(id.trim(), cwd)));
        } else if (choice.id && await confirm(`Uninstall ${choice.id}?`, 'Templates from this package will no longer be offered.', 'Uninstall')) {
          output.appendLine(await uninstallTemplatePackage(choice.id, cwd));
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Dr.Love: ${errorText(error)}`);
      }
    }
  });

  // ===== Tools and analysis =====
  r('showTools', async node => {
    // Without an open solution, a placeholder path in the workspace still lets the core detect the tools.
    const solution = await currentSolution(explorer, node).catch(() => path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(), '_.slnx'));
    const report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Detecting SDKs and compilers...' },
      () => toolReport(solution));
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# Detected SDKs and Compilers\n\n${markdown(report)}` });
    await vscode.window.showTextDocument(document, { preview: true });
  });

  // Reports broken references (missing projects, references and files, unknown dependencies) in the
  // Problems panel, for the whole solution or only the selected project.
  r('analyze', async node => {
    const solution = await currentSolution(explorer, node);
    const settings = explorer.settings(solution);
    const info = await explorer.info(solution);
    const only = node?.project && node.kind !== 'solution' ? node.project.path : undefined;
    analysis.clear();
    let count = 0;
    // Project and solution files carry no position for these issues: anchor them on the first character.
    const add = (file: string, message: string, severity: vscode.DiagnosticSeverity) => {
      const uri = vscode.Uri.file(file);
      const entry = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), message, severity);
      entry.source = 'Dr.Love';
      analysis.set(uri, [...analysis.get(uri) ?? [], entry]);
      count++;
    };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Analyzing references...' }, async () => {
      for (const project of info.projects) {
        if (only && !same(project.path, only)) continue;
        if (!project.exists) {
          add(info.path, `Project not found: ${project.path}`, vscode.DiagnosticSeverity.Error);
          continue;
        }
        for (const dependency of project.dependencies)
          if (!info.projects.some(p => same(p.path, dependency))) add(info.path, `${project.name}: unknown solution dependency ${dependency}`, vscode.DiagnosticSeverity.Warning);
        // Unloaded, unsupported or untrusted projects are not evaluated.
        if (isUnloaded(settings, project) || !project.supported || !await explorer.approve(project.path)) continue;
        try {
          const evaluation = await evaluateProject(solution, project.path, settings);
          for (const issue of evaluation.issues)
            add(issue.file ?? project.path, issue.message, issue.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
          for (const reference of evaluation.references.filter(r => !r.exists && r.kind !== 'PackageReference'))
            add(project.path, `Reference not found (${reference.kind}): ${reference.path ?? reference.name}`, vscode.DiagnosticSeverity.Warning);
          for (const reference of evaluation.references.filter(r => r.kind === 'ProjectReference' && r.path && !info.projects.some(p => same(p.path, r.path!))))
            add(project.path, `Referenced project is not in the solution: ${reference.path}`, vscode.DiagnosticSeverity.Warning);
          for (const file of evaluation.files.filter(f => !f.exists && f.kind !== 'Folder'))
            add(project.path, `File not found (${file.kind}): ${file.path}`, vscode.DiagnosticSeverity.Warning);
        } catch (error) {
          add(project.path, `Evaluation failed: ${errorText(error)}`, vscode.DiagnosticSeverity.Error);
        }
      }
    });
    if (count) await vscode.commands.executeCommand('workbench.actions.view.problems');
    void vscode.window.showInformationMessage(count ? `Analysis complete: ${count} problem(s) in the Problems panel.` : 'Analysis complete: no problems found.');
  });
}
