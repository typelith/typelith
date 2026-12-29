// Are the runtime archives of this checkout built from its sources? A worktree keeps out/ and target/ over a checkout of another
// branch, and programs linked with the archives of that branch fail one by one, minutes into a run. Asked once at the start of
// a gate run (tools/gates.mjs), of a corpus run, and of a `node --test` that compiles programs (host-node/src/ts-loader.mjs).
//
//   node tools/build/archive-check.mjs           what is out of date; exit 1 when anything is
//   node tools/build/archive-check.mjs --build   builds what is missing or out of date, and records what it was built from. Cargo alone
//                                                leaves no such record, and then nothing links the archive
//   LITH_STALE_ARCHIVES=fail            those entries report and stop; without it they rebuild first
//
// The stamps hold the hash of what an archive is built from (archiveSources) and of its bytes. Times play no part, except that
// files nobody touched since they were found to agree are not read again (archive-seen.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostTriple } from "../../packages/compiler/src/util/target.ts";
import { archiveStampPath as stampOf } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { plainArchive, plainTargetDir } from "../../packages/host-node/src/checkout-archive.mjs";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { otherArchives, seen, seenCurrent, seenFile, seenFor, statOf } from "./archive-seen.mjs";
import { admit, nativeBuildThreads } from "../lib/joblock.mjs";
import { withLock } from "../lib/file-lock.mjs";
import { outputPaths, outputsProblem } from "./package-outputs.mjs";
import { archiveSourceFiles, archiveSources, fileHash, shardsProblem, stampArchive } from "./liblith-cas.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

const shardsDir = (root, triple) => join(root, "out/toolchain", triple, "lib/lith", triple);

/** Everything `staleArchives` looks at. Whoever adds, removes or renames a file changes its directory. */
function statsOf(root, env, triple = hostTriple(process.platform, process.arch) ?? "none") {
  // As in cache-inputs.mjs, another write in the same tick can leave both timestamps unchanged.
  const cutoff = BigInt(Date.now() - 2000) * 1000000n;
  const shards = shardsDir(root, triple), plain = plainArchive(root, triple, env), others = [];
  const sources = archiveSourceFiles(root, others);
  // .produce-*: what a packing that was killed left behind (tools/build/liblith-cas.mjs), thousands of files that are no part of the archives
  const built = existsSync(shards) ? readdirSync(shards, { recursive: true }).filter(file => !file.startsWith(".produce-")).map(file => join(shards, file)) : [];
  const stats = Object.create(null);
  const packaged = outputPaths(root, others);
  for (const file of [...sources, ...others].map(file => join(root, file)).concat(plain, stampOf(plain), shards, built, packaged)) {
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

function plainProblem(archive, sources) {
  if (!existsSync(archive)) return "missing";
  if (!existsSync(stampOf(archive))) return "nothing says which sources it was built from";
  const have = JSON.parse(readFileSync(stampOf(archive), "utf8"));
  if (have.sources !== sources) return "built from other sources";
  if (have.sha256 !== fileHash(archive)) return "changed since it was checked";
}

/** What is not built from the sources of `root`: { archive, why, command }. A prefix nobody has assembled is no problem. */
export function staleArchives(root = ROOT, env = process.env, triple = hostTriple(process.platform, process.arch)) {
  if (triple === undefined) return [];
  const sources = archiveSources(root), found = [];
  const plain = plainArchive(root, triple, env);
  const why = plainProblem(plain, sources);
  if (why) found.push({ archive: plain, why, command: ["cargo", "build", "--locked", "-p", "lith-prebuild", "--profile", "lith", "--target", triple,
    "--target-dir", plainTargetDir(root, env), "--config", "crates/lith-prebuild/liblith.toml"],
    built: () => stampArchive(plain, sources) });
  const dir = shardsDir(root, triple);
  const shards = existsSync(join(dir, "manifest.json")) && shardsProblem(dir, sources);
  if (shards) found.push({ archive: join(dir, "shards"), why: shards, command: ["node", "tools/lith-native.mjs", "inspect-archive"] });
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
function record(root, env, stats) {
  mkdirSync(join(root, "out"), { recursive: true });
  writeFileAtomicSync(seenFile(root), JSON.stringify({ for: seenFor(root, env), stats, sources: digests(root) }), 0o644);
}

/** Throws before anything is compiled when an archive is out of date and stays so. The processes this one starts do not ask again. */
export function ensureArchives(root = ROOT, env = process.env) {
  if (env.LITH_ARCHIVES_CHECKED === root) return;
  let stats;
  const look = () => {
    stats = statsOf(root, env); // before the contents are read: a file that changes meanwhile has other stats next time
    return staleArchives(root, env);
  };
  // Two test files or two runs in one checkout: one builds, the others wait and find it built.
  mkdirSync(join(root, "out"), { recursive: true });
  let lease;
  try {
    let found = seenCurrent(root, env) ? [] : look();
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
          p.built?.();
        }
        if (found.length) found = look();
      });
    }
    if (found.length) throw new Error("The runtime archives are not those of this checkout.\n" + report(found) + advice);
    if (stats !== undefined) record(root, env, stats);
  } finally { lease?.release(); }
  env.LITH_ARCHIVES_CHECKED = root;
}

/**
 * For what compiles without having gone through `ensureArchives`: the driver in Node and the helpers of the tests. It builds nothing.
 * The plain archive counts only where nothing else is linked (no shard prefix), and a missing one fails by itself.
 */
export function refuseStale(root = ROOT, env = process.env) {
  if (env.LITH_ARCHIVES_CHECKED === root || otherArchives(root, env)) return;
  const triple = hostTriple(process.platform, process.arch);
  if (triple === undefined) return;
  if (!seenCurrent(root, env)) {
    const stats = statsOf(root, env), all = staleArchives(root, env);
    if (!all.length && stats) record(root, env, stats); // the next start reads nothing
    const unused = existsSync(join(shardsDir(root, triple), "manifest.json")) && plainArchive(root, triple, env);
    const found = all.filter(p => p.why !== "missing" && p.archive !== unused);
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
