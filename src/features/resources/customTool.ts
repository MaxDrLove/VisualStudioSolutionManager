// Run Custom Tool (Visual Studio: context menu of the project items whose Custom Tool property is set) and Transform All
// T4 Templates (Visual Studio: Build menu).
// - ResX generators: Resources.Designer.cs/.vb (resx.ts). Settings generators: Settings.Designer.cs/.vb and App.config
//   (settings.ts).
// - TextTemplatingFileGenerator: the output of a T4 template (core/TextTemplating.ts), also when the template is saved in
//   a trusted workspace, like Visual Studio. TextTemplatingFilePreprocessor: a runtime template preprocessed into a
//   partial class (dotnet-t4) named after the file, in the namespace of its folder (or CustomToolNamespace).
// - MSBuild:<Target> (e.g. MSBuild:Compile of XAML pages): runs the targets on the project, like Run MSBuild Target.
// Other custom tools only exist in Visual Studio. Template errors go to the Problems panel and keep the previous output;
// the items get the metadata Visual Studio writes (LastGenOutput, DependentUpon, DesignTime, AutoGen).
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildRunner } from '../../builds';
import { visualStudioInstallations } from '../../core/BuildSystems';
import { l10n } from '../../core/l10n';
import { decodeResourceFile } from '../../core/ResourceScript';
import { accessOf } from '../../core/Resx';
import { findTemplateTool, TemplateMessage, templateGenerators, templateOutput, transformTemplate } from '../../core/TextTemplating';
import { isUnloaded, same, SolutionExplorer } from '../../views/SolutionExplorer';
import { ItemChange, Owner, ownerOf, relativeFolder, setItems } from './common';
import { regenerateResx } from './resx';
import { regenerateSettings } from './settings';

export interface CustomToolResult {
  file: string;
  generator: string;
  /** Generated file, or the MSBuild targets that ran. */
  output?: string;
  changed: boolean;
  error?: string;
}

const settingsGenerators = ['settingssinglefilegenerator', 'publicsettingssinglefilegenerator'];
const transform = templateGenerators.transform.toLowerCase();
const preprocess = templateGenerators.preprocess.toLowerCase();
const isTemplate = (generator: string | undefined) => [transform, preprocess].includes((generator ?? '').trim().toLowerCase());

const identifier = (text: string) => {
  const result = text.replace(/[^\p{L}\p{N}_]/gu, '_');
  return /^\p{N}/u.test(result) ? `_${result}` : result;
};

const openDocument = (file: string) => vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, file));

/** Item type of a generated file: code of the project's language is compiled, other files are None (Visual Studio). */
function outputType(language: string, file: string): string {
  const extension = path.extname(file).toLowerCase();
  if (language === 'cpp') return /^\.(c|cc|cpp|cxx|c\+\+)$/.test(extension) ? 'ClCompile' : /^\.(h|hh|hpp|hxx|inl)$/.test(extension) ? 'ClInclude' : 'None';
  return extension === `.${language}` ? 'Compile' : 'None';
}

export class CustomTools implements vscode.Disposable {
  readonly diagnostics = vscode.languages.createDiagnosticCollection('ms.customTool');
  /** Files with problems reported for each template, cleared when it runs again. */
  private readonly reported = new Map<string, string[]>();
  /** Runs of each template, one at a time (a save during a run transforms again afterwards). */
  private readonly queue = new Map<string, Promise<unknown>>();
  /** Templates saved by Run Custom Tool itself: their save does not transform them a second time. */
  private readonly saving = new Set<string>();

  constructor(private readonly explorer: SolutionExplorer) {}

  dispose(): void {
    this.diagnostics.dispose();
  }

  /** Runs the custom tools of files (several files of a project running the same MSBuild targets run them once). */
  async runAll(files: string[]): Promise<CustomToolResult[]> {
    const results: CustomToolResult[] = [];
    const targets = new Set<string>();
    for (const file of files) {
      const owner = await ownerOf(this.explorer, file);
      const msbuild = /^msbuild:(.+)$/i.exec(owner?.item?.metadata.Generator?.trim() ?? '');
      if (owner && msbuild) {
        const key = `${owner.project}\0${msbuild[1]}`.toLowerCase();
        if (targets.has(key)) {
          results.push({ file, generator: owner.item!.metadata.Generator!, output: msbuild[1], changed: false });
          continue;
        }
        targets.add(key);
      }
      results.push(await this.run(file, owner));
    }
    if (results.some(r => r.changed)) this.explorer.refresh();
    return results;
  }

