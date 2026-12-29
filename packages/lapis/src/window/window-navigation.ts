import type {
  AbortSignal, Navigation, NavigationHistoryEntry, NavigateEvent, NavigationDestination, NavigationResult, NavigationType,
  NavigationOptions, NavigationNavigateOptions, NavigationInterceptOptions, NavigationEventMap,
} from '../dom/dom-types.js';

// ───────── platform: in-memory Navigation API subset (native, Node, testing) ─────────

class Abort implements AbortSignal {
  aborted = false; reason: unknown = undefined;
  private readonly listeners = new Set<() => void>();
  addEventListener(_type: 'abort', listener: () => void): void { this.listeners.add(listener); }
  removeEventListener(_type: 'abort', listener: () => void): void { this.listeners.delete(listener); }
  abort(reason: unknown): void { if (this.aborted) return; this.aborted = true; this.reason = reason; for (const listener of [...this.listeners]) listener(); }
}
function domError(name: string, message: string): Error { const error = new Error(message); error.name = name; return error; }
class MemoryEntry implements NavigationHistoryEntry {
  index = -1;
  constructor(readonly key: string, readonly id: string, readonly url: string, private readonly state: unknown) {}
  get sameDocument(): boolean { return true; }
  getState(): unknown { return this.state; }
}
class Destination implements NavigationDestination {
  constructor(readonly url: string, readonly key: string | null, readonly id: string | null, readonly index: number, private readonly state: unknown) {}
  get sameDocument(): boolean { return true; }
  getState(): unknown { return this.state; }
}
class MemoryNavigateEvent implements NavigateEvent {
  readonly type = 'navigate'; readonly cancelable = true; readonly canIntercept = true;
  defaultPrevented = false;
  readonly handlers: (() => Promise<void>)[] = [];
  intercepted = false;
  constructor(readonly navigationType: NavigationType, readonly destination: NavigationDestination, readonly signal: Abort, readonly info: unknown) {}
  preventDefault(): void { this.defaultPrevented = true; }
  intercept(options?: NavigationInterceptOptions): void { this.intercepted = true; if (options?.handler) this.handlers.push(options.handler); }
}
class Result implements NavigationResult {
  readonly committed: Promise<NavigationHistoryEntry>;
  readonly finished: Promise<NavigationHistoryEntry>;
  private resolveCommit: ((entry: NavigationHistoryEntry) => void) | undefined;
  private rejectCommit: ((error: unknown) => void) | undefined;
  private resolveFinish: ((entry: NavigationHistoryEntry) => void) | undefined;
  private rejectFinish: ((error: unknown) => void) | undefined;
  constructor() {
    this.committed = new Promise((resolve, reject) => { this.resolveCommit = resolve; this.rejectCommit = reject; });
    this.finished = new Promise((resolve, reject) => { this.resolveFinish = resolve; this.rejectFinish = reject; });
    // Unobserved results must not become unhandled rejections (same as the browser).
    this.committed.catch(() => {}); this.finished.catch(() => {});
  }
  commit(entry: NavigationHistoryEntry): void { this.resolveCommit?.(entry); }
  finish(entry: NavigationHistoryEntry): void { this.resolveFinish?.(entry); }
  fail(error: unknown, committed: boolean): void { if (!committed) this.rejectCommit?.(error); this.rejectFinish?.(error); }
}
type Listener = (event: never) => void;
/** One per window on hosts without a browser: an in-memory session history with the Web API's shape. */
/** `href` against `base`, as a browser resolves it (there is no URL natively). */
function resolve(base: string, href: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return href;
  const [, origin = '', path = '', query = ''] = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)(\?[^#]*)?/i.exec(base)!;
  if (href === '' || href.startsWith('#')) return origin + path + query + href;
  const [, rel = '', tail = ''] = /^([^?#]*)(.*)$/.exec(href)!;
  if (rel === '') return origin + path + tail;
  const out = rel.startsWith('/') ? [''] : path.split('/').slice(0, -1);
  const parts = rel.split('/');
  for (let i = rel.startsWith('/') ? 1 : 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '..') { if (out.length > 1) out.pop(); }
    else if (part !== '.') out.push(part);
    if (i === parts.length - 1 && (part === '.' || part === '..')) out.push('');
  }
  if (out[0] !== '') out.unshift('');
  return origin + out.join('/') + tail;
}
export class MemoryNavigation implements Navigation {
  private readonly list: MemoryEntry[] = [];
  private index = 0;
  private counter = 0;
  private readonly listeners = new Map<string, Set<Listener>>();
  private ongoing: { signal: Abort; result: Result; committed: boolean } | undefined;
  constructor(url: string) { this.list.push(this.entry(url, undefined, undefined)); this.list[0]!.index = 0; }
  private entry(url: string, state: unknown, key: string | undefined): MemoryEntry {
    const n = ++this.counter;
    return new MemoryEntry(key ?? 'k' + n, 'i' + n, url, state);
  }
  get currentEntry(): NavigationHistoryEntry { return this.list[this.index]!; }
  get canGoBack(): boolean { return this.index > 0; }
  get canGoForward(): boolean { return this.index < this.list.length - 1; }
  entries(): NavigationHistoryEntry[] { return this.list.slice(); }
  addEventListener<K extends keyof NavigationEventMap>(type: K, listener: (event: NavigationEventMap[K]) => void): void {
    let set = this.listeners.get(type); if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(listener as Listener);
  }
  removeEventListener<K extends keyof NavigationEventMap>(type: K, listener: (event: NavigationEventMap[K]) => void): void { this.listeners.get(type)?.delete(listener as Listener); }
  private emit(type: string, event: unknown): void { for (const listener of [...this.listeners.get(type) ?? []]) (listener as (event: unknown) => void)(event); }
  navigate(url: string, options: NavigationNavigateOptions = {}): NavigationResult {
    url = resolve(this.list[this.index]!.url ?? '', url);
    const type: NavigationType = options.history === 'replace' ? 'replace' : 'push';
    return this.run(type, new Destination(url, null, null, -1, options.state), options.info, () => {
      const current = this.list[this.index]!;
      if (type === 'replace') { const next = this.entry(url, options.state, current.key); next.index = this.index; this.list[this.index] = next; return next; }
      this.list.splice(this.index + 1);
      const next = this.entry(url, options.state, undefined); next.index = this.list.length; this.list.push(next); this.index = next.index;
      return next;
    });
  }
  traverseTo(key: string, options: NavigationOptions = {}): NavigationResult {
    const target = this.list.find(entry => entry.key === key);
    if (!target) { const result = new Result(); result.fail(domError('InvalidStateError', 'No history entry with key ' + key), false); return result; }
    if (target.index === this.index) { const result = new Result(); result.commit(target); result.finish(target); return result; }
    return this.run('traverse', new Destination(target.url ?? '', target.key, target.id, target.index, target.getState()), options.info, () => { this.index = target.index; return target; });
  }
  back(options?: NavigationOptions): NavigationResult { return this.step(-1, options); }
  forward(options?: NavigationOptions): NavigationResult { return this.step(1, options); }
  private step(delta: number, options?: NavigationOptions): NavigationResult {
    const target = this.list[this.index + delta];
    if (!target) { const result = new Result(); result.fail(domError('InvalidStateError', delta < 0 ? 'Cannot go back' : 'Cannot go forward'), false); return result; }
    return this.traverseTo(target.key, options);
  }
  private run(type: NavigationType, destination: Destination, info: unknown, commit: () => MemoryEntry): NavigationResult {
    // A new navigation aborts the one still finishing.
    const previous = this.ongoing;
    const signal = new Abort(), result = new Result(), event = new MemoryNavigateEvent(type, destination, signal, info);
    const ongoing = { signal, result, committed: false }; this.ongoing = ongoing;
    if (previous) { const error = domError('AbortError', 'Navigation was aborted'); previous.signal.abort(error); previous.result.fail(error, previous.committed); this.emit('navigateerror', { type: 'navigateerror', error }); }
    // Every listener may navigate itself: that one takes over, and this one changes nothing more.
    if (signal.aborted) return result;
    this.emit('navigate', event);
    if (signal.aborted) return result;
    if (event.defaultPrevented) {
      const error = domError('AbortError', 'Navigation was canceled');
      this.ongoing = undefined;
      result.fail(error, false); signal.abort(error); this.emit('navigateerror', { type: 'navigateerror', error }); return result;
    }
    const from = this.list[this.index]!, entry = commit();
    ongoing.committed = true; result.commit(entry);
    this.emit('currententrychange', { type: 'currententrychange', navigationType: type, from });
    if (signal.aborted) return result;
    Promise.all(event.handlers.map(async handler => handler())).then(() => {
      if (signal.aborted) return;
      if (this.ongoing === ongoing) this.ongoing = undefined;
      this.emit('navigatesuccess', { type: 'navigatesuccess' }); result.finish(entry);
    }, (error: unknown) => {
      if (signal.aborted) return;
      if (this.ongoing === ongoing) this.ongoing = undefined;
      this.emit('navigateerror', { type: 'navigateerror', error }); result.fail(error, true);
    });
    return result;
  }
}
/** Navigation provider for WindowState on hosts without a browser (created on first use). */
export function memoryNavigation(url: string | undefined): () => Navigation {
  let navigation: MemoryNavigation | undefined;
  return () => navigation ??= new MemoryNavigation(url ?? '/');
}

export function missingNavigation(): Navigation { throw new Error('window.navigation is not available on this host'); }
