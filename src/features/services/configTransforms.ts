// Web.config transforms (XDT), like Visual Studio:
// - Add Config Transform (Web.config): Web.<Configuration>.config for each configuration of the project that has none,
//   nested under Web.config (DependentUpon). The files are removed again when the project edit is declined.
// - Preview Transform (Web.<Configuration>.config): the configuration file transformed by the .NET SDK's TransformXml
//   task (core/ConfigTransforms.ts), in a diff editor next to the original; the transform's warnings and errors go to the
//   Problems panel. Unsaved changes of both files are saved first.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { applyTransform, newTransform, TransformMessage, transformFile, transformSource } from '../../core/ConfigTransforms';
import { l10n } from '../../core/l10n';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { ItemChange, ownerOf, setItems } from '../resources/common';

export const previewScheme = 'ms-transform';

export interface TransformPreview {
  uri: vscode.Uri;
  text: string;
  messages: TransformMessage[];
}

const openDocument = (file: string) => vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && same(d.uri.fsPath, file));

export class ConfigTransforms implements vscode.TextDocumentContentProvider, vscode.Disposable {
  readonly diagnostics = vscode.languages.createDiagnosticCollection('ms.configTransform');
  private readonly previews = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly explorer: SolutionExplorer) {}

  dispose(): void {
    this.diagnostics.dispose();
    this.changed.dispose();
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.previews.get(uri.toString()) ?? '';
  }

  /** Adds the missing Web.<Configuration>.config files of a Web.config; returns the files created. */
  async add(file: string): Promise<string[]> {
    if (!/^web\.config$/i.test(path.basename(file))) throw new Error(l10n.t('Select a Web.config file.'));
    const owner = await ownerOf(this.explorer, file);
    if (!owner?.item) throw new Error(l10n.t('The file is not part of a project.'));
    const configurations = [...new Set(owner.evaluation.choices.map(c => c.configurationName))];
    const created: string[] = [];
    for (const configuration of configurations.length ? configurations : ['Debug', 'Release']) {
      const target = transformFile(file, configuration);
      if (fs.existsSync(target)) continue;
      fs.writeFileSync(target, newTransform(configuration, !owner.evaluation.sdkStyle));
      created.push(target);
    }
    if (!created.length) throw new Error(l10n.t('Every configuration of the project already has a transform file.'));
    try {
      // Items of the new files as the project evaluates them now (SDK globs), else added like the Web.config item.
      this.explorer.refresh();
      const evaluation = await this.explorer.evaluation(owner.solution, owner.project);
      const changes: ItemChange[] = created.map(target => ({
        file: target, type: evaluation.files.find(f => f.kind !== 'Folder' && same(f.path, target))?.kind ?? owner.item!.kind,
        metadata: { DependentUpon: path.basename(file) }, ensure: true
      }));
      await setItems(this.explorer, owner.solution, owner.project, changes);
    } catch (error) {
      for (const target of created) fs.rmSync(target, { force: true });
      throw error;
    } finally {
      this.explorer.refresh();
    }
    return created;
  }

  /** Shows the configuration file transformed by a transform file next to the original. */
  async preview(file: string): Promise<TransformPreview> {
    const source = transformSource(file);
    if (!source || !/\.config$/i.test(file)) throw new Error(l10n.t('Select a configuration transform file (for example Web.Release.config).'));
    if (!fs.existsSync(source)) throw new Error(l10n.t('The file "{0}" was not found.', source));
    for (const document of [openDocument(source), openDocument(file)]) {
      if (document?.isDirty && !await document.save()) throw new Error(l10n.t('Save {0} first.', document.uri.fsPath));
    }
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: l10n.t('Transforming {0}...', path.basename(source)) },
      () => applyTransform(source, file));
    this.report(file, result.messages);
    if (!result.success) {
      const first = result.messages.find(m => m.severity === 'error');
      throw new Error(first ? `${path.basename(first.file)}(${first.line + 1}): ${first.message}` : l10n.t('The transform could not be applied.'));
    }
    const uri = vscode.Uri.from({ scheme: previewScheme, path: `/${path.basename(source)}`, query: vscode.Uri.file(file).toString() });
    const text = result.text!.replace(/^\uFEFF/, '');
    this.previews.set(uri.toString(), text);
    this.changed.fire(uri);
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(source), uri,
      l10n.t('{0} ↔ {1} (Preview)', path.basename(source), path.basename(file)), { preview: true });
    return { uri, text, messages: result.messages };
  }

  private report(transform: string, messages: TransformMessage[]): void {
    this.diagnostics.clear();
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const message of messages) {
      const position = new vscode.Position(message.line, message.column);
      const diagnostic = new vscode.Diagnostic(new vscode.Range(position, position.translate(0, 1)), message.message,
        message.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
      diagnostic.source = 'MS';
      if (message.code) diagnostic.code = message.code;
      const file = fs.existsSync(message.file) ? message.file : transform;
      byFile.set(file, [...byFile.get(file) ?? [], diagnostic]);
    }
    for (const [file, list] of byFile) this.diagnostics.set(vscode.Uri.file(file), list);
  }
}
