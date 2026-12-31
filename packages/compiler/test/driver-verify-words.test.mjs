// Each word of LITH_VERIFY turns on its own check, in the driver: what is broken here passes with the other words and is found with its own.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { Tier0FrontendCacheStore } from "../src/driver/cache/frontend-store.ts";
import { openTier0 } from "../src/driver/cache/store.ts";
import { runCli } from "../src/driver/cli.ts";
import { decodeTreeSeg } from "../src/hir/index.ts";
import { FateLog } from "../src/mir/analysis/escape-report.ts";
import { REP_F64 } from "../src/mir/ir/ops.ts";
import { verifying } from "../../../tools/lib/verify.mjs";

function program() {
  const dir = mkdtempDisposableSync(join(tmpdir(), "lith-verify-")), host = createNodeCliHost();
  writeFileSync(join(dir.path, "main.ts"), "export function add(x: number): number { return x + 1; }\nconsole.log(add(1));\n");
  const run = async (verify, ...args) => {
    let err = "";
    const code = await runCli({ ...host, env: k => k === "LITH_VERIFY" ? verify : host.env(k), stdout() {}, stderr: s => { err += s; } },
      [...args, join(dir.path, "main.ts"), "--jobs", "1", "--cache-dir", join(dir.path, "cache")]);
    return { code, err };
  };
  return { dir: dir.path, host, run, [Symbol.dispose]: () => dir[Symbol.dispose]() };
}

test("hir: a cached module that is no valid HIR", async t => {
  using p = program();
  assert.equal((await p.run(undefined, "check")).code, 0);
  const { getHir } = Tier0FrontendCacheStore.prototype;
  t.after(() => { Tier0FrontendCacheStore.prototype.getHir = getHir; });
  let broken = 0;
  Tier0FrontendCacheStore.prototype.getHir = async function (...args) {
    const entry = await getHir.apply(this, args);
    if (entry?.ltre !== undefined && broken++ === 0) decodeTreeSeg(entry.ltre).nodes.fill(0xff, 4);
    return entry;
  };
  assert.equal((await p.run("mir", "check")).code, 0);
  assert.equal(broken > 0, true, "the module came from the cache");
  broken = 0;
  const found = await p.run("mir,hir", "check");
  assert.equal(found.code, 1, found.err);
  assert.match(found.err, /HIR verification/);
});

test("mir: a pass that leaves what only the last one repairs", async t => {
  using p = program();
  const { end } = FateLog.prototype;
  t.after(() => { FateLog.prototype.end = end; });
  let broken = false;
  FateLog.prototype.end = function (inst) {
    const { body } = inst.func;
    if (!broken && body.valueCount > 0) {
      body.setValueRep(0, REP_F64);
      broken = true;
    }
    return end.call(this, inst);
  };
  const facts = verify => { broken = false; return p.run(verify, "inspect", "facts", "--escape"); };
  const passed = await facts("hir");
  assert.equal(passed.code, 0, passed.err);
  assert.equal(broken, true);
  const found = await facts("hir,mir");
  assert.notEqual(found.code, 0);
  assert.match(found.err, /MIR verification failed after/);
});

test("cache: an entry that is whole, but not what its sources give", async () => {
  using p = program();
  const build = verify => p.run(verify, "build", "-o", join(p.dir, "app"));
  assert.equal((await build(undefined)).code, 0);
  const store = openTier0(p.host, join(p.dir, "cache")), objects = join(p.dir, "cache/lith-tier0/v3/cur/obj");
  for (const key of readdirSync(objects).flatMap(shard => readdirSync(join(objects, shard)))) store.write("obj", key, new Uint8Array([...store.get("obj", key), 0]));
  const passed = await build("hir,mir");
  assert.equal(passed.code, 0, passed.err);
  const found = await build("hir,mir,cache");
  assert.equal(found.code, 1, found.err);
  assert.match(found.err, /tier0 VERIFY mismatch/);
});

test("a tool that asks for one check keeps those of its caller", () => {
  assert.deepEqual(verifying(["hir"], { LITH_VERIFY: "mir,cache" }), { LITH_VERIFY: "mir,cache,hir" });
  assert.deepEqual(verifying(["hir", "mir"], { LITH_VERIFY: "hir" }), { LITH_VERIFY: "hir,mir" });
  assert.deepEqual(verifying(["cache"], {}), { LITH_VERIFY: "cache" });
});
