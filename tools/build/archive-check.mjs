// Are the runtime archives of this checkout built from its sources? A worktree keeps out/ and target/ over a checkout of another
// branch, and programs linked with the archives of that branch fail one by one, minutes into a run. Asked once at the start of
// a gate run (tools/gates.mjs), of a corpus run, and of a `node --test` that compiles programs (host-node/src/ts-loader.mjs).
//
//   node tools/build/archive-check.mjs           what is out of date; exit 1 when anything is
//   node tools/build/archive-check.mjs --build   builds what is missing or out of date, and records what it was built from
//   LITH_STALE_ARCHIVES=fail            those entries report and stop; without it they rebuild first
//
// The stamps hold the hash of what an archive is built from (archiveSources) and of its bytes. Times play no part, except that
// files nobody touched since they were found to agree are not read again (archive-seen.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { otherArchives, seen, seenCurrent, seenFile, seenFor, statOf } from "./archive-seen.mjs";
import { admit, nativeBuildThreads } from "../lib/joblock.mjs";
import { withLock } from "../lib/file-lock.mjs";
import { outputPaths, outputsProblem } from "./package-outputs.mjs";
import { archiveSourceFiles, archiveSources, fileHash, shardsProblem } from "./liblith-cas.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

const shardsDir = (root, triple) => join(root, "out/toolchain", triple, "lib/lith", triple);

/** Everything `staleArchives` looks at. Whoever adds, removes or renames a file changes its directory. */
function statsOf(root, triple = hostTriple(process.platform, process.arch) ?? "none") {
  // As in cache-inputs.mjs, another write in the same tick can leave both timestamps unchanged.
  const cutoff = BigInt(Date.now() - 2000) * 1000000n;
  const shards = shardsDir(root, triple), others = [];
  const sources = archiveSourceFiles(root, others);
  // .produce-*: what a packing that was killed left behind (tools/build/liblith-cas.mjs), thousands of files that are no part of the archives
  const built = existsSync(shards) ? readdirSync(shards, { recursive: true }).filter(file => !file.startsWith(".produce-")).map(file => join(shards, file)) : [];
  const stats = Object.create(null);
  const packaged = outputPaths(root, others);
  for (const file of [...sources, ...others].map(file => join(root, file)).concat(shards, built, packaged)) {
    const stat = statOf(file, cutoff);
    if (stat === undefined) return null; // keep source digests for diagnostics, never publish a partial snapshot
    stats[file] = stat;
  }
  return stats;
}

const digests = root => Object.fromEntries(archiveSourceFiles(root).map(file => [file, fileHash(join(root, file))]));

/** Which sources differ from those the archives were last found to be built from: ": a.rs and 3 more"; empty without a record. */
function changedSources(root) {
  const before = seen(root).sources;
  if (before === undefined) return "";
  const now = digests(root);
  const changed = Object.keys({ ...before, ...now }).filter(file => before[file] !== now[file]).sort();
  return changed.length === 0 ? "" : `: ${changed[0]}${changed.length > 1 ? ` and ${changed.length - 1} more` : ""}`;
}

/** What is not built from the sources of `root`: { archive, why, command }. A runtime that nobody built is "missing". */
export function staleArchives(root = ROOT, triple = hostTriple(process.platform, process.arch)) {
  if (triple === undefined) return [];
  const sources = archiveSources(root), found = [];
  const dir = shardsDir(root, triple);
  const shards = existsSync(join(dir, "manifest.json")) ? shardsProblem(dir, sources, { lapis: true }) : "missing";
  if (shards) found.push({ archive: join(dir, "shards"), why: shards, command: ["node", "tools/lith-native.mjs", "archive"] });
  // after the archives: the declarations of the native modules are read out of them
  const outputs = outputsProblem(root);
  if (outputs) found.push({ archive: join(root, "packages/lapis*/dist"), why: outputs, command: ["node", "tools/build/package-outputs.mjs"] });
  const other = "built from other sources";
  if (found.some(p => p.why === other)) {
    const why = other + changedSources(root);
    for (const p of found) if (p.why === other) p.why = why;
  }
  return found;
}

const commandLine = args => args.map(arg => /^[\w./:-]+$/.test(arg) ? arg :
  process.platform === "win32" ? `"${arg}"` : `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
const report = found => found.map(p => `${p.archive}: ${p.why}`).join("\n");
const advice = "\n  rebuild with: " + commandLine(["node", fileURLToPath(import.meta.url), "--build"]);

/** Everything agreed when `stats` were taken. */
function record(root, stats) {
  mkdirSync(join(root, "out"), { recursive: true });
  writeFileAtomicSync(seenFile(root), JSON.stringify({ for: seenFor(root), stats, sources: digests(root) }), 0o644);
}

/** Throws before anything is compiled when an archive is out of date and stays so. The processes this one starts do not ask again. */
export function ensureArchives(root = ROOT, env = process.env) {
  if (env.LITH_ARCHIVES_CHECKED === root) return;
  let stats;
  const look = () => {
    stats = statsOf(root); // before the contents are read: a file that changes meanwhile has other stats next time
    return staleArchives(root);
  };
  // Two test files or two runs in one checkout: one builds, the others wait and find it built.
  mkdirSync(join(root, "out"), { recursive: true });
  let lease;
  try {
    let found = seenCurrent(root) ? [] : look();
    if (found.length && env.LITH_STALE_ARCHIVES !== "fail") {
      // Said before the lock: `node --test` shows at once only what its first unfinished file prints, and that one may only wait
      console.error(`[archives] OUT OF DATE, rebuilding now or waiting for the process that does; this can take 15 minutes (LITH_STALE_ARCHIVES=fail only reports)\n${report(found)}`);
      // A gate can hold cores while it waits for this lock. Children inherit our lease.
      lease = admit({ threads: nativeBuildThreads() });
      withLock(join(root, "out/archives.lock"), () => {
        found = look();
        for (const p of found) {
          const [command, ...args] = p.command, line = commandLine(p.command);
          console.error("[archives] " + line);
          const r = spawnSync(command === "node" ? process.execPath : command, args, { cwd: root, stdio: ["ignore", 2, 2] });
          if (r.status !== 0) throw r.error ?? new Error(`The runtime archives are out of date and could not be rebuilt, see above: ${line} ended with ${r.status ?? r.signal}`);
        }
        if (found.length) found = look();
      });
    }
    if (found.length) throw new Error("The runtime archives are not those of this checkout.\n" + report(found) + advice);
    if (stats !== undefined) record(root, stats);
  } finally { lease?.release(); }
  env.LITH_ARCHIVES_CHECKED = root;
}

/**
 * For what compiles without having gone through `ensureArchives`: the driver in Node and the helpers of the tests. It builds nothing,
 * and what is missing fails by itself.
 */
export function refuseStale(root = ROOT, env = process.env) {
  if (env.LITH_ARCHIVES_CHECKED === root || otherArchives(root, env)) return;
  if (hostTriple(process.platform, process.arch) === undefined) return;
  if (!seenCurrent(root)) {
    const stats = statsOf(root), all = staleArchives(root);
    if (!all.length && stats) record(root, stats); // the next start reads nothing
    const found = all.filter(p => p.why !== "missing");
    if (found.length) throw new Error("What was built in this checkout is not from its sources.\n" + report(found) + advice);
  }
  env.LITH_ARCHIVES_CHECKED = root;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--build") ensureArchives();
  const found = staleArchives();
  console.log(found.length ? report(found) + advice : "the archives are built from these sources");
  process.exitCode = found.length ? 1 : 0;
}
