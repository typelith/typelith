import { emitNativeStub } from "../src/emit/runtime/m5-native-app.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkoutArchive } from "../../host-node/src/checkout-archive.mjs";
import { test } from "node:test";
import { archiveManifest } from "../src/driver/toolchain/archive.ts";
import { readLiblithManifest, rustTriple } from "../src/driver/project/prefix.ts";
import { appDeclarations } from "../src/driver/project/app-modules.ts";
import { nativeReachability } from "../src/driver/pipeline.ts";
import { sessionOptionsFingerprint } from "../src/driver/cache/frontend-store.ts";
import { loadAbiManifest, rtSignature } from "../src/emit/runtime/rt-signature.ts";
import { runtimeBindingFiles } from "../../../tools/codegen/gen-rt-bindings.ts";
import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { ar, elf, enc } from "./support/archive-builder.mjs";
import { checkoutAbi } from "./support/rt-table.mjs";

test("real runtime row is the checked V1 projection without Rust or escape source", () => {
  const triple = rustTriple(process.platform, process.arch);
  const path = process.env.LITH_LIBLITH_A ?? checkoutArchive(resolve(import.meta.dirname, "../../.."), triple);
  const bytes = readFileSync(path);
  const rows = archiveManifest(bytes, path);
  assert.doesNotMatch(JSON.stringify(rows), /abi_entries!|lithrt_table_get table=nocapture/);
  const runtime = rows.filter(r => r.k === "runtime");
  assert.equal(runtime.length, 1);
  const { abi, layout } = runtime[0];
  assert.equal(abi.layoutHash, layout.layoutHash);
  assert.deepEqual(abi, checkoutAbi);
  const { byManaged, bySymbol } = loadAbiManifest(abi);
  assert.equal(bySymbol.size, abi.entries.length);
  assert.equal(byManaged.get("workerStartProgram").domain, "jit");
  assert.equal(byManaged.get("weakCell").params.at(-1).role, "birth");
  assert.equal(byManaged.get("weakFinAdd").ret.kind, "Status");
  assert.equal(byManaged.get("weakGet").ret.convention, "direct");
  assert.equal(byManaged.get("objectGetOwn").ret.convention, "value_exc_sentinel");
  assert.equal(byManaged.get("stringUtf8Units").params[1].escape, "nocapture");
  assert.equal(byManaged.get("tableGet").params[1].escape, "nocapture");
  assert.equal(bySymbol.get("lithrt_shared_acquire").params[1].escape, "nocapture");
  assert.equal(byManaged.get("stringToUpper").params[1].escape, "returns");
  assert.equal(bySymbol.get("lithrt_detached_free").params[0].ownership, "consume_linear");
  assert.equal(byManaged.get("detachClone").params.at(-1).ownership, "borrow");
  assert.equal(bySymbol.get("lithrt_table_next").managed, null);
  for (const name of ["shared_new", "shared_acquire", "shared_retain", "shared_release", "bytes_from_shared"]) {
    const e = bySymbol.get("lithrt_" + name);
    assert.equal(e.managed, null);
    assert.equal(rtSignature(e).ret, name === "shared_release" ? "void" : "ptr");
  }
  assert.equal(bySymbol.get("lithrt_shared_release").params[0].ownership, "consume_linear");
  assert.equal(bySymbol.get("lithrt_shared_retain").params[0].ownership, "shared_retain");
  assert.equal(bySymbol.get("lithrt_bytes_from_shared").params.at(-1).role, "birth");
  assert.equal(rows.some(r => r.k === "factory"), false);
});

test("managed projection follows metadata even with renamed arguments and symbols", () => {
  const entry = structuredClone(loadAbiManifest(checkoutAbi).byManaged.get("bytesAtomicNotify"));
  entry.managed.name = "notifyBytes";
  entry.symbol = "lithrt_fixture";
  entry.params[0].name = "context";
  entry.params.at(-1).name = "answer";
  const abi = { ...checkoutAbi, entries: [entry] };
  const text = runtimeBindingFiles(abi).get("packages/std/internal-runtime.d.ts");
  assert.match(text, /function notifyBytes\(bytes: Bytes, byte_index: number, count: number\): number;/);
  assert.deepEqual(rtSignature(entry), { ret: "i32", params: ["ptr", "ptr", "i64", "double", "ptr"] });
  entry.managed = null;
  assert.doesNotMatch(runtimeBindingFiles(abi).get("packages/std/internal-runtime.d.ts"), /export function/);
});

test("version, shapes, names, role, escape, linear consumption and out cardinality fail closed", () => {
  for (const change of [
    a => a.schemaVersion++, a => a.layoutHash = "xxx", a => a.entries = "abi_entries! {}",
    a => a.entries.push(a.entries[0]), a => delete a.entries[0].managed,
    a => a.entries[0].raw = "unexpected", a => a.entries[0].params[0].escape = "no",
    a => a.entries[0].params[0].role = "heap", a => a.entries[0].params[0].kind = "Message",
    a => a.entries.find(e => e.symbol === "lithrt_detached_free").params[0].ownership = "borrow",
    a => a.entries.find(e => e.ret.convention === "status_out").params.pop(),
    a => a.entries.find(e => e.ret.convention === "status_out").params[0].role = "out",
    a => a.entries.find(e => e.ret.convention === "status_out").ret.kind = "Value",
  ]) {
    const abi = structuredClone(checkoutAbi);
    change(abi);
    assert.throws(() => loadAbiManifest(abi), /AbiManifestV1/);
  }
});

