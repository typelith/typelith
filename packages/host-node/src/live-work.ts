import type { Stoppable } from "../../compiler/src/driver/started-program.ts";
import { stopProgram } from "../../compiler/src/driver/watch/stop-program.ts";

/** A signal ends the driver within two seconds: what a program or a tool of the build gets of them before SIGKILL. */
const INTERRUPT_GRACE_MS = 1500;

/** What the state machine needs from the host's process. */
export interface ProcessControl {
  onSignal(signal: string, handler: () => void): void;
  signalNumber(signal: string): number | undefined;
  flushOutput?(): Promise<void>;
  exit(code: number): void;
  removeDir(dir: string): void;
}

/**
 * The temporary directories the driver made and has not removed yet (`lith run`'s executable, watch and build work
 * directories) and the programs it started that have not ended yet. A signal ends the driver before the `finally` that
 * removes / stops them runs, so the signal handler does it: otherwise the program outlives `lith watch`
 * and keeps every pipe it inherited open, which is how a test harness waiting for the watch's 'close' hung for 40
 * minutes. The handler runs only when the main thread is free. The native host has the same in Rust, on the thread of the signal
 * (crates/lith-checker/host/src/stop.rs).
 */
export class LiveWork {
  private readonly process: ProcessControl;
  private readonly dirs = new Set<string>();
  private readonly programs = new Set<Stoppable>();
  /** Those `lith watch` runs and the tools of a build: they end with the driver, by SIGKILL if they ignore the signal. */
  private readonly watched = new Set<Stoppable>();
  private armed = false;
  private stopping = false;

  constructor(process: ProcessControl) {
    this.process = process;
  }

  addDir(dir: string): string {
    this.arm();
    this.dirs.add(dir);
    return dir;
  }

  removeDir(dir: string): void {
    this.dirs.delete(dir);
    this.process.removeDir(dir);
  }

  /** Tracks a started program until it ends; returns it. */
  track<T extends Stoppable>(program: T, watched = false): T {
    this.arm();
    const live = watched ? this.watched : this.programs;
    live.add(program);
    // After a signal the leader can exit and close both pipes while a helper still owns the group.
    const forget = (): void => { if (!this.stopping) live.delete(program); };
    program.exited.then(forget, forget);
    return program;
  }

  /** Tracks a tool of the build until it ends. Its result never comes once a signal ends the driver: being stopped is no failure to report. */
  async tool<T>(tool: Stoppable, result: Promise<T>): Promise<T> {
    this.track(tool, true);
    const value = await result;
    return this.stopping ? new Promise<T>(() => {}) : value;
  }

  /** For an exit without a signal: whatever is still running ends with the driver. */
  stop(): void {
    for (const program of this.programs) program.kill("SIGTERM");
    this.programs.clear();
    this.killWatched();
  }

  private killWatched(): void {
    for (const program of this.watched) program.kill("SIGKILL");
    this.watched.clear();
  }

  private arm(): void {
    if (this.armed) return;
    this.armed = true;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) this.process.onSignal(signal, () => this.interrupted(signal));
  }

  private interrupted(signal: string): void {
    if (this.stopping) return;
    this.stopping = true;
    const watched = [...this.watched];
    for (const program of watched) program.kill(signal);
    const stopping = [...this.programs].map(program => stopProgram(program, signal, INTERRUPT_GRACE_MS));
    this.programs.clear();
    const end = (): void => {
      // Remaining group members and whatever the watch started meanwhile.
      this.killWatched();
      for (const dir of this.dirs) this.process.removeDir(dir);
      this.process.exit(128 + (this.process.signalNumber(signal) ?? 0));
    };
    if (watched.length === 0 && stopping.length === 0) return end();
    // One deadline for the whole shutdown, including inherited output pipes.
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, INTERRUPT_GRACE_MS); });
    const settled = Promise.allSettled([...stopping, ...watched.map(program => program.exited)])
      .then(() => this.process.flushOutput?.());
    void Promise.race([settled, deadline]).then(() => {
      clearTimeout(timer);
      end();
    });
  }
}
