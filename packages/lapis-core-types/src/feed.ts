import type { Feed } from "@typelith/bindgen-runtime/transport";

export interface EventFeedOptions {
  readonly latest?: boolean;
  readonly discardOnClose?: boolean;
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

  fail(error: unknown): void {
    if (this.#closed) return;
    this.#failure = { error };
    this.#closed = true;
    this.#reader?.({ done: true, value: undefined });
    this.#reader = undefined;
    // A failed producer is released at once: `for await` calls no return() after next() rejects. close() reports the same result.
    this.startCleanup().catch(() => {});
  }

  constructor(cleanup: () => void | Promise<void>, options: EventFeedOptions = {}) {
    this.#latest = options.latest ?? false;
    this.#discard = options.discardOnClose ?? this.#latest;
    this.#cleanup = cleanup;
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
    this.#closed = true;
    this.#reader?.({ done: true, value: undefined });
    this.#reader = undefined;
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

export function latestFeed<T>(cleanup: () => void | Promise<void>): EventFeed<T> {
  return new EventFeed<T>(cleanup, { latest: true });
}
export function queuedFeed<T>(
  cleanup: () => void | Promise<void>,
  options?: { readonly discardOnClose?: boolean },
): EventFeed<T> {
  return new EventFeed<T>(cleanup, { latest: false, discardOnClose: options?.discardOnClose ?? false });
}

type StartFeed<T> = (emit: (value: T) => void, signal: AbortSignal) => Promise<void>;

/** `outer`: the caller's signal. It closes the feed, and once aborted nothing is started. */
function subscribe<T>(latest: boolean, start: StartFeed<T>, outer: AbortSignal | undefined): Feed<T> {
  const controller = new AbortController();
  const feed: EventFeed<T> = new EventFeed<T>(async () => {
    controller.abort();
    await ready;
  }, { latest });
  const ready = outer?.aborted === true ? Promise.resolve() : start(value => feed.push(value), controller.signal).catch(error => {
    feed.fail(error);
    controller.abort();
  });
  const close = (): void => { feed.close().catch(() => {}); };
  if (outer?.aborted === true) close();
  else outer?.addEventListener("abort", close, { once: true, signal: controller.signal });
  return feed;
}

export function latest<T>(start: StartFeed<T>, outer?: AbortSignal): Feed<T> { return subscribe(true, start, outer); }
export function queued<T>(start: StartFeed<T>, outer?: AbortSignal): Feed<T> { return subscribe(false, start, outer); }
