import { existsSync, mkdirSync, renameSync } from "node:fs";
import { basename, join } from "node:path";

// The compiler puts these beside the program. Signing takes everything in Contents/MacOS for code, so neither may stay there.
/** Returns whether there were debug symbols. */
export function sidecars(exe, resources, symbols) {
  const licenses = exe + ".licenses.txt", debug = exe + ".dSYM";
  if (existsSync(licenses)) renameSync(licenses, join(resources, "licenses.txt"));
  if (!existsSync(debug)) return false;
  mkdirSync(symbols, { recursive: true });
  renameSync(debug, join(symbols, basename(exe) + ".app.dSYM"));
  return true;
}
