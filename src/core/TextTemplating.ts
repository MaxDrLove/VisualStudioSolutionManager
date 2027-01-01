// T4 text templates (custom tools TextTemplatingFileGenerator and TextTemplatingFilePreprocessor of Visual Studio).
// - Tools: TextTransform.exe of Visual Studio (Common7\IDE), then the dotnet-t4 tool ("t4": global tools folder, then
//   PATH). Only dotnet-t4 preprocesses runtime templates into a class (-c).
// - The template is transformed into a fresh temporary folder: the previous output is only replaced when the tool succeeds
//   (TextTransform.exe writes "ErrorGeneratingOutput" into its output on failure).
// - The output is named like Visual Studio: template name + the extension of the output directive, or the project's
//   language extension (.cs, .vb) by default.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { run } from './Cli';
import { findOnPath, toolExecutable } from './DiagnosticTools';
import { l10n } from './l10n';

export const templateGenerators = { transform: 'TextTemplatingFileGenerator', preprocess: 'TextTemplatingFilePreprocessor' };

export interface TemplateTool {
  file: string;
  kind: 'TextTransform' | 'dotnet-t4';
}

const isFile = (file: string) => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};

// The tools print Windows paths on Windows: their last segment is found with either separator.
const fileName = (file: string) => file.split(/[\\/]/).pop() ?? file;

// Whether two paths name the same file, such as a long path and its 8.3 short form on Windows.
const sameFile = (a: string, b: string) => {
  try {
    const [x, y] = [fs.realpathSync.native(a), fs.realpathSync.native(b)];
    return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
  } catch {
    return false;
  }
};

/**
 * Tool transforming text templates: TextTransform.exe of the Visual Studio installations (newest first; not for
 * preprocessing), then dotnet-t4 from the global tools folder or PATH.
 */
export function findTemplateTool(visualStudios: readonly string[], options: { preprocess?: boolean; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): TemplateTool | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (!options.preprocess && platform === 'win32') {
    for (const root of visualStudios) {
      const file = path.join(root, 'Common7', 'IDE', 'TextTransform.exe');
      if (isFile(file)) return { file, kind: 'TextTransform' };
    }
  }
  const global = toolExecutable(path.join(env.DOTNET_CLI_HOME || os.homedir(), '.dotnet', 'tools'), 't4', platform);
  if (isFile(global)) return { file: global, kind: 'dotnet-t4' };
  const onPath = findOnPath('t4', env, platform);
  return onPath ? { file: onPath, kind: 'dotnet-t4' } : undefined;
}

/** Attributes of the first `<#@ name ... #>` directive of a template. */
export function templateDirective(text: string, name: string): Record<string, string> | undefined {
  const pattern = new RegExp(`<#@\\s*${name}\\b([\\s\\S]*?)#>`, 'i');
  const match = pattern.exec(text);
  if (!match) return undefined;
  const attributes: Record<string, string> = {};
  for (const attribute of match[1].matchAll(/([\w.]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[attribute[1].toLowerCase()] = attribute[2] ?? attribute[3];
  return attributes;
}

/**
 * Output file of a template, like Visual Studio: the template's name with the extension of its output directive, or the
 * language's code extension (.cs, .vb) when there is none. Preprocessed templates always produce code.
 */
export function templateOutput(template: string, text: string, language: string, preprocess = false): string {
  const code = language === 'vb' ? '.vb' : '.cs';
  let extension = preprocess ? code : (templateDirective(text, 'output')?.extension ?? '').trim() || code;
  if (!extension.startsWith('.')) extension = `.${extension}`;
  return path.join(path.dirname(template), path.basename(template, path.extname(template)) + extension);
}

export interface TemplateMessage {
  file: string;
  /** 0-based. */
  line: number;
  /** 0-based. */
  column: number;
  severity: 'error' | 'warning';
  code?: string;
  message: string;
}

/**
 * Errors and warnings printed by the tools:
 * TextTransform.exe "Error: C:\a\T.tt(1,5) : error CS0103: message" and dotnet-t4 "C:\tmp\T.tt(2,7): ERROR: message".
 * Locations in files that do not exist (dotnet-t4 compiles a copy in a temporary folder) are mapped to the file of the
 * same name next to the template, else to the template; another path of the template itself (TextTransform.exe prints
 * the long form of an 8.3 short path) is mapped to the template.
 */
export function parseTemplateMessages(output: string, template: string): TemplateMessage[] {
  const messages: TemplateMessage[] = [];
  const located = /^(?:(?:error|warning):\s*)?(.+?)\((\d+),(\d+)\)\s*:\s*(error|warning)\b\s*([A-Za-z]+\d+)?\s*:?\s*(.*)$/i;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    const match = located.exec(line);
    if (match) {
      let file = match[1].trim();
      if (!path.isAbsolute(file)) file = path.resolve(path.dirname(template), file);
      if (!isFile(file)) {
        const sibling = path.join(path.dirname(template), fileName(file));
        file = isFile(sibling) ? sibling : template;
      } else if (file !== template && sameFile(file, template)) file = template;
      messages.push({
        file, line: Math.max(Number(match[2]) - 1, 0), column: Math.max(Number(match[3]) - 1, 0),
        severity: match[4].toLowerCase() === 'warning' ? 'warning' : 'error', code: match[5] || undefined, message: match[6].trim() || line
      });
      continue;
    }
    const general = /^(error|warning)\s*:\s*(.+)$/i.exec(line);
    if (general) messages.push({ file: template, line: 0, column: 0, severity: general[1].toLowerCase() === 'warning' ? 'warning' : 'error', message: general[2].trim() });
  }
  return messages;
}

export interface TransformOptions {
  tool: TemplateTool;
  template: string;
  /** Preprocess into this class (namespace included): runtime text templates, dotnet-t4 only. */
  className?: string;
  timeout?: number;
  signal?: AbortSignal;
}

export interface TransformResult {
  success: boolean;
  /** Bytes produced by the template, when it succeeded. */
  output?: Buffer;
  messages: TemplateMessage[];
  /** Everything the tool printed. */
  log: string;
}

/** Transforms (or preprocesses) a template into a temporary folder and returns what it produced; never writes next to it. */
export async function transformTemplate(options: TransformOptions): Promise<TransformResult> {
  const { tool, template } = options;
  if (options.className && tool.kind !== 'dotnet-t4') throw new Error(l10n.t('Preprocessing runtime text templates requires the dotnet-t4 tool (dotnet tool install -g dotnet-t4).'));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-t4-'));
  try {
    const target = path.join(folder, path.basename(template, path.extname(template)) + '.out');
    const args = tool.kind === 'TextTransform' ? ['-out', target, template]
      : ['-o', target, ...options.className ? ['-c', options.className] : [], template];
    const result = await run(tool.file, args, path.dirname(template), options.timeout ?? 300000, undefined, options.signal);
    const log = [result.stdout, result.stderr].filter(text => text.trim()).join('\n');
    const messages = parseTemplateMessages(log, template);
    // dotnet-t4 changes the extension of the output to the one of the output directive.
    const produced = fs.readdirSync(folder).map(name => path.join(folder, name)).find(isFile);
    const success = result.code === 0 && !!produced && !messages.some(m => m.severity === 'error');
    if (!success && !messages.some(m => m.severity === 'error')) {
      const last = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-3).join(' ');
      messages.push({ file: template, line: 0, column: 0, severity: 'error', message: last || l10n.t('exit code {0}', result.code) });
    }
    return { success, output: success ? fs.readFileSync(produced!) : undefined, messages, log };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
