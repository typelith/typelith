import type { ImageLoader } from '../../graphics/assets.js';

const BUDGET = 64 * 1024 * 1024;
type Ready<T> = (value: T | undefined) => void;
class Job<T> {
  readonly users = new Set<Ready<T>>();
  controller: AbortController | undefined;
  oversized: T | undefined;
  constructor(readonly loader: ImageLoader, readonly frame: number) {}
}

/** Shared by a native session or browser window. Only the host knows how to
 * consume the encoded Blob (bounded bytes or a browser object URL). */
export class ImageQueue<T> {
  private readonly jobs = new Map<string, Job<T>>();
  private readonly cache = new Map<string, { size: number; value: T }>();
  private bytes = 0;
  private running = 0;
  private frame = 0;
  private scheduled = false;
  private ready: Job<T>[] = [];
  constructor(private readonly prepare: (blob: Blob) => Promise<T>,
    private readonly release: (value: T) => void, private readonly schedule: (tick: () => void) => void) {}

  touch(key: string): T | undefined {
    const job = this.jobs.get(key);
    if (job && !job.controller) {
      this.jobs.delete(key);
      this.jobs.set(key, job);
      if (job.frame <= this.frame) this.ready.push(job);
    }
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit.value;
  }
  forget(key: string): void {
    const hit = this.cache.get(key);
    if (!hit) return;
    this.cache.delete(key);
    this.bytes -= hit.size;
    this.release(hit.value);
  }
  request(loader: ImageLoader, done: Ready<T>): () => void {
    const key = loader.key, hit = this.touch(key);
    if (hit !== undefined) { done(hit); return () => {}; }
    const job = this.jobs.get(key) ?? new Job<T>(loader, this.frame + 2);
    this.jobs.set(key, job);
    job.users.add(done);
    if (!job.controller) this.scheduleTick();
    return () => {
      if (!job.users.delete(done) || job.users.size) return;
      if (this.jobs.get(key) === job) {
        this.jobs.delete(key);
        job.controller?.abort();
      }
      if (job.oversized !== undefined) this.release(job.oversized);
    };
  }
  private scheduleTick(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.schedule(() => {
      this.scheduled = false;
      this.frame++;
      // The first tick presents the cell. Only survivors of that frame can start.
      this.ready = [];
      let fresh = false;
      for (const job of this.jobs.values()) {
        if (job.controller) continue;
        if (job.frame <= this.frame) this.ready.push(job);
        else fresh = true;
      }
      if (fresh) this.scheduleTick();
      this.pump();
    });
  }
  private pump(): void {
    while (this.running < 6 && this.ready.length) {
      const job = this.ready.pop()!;
      if (!job.users.size || job.controller) continue;
      this.running++;
      job.controller = new AbortController();
      void this.run(job, job.controller.signal);
    }
  }
  private async run(job: Job<T>, signal: AbortSignal): Promise<void> {
    const key = job.loader.key;
    let value: T | undefined;
    try {
      const blob = await job.loader.load(signal);
      if (signal.aborted) return;
      value = await this.prepare(blob);
      if (signal.aborted) { this.release(value); return; }
      if (blob.size > BUDGET) job.oversized = value;
      else {
        this.bytes += blob.size;
        this.cache.set(key, { size: blob.size, value });
        while (this.bytes > BUDGET) this.forget(this.cache.keys().next().value!);
      }
    } catch {
      // A synchronous throw must not recursively drain the entire stack.
      await Promise.resolve();
      if (signal.aborted) return;
    } finally {
      this.running--;
      if (this.jobs.get(key) === job) this.jobs.delete(key);
      this.pump();
    }
    for (const done of job.users) done(value);
    if (job.oversized === undefined) job.users.clear();
  }
  dispose(): void {
    this.ready = [];
    for (const job of this.jobs.values()) job.controller?.abort();
    this.jobs.clear();
    for (const key of this.cache.keys()) this.forget(key);
  }
}
