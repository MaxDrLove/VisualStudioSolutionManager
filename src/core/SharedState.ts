// A value of VS Code's global state (shared by the windows), read back as this window wrote it last.
//
// After two writes 100 to 200 ms apart, the global state returns the first value again for about 200 ms: a window sends
// its writes to the main process 100 ms after the last one, and the main process sends every window, 100 ms after the
// last write it received, the value it then holds, which replaces a newer value the window has not sent yet. While the
// global state holds a value this window replaced less than `settle` ms ago, the value written last is returned instead;
// other values (written by another window) are returned as they are.

/** The part of vscode.Memento used. */
export interface SharedStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export class SharedValue<T> {
  // JSON of the value written last, and of the values it replaced with the time they were replaced.
  private last?: string;
  private readonly replaced = new Map<string, number>();

  constructor(private readonly store: SharedStore | undefined, private readonly key: string, private readonly fallback: T,
    private readonly settle = 5000) {}

  private stored(): T {
    return this.store?.get<T>(this.key) ?? this.fallback;
  }

  get(): T {
    const stored = this.stored();
    if (this.last === undefined) return stored;
    const time = this.replaced.get(JSON.stringify(stored));
    return time !== undefined && Date.now() - time < this.settle ? JSON.parse(this.last) as T : stored;
  }

  async set(value: T): Promise<void> {
    if (!this.store) return;
    const now = Date.now();
    for (const [json, time] of this.replaced) if (now - time >= this.settle) this.replaced.delete(json);
    if (this.last !== undefined) this.replaced.set(this.last, now);
    this.replaced.set(JSON.stringify(this.stored()), now);
    this.last = JSON.stringify(value);
    this.replaced.delete(this.last);
    await this.store.update(this.key, value);
  }
}
