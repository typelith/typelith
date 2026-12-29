// lith:process — the running process and child processes.
// Names and semantics follow Node's `process` (argv, env, cwd, exit, execPath, pid, platform, arch), `os.availableParallelism`
// and `child_process.spawnSync`. Rust side: crates/lith/src/rt/process.rs
// → crates/lith-io/src/process.rs (std::process); argv / exit are the runtime's (lith:internal:runtime, via ../process-ops.ts).
//
//   import * as process from "lith:process";
//   const r = process.spawnSync("clang", ["--version"]);           // run to completion, output captured
//   const r2 = await process.spawnAsync("clang", ["-c", "a.ll"]);  // the same without blocking (a process pool)
//   const child = process.spawnPiped("node", ["server.js"]);       // long-lived child, synchronous pipe reads / writes
//   const app = process.spawn("./app", [], { stdio: "inherit", fds: [fd] }); // long-lived child: pid, kill, exited
//   process.onSignal("SIGINT", () => app.kill());                  // Node's process.on("SIGINT", …)
//
// Only programs that import it contain this
// file, and only they compute argv / env at start-up.

import { Process, Os, StaticAsset } from "lith:internal:system";
import type { ChildExitStatus, PipedChildProcess as NativePipedChildProcess, ChildProcess as NativeChildProcess, ChildOutput, PseudoTerminal } from "lith:internal:system";
import { hostWriteBytes } from "lith:internal:runtime";
import { __utf8Decode } from "../text/text-encoding.js";
import { __abortSignalAdd, __abortSignalRemove, type AbortSignal as RuntimeSignal } from "../streams/abort.js";
import { setTimeout, clearTimeout } from "../async/timers.js";
import { __setCapture, __hasCapture, __setCaptureFallback } from "../async/promise.js";
import { __processArgs, __processExit } from "../fs/process-ops.js";
import { Uint8Array as RtUint8Array, __decodeView } from "../binary/buffer.js";
import { Error as RtError, TypeError } from "../values/errors.js";
import { __bytesOf } from "../binary/bytes-util.js";

/** The absolute path of the running executable. */
export const execPath: string = Process.executablePath();

function startArgs(): string[] {
  // Node's layout: [execPath, script, ...arguments]. A native program has no script: argv[1] is the program as it was
  // invoked (the OS argv[0]), so `argv.slice(2)` is the arguments on both.
  const out: string[] = [execPath];
  const os = __processArgs();
  for (const a of os) out.push(a);
  if (os.length === 0) out.push(execPath);
  return out;
}

/** [execPath, the program as invoked, ...arguments] — `argv.slice(2)` are the arguments, as on Node. */
export const argv: string[] = startArgs();

// The OS's "KEY=value" entries (execve's envp form, in the OS order; crates/lith/src/rt/process.rs process_env)
function startEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const kv of Process.environment()) {
    const i = kv.indexOf("=");
    if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

/** The environment at start-up. Assignments change what child processes get by default (as on Node), not the OS
 *  environment of this process. */
export const env: Record<string, string | undefined> = startEnv();

/** The process id. */
export const pid: number = Process.processId();
export const ppid: number = Process.parentProcessId();

export function chdir(path: string): void {
  Process.changeDirectory(path);
}

/** One process, never a later one that got the same pid. Plain data: store it to recognise a child after a restart. */
export interface ProcessIdentity {
  readonly pid: number;
  /** When it started, as opaque text. */
  readonly started: string;
}

export interface KillOptions {
  /** Signal everything descended from the process too. */
  tree?: boolean;
}

/** The identity of the running process `pid`; null when there is none. */
export function identify(pid: number): ProcessIdentity | null {
  const started = Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff ? Process.startedAt(pid) : undefined;
  return started === undefined ? null : { pid, started };
}

/** Send `signal` to a process (Node's `process.kill`; one that does not exist throws ESRCH). Given an identity instead of a
 *  pid, a process that is gone is `false` and nothing is signalled, even if its pid is in use again. */
export function kill(pid: number, signal?: string | number): boolean;
export function kill(process: ProcessIdentity, signal?: string | number, options?: KillOptions): boolean;
export function kill(target: number | ProcessIdentity, signal: string | number = "SIGTERM", options: KillOptions = {}): boolean {
  const pid = typeof target === "number" ? target : target.pid;
  const n = typeof signal === "number" ? signal : signalNumber(signal);
  if (n === undefined || !Number.isInteger(n) || n < 0 || n > 0x7fffffff) throw new TypeError("Unknown signal: " + String(signal));
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) throw new RangeError("Invalid process id");
  if (typeof target !== "number") return Process.sendSignalTo(pid, target.started, n, options.tree === true);
  if (options.tree === true) throw new TypeError("kill: a tree is killed by identity (identify(pid)), not by pid");
  Process.sendSignal(pid, n);
  return true;
}

