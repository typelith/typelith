import type { WatchChange, WatchChanges } from "../cli-host.ts";

interface DirectoryObserver {
  exists(path: string): boolean;
  realpath(path: string): string;
  dirname(path: string): string;
  /** Reports the direct entries of `dir`; `renamed`: the entry appeared or disappeared, not only changed. */
  subscribe(dir: string, emit: (path: string, renamed: boolean) => void): { close(): void };
}

/** A save burst is delivered after this many windows even while events keep coming (as lith-io's MAX_WAIT_FACTOR). */
const MAX_WAIT_FACTOR = 10;

/** One debounce window across directories. A consumer wakes once and drains the rest of that save. */
export function watchQueue(io: DirectoryObserver, target: string | readonly string[], delay: number): WatchChanges {
  /** The directories asked for. One that is gone stays: it is subscribed again when it comes back. */
  let wanted = new Set<string>();
  /** `wanted` and the directories above each, up to one shared with another: deleting, renaming or creating one shows above it. */
  let needed = new Set<string>();
  const watchers = new Map<string, { close(): void }>();
  const resolved = new Map<string, string>();
  const queue: WatchChange[] = [];
  const pending = new Map<string, number[]>();
  let firstEvent = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: ((result: IteratorResult<WatchChange>) => void) | undefined;
  let closed = false;

  function enqueue(change: WatchChange): void {
    if (closed) return;
    if (!wake) { queue.push(change); return; }
    const next = wake;
    wake = undefined;
    next({ done: false, value: change });
  }
  function emit(path: string): void {
    const now = Date.now();
    if (pending.size === 0) firstEvent = now;
    const times = pending.get(path) ?? [];
    times.push(now);
    pending.set(path, times);
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      for (const [path, events] of pending) enqueue({ path, events, kind: io.exists(path) ? "update" : "delete" });
      pending.clear();
    }, Math.max(0, Math.min(delay, firstEvent + MAX_WAIT_FACTOR * delay - now)));
  }
  function within(path: string, dir: string): boolean {
    return path.startsWith(dir) && (path.length === dir.length || /[\\/]/.test(path[dir.length]!) || /[\\/]$/.test(dir));
  }
  function subscribe(dir: string): void {
    try {
      watchers.set(dir, io.subscribe(dir, (path, renamed) => {
        if (closed) return;
        if (needed.has(path)) { if (renamed) replaced(path); }
        else if (wanted.has(dir)) emit(path);
      }));
    } catch (error) {
      // Gone again: its return shows above it. A directory that is only on the way may be unreadable.
      if (wanted.has(dir) && io.exists(dir)) throw error;
    }
  }
  /** `dir` is another directory now, or none: the system's watchers stayed with the old one, and so may the files read from it. */
  function replaced(dir: string): void {
    for (const [path, w] of watchers) if (within(path, dir)) {
      w.close();
      watchers.delete(path);
    }
    // From the top down: a directory created meanwhile is either there now or reported by the watcher above it
    for (const path of [...needed].sort((a, b) => a.length - b.length)) {
      if (!within(path, dir)) continue;
      if (io.exists(path)) subscribe(path);
      if (wanted.has(path)) emit(path);
    }
  }
  function update(dirs: readonly string[]): void {
    if (closed) return;
    wanted = new Set(dirs.map(dir => {
      if (io.exists(dir)) resolved.set(dir, io.realpath(dir));
      return resolved.get(dir) ?? dir;
    }));
    needed = new Set(wanted);
    for (const dir of wanted) {
      const above: string[] = [];
      for (let at = dir, up = io.dirname(at); up !== at; at = up, up = io.dirname(at)) {
        above.push(up);
        if ([...wanted].some(other => within(other, up) && !within(other, dir))) break;
      }
      // Nothing else is asked for on this file system tree: its parent is enough
      if (above.length > 0 && io.dirname(above[above.length - 1]!) === above[above.length - 1]) above.length = 1;
      for (const up of above) needed.add(up);
    }
    for (const [dir, w] of watchers) if (!needed.has(dir)) {
      w.close();
      watchers.delete(dir);
    }
    for (const dir of needed) if (!watchers.has(dir) && io.exists(dir)) subscribe(dir);
  }
  function close(): void {
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    pending.clear();
    for (const w of watchers.values()) w.close();
    watchers.clear();
    wake?.({ done: true, value: undefined });
    wake = undefined;
  }
  try { update(typeof target === "string" ? [io.dirname(target)] : target); }
  catch (error) { close(); throw error; }
  return {
    enqueue, update, close, drain: () => queue.splice(0),
    [Symbol.asyncIterator]() {
      return { next(): Promise<IteratorResult<WatchChange>> {
        const change = queue.shift();
        if (change) return Promise.resolve({ done: false, value: change });
        if (closed) return Promise.resolve({ done: true, value: undefined });
        return new Promise<IteratorResult<WatchChange>>(resolve => { wake = resolve; });
      } };
    },
  };
}
