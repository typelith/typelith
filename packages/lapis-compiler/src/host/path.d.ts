// #sys/path — the path half of lapis-compiler's host seam (see sys.d.ts). Node's `path` semantics against the process's
// current directory:
//   lith     → src/host/path-native.ts (lith:path, POSIX)
//   types    → this contract
//   default  → node/path.ts            (node:path itself)

export const sep: string;
export function resolve(...paths: string[]): string;
export function join(...paths: string[]): string;
export function relative(from: string, to: string): string;
export function dirname(path: string): string;
export function basename(path: string, suffix?: string): string;
export function extname(path: string): string;
export function isAbsolute(path: string): boolean;
/** The root of a path (`path.parse(p).root`: "/" for an absolute POSIX path, "" for a relative one). */
export function rootOf(path: string): string;
