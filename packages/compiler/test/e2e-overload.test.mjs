// Unified overload E2E suite (consolidating e2e-overload, e2e-overload-coro, e2e-overload-narrow, e2e-overload-records):
// 1. Reorder & insertion hash stability + HotImageState hot-slot stability across dev & release.
// 2. Combined sigHash sub-entry reachability & folding across coroutines, flow narrowing,
//    and multi-member literal options records in ONE shared stdClosure + dev/release link.
import assert from "node:assert/strict";
import { before, after, describe, test } from "node:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { compileSource } from "./support/front-end.mjs";
import { buildDev } from "./support/build-dev.mjs";
import { factoryArchive } from "./support/factory-archive.mjs";
import { runningImage } from "./support/hot-image.mjs";
import { readLiblithManifest, resolveToolchain } from "../src/driver/project/prefix.ts";
import { openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { compileAllocator } from "../../host-node/src/allocator.mjs";
import { devEmitContext } from "../src/driver/pipeline.ts";
import { HotImageState } from "../src/driver/watch/watch.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { OP_CALL, OP_CLOSURE_STATIC, OP_FIELD_GET, OP_GET_TABLE, OP_OBJ_NEW, OP_PROP_GET, T_BR } from "../src/mir/ir/ops.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { AssembledProgram } from "../src/fe/assemble/program.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";

describe("e2e-overload: std sigHash sub-entries, stability, coroutines, narrowing & literal option records", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  let work;
  let llvm;
  let host;
  let manifest;
  let toolchain;
  let objCache;
  let stdRoot;
  let origFsSource;

  before(() => {
    work = mkdtempSync(join(tmpdir(), "lith-overload-unified-"));
    llvm = openLlvm();
    const archive = factoryArchive();
    manifest = readLiblithManifest(readFileSync(archive));
    const bin = process.env.LITH_LLVM ?? (process.env.LITH_HOME && join(process.env.LITH_HOME, "bin"));
    const clang = bin ? join(bin, "clang") : "clang";
    const allocator = join(work, "allocator.o");
    compileAllocator(clang, join(root, "crates/lith-runtime/allocator/system.c"), allocator);
    host = createNodeDriverHost();
    toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: archive, allocator, linker: clang });
    objCache = openObjCache(host, join(work, "obj-cache"), createHash("sha256").update(`overload ${archive}`).digest("hex"));
    stdRoot = join(work, "std");
    cpSync(join(root, "packages/std"), stdRoot, { recursive: true });
    origFsSource = readFileSync(join(stdRoot, "src/lith/fs.ts"), "utf8");
  });

  after(() => {
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  test("1. resolved std overloads keep object hashes and hot slots across reorder and insertion", async () => {
    const a = { pick: 'export function pick(mode: "a"): string;', choose: 'export function choose(mode: "a"): string;' };
    const b = { pick: 'export function pick(mode: "b"): number;', choose: 'export function choose(mode: "b"): string;' };
    const c = { pick: 'export function pick(mode: "c"): number;', choose: 'export function choose(mode: "c"): string;' };
    const impl = `
export function pick(mode: string): string | number;
export function pick(mode: string): string | number {
  if (mode === "a") return "ok";
  return 42;
}
export function list(): number;
export function list(opts: { entries: true }): string;
export function list(opts?: { entries: boolean }): string | number;
export function list(opts?: { entries: boolean }): string | number {
  if (opts !== undefined && opts.entries) return "entry";
  return 7;
}
export function read(encoding?: null): number;
export function read(encoding: "utf8" | "utf-8"): string;
export function read(encoding?: null | "utf8" | "utf-8"): number | string {
  if (typeof encoding === "string") return "text";
  return 8;
}
function pickedA(): string { return "A"; }
function pickedB(): string { return "B"; }
`;
    const chooseImpl = `
export function choose(mode: string): string;
export function choose(mode: string): string {
  if (mode === "x" || mode === "a") return pickedA();
  else return pickedB();
}`;
    const source = `
import { pick } from "lith:fs";
import * as fs from "lith:fs";
function wide(mode: string) { return pick(mode); }
const value = pick;
console.log(pick("a"), fs.pick("b"), wide("a"), value("b"), fs.list(), fs.list({ entries: true }), fs.read(), fs.read("utf8"), fs.choose("a"));
`;
    let image, known;
    async function buildOrder(order, name, release = false) {
      // Dev objects embed the line of each raise. Insert the third overload
      // into a blank line to vary signatures without moving executable code.
      // Release still exercises a line-changing insertion.
      const reserve = !release && order.length === 2 ? "\n" : "";
      writeFileSync(
        join(stdRoot, "src/lith/fs.ts"),
        origFsSource + "\n" + reserve + order.map((o) => o.pick).join("\n") + impl + reserve + order.map((o) => o.choose).join("\n") + chooseImpl,
      );
      const frontend = await compileSource(source, { stdClosure: true, stdRoot }, {}, undefined, ["esnext", "lith.web", "lith"]);
      const program = AssembledProgram.fromBacking(frontend.program.sharedBacking());
      assert.deepEqual(program.overloads, frontend.program.overloads);
      const keys = program.overloads.map((o) => o.key).sort();
      const ctx = devEmitContext({ ...frontend, program }, manifest);
      const mod = lowerModuleMir1(frontend.hirModules.get("lith:fs"), ctx.view);
      const entries = instantiateModuleDev(ctx.view, mod).filter((i) => keys.includes(i.defKey));
      assert.equal(entries.length, 7);
      for (const { func: { body } } of entries) {
        for (const block of body.blockOrder()) {
          assert.notEqual(body.termOp(block), T_BR);
          for (const i of body.instsOf(block)) assert.notEqual(body.op(i), OP_PROP_GET);
        }
      }
      assert.ok(program.reachableDefs.has("lith:fs#pick"));
      assert.ok(!program.reachableDefs.has("lith:fs#list"));
      assert.ok(program.reachableDefs.has("lith:fs#pickedA"));
      assert.ok(!program.reachableDefs.has("lith:fs#pickedB"));
      assert.ok(!program.reachableDefs.has("lith:fs#choose"));

      const main = lowerModuleMir1(frontend.hirModules.get("demo:main.ts"), ctx.view);
      const calls = [], closures = [];
      for (const { body } of main.funcs) {
        for (const block of body.blockOrder()) {
          for (const i of body.instsOf(block)) {
            if (body.op(i) === OP_CALL) calls.push(main.def(body.a(i)));
            if (body.op(i) === OP_CLOSURE_STATIC) closures.push(main.def(body.a(i)));
          }
        }
      }
      for (const key of [...keys, "lith:fs#pick"]) assert.ok(calls.includes(key), key);
      assert.ok(closures.includes("lith:fs#pick"));
      if (!image) {
        image = new HotImageState(ctx);
        known = runningImage({ ...frontend, program }, manifest);
      } else {
        const plan = image.plan(ctx, new Set(), 1, known);
        assert.equal(plan.restart, undefined);
        assert.deepEqual(plan.added, []);
      }
      assert.equal(new Set(keys).size, 7);
      assert.equal(keys.length, 7);
      for (const key of keys) assert.match(key, /^lith:fs#(pick|list|read|choose)@[0-9a-f]{16}$/);

      const output = join(work, name);
      const checkRelease = ({ modules }) => {
        const app = modules.find((m) => m.mir1.moduleKey === "demo:main.ts");
        assert.ok(app.instances.length);
        for (const { func: { body } } of app.instances) {
          for (const block of body.blockOrder()) {
            for (const i of body.instsOf(block)) assert.notEqual(body.op(i), OP_OBJ_NEW, "temporary literal options must disappear");
          }
        }
      };
      const { units, objects } = await buildDev({
        frontend: { ...frontend, program }, host, llvm, toolchain, manifest, objCache,
        lowerMir: release ? releaseLowering({}, checkRelease) : undefined,
        workDir: output + "-units", output,
      });
      assert.equal(execFileSync(output, { encoding: "utf8" }), "ok 42 ok 42 7 entry 8 text A\n");
      const text = units.map((u) => u.llText).join("\n");
      const slots = [...new Set(text.match(/lith_fslot\.[a-f0-9]+/g))].sort();
      if (!release) for (const key of [...keys, "lith:fs#pick"]) assert.ok(slots.includes(sym.fslot(key)), key);
      assert.ok(objects.length > 0);
      return { keys, slots, objects: objects.map((p) => [basename(p), createHash("sha256").update(readFileSync(p)).digest("hex")]) };
    }

    const base = await buildOrder([a, b], "base");
    assert.deepEqual(await buildOrder([b, a], "reordered"), base);
    assert.deepEqual(await buildOrder([c, b, a], "added"), base);
    const rel = await buildOrder([a, b], "release", true);
    assert.deepEqual(await buildOrder([b, a], "release-reordered", true), rel);
    assert.deepEqual(await buildOrder([c, b, a], "release-added", true), rel);
  });

  test("2. sigHash sub-entry reachability & folding across coroutines, flow narrowing, and multi-member literal records", async () => {
    const combinedFsAdditions = `
import { Crypto } from "lith:internal:system";

// --- Part A: Coroutine & generator sub-entries ---
function asyncLeaf(): string { return "A" + Crypto.sha1().hash(new Uint8Array(0)).length; }
function genLeaf(): string { return "G" + Crypto.sha384().hash(new Uint8Array(0)).length; }
function agenLeaf(): string { return "X" + Crypto.sha512().hash(new Uint8Array(0)).length; }
function ternLeaf(): string { return "T" + Crypto.sha256().hash(new Uint8Array(0)).length; }
export function pickAsync(k: "a"): Promise<string>;
export function pickAsync(k: "b"): Promise<string>;
export async function pickAsync(k: "a" | "b"): Promise<string> {
  await Promise.resolve();
  if (k === "b") return asyncLeaf();
  return "pick:" + k;
}
export function pickT(k: "a"): Promise<string>;
export function pickT(k: "b"): Promise<string>;
export async function pickT(k: "a" | "b"): Promise<string> {
  await Promise.resolve();
  return k === "a" ? "pickT:" + k : ternLeaf();
}
export function genHash(alg: "sha256"): Generator<string>;
export function genHash(alg: "md5"): Generator<string>;
export function* genHash(alg: string): Generator<string> {
  yield "g0";
  if (alg === "md5") yield genLeaf();
  yield "g:" + alg;
}
export function agenHash(alg: "sha256"): AsyncGenerator<string>;
export function agenHash(alg: "md5"): AsyncGenerator<string>;
export async function* agenHash(alg: string): AsyncGenerator<string> {
  yield "x0";
  if (alg === "md5") yield agenLeaf();
  yield "x:" + alg;
}

// --- Part B: Flow-narrowing vs m3-instantiate alignment ---
function dyn(): boolean { return Math.random() < 0; }
function isMd5(x: string): x is "md5" { return x.length === 3; }
export class Tag {}
function predLeaf(): string { return "P" + Crypto.sha1().hash(new Uint8Array(0)).length; }
function neLeaf(): string { return "N" + Crypto.sha384().hash(new Uint8Array(0)).length; }
function typeLeaf(): string { return "T" + Crypto.sha512().hash(new Uint8Array(0)).length; }
function tagLeaf(): string { return "G" + Crypto.sha256().hash(new Uint8Array(0)).length; }
function setLeaf(): string { return "S" + Crypto.sha256().hash(new Uint8Array(1)).length; }
export function predHash(alg: "sha256"): string;
export function predHash(alg: "md5"): string;
export function predHash(alg: string): string {
  if (!isMd5(alg)) return "p:" + alg;
  if (alg === "md5") return predLeaf();
  return "p?";
}
export function neHash(alg: "sha256"): string;
export function neHash(alg: "md5"): string;
export function neHash(alg: string): string {
  if (dyn() || alg !== "md5") return "n:" + alg;
  if (alg === "md5") return neLeaf();
  return "n?";
}
export function typeHash(alg: 7): string;
export function typeHash(alg: string): string;
export function typeHash(alg: string | number): string {
  if (dyn() || typeof alg === "number") return "t:" + alg;
  if (alg === "md5") return typeLeaf();
  return "t?";
}
export function tagHash(alg: "sha256"): string;
export function tagHash(alg: Tag): string;
export function tagHash(alg: "md5" | "sha256" | Tag): string {
  if (dyn() || alg instanceof Tag) return "g";
  if (alg === "md5") return tagLeaf();
  return "g:" + alg;
}
export function setHash(alg: "sha256"): string;
export function setHash(alg: string): string;
export function setHash(alg: string): string {
  if (dyn()) alg = "md5";
  if (alg === "md5") return setLeaf();
  return "s:" + alg;
}

// --- Part C: Multi-member literal options record folding ---
export interface Opts2 { mode: string; flag: boolean; name: string }
function touch(o: Opts2): void { o.mode = "w"; }
export function both(o: { mode: "r"; flag: true; name: string }): string;
export function both(o: Opts2): string | number;
export function both(o: Opts2): string | number {
  if (o.mode === "r" && o.flag) return "read:" + o.name;
  return 0;
}
export function escaped(o: { mode: "r"; flag: true; name: string }): string;
export function escaped(o: Opts2): string | number;
export function escaped(o: Opts2): string | number {
  const before = o.mode;
  touch(o);
  if (o.mode === "r" && o.flag) return "stale:" + before;
  return "fresh:" + before + o.mode;
}
export function written(o: { mode: "r"; flag: true; name: string }): string;
export function written(o: Opts2): string | number;
export function written(o: Opts2): string | number {
  const before = o.mode;
  if (o.flag) o.mode = "a";
  return before + o.mode + (o.flag ? "!" : "?");
}
export function kept(o: { mode: "r"; flag: true; name: string }): Opts2;
export function kept(o: Opts2): Opts2;
export function kept(o: Opts2): Opts2 {
  return o.mode === "r" && o.flag ? o : { mode: "x", flag: false, name: "" };
}

// --- Part D: typeof of a literal record ---
export interface Named { name: string; note: string }
type Mixed = Named | string | null | (() => string);
function kind(o: Mixed): string { return o === null ? "null" : typeof o; }
export function typed(o: { name: "r"; note: string }): string;
export function typed(o: Mixed): string | number;
export function typed(o: Mixed): string | number {
  if (!o) return 0;
  if (typeof o === "string") return "text:" + o;
  if (typeof o === "function") return "call:" + o();
  if (o.name === "r") return "record:" + o.note;
  return "other:" + typeof o;
}
function pickLeaf(): string { return "L" + Crypto.sha1().hash(new Uint8Array(0)).length; }
function otherLeaf(): string { return "O" + Crypto.sha384().hash(new Uint8Array(0)).length; }
function textLeaf(o: unknown): string { return typeof o + Crypto.sha512().hash(new Uint8Array(0)).length; }
function heldLeaf(): string { return "H" + Crypto.sha256().hash(new Uint8Array(2)).length; }
export function leafed(o: { name: "r"; note: string }): string;
export function leafed(o: Named): string;
export function leafed(o: string): string;
export function leafed(o: unknown): string {
  if (typeof o === "string") return textLeaf(o);
  else if ((o as Named).name === "r") return pickLeaf();
  else return otherLeaf();
}
export function routed(o: { name: "r"; note: string }): string;
export function routed(o: Named): string;
export function routed(o: Named): string {
  if (o.name === "r") return "r";
  else return "other:" + o.name;
}
export function held(o: { name: "r"; note: string }): string;
export function held(o: Named): string;
export function held(o: Named): string {
  const keep = [o];
  if (o.name === "z") return heldLeaf();
  return "held:" + keep.length;
}
export function wrong(o: { name: "r"; note: string }): string;
export function wrong(o: Mixed): string;
export function wrong(o: Mixed): string { return typeof (o as string); }
export function retyped(o: { name: "r"; note: string }, swap: boolean): string;
export function retyped(o: Mixed, swap: boolean): string | number;
export function retyped(o: Mixed, swap: boolean): string | number {
  if (swap) o = "swapped";
  if (typeof o === "string") return "text:" + o;
  return 1 + kind(o);
}
`;

    const combinedApp = `
import * as fs from "lith:fs";
const gen: string[] = [];
for (const s of fs.genHash("sha256")) gen.push(s);
console.log(gen.join(","));
console.log(await fs.pickAsync("a"));
console.log(await fs.pickT("a"));
const agen: string[] = [];
for await (const s of fs.agenHash("sha256")) agen.push(s);
console.log(agen.join(","));
console.log(fs.predHash("sha256"), fs.neHash("sha256"), fs.typeHash(7), fs.tagHash("sha256"), fs.setHash("sha256"));
const k = fs.kept({ mode: "r", flag: true, name: "k" });
k.mode = "z";
const same = { name: "r", note: "shared" } as { name: "r"; note: string };
const pick = (i: number): string | null | (() => string) => i === 0 ? "s" : i === 1 ? null : () => "f";
console.log(fs.typed({ name: "r", note: "fresh" }), fs.typed(same), fs.typed(pick(0)), fs.typed(pick(1)), fs.typed(pick(2)), fs.typed({ name: "q", note: "" }));
console.log(fs.retyped({ name: "r", note: "n" }, true), fs.retyped({ name: "r", note: "n" }, false));
const failed = (f: () => string): string => { try { return "no error " + f(); } catch (e) { return (e as Error).name + ": " + (e as Error).message.replace(/@[0-9a-f]{16}(?=:)/, ""); } }; // a sub-entry names itself with its signature hash
const fresh = failed(() => fs.wrong({ name: "r", note: "" }));
console.log(fresh.startsWith("TypeError: "), fresh === failed(() => fs.wrong(same)), fs.wrong(pick(0)));
console.log(fs.leafed({ name: "r", note: "" }), fs.held({ name: "r", note: "" }));
// Only an object literal written at the call with that very value is decided; the declared type may be wrong about all others.
const label: string = "r";
const stored = { name: "r" as "r", note: "" };
(stored as { name: string }).name = "z";
const over = { name: "z" } as unknown as { name?: "r" };
const getter = { get name(): string { return "z"; }, note: "" };
console.log(fs.routed({ name: "r", note: "" }), fs.routed({ name: label, note: "" }), fs.routed({ name: "R", note: "" }), fs.routed(stored),
  fs.routed({ name: "r", note: "", ...over }), fs.routed(getter), fs.routed({ get name(): string { return "z"; }, note: "" }),
  failed(() => fs.routed({ name: "z" as unknown as "r", note: "" })) !== "no error r");
console.log(fs.both({ mode: "r", flag: true, name: "n" }), fs.escaped({ mode: "r", flag: true, name: "e" }),
  fs.written({ mode: "r", flag: true, name: "w" }), k.mode, k.name);
`;

    const expectedStdout = [
      "g0,g:sha256",
      "pick:a",
      "pickT:a",
      "x0,x:sha256",
      "p:sha256 n:sha256 t:7 g:sha256 s:sha256",
      "record:fresh record:shared text:s 0 call:f other:object",
      "text:swapped 1object",
      "true true string",
      "L20 held:1",
      "r r other:R other:z other:z other:z other:z true",
      "read:n fresh:rw ra! z k",
      "",
    ].join("\n");

    writeFileSync(join(stdRoot, "src/lith/fs.ts"), origFsSource + "\n" + combinedFsAdditions);
    const frontend = await compileSource(combinedApp, { stdClosure: true, stdRoot }, {}, undefined, ["esnext", "lith.web", "lith"]);
    const program = AssembledProgram.fromBacking(frontend.program.sharedBacking());
    const reachable = program.reachableDefs;
    const keys = program.overloads.map((o) => o.key);
    assert.equal(new Set(keys).size, 19);

    const ctx = devEmitContext({ ...frontend, program }, manifest);
    const mod = lowerModuleMir1(frontend.hirModules.get("lith:fs"), ctx.view);
    const allInsts = instantiateModuleDev(ctx.view, mod);

    // Check A: Coroutines & generators never prune leaves called by unspecialized @step functions
    const coroRe = /^lith:fs#(pickAsync|pickT|genHash|agenHash)/;
    const coroInsts = allInsts.filter((i) => coroRe.test(i.defKey));
    assert.ok(coroInsts.some((i) => i.func.coroStep === true), "coroutine bodies lower into @step functions");
    for (const { defKey, func: { body } } of coroInsts) {
      for (const block of body.blockOrder()) {
        for (const i of body.instsOf(block)) {
          if (body.op(i) !== OP_CALL && body.op(i) !== OP_CLOSURE_STATIC) continue;
          const ref = mod.def(body.a(i));
          if (/Leaf$/.test(ref)) assert.ok(reachable.has(ref), `${defKey} still references ${ref} after m3-instantiate, but reachability pruned it`);
        }
      }
    }
    for (const leaf of ["asyncLeaf", "genLeaf", "agenLeaf", "ternLeaf"]) assert.ok(reachable.has("lith:fs#" + leaf), leaf);

    // Check B: Flow narrowing never prunes more than m3-instantiate folds; compatible narrowing (tagLeaf) stays pruned
    const narrowKeys = keys.filter((k) => /^lith:fs#(pred|ne|type|tag|set)Hash@/.test(k));
    assert.equal(narrowKeys.length, 5);
    const narrowEntries = allInsts.filter((i) => narrowKeys.includes(i.defKey));
    const leaves = new Map();
    for (const { defKey, func: { body } } of narrowEntries) {
      const refs = new Set();
      for (const block of body.blockOrder()) {
        for (const i of body.instsOf(block)) {
          if (body.op(i) === OP_CALL || body.op(i) === OP_CLOSURE_STATIC) refs.add(mod.def(body.a(i)));
        }
      }
      for (const ref of refs) assert.ok(reachable.has(ref), `${defKey} still references ${ref} after m3-instantiate`);
      leaves.set(defKey.slice(0, defKey.indexOf("@")), [...refs].filter((r) => /Leaf$/.test(r)));
    }
    for (const leaf of ["predLeaf", "neLeaf", "typeLeaf", "setLeaf"]) assert.ok(reachable.has("lith:fs#" + leaf), leaf);
    // `===` compares the literal argument itself, whatever the checker narrowed it to there: it folds, although reachability, which goes
    // by the narrowed type, keeps the leaf. A parameter that is assigned stays dynamic.
    assert.deepEqual(leaves.get("lith:fs#predHash"), []);
    assert.deepEqual(leaves.get("lith:fs#neHash"), []);
    assert.deepEqual(leaves.get("lith:fs#typeHash"), []);
    assert.deepEqual(leaves.get("lith:fs#setHash"), ["lith:fs#setLeaf"]);
    assert.ok(!reachable.has("lith:fs#tagLeaf"));
    assert.deepEqual(leaves.get("lith:fs#tagHash"), []);
    for (const merged of ["predHash", "neHash", "typeHash", "tagHash", "setHash"]) assert.ok(!reachable.has("lith:fs#" + merged), merged);

    // Check C: Multi-member literal options record folds all reads only when body cannot write or escape it
    const named = (name) => {
      const hit = [...new Set(keys)].filter((k) => k.startsWith(`lith:fs#${name}@`));
      assert.equal(hit.length, 1, `expected one sub-entry of ${name}`);
      return hit[0];
    };
    const byKey = new Map(allInsts.filter((i) => keys.includes(i.defKey)).map((i) => [i.defKey, i.func.body]));
    const shape = (key) => {
      const body = byKey.get(key);
      assert.ok(body, key);
      let reads = 0, branches = 0;
      for (const b of body.blockOrder()) {
        if (body.termOp(b) === T_BR) branches++;
        for (const i of body.instsOf(b)) if ([OP_PROP_GET, OP_GET_TABLE, OP_FIELD_GET].includes(body.op(i))) reads++;
      }
      return { reads, branches };
    };
    assert.deepEqual(shape(named("both")), { reads: 1, branches: 0 });
    assert.ok(shape(named("escaped")).reads >= 3);
    assert.ok(shape(named("written")).reads >= 3);
    assert.ok(shape(named("kept")).reads >= 2);

    // Check D: `typeof` of a fresh literal record is "object" and does not keep its reads; a reassigned parameter stays dynamic,
    // and an argument that is not a fresh literal (an alias, a string, null, a function) takes the merged entry.
    assert.deepEqual(shape(named("typed")), { reads: 1, branches: 0 });
    assert.ok(shape(named("retyped")).branches >= 2, "a reassigned parameter keeps its typeof branch");
    assert.ok(reachable.has("lith:fs#typed"), "arguments that are not fresh literals keep the merged entry");
    // A failing check on the literal record still throws the merged entry's error (compared in the app), folded typeof or not.
    named("wrong");

    // Check E: the walk decides an object's literal members, so the leaves of the other algorithms stay out; an object that escapes
    // keeps every branch. A sub-entry that refers to a definition the walk dropped fails in the compiler, not at link time.
    assert.ok(reachable.has("lith:fs#pickLeaf"));
    for (const leaf of ["textLeaf", "otherLeaf", "leafed"]) assert.ok(!reachable.has("lith:fs#" + leaf), leaf);
    assert.ok(reachable.has("lith:fs#heldLeaf"), "an escaping record is not decided");
    const cut = new Set(reachable);
    cut.delete("lith:fs#pickLeaf");
    assert.throws(() => instantiateModuleDev({ ...ctx.view, reachableDefs: cut }, lowerModuleMir1(frontend.hirModules.get("lith:fs"), ctx.view)),
      /ICE \[lith:fs\].*lith:fs#leafed@\S+ still refers to lith:fs#pickLeaf/);

    // Build and execute in both dev and release
    for (const release of [false, true]) {
      const output = join(work, release ? "combined-release" : "combined-dev");
      await buildDev({
        frontend: { ...frontend, program }, host, llvm, toolchain, manifest, objCache,
        lowerMir: release ? releaseLowering({}) : undefined,
        workDir: output + "-units", output,
      });
      assert.equal(execFileSync(output, { encoding: "utf8" }), expectedStdout, release ? "release" : "dev");
    }
  });
});