/** Monotonic nanoseconds. The two native fields stay exact across long uptimes. */
export function hrtime(): bigint {
  const t = Process.monotonicTime();
  return BigInt(t.seconds) * 1000000000n + BigInt(t.nanoseconds);
}

export interface Terminal {
  readonly isTTY: boolean;
  readonly columns: number | undefined;
  readonly rows: number | undefined;
}

// Classes, so that they go where a ReadableStream or a WritableStream is asked for: `body.pipeTo(stdout())`.
export class StandardOutput extends WritableStream<Uint8Array> {
  readonly isTTY: boolean;
  readonly columns: number | undefined;
  readonly rows: number | undefined;

  /** @internal */
  constructor(fd: number) {
    super({
      write(chunk: unknown): void {
        if (!(chunk instanceof RtUint8Array)) throw new TypeError("This stream accepts only Uint8Array chunks");
        const window = __decodeView(chunk)!;
        hostWriteBytes(fd, window.token, window.start, window.size);
        // A shared view may already differ from the bytes the runtime buffered.
        if (fd === 1) Process.flushOutput();
      },
    });
    const size = Process.terminalSize(fd);
    this.isTTY = size.columns !== undefined;
    this.columns = size.columns;
    this.rows = size.rows;
  }
}

export class StandardInput extends ReadableStream<Uint8Array> {
  readonly isTTY: boolean;
  readonly columns: number | undefined;
  readonly rows: number | undefined;

  /** @internal */
  constructor() {
    const reader = Process.standardInput().getReader();
    super({
      type: "bytes",
      async pull(controller: ReadableByteStreamController): Promise<void> {
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          controller.byobRequest?.respond(0); // a read that waits with its own buffer ends here
        } else controller.enqueue(chunk.value);
      },
      cancel(reason: unknown): Promise<void> { return reader.cancel(reason); },
    });
    const size = Process.terminalSize(0);
    this.isTTY = size.columns !== undefined;
    this.columns = size.columns;
    this.rows = size.rows;
  }
}

export function stdin(): StandardInput {
  return new StandardInput();
}

/** Read one line without its line ending. Only a terminal gets the prompt and has echo disabled.
 * On Windows, terminating a worker cannot wake a pending console or pipe read. */
export function readPassword(prompt: string): Promise<string> {
  return Process.readPassword(prompt);
}

export function stdout(): StandardOutput {
  return new StandardOutput(1);
}

export function stderr(): StandardOutput {
  return new StandardOutput(2);
}

export interface SleepOptions { signal?: AbortSignal; }

export function sleep(ms: number, options?: SleepOptions): Promise<void> {
  const signal = options?.signal as unknown as RuntimeSignal | undefined;
  return new Promise<void>((resolve, reject) => {
    if (signal === undefined) {
      setTimeout(() => resolve(undefined), ms);
      return;
    }
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout((): void => {
      __abortSignalRemove(signal, abort);
      resolve(undefined);
    }, ms);
    __abortSignalAdd(signal, abort);
  });
}

function nodePlatform(os: string): string {
  return os === "macos" ? "darwin" : os === "windows" ? "win32" : os;
}

function nodeArch(arch: string): string {
  return arch === "x86_64" ? "x64" : arch === "aarch64" ? "arm64" : arch === "x86" ? "ia32" : arch;
}

