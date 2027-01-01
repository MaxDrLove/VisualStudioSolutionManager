// Class View and Object Browser requests: the symbols of C# and Visual Basic projects and of the assemblies they reference,
// read by the .NET helper from the compilation of the active configuration (core/Features/Analysis/ClassView.cs).
import { invoke } from '../../core/SolutionParser';
import { SolutionExplorer } from '../../views/SolutionExplorer';

export interface SymbolLocation { file: string; line: number; column: number }
/** A type named by another one (base type, interface, derived type): its assembly and id there, when known. */
export interface TypeLink { name: string; id: string | null; assembly: string | null; location: SymbolLocation | null }
export interface MemberEntry {
  id: string; name: string; kind: string; access: string; static: boolean; type: string | null; signature: string;
  summary: string | null; returns: string | null; location: SymbolLocation | null;
}
export interface TypeEntry {
  id: string; name: string; kind: string; access: string; signature: string; summary: string | null; location: SymbolLocation | null;
  baseTypes: TypeLink[]; derived: TypeLink[]; members: MemberEntry[] | null;
}
export interface NamespaceEntry { name: string; types: TypeEntry[] }
export interface ClassViewResult {
  project: string; language: string; configuration: string; platform: string; targetFramework: string; assembly: string;
  namespaces: NamespaceEntry[]; errors: string[]; milliseconds: number;
}
export interface AssemblyEntry { id: string; name: string; version: string | null; path: string; source: boolean }
export interface SearchHit { kind: string; name: string; container: string; assembly: string; assemblyName: string; type: string; member: string | null }

/** Id of the project's own assembly in Object Browser requests (referenced assemblies are identified by their path). */
export const sourceAssembly = 'source';

/** Projects whose symbols the helper can read. */
export const browsable = (project: string) => /\.(cs|vb)proj$/i.test(project);

/** Class View of a project: namespaces, types (base and derived types, members) declared in its sources. */
export function readClassView(explorer: SolutionExplorer, solution: string, project: string, refresh = false): Promise<ClassViewResult> {
  return invoke<ClassViewResult>(solution, { action: 'classView', project, data: { refresh } }, explorer.settings(solution));
}

const browse = <T>(explorer: SolutionExplorer, solution: string, project: string, data: Record<string, unknown>) =>
  invoke<T>(solution, { action: 'objectBrowser', project, data }, explorer.settings(solution));

/** The project's assembly first, then the assemblies it references, by name. */
export function browseAssemblies(explorer: SolutionExplorer, solution: string, project: string, refresh = false) {
  return browse<{ assemblies: AssemblyEntry[]; errors: string[] }>(explorer, solution, project, { mode: 'assemblies', refresh });
}

/** Namespaces and types of an assembly (without members): all types of the project's assembly, the public and protected ones of the others. */
export function browseTypes(explorer: SolutionExplorer, solution: string, project: string, assembly: string) {
  return browse<{ namespaces: NamespaceEntry[] }>(explorer, solution, project, { mode: 'types', assembly });
}

/** A type of an assembly with its members, signatures and XML documentation. */
export function browseMembers(explorer: SolutionExplorer, solution: string, project: string, assembly: string, type: string) {
  return browse<TypeEntry>(explorer, solution, project, { mode: 'members', assembly, type });
}

/** Types and members whose name contains the text, in the project's assembly and the assemblies it references. */
export function searchSymbols(explorer: SolutionExplorer, solution: string, project: string, text: string) {
  return browse<{ hits: SearchHit[]; more: boolean }>(explorer, solution, project, { mode: 'search', text });
}
