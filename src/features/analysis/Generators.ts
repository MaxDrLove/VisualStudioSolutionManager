// Source Generators explorer, like Visual Studio's Dependencies > Analyzers > <assembly> > <generator> > <file> nodes:
// the source generators of a project grouped by analyzer assembly and generator type, with the files they produce
// for the active configuration (run in the .NET helper on the compilation MSBuild would pass to the compiler, nothing
// written to disk). Generated files open read-only through the drlove-generated: scheme.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { configurationLabel, SolutionExplorer } from '../../views/SolutionExplorer';
import { CLOSE, Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { GeneratorsResult, readGenerators } from './catalog';

export const generatedScheme = 'drlove-generated';

/** Read-only documents of generated files: the text of the last run, by URI. */
class GeneratedContent implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.toString()) ?? l10n.t('// This generated file is no longer available. Refresh the Source Generators window.');
  }

  set(uri: vscode.Uri, text: string): void {
    const key = uri.toString();
    const previous = this.texts.get(key);
    this.texts.set(key, text);
    if (previous !== undefined && previous !== text) this.changed.fire(uri);
  }
}

const content = new GeneratedContent();

export function registerGeneratedContent(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(generatedScheme, content));
}

/** URI of a generated file: drlove-generated:/<project>/<assembly>/<generator type>/<hint name>?<project path>. */
export function generatedUri(project: string, assembly: string, generator: string, hintName: string): vscode.Uri {
  const name = path.basename(project, path.extname(project));
  const segments = [name, assembly, generator, ...hintName.split(/[\\/]/)].map(s => s.replace(/[?#%]/g, '_'));
  return vscode.Uri.from({ scheme: generatedScheme, path: `/${segments.join('/')}`, query: project });
}

const originLabel = (origin: string, pkg: string | null, version: string | null) => {
  switch (origin) {
    case 'SDK': return l10n.t('.NET SDK');
    case 'Framework': return l10n.t('Framework');
    case 'NuGet': return l10n.t('NuGet package {0}', [pkg, version].filter(Boolean).join(' '));
    case 'Project': return l10n.t('Analyzer item');
    default: return l10n.t('Compiler option');
  }
};

export async function openSourceGenerators(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `sourceGenerators:${project.toLowerCase()}`;
  if (!Window.all.get(key) && !await explorer.approve(project)) return undefined;
  const name = path.basename(project, path.extname(project));
  let refresh = false;
  // Set by actions that do not change the project (open): the next load reuses the last run.
  let reuse = false;
  let result: GeneratorsResult | undefined;

  const load = async () => {
    if (!reuse || !result) result = await readGenerators(explorer, solution, project, refresh);
    reuse = false;
    refresh = false;
    // Open documents of generated files follow the new run.
    for (const assembly of result.assemblies) {
      for (const generator of assembly.generators) {
        for (const file of generator.files) {
          const uri = generatedUri(project, assembly.name, generator.type, file.hintName);
          if (vscode.workspace.textDocuments.some(d => d.uri.toString() === uri.toString())) content.set(uri, file.text);
        }
      }
    }
    return {
      name, title: l10n.t('Source Generators — {0}', name),
      subtitle: l10n.t('{0} · {1} · evaluated for {2}', result.targetFramework, result.language === 'vb' ? 'Visual Basic' : 'C#',
        configurationLabel({ configurationName: result.configuration, platform: result.platform })),
      milliseconds: result.milliseconds,
      errors: result.errors,
      files: result.assemblies.reduce((n, a) => n + a.generators.reduce((m, g) => m + g.files.length, 0), 0),
      assemblies: result.assemblies.map(a => ({
        name: a.name, version: a.version, origin: originLabel(a.origin, a.package, a.packageVersion), path: a.path, errors: a.errors,
        generators: a.generators.map(g => ({
          type: g.type, name: g.name, error: g.error, diagnostics: g.diagnostics,
          files: g.files.map(f => ({ hintName: f.hintName, length: f.length }))
        }))
      }))
    };
  };

  /** Opens a generated file (read-only) and returns its URI. */
  const open = async ({ assembly, generator, file }: { assembly: number; generator: number; file: number }) => {
    const owner = result?.assemblies[assembly];
    const entry = owner?.generators[generator];
    const generated = entry?.files[file];
    if (!owner || !entry || !generated) throw new Error(l10n.t('The generated file no longer exists. Refresh the window.'));
    const uri = generatedUri(project, owner.name, entry.type, generated.hintName);
    content.set(uri, generated.text);
    reuse = true;
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: true });
    return uri.toString();
  };

  return Window.open(key, l10n.t('Source Generators — {0}', name), explorer, {
    page: 'sourceGenerators',
    strings: {
      refresh: l10n.t('Refresh'), open: l10n.t('Open'), close: l10n.t('Close'), search: l10n.t('Search generated files'),
      noGenerators: l10n.t('This project uses no source generator.'), noFiles: l10n.t('This generator produced no file.'),
      fileCount: l10n.t('{0} files'), generatorCount: l10n.t('{0} generators'), size: l10n.t('{0} characters'),
      summary: l10n.t('{0} generated files, generators run in {1} ms'), error: l10n.t('Generator error: {0}'),
      loadErrors: l10n.t('Load errors: {0}'), readOnly: l10n.t('Generated files are read-only: they are produced again on every build.')
    },
    load,
    actions: {
      refresh: () => {
        refresh = true;
      },
      open,
      close: () => CLOSE
    },
    free: ['open', 'close']
  });
}