// A runtime row names a real target triple: manifestFromRows derives its capabilities from it.
const runtime = { k: "runtime", triple: rustTriple(process.platform, process.arch), layout: { layoutHash: checkoutAbi.layoutHash, layoutSymbol: "test" }, abi: checkoutAbi };
const record = { k: "record", rt: 1, m: "lith:native:demo", name: "Stats", size: 16, align: 8, projection: "object", fields: [
  { name: "count", kind: "u32", offset: 0, size: 4, align: 4, optional: false, ownership: "borrow" },
  { name: "data", kind: "OwnedBytes", offset: 8, size: 8, align: 8, optional: true, ownership: "consume_linear" },
] };
const fn = { k: "fn", rt: 1, m: "lith:native:demo", name: "stats", sym: "lithapp_demo_stats", abi: "status-out",
  params: [{ name: "buf", type: { kind: "array", value: { kind: "shared_bytes" } } }], result: { kind: "record", name: "Stats" } };
function read(...rows) {
  return readLiblithManifest(ar(rows.map((r, i) => ({ name: i + ".o", data: elf([{ name: ".lith_manifest", data: enc(JSON.stringify(r) + "\n") }]) }))));
}

test("aggregates records independently of member order and fingerprints nested shared_bytes, widths and projection", () => {
  const m = read(fn, runtime, record);
  assert.deepEqual(m.abi.records.map(r => r.fields), [record.fields]);
  assert.match(appDeclarations(m.appModules[0]), /stats\(buf: Array<SharedArrayBuffer>\): Stats/);
  const key = fns => sessionOptionsFingerprint({ nativeReachability: nativeReachability(fns) }, "test");
  const first = key(m.nativeFns);
  assert.equal(first, key(read(record, fn, runtime).nativeFns));
  assert.notEqual(first, key(read(fn, runtime, { ...record, projection: "class" }).nativeFns));
  assert.notEqual(first, key(read(fn, runtime, { ...record, fields: [record.fields[0], { ...record.fields[1], optional: false }] }).nativeFns));
  assert.notEqual(first, key(read({ ...fn, params: [{ name: "buf", type: { kind: "array", value: { kind: "bytes" } } }] }, runtime, record).nativeFns));
  assert.notEqual(first, key([{ ...m.nativeFns[0], paramWidths: [4] }]));
  assert.notEqual(first, key([{ ...m.nativeFns[0], paramKinds: ["view"] }]));
});

// The archive's own hash, guard symbol and ProgramInfo check all come from the archive, so they agree with each other
// whatever the compiler was built against.
test("a runtime built for another ABI layout is refused by hash, file and remedy", () => {
  const other = "6ba9dc820f0d980a";
  const stale = { ...runtime, layout: { layoutHash: other, layoutSymbol: "lith_layout_v" + other }, abi: { ...checkoutAbi, layoutHash: other } };
  assert.throws(() => read(stale), error => {
    for (const part of ["liblith.a", other, LAYOUT_HASH[64], "cargo build", "reinstall"]) assert.ok(error.message.includes(part), part + ": " + error.message);
    return true;
  });
  assert.equal(read(runtime).layoutHash, BigInt("0x" + LAYOUT_HASH[64]));
});

test("a runtime that records no layout gets the same remedy, before its schema is read", () => {
  const { layout: _, ...bare } = runtime;
  const { abi: __, ...older } = bare;
  for (const row of [bare, older, { ...runtime, layout: {} }, { ...bare, abi: { ...checkoutAbi, schemaVersion: 0 } }])
    assert.throws(() => read(row), /liblith\.a: the runtime has ABI layout \(none recorded\).*reinstall.*cargo build/);
});

test("rejects forged layouts, invalid records, scalar records and shared view modifiers", () => {
  assert.throws(() => read({ ...runtime, layout: { layoutHash: "0000000000000000" } }), /ABI layout 0000000000000000/);
  assert.throws(() => read({ ...runtime, abi: { ...checkoutAbi, layoutHash: "0000000000000000" } }), /layoutHash mismatch/);
  assert.throws(() => read(runtime, fn), /unknown record/);
  assert.throws(() => read(runtime, record, { ...record, projection: "class" }), /duplicate record/);
  for (const bad of [{ align: 4 }, { offset: 1 }, { optional: 1 }, { ownership: "borrow" }, { kind: "Vec" }, { name: "count" }]) {
    assert.throws(() => read(runtime, fn, { ...record, fields: [record.fields[0], { ...record.fields[1], ...bad }] }), /Stats|data/);
  }
  assert.throws(() => read(runtime, record, { ...fn, abi: "scalar" }), /status-out/);
  assert.throws(() => read(runtime, record, { ...fn, result: { kind: "shared_bytes", element: "u8" } }), /shared_bytes/);
});

test("records require projection, shared byte results have static std types", () => {
  for (const result of [{ kind: "shared_bytes" }, fn.params[0].type]) {
    const manifest = read(runtime, { ...fn, params: [], result });
    assert.equal(manifest.nativeFns[0].requiresProjection, false);
    assert.match(appDeclarations(manifest.appModules[0]), result.kind === "array"
      ? /stats\(\): Array<SharedArrayBuffer>/ : /stats\(\): SharedArrayBuffer/);
  }
  for (const binding of [fn, { ...fn, params: [] }, { ...fn, result: { kind: "void" }, params: [{ name: "rec", type: fn.result }] }]) {
    const [target] = read(runtime, record, binding).nativeFns;
    assert.throws(() => emitNativeStub(undefined, undefined, "test", target), /projection required/);
  }
});