  /** Runs the custom tool of a project item; failures are returned, not thrown. */
  async run(file: string, owner?: Owner): Promise<CustomToolResult> {
    owner ??= await ownerOf(this.explorer, file);
    const generator = owner?.item?.metadata.Generator?.trim() ?? '';
    try {
      if (!owner?.item) throw new Error(l10n.t('The file is not part of a project.'));
      if (!generator) throw new Error(l10n.t('{0} has no custom tool.', path.basename(file)));
      if (!fs.existsSync(file)) throw new Error(l10n.t('The file "{0}" was not found.', file));
      const lower = generator.toLowerCase();
      const msbuild = /^msbuild:(.+)$/i.exec(generator);
      if (msbuild) {
        const targets = msbuild[1].split(';').map(target => target.trim()).filter(Boolean);
        if (!buildRunner) throw new Error(l10n.t('Builds are not available.'));
        const done = await buildRunner(owner.solution, owner.project, 'Custom', { custom: { targets, properties: {} } });
        if (!done) throw new Error(l10n.t('Operation cancelled.'));
        return { file, generator, output: targets.join(';'), changed: false };
      }
      if (isTemplate(lower)) {
        const known = owner;
        return await this.serialize(file, async () => ({ file, generator, ...await this.template(known, file, lower === preprocess) }));
      }
      if (accessOf(generator) !== 'none') return { file, generator, changed: await regenerateResx(this.explorer, file, this.text(file)) };
      if (settingsGenerators.includes(lower)) return { file, generator, changed: await regenerateSettings(this.explorer, file, this.text(file)) };
      throw new Error(l10n.t('The custom tool "{0}" is only available in Visual Studio (Open in Visual Studio).', generator));
    } catch (error) {
      return { file, generator, changed: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Transforms every T4 template of the solution's loaded projects (Visual Studio: Build > Transform All T4 Templates). */
  async transformAll(solution: string): Promise<CustomToolResult[]> {
    const settings = this.explorer.settings(solution);
    const results: CustomToolResult[] = [];
    for (const project of (await this.explorer.info(solution)).projects) {
      if (!project.exists || !project.supported || isUnloaded(settings, project)) continue;
      const evaluation = await this.explorer.evaluation(solution, project.path).catch(() => undefined);
      for (const item of evaluation?.files ?? []) {
        if (item.kind !== 'Folder' && isTemplate(item.metadata.Generator) && item.exists)
          results.push(await this.run(item.path, { solution, project: project.path, evaluation: evaluation!, item }));
      }
    }
    if (results.some(r => r.changed)) this.explorer.refresh();
    return results;
  }

  /** Saving a template of a trusted workspace transforms it, like Visual Studio (silently skipped without a T4 tool). */
  async saved(file: string): Promise<void> {
    if (this.saving.has(file.toLowerCase()) || !vscode.workspace.isTrusted || !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))) return;
    const owner = await ownerOf(this.explorer, file);
    const generator = owner?.item?.metadata.Generator;
    if (!owner || !isTemplate(generator)) return;
    const installations = (await visualStudioInstallations()).map(v => v.path);
    if (!findTemplateTool(installations, { preprocess: generator!.trim().toLowerCase() === preprocess })) return;
    const result = await this.run(file, owner);
    if (result.changed) this.explorer.refresh();
    if (result.error) void vscode.window.showErrorMessage(`MS: ${result.error}`);
  }

  private serialize<T>(file: string, task: () => Promise<T>): Promise<T> {
    const key = file.toLowerCase();
    const next = (this.queue.get(key) ?? Promise.resolve()).then(task, task);
    const settled = next.then(() => undefined, () => undefined);
    this.queue.set(key, settled);
    void settled.then(() => {
      if (this.queue.get(key) === settled) this.queue.delete(key);
    });
    return next;
  }

  /** Text of a resource file: its open document (unsaved changes included, like Visual Studio), else the file. */
  private text(file: string): string {
    return openDocument(file)?.getText() ?? decodeResourceFile(fs.readFileSync(file)).text;
  }

  /** Class (with namespace) of a preprocessed template: CustomToolNamespace, else the root namespace and folders. */
  private className(owner: Owner, file: string): string {
    const custom = (owner.item?.metadata.CustomToolNamespace ?? '').trim();
    const root = (owner.evaluation.properties.RootNamespace ?? '').trim();
    const folders = relativeFolder(owner.project, file).split(/[\\/]+/).filter(Boolean).map(identifier);
    const namespace = custom || [root, ...folders].filter(Boolean).join('.');
    const name = identifier(path.basename(file, path.extname(file)));
    return namespace ? `${namespace}.${name}` : name;
  }

  private async template(owner: Owner, file: string, preprocessed: boolean): Promise<{ output: string; changed: boolean }> {
    if (!await this.explorer.approve(file)) throw new Error(l10n.t('Operation cancelled.'));
    const document = openDocument(file);
    if (document?.isDirty) {
      this.saving.add(file.toLowerCase());
      try {
        if (!await document.save()) throw new Error(l10n.t('Save {0} first.', file));
      } finally {
        this.saving.delete(file.toLowerCase());
      }
    }
    const tool = findTemplateTool((await visualStudioInstallations()).map(v => v.path), { preprocess: preprocessed });
    if (!tool) {
      throw new Error(preprocessed ? l10n.t('Preprocessing runtime text templates requires the dotnet-t4 tool (dotnet tool install -g dotnet-t4).')
        : l10n.t('No text template transformation tool was found: install Visual Studio, or the dotnet-t4 tool (dotnet tool install -g dotnet-t4).'));
    }
    const text = decodeResourceFile(fs.readFileSync(file)).text;
    const output = templateOutput(file, text, owner.evaluation.language, preprocessed);
    const className = preprocessed ? this.className(owner, file) : undefined;
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: l10n.t('Transforming {0}...', path.basename(file)) },
      () => transformTemplate({ tool, template: file, className }));
    this.report(file, result.messages);
    if (!result.success) {
      const first = result.messages.find(m => m.severity === 'error');
      throw new Error(first ? `${path.basename(first.file)}(${first.line + 1}): ${first.message}` : l10n.t('The text template could not be transformed.'));
    }
    const open = openDocument(output);
    if (open?.isDirty) throw new Error(l10n.t('Save {0} first.', output));
    let changed = false;
    if (!fs.existsSync(output) || !fs.readFileSync(output).equals(result.output!)) {
      fs.writeFileSync(output, result.output!);
      changed = true;
    }
    return { output, changed: await this.updateItems(owner, file, output) || changed };
  }

  /** Problems of a template run, replacing those of its previous run. */
  private report(template: string, messages: TemplateMessage[]): void {
    const key = template.toLowerCase();
    for (const file of this.reported.get(key) ?? []) this.diagnostics.delete(vscode.Uri.file(file));
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const message of messages) {
      const position = new vscode.Position(message.line, message.column);
      const diagnostic = new vscode.Diagnostic(new vscode.Range(position, position.translate(0, 1)), message.message,
        message.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
      diagnostic.source = 'MS';
      if (message.code) diagnostic.code = message.code;
      byFile.set(message.file, [...byFile.get(message.file) ?? [], diagnostic]);
    }
    for (const [file, list] of byFile) this.diagnostics.set(vscode.Uri.file(file), list);
    this.reported.set(key, [...byFile.keys()]);
  }

  /**
   * Item metadata written by Visual Studio: LastGenOutput on the template, and the output nested under it (DependentUpon,
   * DesignTime, AutoGen) in .NET projects. A previous output of another name (the output extension changed) is removed
   * from the project and moved to the recycle bin. Returns whether the project changed.
   */
  private async updateItems(owner: Owner, template: string, output: string): Promise<boolean> {
    const item = owner.item!;
    const name = path.basename(output);
    const language = owner.evaluation.language;
    const managed = ['cs', 'vb', 'fs'].includes(language);
    const changes: ItemChange[] = [];
    const previous = (item.metadata.LastGenOutput ?? '').trim();
    if (previous.toLowerCase() !== name.toLowerCase()) changes.push({ file: template, type: item.kind, metadata: { LastGenOutput: name } });
    let obsolete: string | undefined;
    if (previous && previous.toLowerCase() !== name.toLowerCase() && !/[\\/]/.test(previous)) {
      const old = path.join(path.dirname(template), previous);
      const oldItem = owner.evaluation.files.find(f => f.kind !== 'Folder' && same(f.path, old));
      if (oldItem) changes.push({ file: old, type: oldItem.kind, forget: true });
      if (fs.existsSync(old)) obsolete = old;
    }
    const existing = owner.evaluation.files.find(f => f.kind !== 'Folder' && same(f.path, output));
    const nested = (existing?.metadata.DependentUpon ?? '').toLowerCase() === path.basename(template).toLowerCase();
    if (!existing || managed && !nested) {
      changes.push({
        file: output, type: existing?.kind ?? outputType(language, output), ensure: true,
        metadata: managed ? { DesignTime: 'True', AutoGen: 'True', DependentUpon: path.basename(template) } : undefined
      });
    }
    if (!changes.length) return false;
    await setItems(this.explorer, owner.solution, owner.project, changes);
    if (obsolete) {
      await Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.file(obsolete), { useTrash: true })).catch(() => undefined);
    }
    return true;
  }
}
