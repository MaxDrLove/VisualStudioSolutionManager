import * as path from 'node:path';
import { readProfiles } from './Launch';
import { Evaluation, invoke } from './SolutionParser';

/** HTTP endpoint of an ASP.NET Core project (Endpoints Explorer). Lines and columns are 0-based. */
export interface Endpoint {
  /** GET, POST... or ANY for controller actions routed with [Route] alone. */
  method: string;
  route: string;
  file: string;
  line: number;
  column: number;
  /** Controller.Action, the method group of a minimal API, or empty for lambdas. */
  handler: string;
  kind: 'minimal' | 'controller';
}

/** The endpoints declared in C# files (.NET helper: Roslyn syntax, without building). */
export function findEndpoints(solution: string, files: string[]): Promise<Endpoint[]> {
  return invoke<Endpoint[]>(solution, { action: 'endpoints', data: { files } });
}

/** C# projects using the ASP.NET Core shared framework (Web SDK or FrameworkReference), whose controllers and minimal APIs are listed. */
export function isWebProject(evaluation: Evaluation): boolean {
  return evaluation.language === 'cs' && evaluation.references.some(r => r.kind === 'FrameworkReference' && r.name === 'Microsoft.AspNetCore.App');
}

/** C# files compiled by a project. */
export function sourceFiles(evaluation: Evaluation): string[] {
  return evaluation.files.filter(f => f.kind === 'Compile' && f.exists && f.path.toLowerCase().endsWith('.cs')).map(f => f.path);
}

/**
 * Host address of a project in its .http file: the first http URL of its launch profiles (the URL of the "http" profile
 * of the ASP.NET Core templates), otherwise their first URL, otherwise http://localhost:5000.
 */
export function hostAddress(project: string): string {
  let urls: string[] = [];
  try {
    urls = readProfiles(project).filter(p => p.commandName === 'Project').flatMap(p => (p.applicationUrl ?? '').split(';')).map(u => u.trim()).filter(Boolean);
  } catch { /* invalid launchSettings.json */ }
  const address = urls.find(u => u.toLowerCase().startsWith('http://')) ?? urls[0] ?? 'http://localhost:5000';
  return address.replace(/\/+$/, '');
}

/** The .http file of a project, named after it in its folder like the ASP.NET Core templates. */
export function httpFileOf(project: string): string {
  return path.join(path.dirname(project), `${path.basename(project, path.extname(project))}.http`);
}
