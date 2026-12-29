// #sys — lapis-compiler's host seam: the files, the process facts and the hash
// the syntax macro, the collection writers and the lith plugin ask of the process they run in. Names follow
// the synchronous lith:fs API, Node's *Sync names.
//
// The implementation is chosen by the package.json `imports` conditions:
//   lith     → src/host/sys-native.ts (lith:fs, lith:process, lith:crypto)
//   types    → this contract
//   default  → node/sys.ts            (node:fs, process, node:crypto)
// Both implementations end with statement-form `satisfies` checks against this contract.

export interface Stats {
  isFile(): boolean;
  isDirectory(): boolean;
  readonly size: number;
}

export interface Dirent {
  readonly name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

export interface StatOptions {
  /** false: a missing entry gives undefined instead of throwing (default true). */
  throwIfNoEntry?: boolean;
}

export interface RmOptions {
  recursive?: boolean;
  /** a missing path is not an error */
  force?: boolean;
}

/** The whole file as UTF-8 text. */
export function readFileSync(path: string, encoding: "utf8"): string;
/** The whole file as bytes. */
export function readFileBytesSync(path: string): Uint8Array;
/** Create or truncate the file and write `data` (a string as UTF-8). */
export function writeFileSync(path: string, data: string | Uint8Array): void;
/** Whether the path exists (following symbolic links); never throws. */
export function existsSync(path: string): boolean;
/** The entry's facts, following symbolic links; undefined for a missing entry only with `{ throwIfNoEntry: false }`. */
export function statSync(path: string, options?: StatOptions): Stats | undefined;
/** The entry names of a directory (the host's order). */
export function readdirSync(path: string): string[];
/** The entries of a directory with their types (symbolic links not followed). */
export function readdirEntriesSync(path: string): Dirent[];
/** Remove a file (with `recursive`, also a directory and its contents). */
export function rmSync(path: string, options?: RmOptions): void;
/** The canonical absolute path (symbolic links resolved; Node: fs.realpathSync). */
export function realpathSync(path: string): string;
/** The canonical absolute path from the operating system's realpath(3) (Node: fs.realpathSync.native, which also takes the
 *  on-disk spelling of each name on a case-insensitive file system). */
export function realpathNativeSync(path: string): string;

/** The process's current directory. */
export function cwd(): string;
/** An environment variable (undefined when unset). */
export function env(name: string): string | undefined;

/** SHA-256 of `data` as lower-case hex. */
export function sha256Hex(data: Uint8Array): string;

/** The absolute path of a file in lapis-compiler's `data/` directory (the Lucide icon table, the lith-mono font). */
export function packageDataFile(name: string, packageDir: string): string;
