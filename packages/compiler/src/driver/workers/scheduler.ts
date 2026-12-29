// @typelith/compiler/driver shared task pool: N persistent Workers share one queue ordered by cost; an idle Worker takes the next
// largest task (dynamic self-scheduling + longest processing time first, LPT). The main thread is the only dispatcher, so "stealing" is just an idle Worker taking from the shared queue;
// no per-Worker deque is needed. Concurrency follows LITH_MAX_JOBS (logical core count if unset).
// Determinism: the pool only decides which Worker runs a task and when; results return to the caller's indices (one Promise per submitted task). That output does not depend on Worker count or
// completion order is a property of the tasks (own LLVMContext per unit; module emission only reads the whole-program view; see worker-tasks.ts).

import type { DriverWorker, DriverWorkerInit, WorkerHost } from "../host.ts";

interface Pending<TReq, TRep> {
  readonly req: TReq;
  readonly cost: number;
  readonly resolve: (rep: TRep) => void;
  readonly reject: (e: Error) => void;
}

interface Slot<TReq, TRep> {
  readonly worker: DriverWorker;
  /** Set only while the Worker owes a reply; whoever clears it settles the request, so each request settles once. */
  current: Pending<TReq, TRep> | undefined;
  /** Failed for good: gets no more work, its late replies are dropped, and close() still terminates it. */
  dead: boolean;
}

/** Effective concurrency: LITH_MAX_JOBS (positive integer) or the logical core count; a malformed value is an error, not a silent fallback. */
export function maxJobs(env: (name: string) => string | undefined, logicalCpus: number): number {
  const raw = env("LITH_MAX_JOBS");
  if (raw === undefined || raw === "") return Math.max(1, logicalCpus);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`LITH_MAX_JOBS must be a positive integer, got '${raw}'`);
  return n;
}

export class TaskPool<TReq, TRep> {
  private readonly slots: Slot<TReq, TRep>[] = [];
  private readonly queue: Pending<TReq, TRep>[] = [];
  private closing: Promise<void> | undefined;
  private lastFailure: Error | undefined;
  private pumpQueued = false;
  private batchSeq = 0;
  /** Factory that starts Workers on demand, and their limit. */
  private readonly spawnMore: () => DriverWorker;
  private readonly maxWorkers: number;

  private constructor(spawnMore: () => DriverWorker, maxWorkers: number) {
    this.spawnMore = spawnMore;
    this.maxWorkers = maxWorkers;
  }

  private adopt(worker: DriverWorker): Slot<TReq, TRep> {
    const slot: Slot<TReq, TRep> = { worker, current: undefined, dead: false };
    worker.onMessage((m) => {
      const p = slot.current;
      if (p === undefined) return;
      slot.current = undefined;
      p.resolve(m as TRep);
      this.pump();
    });
    worker.onError((e) => {
      this.fail(slot, "driver worker exited abnormally", e);
      this.pump();
    });
    this.slots.push(slot);
    return slot;
  }

  private failure(what: string, cause: unknown): Error {
    const error = new Error(`${what}: ${messageOf(cause)}`, { cause });
    this.lastFailure = error;
    return error;
  }

  private fail(slot: Slot<TReq, TRep>, what: string, cause: unknown): void {
    const error = this.failure(what, cause);
    const p = slot.current;
    slot.dead = true;
    slot.current = undefined;
    if (p !== undefined) p.reject(error);
  }

  /** Opens a pool of at most `jobs` Workers, started on demand: a new one starts only when queued tasks outnumber idle Workers (each loads the whole compiler; 20 modules should not start 96). */
  static open<TReq, TRep>(host: WorkerHost, init: DriverWorkerInit, jobs: number): TaskPool<TReq, TRep> {
    return new TaskPool<TReq, TRep>(() => host.spawn(init), jobs);
  }

  /** Batch number unique within this pool (Workers cache the shared context of a batch by it; no module-level counter). */
  newBatchId(): string {
    return `b${this.batchSeq++}`;
  }

  /** Number of Workers this pool may start. */
  get capacity(): number { return this.maxWorkers; }

  get size(): number {
    return this.slots.length;
  }

  /** Submits a task; a larger `cost` is dispatched earlier (equal costs in submission order). */
  run(req: TReq, cost: number): Promise<TRep> {
    if (this.closing !== undefined) return Promise.reject(new Error("TaskPool is closed"));
    return new Promise<TRep>((resolve, reject) => {
      const p: Pending<TReq, TRep> = { req, cost, resolve, reject };
      // Ordered insert (descending cost, submission order for equal costs); within one build the queue only grows to about the number of units
      let i = this.queue.length;
      while (i > 0 && (this.queue[i - 1]!.cost < cost)) i--;
      this.queue.splice(i, 0, p);
      // Tasks submitted synchronously in one turn are all queued before dispatch, so longest-first applies to the whole batch
      if (!this.pumpQueued) {
        this.pumpQueued = true;
        queueMicrotask(() => {
          this.pumpQueued = false;
          this.pump();
        });
      }
    });
  }

  private pump(): void {
    for (const slot of this.slots) if (!slot.dead && slot.current === undefined) this.dispatch(slot);
    // Tasks are still queued with no idle Worker: start more up to the limit (a dead Worker keeps its place and is not replaced)
    while (this.queue.length > 0 && this.slots.length < this.maxWorkers) {
      let slot: Slot<TReq, TRep>;
      try {
        slot = this.adopt(this.spawnMore());
      } catch (e) {
        this.failure("driver worker failed to start", e);
        break;
      }
      this.dispatch(slot);
    }
    // No live Worker is left to finish something and pump again: nobody would ever take the rest.
    if (this.queue.length > 0 && this.slots.every((s) => s.dead)) {
      const cause = this.lastFailure;
      for (const p of this.queue.splice(0)) p.reject(new Error(`all driver workers exited abnormally: ${messageOf(cause)}`, { cause }));
    }
  }

  private dispatch(slot: Slot<TReq, TRep>): void {
    const p = this.queue.shift();
    if (p === undefined) return;
    slot.current = p;
    try {
      slot.worker.post(p.req);
    } catch (e) {
      this.fail(slot, "driver worker dispatch failed", e);
    }
  }

  /** Close: queued tasks end with an error, in-flight tasks are awaited, all Workers are terminated; a repeated call is the same close. */
  close(): Promise<void> {
    if (this.closing === undefined) this.closing = this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    for (const p of this.queue.splice(0)) p.reject(new Error("TaskPool is closed"));
    const errors: unknown[] = [];
    await Promise.all(this.slots.map(async (slot) => {
      try {
        await slot.worker.terminate();
      } catch (e) {
        errors.push(e);
      }
      const p = slot.current;
      slot.dead = true;
      slot.current = undefined;
      if (p !== undefined) p.reject(new Error("TaskPool is closed"));
    }));
    if (errors.length > 0) throw new Error(`closing driver workers failed: ${errors.map(messageOf).join("; ")}`, { cause: errors[0] });
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
