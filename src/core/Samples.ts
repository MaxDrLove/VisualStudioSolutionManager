// Sample solutions shipped with the extension (samples/): New Sample Solution copies one into a new folder, sets the
// .NET of its projects to the installed SDK and opens it.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { l10n } from './l10n';

// Build outputs and IDE state, never copied: a sample built in place (e.g. by a language server) keeps them.
const outputs = /^(bin|obj|\.vs|x64|win32|arm64|debug|release|testresults)$/i;

/** The target framework of a .NET SDK version: "11.0.101" → "net11.0"; undefined before .NET 5 or for another text. */
export function sdkFramework(version: string): string | undefined {
  const match = /^(\d+)\.(\d+)\./.exec(version.trim());
  return match && Number(match[1]) >= 5 ? `net${match[1]}.${match[2]}` : undefined;
}

export interface SampleOptions {
  /** Target framework of the .NET projects: the ShowcaseFramework property of Directory.Build.props. */
  framework?: string;
  /** The .sln with every project (Windows), else the .slnf filter of the cross-platform projects. */
  windows?: boolean;
}

/**
 * Copies the sample folder `source` into `destination` (missing or empty) without build outputs, sets the .NET of its
 * projects and returns the solution to open. Files are copied byte for byte: encodings and line endings are kept.
 */
export function createSample(source: string, destination: string, options: SampleOptions = {}): string {
  if (fs.existsSync(destination) && fs.readdirSync(destination).length) throw new Error(l10n.t('This folder already exists and is not empty.'));
  const solution = fs.readdirSync(source).find(name => /\.sln$/i.test(name));
  if (!solution) throw new Error(l10n.t('No solution found in {0}.', source));
  const copy = (from: string, to: string) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!outputs.test(entry.name)) copy(path.join(from, entry.name), path.join(to, entry.name));
      } else if (entry.isFile()) fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name), fs.constants.COPYFILE_EXCL);
    }
  };
  copy(source, destination);
  const props = path.join(destination, 'Directory.Build.props');
  if (options.framework && fs.existsSync(props)) {
    const text = fs.readFileSync(props, 'utf8');
    fs.writeFileSync(props, text.replace(/(<ShowcaseFramework>)[^<]*(<\/ShowcaseFramework>)/, `$1${options.framework}$2`));
  }
  const filter = solution.replace(/\.sln$/i, '.slnf');
  return path.join(destination, !options.windows && fs.existsSync(path.join(destination, filter)) ? filter : solution);
}