/** Node's names: "linux", "darwin", "win32", … (others as Rust names them). */
export const platform: string = nodePlatform(Os.platform());

/** Node's names: "x64", "arm64", "ia32", … (others as Rust names them). */
export const arch: string = nodeArch(Os.architecture());

/** The current directory. */
export function cwd(): string {
  return Process.currentDirectory();
}

/** End the process now with `code` (default 0); standard output written so far is flushed. */
export function exit(code?: number): never {
  __processExit(code === undefined ? 0 : code);
  throw new RtError("process.exit returned");
}

/** How many threads can usefully run at once (Node's `os.availableParallelism()`); at least 1. */
export function availableParallelism(): number {
  return Os.availableParallelism();
}

/** Where one standard stream of a child goes: a pipe to this process, this process's own stream, or nowhere. */
export type StdioMode = "pipe" | "inherit" | "ignore";

export interface SpawnOptions {
  encoding?: "utf8" | "utf-8";
  /** The child's current directory (default: this process's). */
  cwd?: string;
  /** The child's whole environment (default: `env` above). Undefined values are left out. */
  env?: Record<string, string | undefined>;
  /** One mode for all three streams, or [stdin, stdout, stderr] (default "pipe"). */
  stdio?: StdioMode | StdioMode[];
  /** Written to the child's stdin (when it is a pipe), which is then closed. */
  input?: string | Uint8Array;
}

export interface PipedOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** The child's stderr (default "inherit"); stdin and stdout are always pipes. Not "pipe": nothing here reads it, and a child
   *  that fills the pipe stops for ever. */
  stderr?: "inherit" | "ignore";
}

/** A finished child (Node's spawnSync result). */
export interface SpawnResult<T = Uint8Array> {
  /** 0 when the child could not start. */
  readonly pid: number;
  /** The exit code; null when a signal ended it or it could not start. */
  readonly status: number | null;
  /** The signal that ended it ("SIGKILL" …), else null. */
  readonly signal: string | null;
  /** What it wrote to stdout (empty when stdout was not a pipe). Bytes: decode with TextDecoder. */
  readonly stdout: T;
  /** What it wrote to stderr (empty when stderr was not a pipe). */
  readonly stderr: T;
  /** Why it could not start (`spawnSync x ENOENT`), else undefined. */
  readonly error: Error | undefined;
}

/** How a piped child ended (`PipedChildProcess.waitSync`). */
export interface ExitStatus {
  /** The exit code; null when a signal ended it. */
  readonly status: number | null;
  /** The signal that ended it, else null. */
  readonly signal: string | null;
}

class Result<T> implements SpawnResult<T> {
  pid: number;
  status: number | null;
  signal: string | null;
  stdout: T;
  stderr: T;
  error: Error | undefined;

  constructor(pid: number, status: number | null, signal: string | null, stdout: T, stderr: T, error: Error | undefined) {
    this.pid = pid;
    this.status = status;
    this.signal = signal;
    this.stdout = stdout;
    this.stderr = stderr;
    this.error = error;
  }
}

class Exit implements ExitStatus {
  status: number | null;
  signal: string | null;

  constructor(status: number | null, signal: string | null) {
    this.status = status;
    this.signal = signal;
  }
}

// One of the three standard streams' modes (default "pipe")
function modeOf(stdio: StdioMode | StdioMode[] | undefined, stream: number): StdioMode {
  if (stdio === undefined) return "pipe";
  const m = typeof stdio === "string" ? stdio : stream < stdio.length ? stdio[stream]! : "pipe";
  if (m === "pipe" || m === "inherit" || m === "ignore") return m;
  throw new TypeError("Invalid stdio mode: " + String(m));
}

function envList(e: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const k of Object.keys(e)) {
    const v = e[k];
    if (v !== undefined) out.push(k + "=" + v);
  }
  return out;
}

function bytesOf(data: string | Uint8Array | undefined): Uint8Array {
  if (data === undefined) return new RtUint8Array(0);
  return __bytesOf(data);
}

