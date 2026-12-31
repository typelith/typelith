import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeAppModules } from "../src/driver/project/app-modules.ts";
import { devEmitContext, nativeReachability } from "../src/driver/pipeline.ts";
import { readLiblithManifest, rustTriple } from "../src/driver/project/prefix.ts";
import { nativeModuleKey } from "../src/fe/spec/module-keys.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { OP_OBJ_NEW, OP_RC_INC } from "../src/mir/ir/ops.ts";
import { ar, elf, enc } from "./support/archive-builder.mjs";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";

const runtime = { k: "runtime", triple: rustTriple(process.platform, process.arch), layout: { layoutHash: checkoutAbi.layoutHash, layoutSymbol: "test" }, abi: checkoutAbi };
const record = { k: "record", rt: 1, m: "lith:native:demo", name: "Item", projection: "object", size: 8, align: 8, fields: [
  { name: "text", kind: "LithString", offset: 0, size: 8, align: 8, optional: false, ownership: "consume_linear" },
] };
const result = { kind: "record", name: record.name };
const sync = { k: "fn", rt: 1, m: record.m, name: "getItem", sym: "get_item", params: [], abi: "status-out", result };
const later = { ...sync, name: "getLater", sym: "get_later", result: { kind: "async", value: result }, completion: true };
function read(...rows) {
  return readLiblithManifest(ar([runtime, ...rows].map((r, i) => ({ name: i + ".o", data: elf([{ name: ".lith_manifest", data: enc(JSON.stringify(r) + "\n") }]) }))));
}

test("reject mismatched completion, forged carrier and private class source", () => {
  assert.throws(() => read(record, { ...sync, completion: true }), /invalid completion/);
  assert.throws(() => read({ ...record, size: 16, fields: [{ ...record.fields[0], size: 16 }] }), /size/);
  assert.throws(() => read({ ...record, projection: "class", source: "lith:internal:runtime" }), /invalid class source/);
});

test("sync and ONCE share one MIR projection with DRC and only reachable completions retain std", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "record-"));
  const dir = tmp.path;
  const host = { join, readFileIfExists: p => existsSync(p) ? readFileSync(p) : undefined, mkdirp: p => mkdirSync(p, { recursive: true }), writeFileAtomic: (p, bytes) => writeFileSync(p, bytes) };
  const manifest = read(record, sync, later);
  const apps = writeAppModules(host, dir, manifest.appModules);
  const options = { stdClosure: true, nativeReachability: nativeReachability(manifest.nativeFns) };
  for (const live of [false, true]) {
    const fe = await compileSource(`import { getItem, getLater } from "lith:native:demo"; console.log(getItem().text); ${live ? "void getLater();" : ""}`,
      options, {}, undefined, ["esnext", "lith.web"], apps);
    const { view, hirModules, native } = devEmitContext(fe, manifest);
    const targets = [...native.entries.values()].filter(t => t.record);
    assert.equal(targets.length, 2);
    assert.equal(targets[0].projection, targets[1].projection);
    const def = targets[0].projection;
    assert.ok(view.reachableDefs.has(def));
    assert.equal(view.reachableDefs.has(view.langItem("nativeCompletion")), live);
    const mod = lowerModuleMir1(hirModules.get(nativeModuleKey(record.m)), view);
    const body = instantiateModuleDev(view, mod).find(i => i.defKey === def).func.body;
    const ops = body.instsOf(body.entryBlock).map(i => body.op(i));
    assert.ok(ops.includes(OP_OBJ_NEW) && ops.includes(OP_RC_INC), ops.join(","));
  }
});

test("only a single direct record port selects the receiver ABI", () => {
  const port = { name: "onChange", type: { kind: "port", value: result } };
  const watch = { ...sync, params: [port], result: { kind: "void" } };
  const [entry] = read(record, watch).nativeFns;
  assert.equal(entry.recordPort, true);
  assert.equal(entry.record.name, "Item");
  assert.equal(entry.completion, false);
  assert.throws(() => read(record, { ...watch, params: [{ ...port, type: { kind: "port", value: { ...result, name: "Missing" } } }] }), /unknown record/);
});
