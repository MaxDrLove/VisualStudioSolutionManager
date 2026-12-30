// Visual Studio style file nesting: DependentUpon first, then common naming conventions.
export function nestingParent(name: string, siblings: Map<string, string>, dependentUpon?: string): string | undefined {
  const lower = name.toLowerCase();
  const find = (candidate: string) => {
    const match = siblings.get(candidate.toLowerCase());
    return match && match.toLowerCase() !== lower ? match : undefined;
  };
  if (dependentUpon) {
    const parent = find(dependentUpon.split(/[\\/]/).pop()!);
    if (parent) return parent;
  }
  const designer = /^(.*)\.designer\.(\w+)$/i.exec(name);
  if (designer) return find(`${designer[1]}.${designer[2]}`) ?? find(`${designer[1]}.resx`) ?? find(`${designer[1]}.settings`);
  const code = /^(.*\.(xaml|axaml|razor|cshtml|aspx|ascx|master|asax|ashx|asmx|svc))\.(cs|vb|fs|css|js|scss|less)$/i.exec(name);
  if (code) return find(code[1]);
  const minified = /^(.*)\.min\.(js|css)$/i.exec(name) ?? /^(.*)\.(js|css)\.map$/i.exec(name);
  if (minified) return find(`${minified[1]}.${minified[2]}`) ?? (/\.map$/i.test(name) ? find(name.replace(/\.map$/i, '')) : undefined);
  const generated = /^(.*)\.(tt|t4)$/i.exec(name);
  if (generated) return undefined;
  const segment = /^([^.]+)\.(.+)\.(json|config)$/i.exec(name);
  if (segment) return find(`${segment[1]}.${segment[3]}`);
  return undefined;
}

// Maps each item to its nesting parent among its siblings; links that would create a cycle are dropped.
export function nest<T>(items: T[], name: (item: T) => string, dependentUpon: (item: T) => string | undefined): Map<T, T> {
  const byName = new Map<string, string>();
  const objects = new Map<string, T>();
  for (const item of items) {
    byName.set(name(item).toLowerCase(), name(item));
    objects.set(name(item).toLowerCase(), item);
  }
  const parents = new Map<T, T>();
  for (const item of items) {
    const parent = nestingParent(name(item), byName, dependentUpon(item));
    if (!parent) continue;
    let ancestor: T | undefined = objects.get(parent.toLowerCase());
    let cycle = false;
    for (let depth = 0; ancestor && depth < 20; depth++) {
      if (ancestor === item) {
        cycle = true;
        break;
      }
      ancestor = parents.get(ancestor);
    }
    if (!cycle) parents.set(item, objects.get(parent.toLowerCase())!);
  }
  return parents;
}
