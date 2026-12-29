// Worker process of check-corpus (spawned by check-corpus.mjs through tools/corpus/pool.mjs with --import ts-loader): each program runs the frontend only
// (compileProgram of tools/corpus/frontend.mjs), optionally sharing the tier0 L1/L2 cache (cfg.cacheDir); the result is ok / rejected / crash.

import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InMemoryFrontendCacheStore } from "../../packages/compiler/src/fe/index.ts";
import { Tier0FrontendCacheStore, withTier0Versions } from "../../packages/compiler/src/driver/cache/frontend-store.ts";
import { openTier0 } from "../../packages/compiler/src/driver/cache/store.ts";
import { createNodeDriverHost } from "../../packages/host-node/src/driver-host.mjs";
import { compileProgram, resolveCaseFrontendProject } from "./frontend.mjs";

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rawTypes } from "./typs.mjs";
import { isSubtypeOf } from "../../packages/compiler/src/hir/types/subtype-driver.ts";

// Two-mode comparison over every SEC_TYPES pair decoded by Lean (TypsCompare.lean):
// - Forward (`Lean=0 && TS=1`, unsound widening): checked across ALL precision modes `{E,V,N,O} × {E,V,N,O}`.
// - Reverse (`Lean=1 && TS=0`, incompleteness): checked across `(E,E)`, `(E,V)`, `(N,E)`, `(N,V)`.
// Both must be zero.
function compareTyps(out, dir, comparedSections) {
  const exe = fileURLToPath(new URL("../../formal/.lake/build/bin/lith-formal-gen", import.meta.url));
  const path = join(dir, "types.bin");
  const typs = { total: 0, skipped: 0, exact: 0, pairs: 0, disagreements: 0, classes: {}, examples: [] };
  for (const [moduleKey, seg] of out.tirModules) {
    const { bytes, strings } = rawTypes(seg);
    const marker = join(comparedSections, createHash("sha256").update(bytes).update(strings).digest("hex"));
    try {
      closeSync(openSync(marker, "wx"));
    } catch (e) {
      if (e?.code === "EEXIST") continue;
      throw e;
    }
    writeFileSync(path, bytes);
    const output = execFileSync(exe, ["--compare-typs", path], { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
    const rows = output ? output.split("\n").map(line => line.split(" ")) : [];
    const total = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
    if (total !== seg.types.size || rows.length > total) throw Error("SEC_TYPES count mismatch");
    typs.total += total;
    typs.skipped += total - rows.length;
    let previous = 0;
    const tag = (id) => seg.types.getType(id)?.tag ?? -1;
    for (const row of rows) {
      if (row.length !== 3) throw new Error(`stale lith-formal-gen --compare-typs output (expected 3 columns, got ${row.length}); run bash formal/check.sh`);
      const [id, mode, answers] = row;
      if (!Number.isInteger(+id) || +id <= previous || +id > total || !/^[EVNO]$/.test(mode) ||
          answers.length !== rows.length || /[^01]/.test(answers)) throw Error("invalid Lean comparison row");
      previous = +id;
      const revLeft = mode === "E" || mode === "N";
      for (const [i, [sup, supMode]] of rows.entries()) {
        typs.pairs++;
        const reverse = revLeft && (supMode === "E" || supMode === "V");
        if (reverse) typs.exact++;
        const lean = answers[i] === "1";
        const ts = isSubtypeOf(seg.types, Number(id), Number(sup));
        if (lean === ts) continue;
        if (lean && !reverse) continue;
        typs.disagreements++;
        const key = `${lean ? "lean-only" : "ts-only"} ${mode}<:${supMode} ${tag(Number(id))}<:${tag(Number(sup))}`;
        typs.classes[key] = (typs.classes[key] ?? 0) + 1;
        if (typs.examples.length < 5) typs.examples.push(`${key} ${moduleKey} #${id} <: #${sup}`);
      }
    }
  }
  return typs;
}

const host = createNodeDriverHost();
let cfg; // { checker, stdRoot, comparedSections, cacheDir, versions }
let tier0; // Tier0Store | undefined

async function one(job) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-corpus-")));
  try {
    const baseOpts = { stdClosure: true };
    const { baseTsconfig, versions: projectVersions } = resolveCaseFrontendProject({
      caseInfo: job, tier0, defaultVersions: cfg.versions,
      checker: cfg.checker, libllvm: undefined, stdRoot: cfg.stdRoot, options: baseOpts,
    });
    const r = await compileProgram({
      baseTsconfig,
      file: job.file, dir, stdRoot: cfg.stdRoot,
      cache: tier0 ? new Tier0FrontendCacheStore(tier0, projectVersions.describe) : new InMemoryFrontendCacheStore(),
      options: tier0 ? withTier0Versions(baseOpts, projectVersions) : baseOpts,
    });
    if (r.rejected) return { name: job.name, outcome: "rejected", diags: r.rejected };
    if ("crash" in r) {
      const msg = r.crash instanceof Error ? r.crash.message : String(r.crash);
      return { name: job.name, outcome: "crash", error: msg.split("\n")[0].slice(0, 300) };
    }
    if (cfg.comparedSections) return { name: job.name, outcome: "ok", typs: compareTyps(r.out, dir, cfg.comparedSections) };
    return { name: job.name, outcome: "ok" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

process.on("message", async (msg) => {
  if (msg.init) {
    cfg = msg.init;
    tier0 = cfg.cacheDir !== undefined ? openTier0(host, cfg.cacheDir) : undefined;
    process.send({ ready: true });
    return;
  }
  if (msg.job) {
    let result;
    try {
      result = await one(msg.job);
    } catch (e) {
      result = { name: msg.job.name, outcome: "crash", error: `tool error: ${String(e?.message ?? e).split("\n")[0].slice(0, 280)}` };
    }
    process.send({ id: msg.id, result });
  }
  if (msg.exit) {
    process.exit(0);
  }
});
