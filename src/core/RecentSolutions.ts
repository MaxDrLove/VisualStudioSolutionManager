// Recent Solutions, like Visual Studio's File > Recent Projects and Solutions: the list is kept most recent first, pinned
// entries stay in it whatever the number of solutions opened since, and are shown before the others.

export interface RecentSolution {
  path: string;
  pinned?: boolean;
}

/** Unpinned solutions kept in the list. */
export const recentLimit = 20;

const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The list after opening `file`: moved (or added) to the top with its pin; unpinned entries beyond `limit` are dropped. */
export function rememberRecent(list: readonly RecentSolution[], file: string, limit = recentLimit): RecentSolution[] {
  const existing = list.find(entry => same(entry.path, file));
  const top: RecentSolution = existing?.pinned ? { path: file, pinned: true } : { path: file };
  let unpinned = top.pinned ? 0 : 1;
  return [top, ...list.filter(entry => entry !== existing && (entry.pinned || ++unpinned <= limit))];
}

/** Pins or unpins `file`. */
export function pinRecent(list: readonly RecentSolution[], file: string, pinned: boolean): RecentSolution[] {
  return list.map(entry => same(entry.path, file) ? pinned ? { path: entry.path, pinned: true } : { path: entry.path } : entry);
}

/** Removes `file` from the list. */
export function forgetRecent(list: readonly RecentSolution[], file: string): RecentSolution[] {
  return list.filter(entry => !same(entry.path, file));
}

/** Display order: the pinned solutions, then the others, each group most recent first. */
export function orderRecent(list: readonly RecentSolution[]): RecentSolution[] {
  return [...list.filter(entry => entry.pinned), ...list.filter(entry => !entry.pinned)];
}
