// Git output parsing for the Solution Explorer Git commands: `git blame --line-porcelain` (Annotate), `git show
// --name-status` (files of a commit in View History) and repository-relative paths; the status summary of the
// projects and solutions (badges of Solution Explorer).
import * as path from 'node:path';
import { l10n } from './l10n';

export interface BlameLine {
  /** Line number in the current file, 1-based. */
  line: number;
  hash: string;
  author: string;
  /** Author time, seconds since the epoch. */
  time: number;
  summary: string;
}

/** Hash git blame gives to lines that are not committed yet. */
export const uncommitted = '0'.repeat(40);

/** Lines of `git blame --line-porcelain` output: every line repeats the full commit information. */
export function parseBlame(text: string): BlameLine[] {
  const lines: BlameLine[] = [];
  let current: BlameLine | undefined;
  for (const raw of text.split('\n')) {
    const row = raw.replace(/\r$/, '');
    if (current && row.startsWith('\t')) {
      lines.push(current);
      current = undefined;
      continue;
    }
    const header = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/.exec(row);
    if (header) {
      current = { line: Number(header[2]), hash: header[1], author: '', time: 0, summary: '' };
      continue;
    }
    if (!current) continue;
    const space = row.indexOf(' ');
    const key = space < 0 ? row : row.slice(0, space);
    const value = space < 0 ? '' : row.slice(space + 1);
    if (key === 'author') current.author = value;
    else if (key === 'author-time') current.time = Number(value);
    else if (key === 'summary') current.summary = value;
  }
  return lines;
}

/**
 * Annotation of each line (index 0 = line 1): "hash date author" on the first line of each run of lines from the same
 * commit, empty on the following ones, like the Annotate margin of Visual Studio. Dates are yyyy-mm-dd (UTC).
 */
export function blameLabels(lines: BlameLine[], width = 32): string[] {
  const labels: string[] = [];
  let previous: string | undefined;
  for (const entry of [...lines].sort((a, b) => a.line - b.line)) {
    const first = entry.hash !== previous;
    previous = entry.hash;
    let label = '';
    if (first) {
      label = entry.hash === uncommitted ? l10n.t('Not committed yet')
        : `${entry.hash.slice(0, 7)} ${new Date(entry.time * 1000).toISOString().slice(0, 10)} ${entry.author}`;
      if (label.length > width) label = label.slice(0, width - 1) + '…';
    }
    labels[entry.line - 1] = label;
  }
  return Array.from(labels, label => label ?? '');
}

export interface CommitFile {
  /** A (added), M (modified), D (deleted), R (renamed), C (copied), T (type changed)... */
  status: string;
  /** Path relative to the repository root, with forward slashes. */
  path: string;
  /** Previous path of a renamed or copied file. */
  original?: string;
}

/** Files of `git show --name-status --format= <commit>` output ("M\tpath", "R100\told\tnew"). */
export function parseNameStatus(text: string): CommitFile[] {
  return text.split('\n').flatMap(line => {
    const fields = line.replace(/\r$/, '').split('\t');
    if (fields.length < 2 || !/^[A-Z]/.test(fields[0])) return [];
    const status = fields[0][0];
    return fields.length >= 3 ? [{ status, path: fields[2], original: fields[1] }] : [{ status, path: fields[1] }];
  });
}

/** Path of `file` relative to the repository `root`, with forward slashes ("." for the root itself). */
export function repositoryPath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/') || '.';
}

export type GitCategory = 'conflict' | 'modified' | 'deleted' | 'renamed' | 'added' | 'untracked';

/** Category of a status of the Git extension API (Status enum of git.d.ts); ignored files have none. */
export function gitCategory(status: number): GitCategory | undefined {
  if (status >= 12 && status <= 18) return 'conflict';
  switch (status) {
    case 0: case 5: case 11: return 'modified';
    case 2: case 6: return 'deleted';
    case 3: case 10: return 'renamed';
    case 1: case 4: case 9: return 'added';
    case 7: return 'untracked';
    default: return undefined;
  }
}

// Most important first: the badge shows the first category present.
const categories: { category: GitCategory; letter: string; color: string }[] = [
  { category: 'conflict', letter: '!', color: 'gitDecoration.conflictingResourceForeground' },
  { category: 'modified', letter: 'M', color: 'gitDecoration.modifiedResourceForeground' },
  { category: 'deleted', letter: 'D', color: 'gitDecoration.deletedResourceForeground' },
  { category: 'renamed', letter: 'R', color: 'gitDecoration.renamedResourceForeground' },
  { category: 'added', letter: 'A', color: 'gitDecoration.addedResourceForeground' },
  { category: 'untracked', letter: 'U', color: 'gitDecoration.untrackedResourceForeground' }
];

export type GitCounts = Partial<Record<GitCategory, number>>;

/** Letter and color of the most important category, and the description of the counts. */
export function gitSummary(counts: GitCounts): { letter: string; color: string; text: string } | undefined {
  const present = categories.filter(c => counts[c.category]);
  if (!present.length) return undefined;
  const label = (category: GitCategory, count: number) => ({
    conflict: () => l10n.t('{0} with conflicts', count), modified: () => l10n.t('{0} modified', count),
    deleted: () => l10n.t('{0} deleted', count), renamed: () => l10n.t('{0} renamed', count),
    added: () => l10n.t('{0} added', count), untracked: () => l10n.t('{0} untracked', count)
  })[category]();
  return {
    letter: present[0].letter, color: present[0].color,
    text: l10n.t('Pending changes: {0}', present.map(c => label(c.category, counts[c.category]!)).join(', '))
  };
}

/** Categories from the most important to the least important. */
export const gitCategoryOrder: readonly GitCategory[] = categories.map(c => c.category);
