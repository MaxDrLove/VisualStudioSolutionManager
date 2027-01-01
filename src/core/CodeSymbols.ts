// Types and members under the code files of Solution Explorer, like Visual Studio 2019 and later: the document symbols
// of the file from its language extension, without namespaces (Visual Studio lists the types directly under the file),
// types expanding to their members.
import * as path from 'node:path';

/** Extensions providing the document symbols of each code file type (VS Code has no Visual Basic language server). */
const providers: Record<string, string[]> = {};
for (const extension of ['.cs', '.csx']) providers[extension] = ['ms-dotnettools.csharp', 'muhammad-sammy.csharp'];
for (const extension of ['.fs', '.fsi', '.fsx']) providers[extension] = ['ionide.ionide-fsharp'];
for (const extension of ['.c', '.cpp', '.cc', '.cxx', '.c++', '.h', '.hh', '.hpp', '.hxx', '.h++', '.inl', '.ipp', '.tpp', '.ixx', '.cppm'])
  providers[extension] = ['ms-vscode.cpptools', 'llvm-vs-code-extensions.vscode-clangd'];

/** Ids of the extensions that can list the symbols of a file (any of them). */
export function symbolProviders(file: string): string[] {
  return providers[path.extname(file).toLowerCase()] ?? [];
}

// vscode.SymbolKind values.
const NAMESPACE = 2, PACKAGE = 3;
/** Symbols not shown: files, values of data files (strings, numbers, keys...) and type parameters. */
const hidden = new Set([0, 14, 15, 16, 17, 19, 20, 25]);
/** Symbols listing members: modules, classes, enums, interfaces, objects and structs. */
const types = new Set([1, 4, 9, 10, 18, 22]);

export interface SymbolLike {
  kind: number;
  children?: SymbolLike[];
}

/** Symbols shown for a file or type: namespaces are replaced by their content; files, values and type parameters are left out. */
export function visibleSymbols<T extends SymbolLike>(symbols: readonly T[]): T[] {
  const result: T[] = [];
  for (const symbol of symbols) {
    if (symbol.kind === NAMESPACE || symbol.kind === PACKAGE) result.push(...visibleSymbols((symbol.children ?? []) as T[]));
    else if (!hidden.has(symbol.kind)) result.push(symbol);
  }
  return result;
}

/** Members of a symbol shown under it: only types list their members (not methods with local functions, for example). */
export function symbolMembers<T extends SymbolLike>(symbol: T): T[] {
  return isType(symbol) ? visibleSymbols((symbol.children ?? []) as T[]) : [];
}

export function isType(symbol: SymbolLike): boolean {
  return types.has(symbol.kind);
}

/** Codicon of a symbol kind (symbol-class, symbol-method...). */
export function symbolIcon(kind: number): string {
  const names = ['file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum', 'interface', 'function',
    'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enum-member', 'struct', 'event', 'operator', 'type-parameter'];
  return `symbol-${names[kind] ?? 'misc'}`;
}
