// The recorder's writes while a program runs, in order and one at a time, beside the event loop that answers every
// DevTools command. On a busy disk one rename over an existing file takes hundreds of milliseconds, and the note about a command
// that such a write held up is a write as well.
import type { LaterFs } from "./record-trace.ts";

export class RecordDisk {
  /** A job handles its own failure: the ones behind it run whatever became of it. */
  private readonly jobs: { bytes: number; run: () => Promise<void> }[] = [];
  private readonly waiters: (() => void)[] = [];
  private busy = false;
  /** Frame bytes that wait for the disk: memory of the driver. */
  bytes = 0;

  add(run: () => Promise<void>, bytes = 0): void {
    this.jobs.push({ bytes, run });
    this.bytes += bytes;
    if (!this.busy) this.next();
  }

  private next(): void {
    const job = this.jobs.shift();
    this.busy = job !== undefined;
    if (job) {
      const done = (): void => {
        this.bytes -= job.bytes;
        this.next();
      };
      void job.run().then(done, done);
    } else for (const wake of this.waiters.splice(0)) wake();
  }

  /** Every write added so far, and whatever came meanwhile, is done: none is under way when the caller goes on. */
  async flushed(): Promise<void> {
    while (this.busy) await new Promise<void>(resolve => { this.waiters.push(resolve); });
  }
}

/** Replace `path` in one step: a crash leaves it as it was or complete. */
export async function replaceLater(fs: LaterFs, path: string, text: string): Promise<void> {
  await fs.write(path + ".new", text);
  await fs.rename(path + ".new", path);
}
