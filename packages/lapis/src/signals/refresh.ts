// Keys are opaque. Length delimiters keep arbitrary module names, ids and
// explicit string keys disjoint, including strings containing separators.
export function childPath(parent: string, name: string): string {
  return parent + name.length + ':' + name;
}
export function keyedPath(parent: string, key: string | number): string {
  return childPath(parent, typeof key + ':' + String(key));
}

// The row scope precedes both the render callback and its mounted children.
// Leave opaque keys alone so an explicitly keyed child can still identify itself.
export function scopeRow(owner: {path: string | undefined}, key: unknown): void {
  if (owner.path !== undefined && (typeof key === 'string' || typeof key === 'number' && key === key))
    owner.path = keyedPath(owner.path, key);
}
interface Slot { type: string; cell: unknown }
export interface RefreshTree {
  readonly slots: Map<string, Slot>;
  readonly duplicates: Set<string>;
  finish(): void;
  seal?(): void;
  ambiguous(identity: string): void;
  claim(path: string): boolean;
  release(path: string): void;
  take<T>(path: string, name: string, type: string, reset: boolean, create: () => T): T;
}
export class LocalState implements RefreshTree {
  readonly slots = new Map<string, Slot>();
  private readonly instances = new Set<string>();
  private readonly taken = new Map<string, number>();
  private readonly owned = new Map<string, { keys: string[]; declared: string[] }>();
  readonly duplicates = new Set<string>();
  private previous: RefreshTree | undefined;
  private sealed = false;
  constructor(previous?: RefreshTree) { this.previous = previous; }
  finish(): void { this.previous = undefined; }
  seal(): void { this.sealed = true; }
  ambiguous(identity: string): void { console.warn('Refresh reset: ambiguous sibling', identity); }
  claim(path: string): boolean {
    if (!this.instances.has(path)) {
      this.instances.add(path);
      return true;
    }
    this.duplicates.add(path);
    console.warn('Refresh reset: duplicate instance', path);
    return false;
  }
  release(path: string): void {
    this.instances.delete(path);
    if (this.sealed) return;
    const record = this.owned.get(path);
    if (record !== undefined) {
      this.owned.delete(path);
      for (const key of record.keys) this.slots.delete(key);
      for (const declared of record.declared) this.taken.delete(declared);
    }
  }
  take<T>(path: string, name: string, type: string, reset: boolean, create: () => T): T {
    // One declaration run twice (a helper, a loop) is two states, told apart by their order.
    const declared = childPath(path, name), nth = this.taken.get(declared) ?? 0;
    this.taken.set(declared, nth + 1);
    const key = nth === 0 ? declared : childPath(declared, String(nth));
    let record = this.owned.get(path);
    if (record === undefined) this.owned.set(path, record = { keys: [], declared: [] });
    record.keys.push(key);
    if (nth === 0) record.declared.push(declared);
    const prior = this.previous;
    const old = prior?.slots.get(key);
    if (old && old.type !== type) console.warn('Refresh reset: incompatible type', name);
    const reuse = !reset && old && old.type === type && !prior?.duplicates.has(path) && !this.slots.has(key);
    const cell = reuse ? old.cell as T : create();
    this.slots.set(key, {type, cell});
    return cell;
  }
}
