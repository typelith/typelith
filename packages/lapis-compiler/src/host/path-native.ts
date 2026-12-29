// #sys/path in a native Typelith program (the `lith` condition; contract: path.d.ts): lith:path (POSIX, resolved against
// lith:process.cwd()). Compiled by Typelith only.
import * as posix from "lith:path";
import type * as C from "./path.js";

export const sep: string = posix.sep;

export function resolve(...paths: string[]): string {
  return posix.resolve(...paths);
}

export function join(...paths: string[]): string {
  return posix.join(...paths);
}

export function relative(from: string, to: string): string {
  return posix.relative(from, to);
}

export function dirname(p: string): string {
  return posix.dirname(p);
}

export function basename(p: string, suffix?: string): string {
  return posix.basename(p, suffix);
}

export function extname(p: string): string {
  return posix.extname(p);
}

export function isAbsolute(p: string): boolean {
  return posix.isAbsolute(p);
}

export function rootOf(p: string): string {
  return posix.parse(p).root;
}

sep satisfies typeof C.sep;
resolve satisfies typeof C.resolve;
join satisfies typeof C.join;
relative satisfies typeof C.relative;
dirname satisfies typeof C.dirname;
basename satisfies typeof C.basename;
extname satisfies typeof C.extname;
isAbsolute satisfies typeof C.isAbsolute;
rootOf satisfies typeof C.rootOf;
