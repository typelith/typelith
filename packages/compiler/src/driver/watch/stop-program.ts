// Stopping the program `lith watch` runs. It may handle SIGTERM (to save its state) or ignore it; neither may hold up a
// restart for ever, nor leave a program running after lith is gone.

import type { Stoppable } from "../started-program.ts";

export const STOP_GRACE_MS = 5000;
/** Sends `signal`, then SIGKILL to a program still running `graceMs` later; resolves once it has ended. */
export async function stopProgram(program: Stoppable, signal: string = "SIGTERM", graceMs: number = STOP_GRACE_MS): Promise<void> {
  const timer = setTimeout(() => program.kill("SIGKILL"), graceMs);
  try {
    program.kill(signal);
    await program.exited;
  } finally {
    clearTimeout(timer);
  }
}
