// All-in-One Search (Ctrl+Q): the query syntax and the ranking of its results, without the VS Code API.
// Like Visual Studio's code search, a prefix narrows the search: "f:" files, "t:" types, "m:" members, and ">" or "/"
// for features (commands); without a prefix every category is searched.

export type SearchScope = 'all' | 'files' | 'types' | 'members' | 'features';

export interface SearchQuery {
  scope: SearchScope;
  /** Text to find, without the prefix. */
  text: string;
}

const prefixes: Record<string, SearchScope> = { 'f:': 'files', 't:': 'types', 'm:': 'members', '>': 'features', '/': 'features' };

export function parseSearchQuery(value: string): SearchQuery {
  const match = /^\s*(f:|t:|m:|>|\/)\s*/i.exec(value);
  if (!match) return { scope: 'all', text: value.trim() };
  return { scope: prefixes[match[1].toLowerCase()], text: value.slice(match[0].length).trim() };
}

// vscode.SymbolKind values (the enum is not available outside VS Code).
const typeKinds = new Set([1 /* Module */, 4 /* Class */, 9 /* Enum */, 10 /* Interface */, 22 /* Struct */]);
const memberKinds = new Set([5 /* Method */, 6 /* Property */, 7 /* Field */, 8 /* Constructor */, 11 /* Function */,
  12 /* Variable */, 13 /* Constant */, 21 /* EnumMember */, 23 /* Event */, 24 /* Operator */]);

/** Category of a workspace symbol: a type, a member, or neither (namespaces, files, keys...). */
export function symbolCategory(kind: number): 'types' | 'members' | undefined {
  return typeKinds.has(kind) ? 'types' : memberKinds.has(kind) ? 'members' : undefined;
}

/**
 * Rank of a name for a search text, lower is better, or undefined when it does not match: every word of the text must
 * appear in the name (case-insensitive); the name equal to the text comes first, then names starting with it, then
 * names containing it as a whole, then names containing all its words.
 */
export function matchRank(name: string, text: string): number | undefined {
  const value = name.toLowerCase();
  const query = text.trim().toLowerCase();
  if (!query) return 3;
  if (value === query) return 0;
  if (value.startsWith(query)) return 1;
  if (value.includes(query)) return 2;
  return query.split(/\s+/).every(word => value.includes(word)) ? 3 : undefined;
}

/** The entries matching the text, best first (stable for equal ranks), at most `limit`. */
export function rankMatches<T>(entries: readonly T[], text: string, name: (entry: T) => string, limit: number): T[] {
  return entries.map((entry, index) => ({ entry, index, rank: matchRank(name(entry), text) }))
    .filter((match): match is { entry: T; index: number; rank: number } => match.rank !== undefined)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map(match => match.entry);
}
