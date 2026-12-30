// Pure per-connection-epoch serialized GATT command queue (unit-tested without a device).
import { PlatformError } from "@lapisui/capability-types";

interface QueuedOp<T> {
  readonly run: () => void;
  readonly resolve: (v: T) => void;
  readonly reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export class GattEpochQueue {
  readonly #timeoutMs: number;
  readonly #onPoison: () => void;
  readonly #queue: QueuedOp<unknown>[] = [];
  #active: QueuedOp<unknown> | undefined = undefined;
  #poisoned = false;

  constructor(timeoutMs: number, onPoison: () => void) {
    this.#timeoutMs = timeoutMs;
    this.#onPoison = onPoison;
  }

  get poisoned(): boolean { return this.#poisoned; }

  enqueue<T>(start: () => string | undefined): Promise<T> {
    if (this.#poisoned) return Promise.reject(new PlatformError("HARDWARE_UNAVAILABLE", "BLE connection epoch is closed"));
    return new Promise<T>((resolve, reject) => {
      const op: QueuedOp<T> = {
        run: () => {
          op.timer = setTimeout(() => {
            this.poison("GATT operation timed out; retiring connection epoch");
          }, this.#timeoutMs);
          let failure: unknown;
          try {
            const message = start();
            if (message !== undefined && message !== "") failure = new PlatformError("INTERNAL", message);
          } catch (e) { failure = e; }
          if (failure !== undefined) this.complete(undefined, failure);
        },
        resolve,
        reject,
        timer: undefined,
      };
      this.#queue.push(op as QueuedOp<unknown>);
      this.#pump();
    });
  }

  complete(value: unknown, error?: unknown): void {
    const cur = this.#active;
    if (cur === undefined) return;
    this.#active = undefined;
    if (cur.timer !== undefined) clearTimeout(cur.timer);
    if (error !== undefined) cur.reject(error);
    else cur.resolve(value);
    this.#pump();
  }

  poison(reason: string): void {
    if (this.#poisoned) return;
    this.#poisoned = true;
    const err = new PlatformError("HARDWARE_UNAVAILABLE", reason);
    const active = this.#active;
    this.#active = undefined;
    if (active !== undefined) {
      if (active.timer !== undefined) clearTimeout(active.timer);
      active.reject(err);
    }
    while (this.#queue.length > 0) {
      this.#queue.shift()!.reject(err);
    }
    this.#onPoison();
  }

  #pump(): void {
    if (this.#poisoned || this.#active !== undefined || this.#queue.length === 0) return;
    this.#active = this.#queue.shift()!;
    this.#active.run();
  }
}
