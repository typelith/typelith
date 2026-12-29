// #sys/path on Node (the default condition; contract: src/host/path.d.ts): node:path itself.
import * as path from "node:path";
import type * as C from "../src/host/path.js";

export const sep: string = path.sep;

export function resolve(...paths: string[]): string {
  return path.resolve(...paths);
}

export function join(...paths: string[]): string {
  return path.join(...paths);
}

export function relative(from: string, to: string): string {
  return path.relative(from, to);
}

export function dirname(p: string): string {
  return path.dirname(p);
}

export function basename(p: string, suffix?: string): string {
  return path.basename(p, suffix);
}

export function extname(p: string): string {
  return path.extname(p);
}

export function isAbsolute(p: string): boolean {
  return path.isAbsolute(p);
}

export function rootOf(p: string): string {
  return path.parse(p).root;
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
