import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { Tier0Store } from "../src/driver/cache/store.ts";
import { Tier0FrontendCacheStore, encodeFrontendEntry } from "../src/driver/cache/frontend-store.ts";
import { loadProgram } from "../src/driver/cache/program.ts";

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

test("checksummed macro records require exact flags, bounded files and complete object references", t => {
  const store = storeFor(t);
  const prefix = ["1", key];
  for (const fields of [
    ...invalidCounts.map(n => [...prefix, n]),
    [...prefix.with(0, "true"), "0"], [...prefix.with(1, "bad"), "0"],
    [...prefix, "0", "a.o"], [...prefix, "0", "a.o", "bad"], [...prefix, "0", "a.o", key],
  ]) {
    store.write("macro", key, record(fields));
    assert.equal(loadProgram(store, key), undefined, fields.join("|"));
  }
  assert.equal(store.stats.obj.misses, 1, "only a valid reference may access the object store");
  store.write("obj", key, Uint8Array.of(42));
  assert.equal(loadProgram(store, key).objects[0].bytes[0], 42);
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