function processError(e: unknown): RtError {
  return e instanceof RtError ? e : new RtError(String(e));
}

// Rust's ChildExitStatus record (crates/lith/src/rt/process.rs)
function exitOf(e: ChildExitStatus): Exit {
  const status = e.status;
  const signal = e.signal;
  return new Exit(status === undefined ? null : status, signal === undefined ? null : signal);
}

// Rust's ChildOutput record: the two views adopt the output buffers
function resultOf(o: ChildOutput, text: boolean): SpawnResult<Uint8Array | string> {
  const st = exitOf(o);
  const stdout = new RtUint8Array(o.stdout);
  const stderr = new RtUint8Array(o.stderr);
  if (text) return new Result(o.pid, st.status, st.signal, __utf8Decode(stdout, true), __utf8Decode(stderr, true), undefined);
  return new Result(o.pid, st.status, st.signal, stdout, stderr, undefined);
}

function failed(e: unknown, text: boolean): SpawnResult<Uint8Array | string> {
  const error = processError(e);
  if (text) return new Result(0, null, null, "", "", error);
  return new Result(0, null, null, new RtUint8Array(0), new RtUint8Array(0), error);
}

/** Run `command` with `args` to completion, blocking this thread (Node's `child_process.spawnSync`, no shell). A child
 *  that cannot start gives a result with `error` (`spawnSync x ENOENT`). */
export function spawnSync(command: string, options: SpawnOptions & { encoding: "utf8" | "utf-8" }): SpawnResult<string>;
export function spawnSync(command: string, args: string[], options: SpawnOptions & { encoding: "utf8" | "utf-8" }): SpawnResult<string>;
export function spawnSync(command: string, args?: string[], options?: SpawnOptions & { encoding?: undefined }): SpawnResult;
export function spawnSync(command: string, options: SpawnOptions & { encoding?: undefined }): SpawnResult;
export function spawnSync(command: string, options: SpawnOptions): SpawnResult<Uint8Array | string>;
export function spawnSync(command: string, args: string[], options: SpawnOptions): SpawnResult<Uint8Array | string>;
export function spawnSync(command: string, argsOrOptions: string[] | SpawnOptions = [], options: SpawnOptions = {}): SpawnResult<Uint8Array | string> {
  const args: string[] = Array.isArray(argsOrOptions) ? argsOrOptions : [];
  const o = Array.isArray(argsOrOptions) ? options : argsOrOptions;
  const text = o.encoding !== undefined;
  if (text && o.encoding !== "utf8" && o.encoding !== "utf-8") throw new TypeError("Unknown encoding: " + o.encoding);
  try {
    const out = Process.spawnSync(command, args, o.cwd, envList(o.env === undefined ? env : o.env),
      modeOf(o.stdio, 0), modeOf(o.stdio, 1), modeOf(o.stdio, 2), bytesOf(o.input));
    return resultOf(out, text);
  } catch (e) {
    return failed(e, text);
  }
}

/** spawnSync without blocking: the child runs while this program goes on; the promise resolves with the same result
 *  (also when the child cannot start: `error` is `spawn x ENOENT`). For running many children at once (a process pool). */
