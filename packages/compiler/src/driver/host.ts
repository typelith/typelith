// @typelith/compiler/driver host seam: the driver reaches the file system and child processes only through this interface. The Node implementation is in
// packages/host-node/src/driver-host.mjs and the native one in packages/host-native/src.


export interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Members are properties of function type, not method signatures: callers narrow parameters with `Pick<DriverHost, …>`, a method signature becomes a function-typed property through Pick,
 * and the subset does not let a method value with an unknown receiver flow into a function-typed property (TSS1057). A property is a function that needs no receiver.
 */
export interface DriverHost {
  readonly cacheFs: {
    link(from: string, to: string): void;
    rename(from: string, to: string): void;
    temp(path: string): string;
    remove(path: string): void;
    append(path: string, text: string): void;
    appendSize(path: string, count: number): number;
    /** The entries of a directory and when each last changed (ctime, ms); one that vanishes meanwhile is left out. */
    list(path: string): { readonly name: string; readonly changed: number }[];
  };
  /** Operations on files that go on beside the event loop, for a program that answers others meanwhile (`lith dev`). */
  readonly background: {
    write(path: string, data: Uint8Array | string): Promise<void>;
    append(path: string, text: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    remove(path: string): Promise<void>;
  };
  /** A cache root that belongs to the toolchain and is only read (cache/store.ts). It may be missing. */
  readonly toolchainCache?: string | undefined;
  readonly platform: string;
  readonly arch: string;
  readonly env: (name: string) => string | undefined;
  readonly exists: (path: string) => boolean;
  readonly readFile: (path: string) => Uint8Array;
  /** Returns undefined when the file does not exist (tier0 cache reads coexist with concurrent writers; see cache/store.ts). */
  readonly readFileIfExists: (path: string, shared?: boolean) => Uint8Array | undefined;
  readonly writeFile: (path: string, data: Uint8Array | string) => void;
  /**
   * Atomic write: fills a temporary file in the same directory, then renames it, so a reader sees a complete file or none (several workers / processes share the cache root). fsync precedes the rename;
   * with `durable` false there is no fsync, and a power loss can leave an empty or partial file, so use it only for tier0 entries that are checksummed on read. `mode` is the POSIX permission of the new file (default 0666, still limited by umask; no effect on Windows) and wins when an existing file is replaced.
   */
  readonly writeFileAtomic: (path: string, data: Uint8Array, durable?: boolean, mode?: number) => void;
  /** `mode` is that of the directories this makes, as far as the umask leaves it. */
  readonly mkdirp: (path: string, mode?: number) => void;
  /**
   * Take away what group and others may do in `dir`, a directory that lith made. "refused": it, or the link that stands for
   * it, belongs to another user than this process runs as, or it stays writable by others (a file system without modes).
   * "was-open": they could write it until now; with `aside` it is then renamed to that, as it was, and not used.
   */
  readonly keepPrivate: (dir: string, aside?: string) => "private" | "was-open" | "refused";
  readonly run: (cmd: string, args: readonly string[]) => RunResult;
  /** `run` beside the event loop, for a tool that may take long (the linker): a signal meanwhile ends the driver and the tool. `cwd`: where it runs (default: the directory of the driver). */
  readonly runTool: (cmd: string, args: readonly string[], cwd?: string) => Promise<RunResult>;
  readonly join: (...parts: string[]) => string;
  /** The Intl data generator of the compiler (crates/lith-intl-datagen). `id` names it for the cache. */
  readonly intlData: {
    id(): string;
    generate(locales: readonly string[], groups: readonly string[]): Uint8Array;
  };
}

/**
 * Host seam of the shared task pool: a persistent Worker handles one request at a time (scheduler.ts guarantees it) and returns one reply each, in arrival order.
 * The Node host uses `worker_threads` (packages/host-node/src/driver-pool.mjs).
 * Messages are structured-cloneable data (SharedArrayBuffer is shared without copying). Worker-side handling is in worker-tasks.ts; the host only sends, receives and sets up.
 */
export interface DriverWorker {
  post(message: unknown): void;
  onMessage(handler: (message: unknown) => void): void;
  /** The Worker thread itself died (uncaught exception, process-level error). Task-level errors come back as ordinary replies. */
  onError(handler: (error: Error) => void): void;
  terminate(): Promise<void>;
}

export interface WorkerHost {
  /** Logical core count (default concurrency when LITH_MAX_JOBS is unset). */
  readonly logicalCpus: number;
  /** Starts a Worker: it is persistent and opens its own libLLVM when needed (sharing this process's InitGate). */
  spawn(init: DriverWorkerInit): DriverWorker;
}

export interface DriverWorkerInit {
  /** Path of libLLVM (the Worker calls Llvm.open at its first codegen task); not given for a front-end-only pool (`lith check`). */
  readonly libllvm: string | undefined;
}
