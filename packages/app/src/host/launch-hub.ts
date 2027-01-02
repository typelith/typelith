import { PlatformError, type Feed, type Lease } from "@lapisui/capability-types";
import { queued, queuedFeed } from "@lapisui/capability-types/feed";
import type { Launch } from "../contract.d.ts";

export interface LaunchHubOptions<Raw> {
  readonly materialize: (raw: Raw) => Launch;
  /** Pulls one launch from a native backlog (macOS delegate, Android LapisIntents) on demand. */
  readonly pullExternal?: () => Raw | null;
  /** Starts listening for external notifications; `wake` pulls if a reader is currently awaiting next(). */
  readonly watch?: (wake: () => void, fail: (error: unknown) => void) => Lease;
  /** Runs once before the first enqueue or read (e.g. cold-start argv). */
  readonly init?: () => void;
}

/**
 * Single-reader pull-based launch queue built on queuedFeed. Launches arriving while nobody reads stay buffered;
 * an item is removed only at the synchronous point where an open feed's next() resolves with it, so closing
 * a feed mid-delivery never loses a launch and never delivers one twice.
 */
export class LaunchHub<Raw> {
  readonly #queue: Raw[] = [];
  #head = 0;
  readonly #materialize: (raw: Raw) => Launch;
  readonly #pullExternal: (() => Raw | null) | undefined;
  readonly #watch: ((wake: () => void, fail: (error: unknown) => void) => Lease) | undefined;
  readonly #init: (() => void) | undefined;
  #initialized = false;
  #active = false;
  #deliver: ((raw: Raw) => void) | undefined;
  #failActive: ((error: unknown) => void) | undefined;

  constructor(options: LaunchHubOptions<Raw>) {
    this.#materialize = options.materialize;
    this.#pullExternal = options.pullExternal;
    this.#watch = options.watch;
    this.#init = options.init;
  }

  #ensureInit(): void {
    if (this.#initialized) return;
    this.#initialized = true;
    this.#init?.();
  }

  #takeQueued(): Raw | undefined {
    if (this.#head >= this.#queue.length) return undefined;
    const raw = this.#queue[this.#head++]!;
    if (this.#head === this.#queue.length) {
      this.#queue.length = 0;
      this.#head = 0;
    }
    return raw;
  }

  enqueue(raw: Raw): void {
    this.#ensureInit();
    const deliver = this.#deliver;
    if (deliver !== undefined) {
      this.#deliver = undefined;
      deliver(raw);
      return;
    }
    this.#queue.push(raw);
  }

  #wake(): void {
    if (this.#deliver === undefined || this.#pullExternal === undefined) return;
    let raw: Raw | null;
    try { raw = this.#pullExternal(); }
    catch (error) {
      this.#failActive?.(error);
      return;
    }
    if (raw === null) return;
    const deliver = this.#deliver;
    this.#deliver = undefined;
    deliver(raw);
  }

  open(opts?: { signal?: AbortSignal }): Feed<Launch> {
    const signal = opts?.signal;
    if (signal?.aborted) return queued(async () => {}, signal);
    if (this.#active) {
      return queued(async () => {
        throw new PlatformError("SYSTEM_POLICY", "another launches() feed is already open");
      }, signal);
    }
    this.#active = true;
    let watching = false;
    let observer: Lease | undefined;
    const hub = this;

    const deliver = (raw: Raw): void => {
      try { feed.push(hub.#materialize(raw)); }
      catch (error) { feed.fail(error); }
    };

    const fail = (error: unknown): void => { feed.fail(error); };
    this.#failActive = fail;

    const feed = queuedFeed<Launch>(() => {
      hub.#active = false;
      if (hub.#deliver === deliver) hub.#deliver = undefined;
      if (hub.#failActive === fail) hub.#failActive = undefined;
      const current = observer;
      observer = undefined;
      return current?.close();
    }, { discardOnClose: true, signal });

    const close = (): Promise<void> => feed.close();
    const next = (): Promise<IteratorResult<Launch>> => {
      if (feed.closed || hub.#deliver === deliver) return feed.next();
      hub.#ensureInit();
      if (!watching && hub.#watch !== undefined) {
        watching = true;
        try { observer = hub.#watch(() => hub.#wake(), fail); }
        catch (error) {
          feed.fail(error);
          return feed.next();
        }
      }
      const buffered = hub.#takeQueued();
      if (buffered !== undefined) {
        deliver(buffered);
        return feed.next();
      }
      if (hub.#pullExternal !== undefined) {
        let external: Raw | null;
        try { external = hub.#pullExternal(); }
        catch (error) {
          feed.fail(error);
          return feed.next();
        }
        if (external !== null) {
          deliver(external);
          return feed.next();
        }
      }
      hub.#deliver = deliver;
      return feed.next();
    };
    const iterator = {
      next,
      return: () => feed.return(),
      [Symbol.asyncIterator]() { return this; },
    };
    return {
      close,
      [Symbol.asyncDispose]: close,
      [Symbol.asyncIterator]: () => iterator,
    };
  }
}