export function spawnAsync(command: string, options: SpawnOptions & { encoding: "utf8" | "utf-8" }): Promise<SpawnResult<string>>;
export function spawnAsync(command: string, args: string[], options: SpawnOptions & { encoding: "utf8" | "utf-8" }): Promise<SpawnResult<string>>;
export function spawnAsync(command: string, args?: string[], options?: SpawnOptions & { encoding?: undefined }): Promise<SpawnResult>;
export function spawnAsync(command: string, options: SpawnOptions & { encoding?: undefined }): Promise<SpawnResult>;
export function spawnAsync(command: string, options: SpawnOptions): Promise<SpawnResult<Uint8Array | string>>;
export function spawnAsync(command: string, args: string[], options: SpawnOptions): Promise<SpawnResult<Uint8Array | string>>;
export async function spawnAsync(command: string, argsOrOptions: string[] | SpawnOptions = [], options: SpawnOptions = {}): Promise<SpawnResult<Uint8Array | string>> {
  const args: string[] = Array.isArray(argsOrOptions) ? argsOrOptions : [];
  const o = Array.isArray(argsOrOptions) ? options : argsOrOptions;
  const text = o.encoding !== undefined;
  if (text && o.encoding !== "utf8" && o.encoding !== "utf-8") throw new TypeError("Unknown encoding: " + o.encoding);
  try {
    // spawnAsync takes no scope: write out the partial stdout line before a child can inherit the descriptor
    if (modeOf(o.stdio, 1) === "inherit" || modeOf(o.stdio, 2) === "inherit") Process.flushOutput();
    const out = await Process.spawnAsync(command, args, o.cwd, envList(o.env === undefined ? env : o.env),
      modeOf(o.stdio, 0), modeOf(o.stdio, 1), modeOf(o.stdio, 2), bytesOf(o.input));
    return resultOf(out, text);
  } catch (e) {
    return failed(e, text);
  }
}

/** A running child whose stdin and stdout are pipes this program reads and writes synchronously (a request / response
 *  protocol such as the checker's `--api`). Not in Node (which has no synchronous pipe reads). */
export interface PipedChildProcess extends Disposable {
  /** The child's process id. */
  readonly pid: number;
  /** Write all of `data` (a string as UTF-8) to the child's stdin; blocks while the pipe is full. */
  writeSync(data: string | Uint8Array): void;
  /** At most `maxBytes` (default 65536) from the child's stdout, waiting for at least one; empty at end of file. */
  readSync(maxBytes?: number): Uint8Array;
  /** Exactly `length` bytes from the child's stdout; throws if it ends first. */
  readExactSync(length: number): Uint8Array;
  /** Close the child's stdin (it reads end of file). */
  closeStdin(): void;
  /** Close stdin and wait for the child to end. */
  waitSync(): ExitStatus;
  /** End the child now (SIGKILL; Node's default would be SIGTERM). A child that already ended is fine. */
  kill(): void;
}

class Piped implements PipedChildProcess {
  #handle: NativePipedChildProcess;
  readonly pid: number;

  constructor(handle: NativePipedChildProcess) {
    this.#handle = handle;
    this.pid = handle.processId();
  }

  writeSync(data: string | Uint8Array): void {
    this.#handle.writeInput(bytesOf(data));
  }

  readSync(maxBytes?: number): Uint8Array {
    return this.#handle.readOutput(maxBytes === undefined ? 65536 : maxBytes);
  }

  readExactSync(length: number): Uint8Array {
    return this.#handle.readExactOutput(length);
  }

  closeStdin(): void {
    this.#handle.closeInput();
  }

