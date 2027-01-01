// Text search in the files of a solution (Search Solution Explorer, "Search Within File Contents"): line matches in text
// files, case-insensitive by default, with Visual Studio's Match Case, Match Whole Word and Use Regular Expressions
// options. UTF-8 and UTF-16 (with a byte order mark, as Visual Studio writes .rc files) are decoded; binary files (NUL
// bytes) and large files are skipped.
import * as fs from 'node:fs';

export interface ContentMatch {
  file: string;
  /** 1-based line number. */
  line: number;
  /** 0-based column of the match. */
  column: number;
  /** Length of the match. */
  length: number;
  /** The whole line, without its line break. */
  text: string;
}

export interface SearchOptions {
  matchCase?: boolean;
  /** The match is not part of a longer word (letters, digits, underscore). */
  wholeWord?: boolean;
  /** The text is a JavaScript regular expression. */
  regex?: boolean;
}

export interface ContentSearchOptions extends SearchOptions {
  /** Stops after this many matches (default 1000). */
  maxResults?: number;
  /** Larger files are skipped (default 1 MB). */
  maxSize?: number;
  /** Checked between files: stops the search when it returns true. */
  cancelled?: () => boolean;
}

/** Regular expression finding `text` with the options; throws a SyntaxError for an invalid regular expression. */
export function searchPattern(text: string, options: SearchOptions = {}): RegExp {
  let source = options.regex ? text : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (options.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  const flags = options.matchCase ? '' : 'i';
  try {
    return new RegExp(source, `${flags}u`);
  } catch (error) {
    // Expressions such as "a\-b" are only invalid in Unicode mode, which whole words need.
    if (!options.regex || options.wholeWord) throw error;
    return new RegExp(source, flags);
  }
}

/** Text of a file buffer, or undefined when it looks binary. */
export function decodeText(buffer: Buffer): string | undefined {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (buffer.subarray(0, 8000).includes(0)) return undefined;
  const text = buffer.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Lines of `files` containing `text` (case-insensitive unless matchCase; whole words or a regular expression with the
 * options), in file order; unreadable files are skipped. An invalid regular expression throws a SyntaxError.
 */
export async function findInFiles(files: string[], text: string, options: ContentSearchOptions = {}): Promise<ContentMatch[]> {
  const plain = !options.matchCase && !options.wholeWord && !options.regex;
  const needle = text.toLowerCase();
  const pattern = plain || !text ? undefined : searchPattern(text, options);
  const maxResults = options.maxResults ?? 1000;
  const maxSize = options.maxSize ?? 1024 * 1024;
  const matches: ContentMatch[] = [];
  if (!needle) return matches;
  for (const file of files) {
    if (options.cancelled?.() || matches.length >= maxResults) break;
    let content: string | undefined;
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size > maxSize) continue;
      content = decodeText(await fs.promises.readFile(file));
    } catch {
      continue;
    }
    if (content === undefined || (pattern ? !pattern.test(content) : !content.toLowerCase().includes(needle))) continue;
    const lines = content.split(/\r\n|\r|\n/);
    for (let index = 0; index < lines.length && matches.length < maxResults; index++) {
      if (pattern) {
        const found = pattern.exec(lines[index]);
        if (found) matches.push({ file, line: index + 1, column: found.index, length: found[0].length, text: lines[index] });
        continue;
      }
      const column = lines[index].toLowerCase().indexOf(needle);
      if (column >= 0) matches.push({ file, line: index + 1, column, length: text.length, text: lines[index] });
    }
  }
  return matches;
}
