// Text search in the files of a solution (Search Solution Explorer, "Search Within File Contents"): case-insensitive
// line matches in text files. UTF-8 and UTF-16 (with a byte order mark, as Visual Studio writes .rc files) are decoded;
// binary files (NUL bytes) and large files are skipped.
import * as fs from 'node:fs';

export interface ContentMatch {
  file: string;
  /** 1-based line number. */
  line: number;
  /** 0-based column of the match. */
  column: number;
  /** The whole line, without its line break. */
  text: string;
}

export interface ContentSearchOptions {
  /** Stops after this many matches (default 1000). */
  maxResults?: number;
  /** Larger files are skipped (default 1 MB). */
  maxSize?: number;
  /** Checked between files: stops the search when it returns true. */
  cancelled?: () => boolean;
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

/** Lines of `files` containing `text` (case-insensitive), in file order; unreadable files are skipped. */
export async function findInFiles(files: string[], text: string, options: ContentSearchOptions = {}): Promise<ContentMatch[]> {
  const needle = text.toLowerCase();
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
    if (content === undefined || !content.toLowerCase().includes(needle)) continue;
    const lines = content.split(/\r\n|\r|\n/);
    for (let index = 0; index < lines.length && matches.length < maxResults; index++) {
      const column = lines[index].toLowerCase().indexOf(needle);
      if (column >= 0) matches.push({ file, line: index + 1, column, text: lines[index] });
    }
  }
  return matches;
}
