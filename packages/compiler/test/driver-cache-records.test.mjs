import { chmodSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { Tier0Store, usableCacheDir } from "../src/driver/cache/store.ts";
import { Tier0FrontendCacheStore, encodeFrontendEntry } from "../src/driver/cache/frontend-store.ts";
import { loadProgram, saveProgram } from "../src/driver/cache/program.ts";

import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkSeg, DECL_GLOBAL, compactWorkSeg, createHirEditor, allocAligned8 } from "../src/hir/index.ts";
import { decodeModule, moduleEnvironment } from "../src/driver/cache/module.ts";

const key = "ab".repeat(32);

test("L5 identifies sealed declaration BigInts independently of local string slots", () => {
  const build = { program: allocAligned8(0), manifest: {} };
  function identity(value) {
    const work = WorkSeg.createEmpty("app:n.ts", "hir");
    const ref = work.addDecl("n", "n", DECL_GLOBAL);
    work.setDeclLiteralInit(ref, createHirEditor(work).litBigInt(work.types.internBigInt(), value));
    const seg = compactWorkSeg(work, "hir");
    const id = seg.getDecl(0).literalInit;
    const fe = { hirModules: new Map([[seg.moduleKey, seg]]) };
    return { slots: [seg.kindOf(id), seg.slotA(id), seg.slotB(id)], env: moduleEnvironment(build, fe, key, {}, "dev") };
  }
  const limit = 2n ** 63n;
  const rows = [limit, limit + 1n, -limit - 1n, 10n ** 512n, -limit, limit - 1n].map(identity);
  assert.equal(rows[0].slots[2], 0);
  for (const row of rows.slice(1, 4)) assert.deepEqual(row.slots, rows[0].slots);
  assert.equal(new Set(rows.map(r => r.env)).size, rows.length);
});

