import type { Lease } from "@lapisui/capability-types";

/** On Android a named lapis.app.json backgroundTasks module exports its TaskEntry
 * as default or as its only named function. It runs without UI or GPU in a fresh
 * :task process. The window may run concurrently. Coordinate shared file writes
 * through a lock or a database. Quota expiry aborts signal. Finish or roll back
 * transactions and release locks before settling the task. */
export interface TaskContext {
  readonly id: string;
  readonly signal: AbortSignal;
}
export type TaskEntry = (context: TaskContext) => Promise<void>;

export interface ScheduleOptions {
  /** Minimum delay from now in milliseconds. */
  earliestStartMs?: number;
  /** At least 15 minutes. Incompatible with earliestStartMs and newMedia. */
  everyMs?: number;
  network?: "any" | "unmetered";
  charging?: boolean;
  /** Watch MediaStore images and videos. The service renews the trigger before running. */
  newMedia?: boolean;
}

/** Replace any schedule for this registered ID. Android chooses the wake time.
 * Periodic and media subscriptions survive reboot. Unknown IDs and incompatible
 * options reject with UNSUPPORTED_OPTION. Implemented on Android only; iOS, macOS, Windows, Linux and the Web reject with NOT_IMPLEMENTED.
 * (An iOS build accepts `backgroundTasks` in lapis.app.json and declares them, but nothing runs them.) */
export declare function schedule(id: string, options?: ScheduleOptions): Promise<void>;
export declare function cancel(id: string): Promise<void>;

/** Begins a short completion activity to finish work (e.g. flushing a save) before suspension or idle sleep.
 *  Close the returned Lease when finished. On Linux and Windows processes are not suspended, so the Lease is empty. */
export declare function begin(name: string): Promise<Lease>;
