// Platform-aware path helpers for the native host: `lith:path` exports POSIX by default and `win32` explicitly.

import { posix, win32 } from "lith:path";
import { platform } from "lith:process";

const isWin = platform === "win32";
export const sep: string = isWin ? win32.sep : posix.sep;
export const delimiter: string = isWin ? win32.delimiter : posix.delimiter;

export function join(...paths: string[]): string {
  return isWin ? win32.join(...paths) : posix.join(...paths);
}

export function resolve(...paths: string[]): string {
  return isWin ? win32.resolve(...paths) : posix.resolve(...paths);
}

export function dirname(path: string): string {
  return isWin ? win32.dirname(path) : posix.dirname(path);
}

export function basename(path: string, suffix?: string): string {
  return isWin ? win32.basename(path, suffix) : posix.basename(path, suffix);
}

export function relative(from: string, to: string): string {
  return isWin ? win32.relative(from, to) : posix.relative(from, to);
}
