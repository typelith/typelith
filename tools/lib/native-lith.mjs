// The compiler that tests and tools of this checkout start: <prefix>/bin/lith, built from exactly these sources. A binary of other
// sources is built anew first, or it is an error (LITH_STALE_ARCHIVES=fail); it is never used, and nothing is skipped for it.
//
// The stamp beside the binary (tools/build/native-stamp.mjs) holds hashes of contents. Every test file asks, so what was found to agree
// is noted with the times of all files that were read, and they are read again only when one of these changed.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { statOf } from "../build/archive-seen.mjs";
import { nativeInputFiles, nativeStampProblem, stampFile } from "../build/native-stamp.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const EXE = process.platform === "win32" ? ".exe" : "";
const seenFile = join(ROOT, "out/native-lith.seen.json");
const prefix = join(ROOT, "out/toolchain", hostTriple(process.platform, process.arch) ?? "none");
const binary = join(prefix, "bin/lith" + EXE);

/** Why the binary is not that of the checkout; undefined when it is. `checkerOnly`: only what decides the TIR it writes has to agree. */
function problem(part) {
  let seen = {};
  try { seen = Object(JSON.parse(readFileSync(seenFile, "utf8"))); } catch {}
  const known = Object.entries(seen[part] ?? {});
  if (known.length > 0 && known.every(([file, was]) => statOf(file) === was)) return undefined;
  if (!existsSync(binary)) return `${binary} is missing`;
  // Before the contents are read; a file of the last two seconds could change again without another time.
  const cutoff = BigInt(Date.now() - 2000) * 1000000n, stats = {};
  let settled = true;
  for (const file of [binary, stampFile(prefix), ...nativeInputFiles(ROOT, prefix, part === "checker")]) settled &&= (stats[file] = statOf(file, cutoff)) !== undefined;
  const found = nativeStampProblem(ROOT, prefix, part === "checker");
  if (found) return found;
  if (settled) writeFileAtomicSync(seenFile, JSON.stringify({ ...seen, [part]: stats }), 0o644);
}

const fresh = new Set();

/**
 * The path of the binary. `checkerOnly`: for a process that only asks the checker (tools/lib/checker.mjs) and runs the rest of the front
 * end from source; an edit of a pass then builds nothing.
 */
export function nativeLith({ checkerOnly = false } = {}) {
  const part = checkerOnly ? "checker" : "all";
  if (fresh.has("all") || fresh.has(part)) return binary;
  let why = problem(part);
  if (why && process.env.LITH_STALE_ARCHIVES !== "fail") {
    console.error(`[lith] ${why}\n[lith] building it, or waiting for the process that does: node tools/lith-native.mjs build`);
    // The build waits for any other build of this checkout and then finds the binary current.
    const r = spawnSync(process.execPath, ["--no-warnings", join(ROOT, "tools/lith-native.mjs"), "build"], { cwd: ROOT, stdio: ["ignore", 2, 2] });
    if (r.status !== 0) throw r.error ?? new Error(`the native lith could not be built, see above (${r.signal ?? "exit " + r.status})`);
    why = problem(part);
  }
  if (why) throw new Error(why);
  fresh.add(part);
  return binary;
}
if (import.meta.main) console.log(nativeLith());
