// tier0 crash safety: a writer killed mid-write leaves no partial entry under the final name, and a build that
// finds 0-byte / cut entries (what a crash before durable writes left behind) treats them as misses and succeeds.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { Tier0Store } from "../src/driver/cache/store.ts";
import { runCli } from "../src/driver/cli.ts";
import { DAMAGE } from "./support/cache-damage.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const KEY = "ab".repeat(32);
const hostURL = new URL("../../host-node/src/driver-host.mjs", import.meta.url).href;
const storeURL = new URL("../src/driver/cache/store.ts", import.meta.url).href;
const entryOf = (cache, tier) => join(cache, "lith-tier0", "v3", "cur", tier, "ab", KEY);

/** A child that writes one 1 MiB tier0 entry through the Node host and SIGKILLs itself at the injected point. */
function killedWriter(cache, at) {
  const program = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const real = fs.writeSync;
    if (${JSON.stringify(at)} === "write") fs.writeSync = (fd, b, off, len) => { real(fd, b, off, Math.max(1, len >> 1)); process.kill(process.pid, "SIGKILL"); };
    else fs.renameSync = () => process.kill(process.pid, "SIGKILL");
    syncBuiltinESMExports();
    const { createNodeDriverHost } = await import(${JSON.stringify(hostURL)});
    const { Tier0Store } = await import(${JSON.stringify(storeURL)});
    new Tier0Store(createNodeDriverHost({}), ${JSON.stringify(cache)}, false).write("hir", ${JSON.stringify(KEY)}, new Uint8Array(1 << 20).fill(7));
    console.log("not killed");`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8", timeout: 60000 });
}

test("a writer killed mid-write or before its rename leaves no partial entry visible", () => {
  const host = createNodeDriverHost({});
  for (const at of ["write", "rename"]) {
    for (const existing of [false, true]) {
      using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-tier0-kill-"));
      const cache = tmp.path;
      if (existing) new Tier0Store(host, cache, false).write("hir", KEY, new TextEncoder().encode("previous"));
      const r = killedWriter(cache, at);
      assert.equal(r.signal, "SIGKILL", `${at}: the injected kill fired (${r.stdout}${r.stderr})`);
      const shard = join(cache, "lith-tier0", "v3", "cur", "hir", "ab");
      const temps = readdirSync(shard).filter((name) => name !== KEY);
      assert.equal(temps.length, 1, `${at}: the killed writer's bytes are only in its temp`);
      const store = new Tier0Store(host, cache, false);
      if (existing) assert.deepEqual([...store.get("hir", KEY)], [...new TextEncoder().encode("previous")], `${at}: old entry intact`);
      else assert.throws(() => statSync(entryOf(cache, "hir")), { code: "ENOENT" }, `${at}: no entry under the final name`);
      const size = existing ? "previous".length : 1 << 20;
      assert.equal(store.through("hir", KEY, () => "k", () => new Uint8Array(1 << 20).fill(7)).byteLength, size, `${at}: recomputed or hit`);
      assert.equal(new Tier0Store(host, cache, false).get("hir", KEY)?.byteLength, size, `${at}: a later reader sees a whole entry`);
    }
  }
});