  waitSync(): ExitStatus {
    return exitOf(this.#handle.waitForExit());
  }

  kill(): void {
    this.#handle.terminate();
  }

  [Symbol.dispose](): void {
    this.kill();
    this.waitSync();
  }
}

/** Start `command` with piped stdin and stdout (stderr per options, default inherited). Throws when it cannot start
 *  (`spawn x ENOENT`). */
export function spawnPiped(command: string, args: string[] = [], o: PipedOptions = {}): PipedChildProcess {
  const stderr: StdioMode = o.stderr === undefined ? "inherit" : o.stderr;
  let handle: NativePipedChildProcess;
  try {
    handle = Process.spawnPiped(command, args, o.cwd, envList(o.env === undefined ? env : o.env), stderr);
  } catch (e) {
    throw processError(e);
  }
  return new Piped(handle);
}

// ---- long-lived children, signals ----------------------------------------------

export type ChildStdio = StdioMode;

export interface ChildOptions {
  /** Create an owned duplex channel at child fd 3 + fds.length. */
  duplex?: boolean;
  /** The child's current directory (default: this process's). */
  cwd?: string;
  /** The child's whole environment (default: `env` above). Undefined values are left out. */
  env?: Record<string, string | undefined>;
  /** One mode for all three streams, or [stdin, stdout, stderr] (default "pipe"). */
  stdio?: ChildStdio | ChildStdio[];
  /** Descriptors of this process that become the child's fd 3, 4, … (Node's `stdio: [a, b, c, fd]`). */
  fds?: number[];
  /** Its own session and process group (Node's `detached`): this process may exit first, a terminal's Ctrl-C does not reach it. */
  detached?: boolean;
  /** Make the child the root of a tree that `kill(signal, { tree: true })` ends as a whole. Unix: its own process group, so a
   *  terminal's Ctrl-C does not reach it. When this program ends, even by crashing, Windows ends the tree with it; on Unix
   *  the tree lives on by default (keep `identity` to end it later). Not together with `detached`. */
  group?: boolean;
  /** End the group when this process exits, even by SIGKILL. Requires group. Always on for Windows jobs. */
  killOnParentExit?: boolean;
}

/** A long-lived child. Streams are present only for piped descriptors. */
export interface ChildProcess extends AsyncDisposable {
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
  readonly stderr: ReadableStream<Uint8Array> | null;
  /** Exactly `length` bytes from the duplex channel; with `timeoutMs`, throws an `ETIMEDOUT: ...` error after that long. */
  readChannelSync(length: number, timeoutMs?: number): Uint8Array;
  writeChannelSync(data: Uint8Array): void;
  readonly pid: number;
  /** How it ended (also when it was killed); settles once. */
  readonly exited: Promise<ExitStatus>;
  /** Names this child for good: store it, and a later run of this program can `kill` what this one left behind. Null where the
   *  system does not tell when a process started. */
  readonly identity: ProcessIdentity | null;
  /** Send `signal` (default "SIGTERM", as Node); a child that already ended is fine. An unknown name throws. With `tree` (only for
   *  `group: true`) also to everything descended from it, even after the child itself ended. Not found: a process that left both
   *  the group and the session after its parent had ended. */
  kill(signal?: string, options?: KillOptions): void;
  /** Let this program end while the child runs (Node's `unref`); `exited` then may never settle. */
  unref(): void;
}

class Spawned implements ChildProcess {
  #handle: NativeChildProcess;
  readonly stdin: WritableStream<Uint8Array> | null;
  readonly stdout: ReadableStream<Uint8Array> | null;
  readonly stderr: ReadableStream<Uint8Array> | null;
  readonly pid: number;
  readonly identity: ProcessIdentity | null;
  readonly exited: Promise<ExitStatus>;
  readonly #group: boolean;

