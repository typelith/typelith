#!/usr/bin/env node
// `lith bindgen -o <dir>` writes the rows of its modules to <dir>/lith-native.json, but the driver reads only the one at the root of a
// package. Moves the rows of a manifest below it there, keyed by the paths of the modules in the package, and deletes that manifest.
//   node tools/platform-env/merge-native.mjs <package dir> <directory with lith-native.json, below it>
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export function mergeNative(pkg, dir) {
  const from = join(dir, "lith-native.json"), to = join(pkg, "lith-native.json");
  const prefix = relative(resolve(pkg), resolve(dir)).split(sep).join("/") + "/";
  const { modules = {} } = existsSync(to) ? JSON.parse(readFileSync(to, "utf8")) : {};
  for (const [file, row] of Object.entries(JSON.parse(readFileSync(from, "utf8")).modules)) modules[prefix + file] = row;
  const sorted = Object.fromEntries(Object.keys(modules).sort().map(k => [k, modules[k]]));
  writeFileSync(to, JSON.stringify({ version: 1, modules: sorted }, null, 2) + "\n");
  rmSync(from);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.length !== 4) throw Error("usage: merge-native.mjs <package dir> <directory>");
  mergeNative(process.argv[2], process.argv[3]);
}
