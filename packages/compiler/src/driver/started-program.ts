// A program that a host has started for `lith run`, `test` or `watch`.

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

/** How long the output of a program that has ended is still read: a helper it left behind may keep the pipe open for ever. */
export const OUTPUT_GRACE_MS = 1000;
