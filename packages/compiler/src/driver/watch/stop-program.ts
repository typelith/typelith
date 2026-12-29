// Stopping the program `lith watch` runs. It may handle SIGTERM (to save its state) or ignore it; neither may hold up a
// restart for ever, nor leave a program running after lith is gone.

export interface Stoppable {
  readonly exited: Promise<number>;
  kill(signal?: string): void;
}

/**
 * Whether a host leaves `signal` to the terminal: Ctrl-C reaches every process of the foreground group, so a program that shares
 * the driver's terminal has had it, and a second one would run its handler again. (A `kill -INT` of the driver alone, from
 * elsewhere, then ends such a program by the SIGKILL after the grace.)
 */
export const fromTerminal = (signal: string | undefined, terminal: boolean): boolean => signal === "SIGINT" && terminal;

export const STOP_GRACE_MS = 5000;
/** How long the output of a program that has ended is still read: a helper it left behind may keep the pipe open for ever. */
export const OUTPUT_GRACE_MS = 1000;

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