  constructor(command: string, args: string[], o: ChildOptions) {
    if (o.group === true && o.detached === true) {
      throw new TypeError("spawn: `group` and `detached` exclude each other: a group may end with this program, a detached child outlives it");
    }
    this.#group = o.group === true;
    if (o.killOnParentExit === true && !this.#group) {
      throw new TypeError("spawn: `killOnParentExit` requires `group: true`");
    }
    const waiters: ((e: ExitStatus) => void)[] = [];
    this.exited = new Promise<ExitStatus>((resolve) => {
      waiters.push(resolve);
    });
    const fds: number[] = o.fds === undefined ? [] : o.fds;
    const inputMode = modeOf(o.stdio, 0);
    const outputMode = modeOf(o.stdio, 1);
    const errorMode = modeOf(o.stdio, 2);
    let handle: NativeChildProcess;
    try {
      handle = Process.spawnChild(command, args, o.cwd, envList(o.env === undefined ? env : o.env),
        inputMode, outputMode, errorMode, fds, o.detached === true, this.#group, o.killOnParentExit === true, o.duplex === true,
        (e: ChildExitStatus): void => {
          const st = exitOf(e);
          for (const w of waiters) w(st);
        });
    } catch (e) {
      throw processError(e);
    }
    this.#handle = handle;
    this.pid = handle.processId();
    const started = handle.startedAt();
    this.identity = started === undefined ? null : { pid: this.pid, started };
    this.stdin = inputMode === "pipe" ? handle.takeStandardInput() : null;
    this.stdout = outputMode === "pipe" ? handle.takeStandardOutput() : null;
    this.stderr = errorMode === "pipe" ? handle.takeStandardError() : null;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.kill("SIGKILL", { tree: this.#group });
    await this.exited;
  }

  readChannelSync(length: number, timeoutMs?: number): Uint8Array {
    return this.#handle.readChannel(length, timeoutMs === undefined ? 0 : timeoutMs);
  }

  writeChannelSync(data: Uint8Array): void {
    this.#handle.writeChannel(bytesOf(data));
  }

  kill(signal: string = "SIGTERM", options: KillOptions = {}): void {
    const tree = options.tree === true;
    if (tree && !this.#group) throw new TypeError("kill: only a child spawned with { group: true } can be killed with its tree");
    this.#handle.sendSignal(signal, tree);
  }

  unref(): void {
    this.#handle.releaseExitReference();
  }
}

/** Start `command` and let it run (`--run`, a dev server, a pruner): Use `stdio: "pipe"` for Web streams. Throws when it
 *  cannot start (`spawn x ENOENT`). Until it ends (or `unref`), it keeps this program running. */
export function spawn(command: string, args: string[] = [], o: ChildOptions = {}): ChildProcess {
  return new Spawned(command, args, o);
}

// ---- pseudo terminals ---------------------------------------------------------------------------------------------------

export interface PtyOptions {
  /** The program's current directory (default: this process's). */
  cwd?: string;
  /** Its whole environment (default: `env` above). TERM is "xterm-256color" unless this sets it. */
  env?: Record<string, string | undefined>;
  /** The size in character cells, 1 to 32767 each (default 80 x 24). */
  columns?: number;
  rows?: number;
}

/** A program on a terminal of its own. `await using` kills what still runs there and closes it. */
export interface Pty extends AsyncDisposable {
  readonly pid: number;
  /** As `ChildProcess.identity`. */
  readonly identity: ProcessIdentity | null;
  /** What the program shows: UTF-8 text with escape sequences. A chunk never ends inside a character. Not reading makes the
   *  program wait once the terminal's buffer is full. Ends when nothing uses the terminal any more. */
  readonly readable: ReadableStream<Uint8Array>;
  /** The keyboard: UTF-8 text, "\r" for Enter, "\x03" for Ctrl-C, "\x04" for Ctrl-D. Closing it sends nothing. */
  readonly writable: WritableStream<Uint8Array>;
  /** How the program ended; `readable` may still have its last output. */
  readonly exited: Promise<ExitStatus>;
  /** Tell the program the new size (SIGWINCH on Unix). */
  resize(columns: number, rows: number): void;
  /** Signal every program on the terminal (default "SIGHUP", what closing a terminal window sends; interactive shells ignore
   *  SIGTERM). On Windows SIGHUP, SIGINT, SIGTERM and SIGKILL all end them at once. */
  kill(signal?: string): void;
}

function cells(value: number, name: string): number {
  if (Number.isInteger(value) && value >= 1 && value <= 32767) return value;
  throw new RangeError("pty: " + name + " must be an integer from 1 to 32767, not " + String(value));
}

class OpenedPty implements Pty {
  #handle: PseudoTerminal;
  readonly pid: number;
  readonly identity: ProcessIdentity | null;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly exited: Promise<ExitStatus>;

  constructor(command: string, args: string[], o: PtyOptions) {
    const columns = cells(o.columns ?? 80, "columns");
    const rows = cells(o.rows ?? 24, "rows");
    const vars = envList(o.env === undefined ? { ...env, TERM: "xterm-256color" } : { TERM: "xterm-256color", ...o.env });
    const { promise, resolve } = Promise.withResolvers<ExitStatus>();
    this.exited = promise;
    try {
      this.#handle = Process.openTerminal(command, args, o.cwd, vars, columns, rows, (e: ChildExitStatus): void => resolve(exitOf(e)));
    } catch (e) {
      throw processError(e);
    }
    this.pid = this.#handle.processId();
    const started = this.#handle.startedAt();
    this.identity = started === undefined ? null : { pid: this.pid, started };
    this.readable = this.#handle.takeOutput();
    this.writable = this.#handle.takeInput();
  }

  resize(columns: number, rows: number): void {
    this.#handle.resize(cells(columns, "columns"), cells(rows, "rows"));
  }

  kill(signal: string = "SIGHUP"): void {
    this.#handle.sendSignal(signal);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#handle.close();
    await this.exited;
  }
}

/** Run `command` on a new pseudo terminal, as a terminal window would (a shell, an editor). Throws when it cannot start
 *  (`spawn x ENOENT`). On Windows a batch file is EINVAL: run it as `cmd.exe /c x.cmd`. */
export function openPty(command: string, args: string[] = [], o: PtyOptions = {}): Pty {
  return new OpenedPty(command, args, o);
}

/** Whether process `pid` exists (Node's `process.kill(pid, 0)` without the throw: only "no such process" is false). */
export function alive(pid: number): boolean {
  return Process.isAlive(pid);
}

/** Block this thread for `ms` milliseconds (Node: `Atomics.wait` on a private SharedArrayBuffer). */
export function sleepSync(ms: number): void {
  Process.sleepSync(ms);
}

/** Call `handler` each time this process receives `signal` ("SIGINT", "SIGTERM" …; Node's `process.on(signal, …)`): the
 *  signal then no longer ends the process. A handler does not keep the program running. SIGKILL / SIGSTOP and unknown names
 *  throw. */
export function onSignal(signal: string, handler: () => void): void {
  try {
    Process.onSignal(signal, (_name: string): void => {
      handler();
    });
  } catch (e) {
    throw processError(e);
  }
}

/** Node's `process.setUncaughtExceptionCaptureCallback`: `fn` takes what nothing caught (from a timer, a microtask, an
 *  unhandled rejection) and the program goes on; null takes it away. A second one while one is set throws. */
export function setUncaughtExceptionCaptureCallback(fn: ((error: unknown) => void) | null): void {
  if (fn !== null && __hasCapture()) throw RtError.fromNative("`process.setupUncaughtExceptionCapture()` was called while a capture callback was already active", "Error", "ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET");
  __setCapture(fn);
}
export function hasUncaughtExceptionCaptureCallback(): boolean { return __hasCapture(); }
/** What nothing caught and `setUncaughtExceptionCaptureCallback` does not take goes to `fn`, and the program goes on; null takes it away.
 *  For a host that outlives a failure, such as one with windows: the callback of the program still goes first, whenever it is set. */
export function setUncaughtExceptionFallback(fn: ((error: unknown) => void) | null): void { __setCaptureFallback(fn); }

// ---- temporary directory, signal numbers --------------------------------------------------

/** Node's `os.tmpdir()` (POSIX rule): TMPDIR, TMP or TEMP — the first that is set and not empty — else "/tmp"; without a
 *  trailing "/" (except for "/" itself). */
export function tmpdir(): string {
  let dir = "/tmp";
  const names = ["TMPDIR", "TMP", "TEMP"];
  for (let i = 0; i < names.length; i++) {
    const v = env[names[i]!];
    if (v !== undefined && v.length > 0) {
      dir = v;
      break;
    }
  }
  if (dir.length > 1 && dir.endsWith("/")) dir = dir.slice(0, dir.length - 1);
  return dir;
}

/** Signal number on this host. Unknown names return undefined. */
export function signalNumber(name: string): number | undefined {
  return Os.signalNumber(name);
}

// packages/compiler/src/driver/packaging/licenses.ts LICENSES_URI
const LICENSES_URI = "asset://6c6963656e736573000000000000000000000000000000000000000000000000";

/**
 * The licences of the third-party code in this program: for each text the lines `==== <name> <version>` of what
 * it covers, then the text. `lith build` puts them into the programs that call this. On Node there are none: "".
 */
export async function thirdPartyNotices(): Promise<string> {
  const notices = await StaticAsset.open(LICENSES_URI);
  return __utf8Decode(notices.read(0, notices.size), true);
}