test("a cache entry is renamed into place without a flush, every other published file is flushed first", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lith-tier0-flush-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const calls = [], { fsyncSync, renameSync } = fs;
    fs.fsyncSync = fd => { calls.push("fsync"); fsyncSync(fd); };
    fs.renameSync = (a, b) => { calls.push("rename"); renameSync(a, b); };
    syncBuiltinESMExports();
    const { createNodeDriverHost } = await import(${JSON.stringify(hostURL)});
    const { Tier0Store, TIERS } = await import(${JSON.stringify(storeURL)});
    const host = createNodeDriverHost({}), store = new Tier0Store(host, ${JSON.stringify(dir)}, false);
    for (const tier of TIERS) store.write(tier, ${JSON.stringify(KEY)}, new Uint8Array(9));
    host.writeFileAtomic(${JSON.stringify(join(dir, "published"))}, new Uint8Array(9));
    console.log(calls.join(" "));`], { encoding: "utf8", timeout: 60000 });
  assert.equal(r.stdout.trim(), "rename ".repeat(9) + "fsync rename", r.stderr);
});

test("a build over damaged tier0 entries takes each for a miss, succeeds and writes the same bytes again", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "lith-tier0-crash-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const cache = join(tmp, "cache"), project = join(tmp, "app");
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", type: "module" }));
  writeFileSync(join(project, "tsconfig.json"), JSON.stringify({ extends: createNodeCliHost().baseTsconfig, files: ["main.ts"] }));
  writeFileSync(join(project, "main.ts"), "function twice(n: number): number { return n * 2; }\nconsole.log(twice(21));\n");
  const build = (out) => {
    const r = spawnSync(nativeLith(), ["build", "--project", join(project, "tsconfig.json"), "--jobs", "1", "--cache-dir", cache, "-o", join(tmp, out)],
      { encoding: "utf8", env: process.env, maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, `${out}: ${r.stdout}${r.stderr}`);
    assert.equal(execFileSync(join(tmp, out), { encoding: "utf8" }).trim(), "42");
  };
  build("cold");
  const entries = readdirSync(join(cache, "lith-tier0", "v3", "cur"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /^[0-9a-f]{64}$/.test(e.name)).map((e) => join(e.parentPath, e.name)).sort();
  const tiers = new Set(entries.map((p) => p.split("/").at(-3)));
  assert.ok(tiers.has("tir") && tiers.has("hir") && tiers.has("obj"), `cold build wrote tir, hir and obj entries (${[...tiers]})`);
  const whole = entries.map((p) => new Uint8Array(readFileSync(p)));
  const kinds = Object.values(DAMAGE);
  const damageAll = (shift) => entries.forEach((p, i) => {
    const raw = whole[i], bad = kinds[(i + shift) % kinds.length](raw);
    writeFileSync(p, Buffer.compare(bad, raw) === 0 ? raw.slice(0, 19) : bad); // no payload to damage: the header is cut
  });
  // Twice, so that an entry sees two kinds
  for (const shift of [0, 3]) {
    damageAll(shift);
    build(`again${shift}`);
    entries.forEach((p, i) => assert.equal(Buffer.compare(readFileSync(p), whole[i]), 0, `${p} was not written again as it was`));
  }
});

test("a cache that cannot be written costs the entries, not the build; VERIFY still fails", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "lith-tier0-readonly-"));
  const cache = join(tmp, "cache");
  t.after(() => { chmodSync(cache, 0o755); rmSync(tmp, { recursive: true, force: true }); });
  mkdirSync(cache, { mode: 0o555 });
  writeFileSync(join(tmp, "main.ts"), "console.log('out');\n");
  const run = async (args, verify) => {
    const host = createNodeCliHost(); // one host is one process
    let err = "";
    const code = await runCli({ ...host, env: (k) => k === "LITH_CACHE_VERIFY" ? verify : host.env(k), stderr: (s) => { err += s; } },
      [...args, "--jobs", "2", "--cache-dir", cache, join(tmp, "main.ts")]);
    return { code, err, told: err.split("cannot write the compile cache").length - 1 };
  };
  const build = await run(["build", "-o", join(tmp, "app")], undefined);
  assert.equal(build.code, 0, build.err);
  assert.equal(build.told, 1, build.err);
  assert.equal(execFileSync(join(tmp, "app"), { encoding: "utf8" }).trim(), "out");
  const verify = await run(["check"], "1");
  assert.equal(verify.code, 1, verify.err);
  assert.match(verify.err, /EACCES/);
});

test("a pool worker's failed write is told by the store its delta is merged into", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "lith-tier0-delta-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const broken = { ...createNodeDriverHost({}), writeFileAtomic: () => { throw new Error("ENOSPC: injected"); } };
  const worker = new Tier0Store(broken, tmp, false);
  const delta = worker.snapshot();
  assert.deepEqual([...worker.through("obj", KEY, () => "k", () => new Uint8Array([1]))], [1]);
  const said = [];
  const main = new Tier0Store(createNodeDriverHost({}), tmp, false, 8, (text) => said.push(text));
  main.merge(delta());
  main.merge(delta());
  assert.equal(said.length, 1);
  assert.match(said[0], /ENOSPC: injected/);
  assert.throws(() => new Tier0Store(broken, tmp, true).check("obj", KEY, new Uint8Array([1]), () => "k"), /ENOSPC/);
});
