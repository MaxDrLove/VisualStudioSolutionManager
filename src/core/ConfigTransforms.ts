// XML Document Transforms (XDT: Web.config transforms): Visual Studio's Add Config Transform and Preview Transform.
// Transforms run with the TransformXml task of the .NET SDK (Microsoft.NET.Sdk.Publish, the task that applies
// web.{Configuration}.config when ASP.NET Core projects are published) in a temporary MSBuild project, so the XDT
// engine is the real one. The source and transform files are only read; the result is returned as text.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { run } from './Cli';
import { l10n } from './l10n';

/** Source of a transform file in the same folder: Web.Release.config -> Web.config; undefined for other names. */
export function transformSource(file: string): string | undefined {
  const match = /^(.+?)\.([^.]+)\.config$/i.exec(path.basename(file));
  return match ? path.join(path.dirname(file), `${match[1]}.config`) : undefined;
}

/** Transform file of a configuration: Web.config + Release -> Web.Release.config. */
export function transformFile(source: string, configuration: string): string {
  const extension = path.extname(source);
  return path.join(path.dirname(source), `${path.basename(source, extension)}.${configuration}${extension}`);
}

/**
 * Content of a new transform file, like Visual Studio's: the XDT namespace and an example; in Release, ASP.NET
 * (.NET Framework) projects also remove debug compilation.
 */
export function newTransform(configuration: string, aspNet: boolean, eol = '\r\n'): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '',
    '<!-- For more information on using web.config transformation visit https://go.microsoft.com/fwlink/?LinkId=125889 -->',
    '',
    '<configuration xmlns:xdt="http://schemas.microsoft.com/XML-Document-Transform">',
    '  <!--',
    `    Changes applied to the configuration file when the ${configuration} configuration is published. For example,`,
    '    "SetAttributes" changes the connection string of the "add" element whose "name" attribute is "MyDB":',
    '',
    '    <connectionStrings>',
    '      <add name="MyDB" connectionString="Data Source=ReleaseSQLServer;Initial Catalog=MyReleaseDB;Integrated Security=True"',
    '        xdt:Transform="SetAttributes" xdt:Locator="Match(name)"/>',
    '    </connectionStrings>',
    '  -->',
    ...aspNet && /^release$/i.test(configuration) ? ['  <system.web>', '    <compilation xdt:Transform="RemoveAttributes(debug)" />', '  </system.web>'] : [],
    '</configuration>',
    ''
  ].join(eol);
}

/** A value written in an MSBuild project: XML-escaped, and the MSBuild special characters escaped (%XX). */
function msbuildValue(value: string): string {
  return value.replace(/[%$@;'?*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Temporary MSBuild project running TransformXml from the Publish SDK of the running .NET SDK. */
export function transformProject(source: string, transform: string, destination: string): string {
  return [
    '<Project>',
    '  <Import Project="$(MSBuildBinPath)\\Microsoft.NETCoreSdk.BundledVersions.props" Condition="Exists(\'$(MSBuildBinPath)\\Microsoft.NETCoreSdk.BundledVersions.props\')" />',
    '  <PropertyGroup>',
    '    <MsXdtTasks>$(MSBuildSDKsPath)\\Microsoft.NET.Sdk.Publish\\tools\\net$(BundledNETCoreAppTargetFrameworkVersion)\\Microsoft.NET.Sdk.Publish.Tasks.dll</MsXdtTasks>',
    '  </PropertyGroup>',
    '  <UsingTask TaskName="TransformXml" AssemblyFile="$(MsXdtTasks)" Condition="Exists(\'$(MsXdtTasks)\')" />',
    '  <Target Name="Transform">',
    `    <Error Condition="!Exists('$(MsXdtTasks)')" Text="${msbuildValue(l10n.t('The TransformXml task of the .NET SDK was not found: {0}', '$(MsXdtTasks)')).replace(/%24/g, '$')}" />`,
    `    <TransformXml Source="${msbuildValue(source)}" Transform="${msbuildValue(transform)}" Destination="${msbuildValue(destination)}" StackTrace="false" />`,
    '  </Target>',
    '</Project>',
    ''
  ].join('\n');
}

export interface TransformMessage {
  file: string;
  /** 0-based. */
  line: number;
  /** 0-based. */
  column: number;
  severity: 'error' | 'warning';
  code?: string;
  message: string;
}

const severities = 'error|warning|erreur|avertissement|fehler|warnung|errore|avviso|エラー|警告';
const isWarning = (word: string) => /^(warning|avertissement|warnung|avviso|警告)$/i.test(word);

/**
 * Errors and warnings of the transform (MSBuild format "file(line,col): warning : text [project]"); messages without
 * location (task not found...) are reported on the transform file.
 */
export function parseTransformMessages(output: string, transform: string): TransformMessage[] {
  const located = new RegExp(`^\\s*(.+?)\\((\\d+)(?:,(\\d+))?\\)\\s*:\\s*(${severities})\\s*([A-Za-z]+\\d+)?\\s*:\\s*(.*?)(?:\\s+\\[[^\\]]+\\])?\\s*$`, 'i');
  const general = new RegExp(`^\\s*(?:.*?:\\s*)?(${severities})\\s*([A-Za-z]+\\d+)?\\s*:\\s*(.*?)(?:\\s+\\[[^\\]]+\\])?\\s*$`, 'i');
  const messages: TransformMessage[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = located.exec(line);
    if (match) {
      messages.push({
        file: path.resolve(path.dirname(transform), match[1].trim()), line: Math.max(Number(match[2]) - 1, 0), column: Math.max(Number(match[3] ?? 1) - 1, 0),
        severity: isWarning(match[4]) ? 'warning' : 'error', code: match[5] || undefined, message: match[6].trim()
      });
      continue;
    }
    const other = general.exec(line);
    if (other) messages.push({ file: transform, line: 0, column: 0, severity: isWarning(other[1]) ? 'warning' : 'error', code: other[2] || undefined, message: other[3].trim() });
  }
  return messages;
}

export interface TransformResult {
  success: boolean;
  /** Transformed configuration file, when it succeeded. */
  text?: string;
  messages: TransformMessage[];
  log: string;
}

/** Applies a transform file to its source with the .NET SDK (dotnet msbuild) and returns the result. */
export async function applyTransform(source: string, transform: string, signal?: AbortSignal): Promise<TransformResult> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-xdt-'));
  try {
    const destination = path.join(folder, path.basename(source));
    const project = path.join(folder, 'transform.proj');
    fs.writeFileSync(project, transformProject(source, transform, destination));
    const result = await run('dotnet', ['msbuild', project, '-nologo', '-v:m', '-t:Transform'], folder, 120000, undefined, signal);
    const log = [result.stdout, result.stderr].filter(text => text.trim()).join('\n');
    const messages = parseTransformMessages(log, transform);
    const success = result.code === 0 && fs.existsSync(destination);
    if (!success && !messages.some(m => m.severity === 'error')) {
      const last = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-3).join(' ');
      messages.push({ file: transform, line: 0, column: 0, severity: 'error', message: last || l10n.t('exit code {0}', result.code) });
    }
    return { success, text: success ? fs.readFileSync(destination, 'utf8') : undefined, messages, log };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
