import type { Feed } from "@typelith/bindgen-runtime/transport";

export interface EventFeedOptions {
  readonly latest?: boolean | undefined;
  readonly discardOnClose?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

export class EventFeed<T> implements Feed<T>, AsyncIterableIterator<T> {
  readonly #cleanup: () => void | Promise<void>;
  readonly #latest: boolean;
  readonly #items: T[] = [];
  #reader: ((result: IteratorResult<T>) => void) | undefined;
  #closed = false;
  #closing: Promise<void> | undefined;
  readonly #discard: boolean;
  #failure: { error: unknown } | undefined;
  readonly #signal: AbortSignal | undefined;
  readonly #onAbort: (() => void) | undefined;

  get closed(): boolean { return this.#closed; }

  fail(error: unknown): void {
    if (this.#closed) return;
    this.#failure = { error };
    this.#finish();
    // A failed producer is released at once: `for await` calls no return() after next() rejects. close() reports the same result.
    this.startCleanup().catch(() => {});
  }

  constructor(cleanup: () => void | Promise<void>, options: EventFeedOptions = {}) {
    this.#latest = options.latest ?? false;
    this.#discard = options.discardOnClose ?? this.#latest;
    this.#cleanup = cleanup;
    this.#signal = options.signal;
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        this.#closed = true;
        this.#closing = Promise.resolve();
      } else {
        this.#onAbort = () => { this.close().catch(() => {}); };
        options.signal.addEventListener("abort", this.#onAbort, { once: true });
      }
    }
  }

  #finish(): void {
    this.#closed = true;
    if (this.#onAbort !== undefined) this.#signal?.removeEventListener("abort", this.#onAbort);
    this.#reader?.({ done: true, value: undefined });
    this.#reader = undefined;
  }

  push(value: T): void {
    if (this.#closed) return;
    const reader = this.#reader;
    if (reader) {
      this.#reader = undefined;
      reader({ done: false, value });
    } else {
      if (this.#latest) this.#items.length = 0;
      this.#items.push(value);
    }
  }
  async next(): Promise<IteratorResult<T>> {
    if (this.#items.length) return { done: false, value: this.#items.shift()! };
    if (this.#failure) {
      const { error } = this.#failure;
      this.#failure = undefined;
      throw error;
    }
    if (this.#closed) return { done: true, value: undefined };
    if (this.#reader) throw new TypeError("Concurrent reads on a feed");
    const result = await new Promise<IteratorResult<T>>(resolve => { this.#reader = resolve; });
    if (result.done && this.#failure) {
      const { error } = this.#failure;
      this.#failure = undefined;
      throw error;
    }
    return result;
  }
  /** Producer completion leaves queued events available to the reader. */
  end(): void {
    if (this.#closed) return;
    this.#finish();
  }
  close(): Promise<void> {
    this.end();
    this.#failure = undefined;
    if (this.#discard) this.#items.length = 0;
    return this.startCleanup();
  }
  private startCleanup(): Promise<void> {
    if (this.#closing !== undefined) return this.#closing;
    let run: (() => void) | undefined;
    const promise = new Promise<void>((resolve, reject) => {
      run = () => {
        try { Promise.resolve(this.#cleanup()).then(resolve, reject); }
        catch (error) { reject(error); }
      };
    });
    this.#closing = promise;
    run!();
    return promise;
  }
  async return(): Promise<IteratorResult<T>> {
    await this.close();
    return { done: true, value: undefined };
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
  [Symbol.asyncIterator](): AsyncIterableIterator<T> { return this; }
}

export function latestFeed<T>(
  cleanup: () => void | Promise<void>,
  options?: { readonly signal?: AbortSignal | undefined },
): EventFeed<T> {
  return new EventFeed<T>(cleanup, { latest: true, signal: options?.signal });
}
export function queuedFeed<T>(
  cleanup: () => void | Promise<void>,
  options?: { readonly discardOnClose?: boolean | undefined; readonly signal?: AbortSignal | undefined },
): EventFeed<T> {
  return new EventFeed<T>(cleanup, { latest: false, discardOnClose: options?.discardOnClose ?? false, signal: options?.signal });
}

export function aborted(signal: AbortSignal): Promise<void> {
  return signal.aborted ? Promise.resolve() : new Promise(resolve => { signal.addEventListener("abort", () => resolve(), { once: true }); });
}

type StartFeed<T> = (emit: (value: T) => void, signal: AbortSignal, end: () => void) => Promise<void>;

/** `outer`: the caller's signal. It closes the feed, and once aborted nothing is started. */
function subscribe<T>(
  latest: boolean,
  start: StartFeed<T>,
  outer: AbortSignal | undefined,
  discardOnClose?: boolean,
): Feed<T> {
  const controller = new AbortController();
  const feed: EventFeed<T> = new EventFeed<T>(async () => {
    controller.abort();
    await ready;
  }, { latest, discardOnClose, signal: outer });
  const ready = feed.closed ? Promise.resolve() : start(
    value => feed.push(value),
    controller.signal,
    () => { feed.end(); controller.abort(); },
  ).catch(error => {
    feed.fail(error);
    controller.abort();
  });
  return feed;
}

export function latest<T>(start: StartFeed<T>, outer?: AbortSignal): Feed<T> { return subscribe(true, start, outer); }
export function queued<T>(
  start: StartFeed<T>,
  outer?: AbortSignal,
  options?: { readonly discardOnClose?: boolean | undefined },
): Feed<T> {
  return subscribe(false, start, outer, options?.discardOnClose);
}

export type PullResult<T> = { readonly done: true } | { readonly done: false; readonly value: T };

/** A pull-driven feed: `read` runs only while a reader waits in `next()`. `cleanup` stops any in-flight read when closed or aborted. */
export function pulled<T>(
  read: (signal: AbortSignal) => Promise<PullResult<T>>,
  cleanup: () => void | Promise<void>,
  outer?: AbortSignal,
): Feed<T> {
  const controller = new AbortController();
  let pending: Promise<PullResult<T>> | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  let onAbort: (() => void) | undefined;
  const finish = () => {
    closed = true;
    if (onAbort !== undefined) outer?.removeEventListener("abort", onAbort);
  };
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing;
    finish();
    controller.abort();
    closing = (async () => {
      try { await cleanup(); } finally { await pending?.catch(() => {}); }
    })();
    return closing;
  };
  if (outer !== undefined) {
    if (outer.aborted) {
      closed = true;
      controller.abort();
      closing = Promise.resolve();
    } else {
      onAbort = () => { void close().catch(() => {}); };
      outer.addEventListener("abort", onAbort, { once: true });
    }
  }
  const iterator: Feed<T> & AsyncIterableIterator<T> = {
    async next(): Promise<IteratorResult<T>> {
      if (closed) return { done: true, value: undefined };
      const attempt = read(controller.signal);
      const isPrimary = pending === undefined;
      if (isPrimary) pending = attempt;
      try {
        const res = await attempt;
        if (res.done || closed) {
          if (isPrimary) { pending = undefined; await close(); }
          return { done: true, value: undefined };
        }
        return { done: false, value: res.value };
      } catch (error) {
        if (isPrimary) { pending = undefined; await close(); }
        throw error;
      } finally {
        if (isPrimary && pending === attempt) pending = undefined;
      }
    },
    close,
    async return(): Promise<IteratorResult<T>> {
      await close();
      return { done: true, value: undefined };
    },
    [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]() { return iterator; },
  };
  return iterator;
}
