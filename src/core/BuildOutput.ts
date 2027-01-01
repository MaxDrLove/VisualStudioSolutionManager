import * as path from 'node:path';

/** Removes the terminal escape sequences of a text: CSI (colors, cursor), OSC (titles, progress) and the other escapes. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.includes('\x1b') ? text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-Z\\-~]/g, '') : text;
}

/** Lines that MS Solution Manager writes in the build output: the title of a build and its outcome. */
export type BuildTone = 'title' | 'success' | 'failure' | 'cancelled';

const toneColors: Record<BuildTone | BuildMessage['severity'], string> = { title: '1', success: '32', failure: '31', cancelled: '33', error: '31', warning: '33' };

/**
 * A line of build output for the build terminal: the lines of MS Solution Manager get the color of their `tone`; the
 * lines colored by the build tools (MSBuild's ForceConsoleColor) are kept; the errors and warnings that the tools did
 * not color become red and yellow.
 */
export function terminalLine(line: string, tone?: BuildTone): string {
  if (tone) return `\x1b[0;${toneColors[tone]}m${line}\x1b[0m`;
  if (line.includes('\x1b')) return line;
  const severity = parseBuildLine(line, '')?.severity;
  return severity ? `\x1b[${toneColors[severity]}m${line}\x1b[0m` : line;
}

export interface BuildMessage {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

// Parses one line of build output into a problem:
// - MSBuild / MSVC canonical format "origin(line,col): error CODE: text [project]". "erreur"/"avertissement" are the
//   severities printed by a French-localized MSBuild and must stay in the pattern. Paths are resolved against the
//   reporting project, or against `owner` when the line has no [project] suffix;
// - GCC / Clang / MinGW format "file:line[:column]: [fatal] error|warning: text [-Wflag]", paths resolved against the
//   folder of `owner`.
// Color sequences (MSBuild's ForceConsoleColor, colored compiler diagnostics) are ignored.
export function parseBuildLine(line: string, owner: string): BuildMessage | undefined {
  line = stripAnsi(line);
  const match = /^\s*(?:\d+>)?(.*?)\s*:\s*(?:fatal )?(error|warning|erreur|avertissement)\s+([\w-]+)\s*:\s*(.*?)(?:\s+\[([^\]]+)\])?$/i.exec(line);
  if (!match) return parseGnuLine(line, owner);
  const [, source, severity, code, message, project] = match;
  const location = /^(.*)\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\)$/.exec(source);
  const base = project?.split('::')[0] || owner;
  const file = location?.[1] || (path.extname(source) ? source : base);
  return {
    file: path.resolve(path.dirname(base), file),
    line: Math.max(0, Number(location?.[2] ?? 1) - 1),
    column: Math.max(0, Number(location?.[3] ?? 1) - 1),
    severity: /warning|avertissement/i.test(severity) ? 'warning' : 'error',
    code, message
  };
}

function parseGnuLine(line: string, owner: string): BuildMessage | undefined {
  const match = /^\s*(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning)\s*:\s*(.*?)(?:\s+\[(-W[^\]]+)\])?\s*$/.exec(line);
  if (!match || /^\s*(?:In file included from|from)\s/.test(line)) return undefined;
  const [, file, row, column, severity, message, flag] = match;
  return {
    file: path.resolve(path.dirname(owner), file.trim()),
    line: Math.max(0, Number(row) - 1),
    column: Math.max(0, Number(column ?? 1) - 1),
    severity: severity === 'warning' ? 'warning' : 'error',
    code: flag ?? '', message
  };
}

// CMake reports a problem as a header followed by an indented message, for example
//   CMake Error at src/CMakeLists.txt:12 (add_executable):
//     Cannot find source file:
// Feed every output line to push(): it returns a problem when one is complete; end() returns the last one.
// Relative paths are resolved against the source folder of the CMake project.
export class CMakeMessages {
  private current?: { file: string; line: number; severity: 'error' | 'warning'; code: string; text: string[] };

  constructor(private readonly sourceDirectory: string) {}

  push(line: string): BuildMessage | undefined {
    const header = /^CMake (Error|Warning|Deprecation Warning|Deprecation Error)(?: \(dev\))? (?:at|in) (.+?)(?::(\d+))?(?: \(([^)]*)\))?:\s*$/.exec(line);
    if (header) {
      const done = this.end();
      this.current = {
        file: path.resolve(this.sourceDirectory, header[2]), line: Math.max(0, Number(header[3] ?? 1) - 1),
        severity: /Error/.test(header[1]) ? 'error' : 'warning', code: header[4] ?? 'CMake', text: []
      };
      return done;
    }
    const single = /^CMake (Error|Warning)(?: \(dev\))?: (.+)$/.exec(line);
    if (single) {
      const done = this.end();
      this.current = { file: path.join(this.sourceDirectory, 'CMakeLists.txt'), line: 0, severity: single[1] === 'Error' ? 'error' : 'warning', code: 'CMake', text: [single[2].trim()] };
      return done;
    }
    if (!this.current) return undefined;
    if (!line.trim() || /^\s/.test(line)) {
      if (line.trim()) this.current.text.push(line.trim());
      return undefined;
    }
    return this.end();
  }

  end(): BuildMessage | undefined {
    const current = this.current;
    this.current = undefined;
    if (!current) return undefined;
    return {
      file: current.file, line: current.line, column: 0, severity: current.severity, code: current.code,
      message: current.text.join(' ').replace(/\s+/g, ' ') || current.code
    };
  }
}

// Folder that make is working in, from the "Entering directory" / "Leaving directory" lines of recursive makes:
// GCC reports paths relative to it. Updates `stack` and returns true when the line was such a message.
export function trackMakeDirectory(stack: string[], line: string): boolean {
  const match = /^(?:[\w.-]*make(?:\.exe)?)(?:\[\d+\])?: (Entering|Leaving) directory [`'"‘](.+?)['"’]\s*$/.exec(line);
  if (!match) return false;
  if (match[1] === 'Entering') stack.push(match[2]);
  else stack.pop();
  return true;
}

// Package written by NuGet's pack task ("Successfully created package '<path>'."), symbol packages (.snupkg) included.
// The helper runs dotnet and Visual Studio MSBuild in English (DOTNET_CLI_UI_LANGUAGE, VSLANG), so the text is stable.
export function createdPackage(line: string): string | undefined {
  return /Successfully created package '(.+?\.s?nupkg)'/i.exec(line)?.[1];
}
