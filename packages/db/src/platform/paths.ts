// The paths of the project on disk, in the form the system writes them: `lith:path` is POSIX by default, and POSIX resolve()
// reads `C:\project` as a relative path. What goes into generated files and messages stays slash-separated (relative()).
import { posix, win32 } from "lith:path";
import { platform } from "lith:process";

const windows = platform === "win32";

export function join(...parts: string[]): string {
  return windows ? win32.join(...parts) : posix.join(...parts);
}

export function resolve(...parts: string[]): string {
  return windows ? win32.resolve(...parts) : posix.resolve(...parts);
}

export function dirname(path: string): string {
  return windows ? win32.dirname(path) : posix.dirname(path);
}

export function relative(from: string, to: string): string {
  return windows ? win32.relative(from, to).replaceAll("\\", "/") : posix.relative(from, to);
}
