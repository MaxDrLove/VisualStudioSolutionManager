// Multi-project launch profiles of Visual Studio (2022 17.11 and later): <solution>.slnLaunch, shared through source
// control, and <solution>.slnLaunch.user, for this user only. Both are JSON arrays of
// { "Name", "Projects": [{ "Path", "Action": "Start" | "StartWithoutDebugging", "DebugTarget"? }] } where Path is relative
// to the solution folder and DebugTarget names a launch profile of the project (launchSettings.json).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StartupEntry } from './SolutionParser';

export interface StartupProfile {
  name: string;
  /** Saved in the .slnLaunch file (Visual Studio's "Share Profile"), else in .slnLaunch.user. */
  shared: boolean;
  /** Projects started, in launch order; projects set to "None" are not listed. */
  entries: StartupEntry[];
  /** Launch profile (DebugTarget) of each project that has one, by project file. */
  targets: Record<string, string>;
}

type ProfileJson = { Name?: unknown; Projects?: unknown; [key: string]: unknown };

/** The shared (.slnLaunch) and user (.slnLaunch.user) files of a solution: named after the solution file. */
export function startupProfileFiles(solution: string): { shared: string; user: string } {
  const base = solution.replace(/\.(sln|slnx|slnf)$/i, '');
  return { shared: `${base}.slnLaunch`, user: `${base}.slnLaunch.user` };
}

function readList(file: string): ProfileJson[] | undefined {
  if (!fs.existsSync(file)) return undefined;
  const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(data)) throw new Error(`${path.basename(file)}: a JSON array of launch profiles is expected.`);
  return data as ProfileJson[];
}

/** Profiles of both files, the shared ones first. A file that is not valid JSON throws. */
export function readStartupProfiles(solution: string): StartupProfile[] {
  const directory = path.dirname(solution);
  const files = startupProfileFiles(solution);
  const profiles: StartupProfile[] = [];
  for (const [file, shared] of [[files.shared, true], [files.user, false]] as const) {
    for (const profile of readList(file) ?? []) {
      if (typeof profile?.Name !== 'string' || !Array.isArray(profile.Projects)) continue;
      const entries: StartupEntry[] = [];
      const targets: Record<string, string> = {};
      for (const item of profile.Projects as { Path?: unknown; Action?: unknown; DebugTarget?: unknown }[]) {
        const action = item?.Action === 'Start' ? 'start' : item?.Action === 'StartWithoutDebugging' ? 'run' : undefined;
        if (typeof item?.Path !== 'string' || !action) continue;
        const project = path.resolve(directory, item.Path.replace(/[\\/]/g, path.sep));
        entries.push({ project, action });
        if (typeof item.DebugTarget === 'string' && item.DebugTarget) targets[project] = item.DebugTarget;
      }
      profiles.push({ name: profile.Name, shared, entries, targets });
    }
  }
  return profiles;
}

function writeList(file: string, list: ProfileJson[]): void {
  if (!list.length) {
    fs.rmSync(file, { force: true });
    return;
  }
  // Visual Studio writes Windows line endings; an existing file keeps its own, and its byte order mark.
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  const newline = existing ? existing.includes('\r\n') ? '\r\n' : '\n' : process.platform === 'win32' ? '\r\n' : '\n';
  fs.writeFileSync(file, (existing?.startsWith('\uFEFF') ? '\uFEFF' : '') + JSON.stringify(list, null, 2).replace(/\n/g, newline) + newline);
}

/**
 * Saves a profile in the shared or user file, replacing the profile of the same name (moved from the other file when
 * its sharing changed). The other profiles and the unknown fields of a replaced profile are kept. Returns the file.
 */
export function saveStartupProfile(solution: string, profile: StartupProfile): string {
  const directory = path.dirname(solution);
  const files = startupProfileFiles(solution);
  const target = profile.shared ? files.shared : files.user;
  const other = profile.shared ? files.user : files.shared;
  const otherList = readList(other);
  if (otherList?.some(p => p?.Name === profile.name)) writeList(other, otherList.filter(p => p?.Name !== profile.name));
  const list = readList(target) ?? [];
  const index = list.findIndex(p => p?.Name === profile.name);
  const json: ProfileJson = {
    ...index >= 0 ? list[index] : {}, Name: profile.name,
    Projects: profile.entries.map(entry => ({
      Path: path.relative(directory, entry.project).split(path.sep).join('\\'),
      Action: entry.action === 'start' ? 'Start' : 'StartWithoutDebugging',
      ...profile.targets[entry.project] ? { DebugTarget: profile.targets[entry.project] } : {}
    }))
  };
  if (index >= 0) list[index] = json;
  else list.push(json);
  writeList(target, list);
  return target;
}

/** Deletes a profile from its file (the file is deleted with its last profile). */
export function deleteStartupProfile(solution: string, name: string, shared: boolean): void {
  const files = startupProfileFiles(solution);
  const file = shared ? files.shared : files.user;
  const list = readList(file);
  if (list) writeList(file, list.filter(p => p?.Name !== name));
}