function storeFor(t) {
  const root = mkdtempSync(join(tmpdir(), "lith-record-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return new Tier0Store(createNodeDriverHost({}), root, false);
}

const record = (fields, size = 0) => encodeFrontendEntry(fields, allocAligned8(size));
const invalidCounts = ["NaN", "Infinity", "9007199254740992", "-1", "00", "0.0", "0e0", " ", "1"];

test("checksummed HIR rejects malformed counts, warning positions and dependency pairs", async t => {
  const store = storeFor(t);
  const fe = new Tier0FrontendCacheStore(store, "");
  const empty = ["0", "0", "0", "0", "0"];
  const bad = [
    ...invalidCounts.map(n => [n, ...empty.slice(1)]),
    ...empty.map((_, i) => empty.with(i, "NaN")),
    ["0", "1", "code", "message", "file", "0", "1", "NaN", "2", "0", "0", "0"],
    ["0", "1", "code", "message", "file", "2", "1", "1", "2", "0", "0", "0"],
    ["0", "0", "1", "mod", "bad", "0", "0"],
    ["0", "0", "0", "1", "lib"],
    ["0", "0", "0", "0", "1", "mod", "1.5"],
    [...empty, "path"], [...empty, "path", "bad"],
  ];
  for (const fields of bad) {
    store.write("hir", key, record(fields, 8));
    assert.equal(await fe.getHir(key, false), undefined, fields.join("|"));
  }
  assert.equal(store.stats.hir.misses, bad.length);
  store.write("hir", key, record([...empty, "@app/x", ""], 8));
  assert.deepEqual((await fe.getHir(key, false)).macroInputs, [{ path: "@app/x", hash: "" }]);
});

test("checksummed macro records require exact flags, bounded files and a library digest", t => {
  const store = storeFor(t);
  const prefix = ["1", "1", key];
  for (const fields of [
    ...invalidCounts.map(n => [...prefix, n]),
    ...invalidCounts.slice(0, -1).map(n => [...prefix.with(0, n), "0", key]), [...prefix.with(0, "2"), "0", key],
    [...prefix.with(1, "true"), "0", key], [...prefix.with(2, "bad"), "0", key],
    [...prefix, "0"], [...prefix, "0", "bad"], [...prefix, "0", key, key], [...prefix, "1", "other", "a", key],
    ...invalidCounts.slice(0, -1).flatMap(n => [[...prefix, "1", "import", "a", n, "1", "b", key], [...prefix, "1", "import", "a", "1", n, "b", key]]),
  ]) {
    store.write("macro", key, record(fields));
    assert.equal(loadProgram(store, key, () => true), undefined, fields.join("|"));
  }
  store.write("macro", key, record([...prefix, "0", key]));
  assert.equal(loadProgram(store, key, () => true).library, key);
  const rows = [{ kind: "file", path: "a" }, { kind: "manifest", path: "a" }, { kind: "import", path: "a", count: 2, names: ["b", "@types/b"] }];
  saveProgram(store, key, { hasFinalizers: true, library: key, graph: { hash: "b".repeat(64), rows } });
  assert.deepEqual(loadProgram(store, key, graph => graph.hash !== key).graph.rows, rows);
});

test("L5 rejects noncanonical integers, unexpected segments and trailing data", () => {
  const fields = [key, "unit", ...Array(11).fill("0")];
  assert.equal(decodeModule(record(fields)).symbols.unit, "unit");
  for (const n of invalidCounts) assert.throws(() => decodeModule(record(fields.with(2, n))));
  assert.throws(() => decodeModule(record(fields, 8)));
  assert.throws(() => decodeModule(record([...fields, "extra"])));
});

test("warning coordinates start at one and valid warnings survive recomputation", async t => {
  const store = storeFor(t);
  const fe = new Tier0FrontendCacheStore(store, "");
  const fields = ["0", "1", "code", "message", "file", "0", "1", "1", "1", "0", "0", "0"];
  for (const i of [7, 8]) {
    store.write("hir", key, record(fields.with(i, "0"), 8));
    assert.equal(await fe.getHir(key, false), undefined);
  }
  store.write("hir", key, record(fields, 8));
  assert.deepEqual((await fe.getHir(key, false)).warnings, [
    { code: "code", message: "message", file: "file", utf8Pos: 0, utf8End: 1, line: 1, col: 1, severity: "warning" },
  ]);
});

test("segment records cannot omit LTRE or attach one to the dependency index", async t => {
  const store = storeFor(t);
  const fe = new Tier0FrontendCacheStore(store, "");
  store.write("tir", key, record([key]));
  assert.equal(await fe.getTir(key), undefined);
  store.write("tir", key, record(["bad"], 8));
  assert.equal(await fe.getTir(key), undefined);
  store.write("hir", key, record(Array(5).fill("0")));
  store.write("hirDeps", key, record(["dep"], 8));
  assert.equal(await fe.getHir(key), undefined);
});

test("an object planted in a cache that others could write is not read, and the root keeps its mode", t => {
  if (process.platform === "win32") return t.skip("Windows has no modes");
  const root = mkdtempSync(join(tmpdir(), "lith-cache-open-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const said = [], host = createNodeDriverHost({}), warn = text => said.push(text);
  const key = "ab".repeat(32), held = join(root, "lith-tier0"), text = new TextEncoder().encode("planted");
  writeFileSync(join(root, "theirs"), "");
  for (const mode of [0o755, 0o775]) {
    chmodSync(root, mode);
    assert.equal(usableCacheDir(host, root, warn), root);
    assert.equal(statSync(root).mode & 0o777, mode);
    assert.equal(statSync(held).mode & 0o777, 0o700);
  }
  assert.deepEqual(said, []);
  new Tier0Store(host, root, false).write("obj", key, text);
  chmodSync(held, 0o777);
  assert.equal(usableCacheDir(host, root, warn), root);
  assert.equal(new Tier0Store(host, root, false).get("obj", key), undefined);
  assert.equal(statSync(held).mode & 0o777, 0o700);
  assert.equal(said.length, 1);
  // set aside as it was, not deleted: who moves it back into place gets it set aside again
  const [aside] = readdirSync(root).filter(name => name !== "lith-tier0" && name.startsWith("lith-tier0"));
  rmSync(held, { recursive: true });
  renameSync(join(root, aside), held);
  assert.equal(usableCacheDir(host, root, warn), root);
  assert.equal(new Tier0Store(host, root, false).get("obj", key), undefined);
  assert.equal(said.length, 2);
  // one that others may only read loses that and keeps what it holds
  new Tier0Store(host, root, false).write("obj", key, text);
  chmodSync(held, 0o755);
  assert.equal(usableCacheDir(host, root, warn), root);
  assert.deepEqual(new Tier0Store(host, root, false).get("obj", key), text);
  assert.equal(said.length, 2);
});

test("a build that loses the race to set an open cache aside takes the new one", t => {
  if (process.platform === "win32") return t.skip("Windows has no modes");
  const root = mkdtempSync(join(tmpdir(), "lith-cache-race-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const real = createNodeDriverHost({}), held = join(root, "lith-tier0"), said = [], warn = text => said.push(text);
  mkdirSync(held);
  chmodSync(held, 0o777);
  let calls = 0;
  // the other process renames the directory between the look and the rename of this one
  const host = { ...real, keepPrivate: (dir, aside) => {
    if (++calls > 1) return real.keepPrivate(dir, aside);
    renameSync(dir, join(root, "lith-tier0.theirs"));
    renameSync(dir, aside);
  } };
  assert.equal(usableCacheDir(host, root, warn), root);
  assert.equal(calls, 2);
  assert.equal(statSync(held).mode & 0o777, 0o700);
  assert.deepEqual(said, []);
  // one that fails again is given up with the line, not with a stack
  assert.equal(usableCacheDir({ ...real, keepPrivate: () => { throw new Error("ENOENT"); } }, root, warn), undefined);
  assert.equal(said.length, 1);
});
