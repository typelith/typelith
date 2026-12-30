import { forgetChild, forgetDir, hold, release, stopping, tell, told, trackChild, trackDir } from "lith:native:compiler";
import { rmSync } from "lith:fs";
import type { ProcessIdentity } from "lith:process";
import type { Stoppable } from "../../compiler/src/driver/started-program.ts";

/** A child as the thread of the signals has to know it; without an identity it had ended before anybody could ask. */
export interface NativeChild extends Stoppable {
  readonly identity: ProcessIdentity | null;
  /** It leads a group, and what it starts ends with it. */
  readonly tree?: boolean;
  /** It shares the terminal, where Ctrl-C reaches it without the driver. */
  readonly inTerminal?: boolean;
}

/** `tool` is undefined when it could not be started. */
export interface StartedTool<T> {
  readonly tool: NativeChild | undefined;
  readonly result: Promise<T>;
}

/**
 * The temporary directories the driver made and has not removed yet, and the programs and tools it started that have not ended yet. A signal
 * ends the driver before the `finally` that removes or stops them runs. The module lith:native:compiler answers it on a thread of its own,
 * whatever the main thread is doing: it passes the signal on, kills what is left after a grace, removes the directories and ends the process.
 */
export class LiveWork {
  private readonly programs = new Set<Stoppable>();
  /** Those `lith watch` runs and the tools of a build: they end with the driver. */
  private readonly watched = new Set<Stoppable>();

  /** Starts a child or makes a directory, and has it tracked before a signal can end the driver. After one, `stopped` stands for it inside of `telling`. */
  making<T>(make: () => T, stopped?: (signal: number) => T): T {
    const signal = hold();
    if (signal !== 0) {
      if (stopped !== undefined) return stopped(signal);
      throw new Error("lith was ended by signal " + signal);
    }
    try { return make(); } finally { release(); }
  }

  /** `work` runs a program and writes what became of it. A signal meanwhile ends the driver only after that, or after a limited wait. */
  async telling<T>(work: () => Promise<T>, written: () => Promise<void>): Promise<T> {
    tell();
    try { return await work(); } finally {
      await written();
      told();
    }
  }

  /** `make` makes a directory and returns its path. */
  addDir(make: () => string): string {
    return this.making(() => {
      const dir = make();
      trackDir(dir);
      return dir;
    });
  }

  removeDir(dir: string): void {
    rmSync(dir, { recursive: true, force: true });
    forgetDir(dir);
  }

  /** Tracks a program that was started inside of `making`, until it ends; returns it. */
  track<T extends NativeChild>(program: T, watched = false): T {
    const { identity } = program, live = watched ? this.watched : this.programs;
    live.add(program);
    if (identity !== null) trackChild(identity.pid, identity.started, program.tree === true, program.inTerminal === true);
    const forget = (): void => {
      live.delete(program);
      if (identity !== null) forgetChild(identity.pid, identity.started);
    };
    program.exited.then(forget, forget);
    return program;
  }

  /** Starts a tool of the build and tracks it until it ends. Its result never comes once a signal ends the driver: being stopped is no failure to report. */
  async tool<T>(start: () => StartedTool<T>): Promise<T> {
    const { result } = this.making(() => {
      const started = start();
      if (started.tool !== undefined) this.track(started.tool, true);
      return started;
    });
    const value = await result;
    return stopping() ? new Promise<T>(() => {}) : value;
  }

  /** For an exit without a signal: whatever is still running ends with the driver. */
  stop(): void {
    for (const program of this.programs) program.kill("SIGTERM");
    this.programs.clear();
    for (const program of this.watched) program.kill("SIGKILL");
    this.watched.clear();
  }
}
