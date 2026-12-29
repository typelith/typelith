// The part of tools/build/archive-check.mjs that every test file pays for (host-node/src/ts-loader.mjs), so it imports nothing but Node and
// reads no archive: does the file link programs, and is everything the check looked at still what it was when all agreed?
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const NATIVE_LITH = join(ROOT, "tools/lib/native-lith.mjs");

/**
 * What `ensureArchives` last found to agree: { for: <seenFor>, stats: { <path>: <statOf> }, sources: { <path>: <sha256> } }.
 * A record that is missing or cannot be read is as if nobody had checked.
 */
export const seenFile = root => join(root, "out/archives.seen.json");
export function seen(root) {
  try { return Object(JSON.parse(readFileSync(seenFile(root), "utf8"))); } catch { return {}; }
}
/** Which archives a record is about. */
export const seenFor = (root, env) => JSON.stringify([2, realpathSync(root), process.platform, process.arch, env.CARGO_TARGET_DIR]);

export function statOf(file, cutoff) {
  const s = statSync(file, { bigint: true, throwIfNoEntry: false });
  if (s && cutoff !== undefined && (s.mtimeNs > cutoff || s.ctimeNs > cutoff)) return undefined;
  return s ? [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(" ") : "absent";
}
/** Only snapshots outside the filesystem timestamp window can establish an unchanged tree. */
export function seenCurrent(root, env) {
  const record = seen(root), stats = Object.entries(record.stats ?? {});
  return record.for === seenFor(root, env) && stats.length > 0 && stats.every(([file, was]) => statOf(file) === was);
}

/** Archives named by hand from outside `root` are not this checkout's to check. */
export const otherArchives = (root, env) =>
  Boolean(env.LITH_LIBLITH_A || (env.LITH_HOME && relative(root, resolve(env.LITH_HOME)).startsWith("..")));

/** Whether this test file, or a support module it imports, compiles or links programs. */
export function usesArchives(testFile) {
  const seen = new Set();
  const uses = file => {
    if (seen.has(file) || file === NATIVE_LITH || !existsSync(file)) return false;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    // `nativeLith()` is the compiler, to build programs with. Who asks only its checker (tools/lib/checker.mjs) links nothing, and
    // native-lith.mjs itself sees to it that the binary is current.
    // Tests that link via runCli directly declare it here or in their helper. A CLI host alone only supplies services.
    if (/^\/\/ @requires-archives\b/m.test(text) || /native-tools|factory-archive|checkout-archive|\bnativeLith\(\)|out\/toolchain|LITH_HOME|LITH_LIBLITH_A/.test(text)) return true;
    for (const [, specifier] of text.matchAll(/(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+\.mjs)["']/g)) {
      const next = resolve(dirname(file), specifier);
      const path = relative(ROOT, next).replaceAll("\\", "/");
      if (!path.startsWith("../") && /^(?:tools\/|tests\/|.*\/test\/)/.test(path) && uses(next)) return true;
    }
    return false;
  };
  return uses(testFile);
}

/** In the process of a test file, before the file starts. */
export async function beforeTest(file) {
  const { env } = process;
  if (env.LITH_ARCHIVES_CHECKED === ROOT || otherArchives(ROOT, env) || !usesArchives(file)) return;
  if (seenCurrent(ROOT, env)) env.LITH_ARCHIVES_CHECKED = ROOT;
  else (await import("./archive-check.mjs")).ensureArchives();
}
