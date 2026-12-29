import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { compileSource } from "./support/front-end.mjs";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { extractSummary } from "../src/mir/facts/m2-extract-summary.ts";
import { BORROW, solveEscape } from "../src/mir/facts/m2-escape.ts";
import { certBody, certifyFunc, certOraclesOf } from "../src/mir/verification/verify.ts";
import { ARG_NO_ESCAPE } from "../src/mir/verification/mir-cert-verify.gen.ts";
import { OP_ALLOC_STACK, OP_CALL, OP_RC_DEC, OP_RC_INC } from "../src/mir/ir/ops.ts";
import { printFunc } from "../src/mir/ir/print.ts";

async function lower(src, options = {}) {
  const fe = await compileSource(src, { stdClosure: true });
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules);
  const mod = lowerModuleMir1(fe.hirModules.get("demo:main.ts"), view);
  const refs = new Set(extractSummary(mod).nonCallRefs.map(r => view.canonical(r)));
  const instances = runReleasePasses(view, [mod], options).modules[0].instances;
  const funcs = new Map(instances.map(i => [view.canonical(i.defKey), i]));
  const escape = solveEscape(view, instances, funcs, refs);
  const fn = name => funcs.get("demo:main.ts#" + name).func;
  const check = (f, summary) => certifyFunc(mod, f, view.types, { ...certOraclesOf(view), escape: summary });
  return { fn, mod, escape, check };
}

it("a second argument is borrowed through unwind, without rc or an unchecked call edge", async () => {
  const src = readFileSync(new URL("../../../tests/trace/own/stack-borrow/read.ts", import.meta.url), "utf8");
  const { fn, mod, escape, check } = await lower(src);
  const f = fn("run"), body = f.body;
  const cert = certBody(f, undefined, escape);
  const alloc = cert.order.find(i => body.op(i) === OP_ALLOC_STACK);
  assert.ok(alloc !== undefined, printFunc(mod, f));
  const uses = [...cert.useValues.keys()].filter(u => cert.useValues[u] === body.result(alloc));
  assert.ok(uses.some(u => body.op(cert.useInsts[u]) === OP_CALL && cert.useSlots[u] === 1 && cert.useSummary[u] === BORROW));
  assert.ok(uses.every(u => ![OP_RC_INC, OP_RC_DEC].includes(body.op(cert.useInsts[u]))));
  assert.deepEqual(check(f, escape), []);
  assert.match(check(f, undefined).join(), /stack object .* escapes/);
  assert.doesNotMatch(printFunc(mod, fn("identity")), /alloc\.stack/);
});

it("meet through calls, writes, SCCs, function values, suspension and publication", async () => {
  const { fn, escape, check } = await lower(`
class P { x = 1; }
class Holder { p = new P(); }
let saved = new P();
function read(p: P) { return p.x; }
function forward(p: P) { return read(p); }
function write(p: P) { p.x = 3; }
function publish(p: P) { saved = p; }
function leak(p: P) { publish(p); }
function store(p: P, h: Holder) { h.p = p; }
function array(p: P, a: P[]) { a.push(p); }
function capture(p: P) { return () => p.x; }
function ret(p: P) { return p; }
function fail(p: P) { throw p; }
function dynamic(p: P, f: (q: P) => number) { return f(p); }
function a(p: P): number { return b(p); }
function b(p: P): number { return a(p); }
function self(p: P): number { return self(p); }
function indirect(p: P) { return p.x; }
function expose() { return indirect; }
function* gen(p: P) { yield 1; yield p.x; }
async function later(p: P) { await 1; return p.x; }
if (saved.x < 0) {
  write(saved); leak(saved); store(saved, new Holder()); array(saved, []);
  capture(saved); ret(saved); dynamic(saved, indirect); a(saved); self(saved);
  gen(saved); later(saved); fail(saved);
}
console.log(forward(saved), expose()(saved));
`, { disabled: new Set(["m3-inline-hof", "m3-inline-small"]) });
  const bits = name => escape.params(fn(name))?.[0] ?? 0;
  assert.equal(bits("read"), BORROW);
  assert.equal(bits("forward"), BORROW);
  assert.equal(bits("write"), ARG_NO_ESCAPE);
  for (const name of ["publish", "leak", "store", "array", "capture", "ret", "fail", "dynamic",
    "a", "b", "self", "indirect", "gen", "later"]) assert.equal(bits(name), 0, name);
  const forged = { ...escape, params: () => Int32Array.of(BORROW) };
  assert.match(check(fn("write"), forged).join(), /parameter summary violated.*field.set/);
  assert.match(check(fn("ret"), forged).join(), /parameter summary violated.*terminator/);
});

it("a shape can cross a direct call only with both bits at that exact position", async () => {
  const { fn, mod, escape, check } = await lower(`
function consume(p: { x: number }): number { return 7; }
function local(n: number): number { return consume({ x: n }); }
console.log(local(2));
`, { disabled: new Set(["m3-inline-small", "m3-inline-hof"]) });
  const f = fn("local");
  assert.match(printFunc(mod, f), /alloc\.stack/);
  assert.deepEqual(check(f, escape), []);
  for (const mask of [1, 2]) {
    const partial = { ...escape, use: (owner, i, k) => mask & escape.use(owner, i, k) };
    assert.match(check(f, partial).join(), /stack object .* escapes/);
  }
});
