import type { Feed } from "@lapisui/capability-types";
import { aborted, queued } from "@lapisui/capability-types/feed";

/** Fan-out feed source bound to a shortcut's lifetime. Closing the shortcut ends every reader;
 *  a reader's own close or AbortSignal releases only that reader. */
export class Channel<T> {
  readonly #listeners = new Set<(value: T) => void>();
  readonly #lifetime = new AbortController();

  push(value: T): void {
    if (this.#lifetime.signal.aborted) return;
    for (const emit of [...this.#listeners]) emit(value);
  }

  end(): void {
    if (this.#lifetime.signal.aborted) return;
    this.#listeners.clear();
    this.#lifetime.abort();
  }

  feed(opts?: { signal?: AbortSignal }): Feed<T> {
    const signal = opts?.signal ? AbortSignal.any([this.#lifetime.signal, opts.signal]) : this.#lifetime.signal;
    return queued<T>(async (emit, stop) => {
      this.#listeners.add(emit);
      try { await aborted(stop); } finally { this.#listeners.delete(emit); }
    }, signal);
  }
}
