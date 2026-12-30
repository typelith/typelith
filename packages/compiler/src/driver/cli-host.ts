// What the command line of `lith` needs of the program that hosts it: the native one and Node have their own.
import type { CommandIO } from "./commands/run.ts";
import type { ControlIO } from "./commands/control.ts";
import type { LoadedProgram, Llvm, RemoteHotJit, ProgramWorker, ProgramEntries } from "./codegen/backend.ts";
import type { FileChange, ReadonlyFileSystem, TirClient, TirClientOptions } from "../fe/index.ts";
import type { MacroEntry } from "../fe/macro-worker.ts";
import type { CacheInputs } from "./cache/keys.ts";
import type { DriverHost, WorkerHost } from "./host.ts";
import type { DriverPool } from "./pipeline.ts";
import type { ToolchainOverrides } from "./project/prefix.ts";
import type { ListenInspector } from "./inspector/gateway.ts";
import type { CommandResult } from "./commands/build-args.ts";

export interface RunningProgram {
  readonly exited: Promise<number>;
  /** SIGTERM unless told otherwise. */
  kill(signal?: string): void;
}

export interface ProgramCapture {
  readonly cwd: string;
  /** Beside the environment of the driver. */
  readonly env?: Readonly<Record<string, string>>;
  stdout: string;
  stderr: string;
  signal: string | null;
}

export interface WatchChange extends FileChange {
  readonly reload?: "hard" | "soft";
  readonly events?: readonly number[];
  /** Not a change: the program that has this record ended. In the one queue, so neither can be missed for the other. */
  readonly ended?: ProgramEnd;
}

/** The end of one started program. Subscribed to once; a commit in flight hears of it by `wake`. */
export interface ProgramEnd { code?: number; wake?: ((code: number) => void) | undefined }

export interface WatchChanges extends AsyncIterable<WatchChange> {
  enqueue(change: WatchChange): void;
  /** Update the watched directory set when new cross-directory imports appear. */
  update?(dirs: readonly string[]): void;
  /** Drain any already-queued changes from the same debounce burst so multi-file edits compile atomically. */
  drain?(): WatchChange[];
  close(): void;
}

export interface WatchSupport {
  report(event: unknown): void;
  library(): string;
  acquireDevSession(library: string, file: string): () => void;
  listenInspector: ListenInspector;
  start(path: string, args: readonly string[], dev: Record<string, string>, write?: (text: string) => void): RunningProgram;
  changes(target: string | readonly string[]): WatchChanges;
}

export interface CommandServices {
  compile(args: readonly string[], result?: CommandResult): Promise<number>;
}
type MacroExecution = { kind: "native"; runtimeNames(): ReadonlySet<string>; load(path: string): LoadedProgram; start: (program: ProgramEntries) => ProgramWorker } | {
  kind: "in-process";
  load(entry: string): Promise<{
    readonly macro: MacroEntry["macro"];
    readonly finalize?: MacroEntry["finalize"] | undefined;
    /** The macro program that was loaded: every file the entry imports at run time, transitively (absolute path), with the digest of the text that runs. */
    readonly sources: ReadonlyMap<string, string>;
  }>;
};

export interface CliHost extends DriverHost {
  readonly commands: CommandIO;
  readonly control: ControlIO;
  readonly assetDirectory: (dir: string) => string[];
  readonly workers: WorkerHost;
  stdout(text: string): void;
  stderr(text: string): void;
  cwd(): string;
  resolvePath(path: string): string;
  /** Read-only file system of the front end. */
  readonly frontendFs: ReadonlyFileSystem;
  readonly macros: MacroExecution;
  /** Opens a session of the checker that this host has, in the (temporary) directory of the project. Its threads are those of the pool. */
  openChecker(cwd: string, pool: DriverPool | undefined, opts: TirClientOptions): TirClient;
  /** std package root and the tsconfig.json of @typelith/tsconfig (the temporary project extends it; it sets the required checker switches). */
  readonly stdRoot: string;
  readonly baseTsconfig: string;
  /**
   * The toolchain's own compiler sources (`<prefix>/lib/lith/compiler/src`; never derived from `stdRoot`'s real
   * path, so a `cp -RL` prefix is self-contained): the MacroWorker program imports its handler from here.
   */
  readonly compilerSrc: string;
  /** The toolchain's LLVM package root (`<prefix>/lib/lith/llvm`): the only importers allowed `lith:internal:jit`. */
  readonly llvmRoot: string;
  /** Content hash of a directory tree (driver/cache/tree-hash.ts; node_modules skipped). */
  fileSha256(path: string): string;
  treeHash(dir: string): string;
  /** Path of libLLVM (the main thread and each Worker open their own copy and share this process's InitGate). */
  readonly libllvm: string;
  openLlvm(): Llvm;
  runtimeSymbols(): bigint;
  readonly openRemoteJit: (path: string, page: number, traces: boolean) => RemoteHotJit;
  /** Toolchain sources outside LITH_HOME (the Node host supplies liblith.a, the allocator and clang from a checkout); undefined items are found under LITH_HOME. */
  toolchainOverrides(): ToolchainOverrides;
  /** Cache root (when --cache-dir is not given) and the inputs of the tier0 version items. */
  defaultCacheDir(): string;
  /** With `withLlvm` false (`lith check`) libLLVM is not touched: the L6 version item (obj) is unavailable and the caller does not use L6. */
  cacheInputs(optionsFingerprint: string, withLlvm: boolean): CacheInputs;
  /** A new directory under `parent` (the system's temporary directory by default) that a signal removes too. */
  makeTempDir(prefix: string, parent?: string): string;
  removeDir(path: string): void;
  /** Inherit stdio, stream stdout to a callback, or fill both captured streams before `exited` settles. */
  start(path: string, args: readonly string[], propagateSpawnError?: boolean, output?: ((text: string) => void) | ProgramCapture): RunningProgram;
  /** For a command that runs a program and then writes its result: a signal lets `work` get to the end of that, within a limit. */
  telling<T>(work: () => Promise<T>): Promise<T>;
  /** Host support for `lith watch --run` (remote ORC shim, signed TCP channel, directory watching). */
  readonly watchSupport?: WatchSupport | undefined;
  now(): number;
}
