import * as path from 'node:path';

export interface BuildMessage {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

// Parses one line of MSBuild console output in the canonical format "origin(line,col): error CODE: text [project]".
// "erreur"/"avertissement" are the severities printed by a French-localized MSBuild and must stay in the pattern.
// Paths are resolved against the reporting project, or against `owner` when the line has no [project] suffix.
export function parseBuildLine(line: string, owner: string): BuildMessage | undefined {
  const match = /^\s*(?:\d+>)?(.*?)\s*:\s*(?:fatal )?(error|warning|erreur|avertissement)\s+([\w-]+)\s*:\s*(.*?)(?:\s+\[([^\]]+)\])?$/i.exec(line);
  if (!match) return undefined;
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
