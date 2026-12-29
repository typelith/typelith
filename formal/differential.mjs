// Run from formal/ after lake build. The JSON roundtrip is shared by both
// evaluators. Only the TS side rehydrates the signed word columns.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TypeTable, TY_ARRAY, TY_UNION } from "../packages/compiler/src/hir/types/types.ts";
import { typeEntryChildren } from "../packages/compiler/src/hir/types/type-walk.gen.ts";
import { replaySubtype } from "../packages/compiler/src/hir/types/subtype.gen.ts";
import { guardRepOf, guardAdmitsNullish, guardIsArrayLike } from "../packages/compiler/src/mir/analysis/type-guards.gen.ts";
import { MirBody } from "../packages/compiler/src/mir/ir/body.ts";
import { MirBuilder } from "../packages/compiler/src/mir/ir/build.ts";
import { MTY_I32, MTY_UNDEFINED, OP_CONST_I32, REP_I32, REP_F64 } from "../packages/compiler/src/mir/ir/ops.ts";
import { certBody } from "../packages/compiler/src/mir/verification/verify.ts";
import { certFailureWith, gcCertFailureWith, gcVerifyMirInstanceCertWith } from "../packages/compiler/src/mir/verification/mir-cert-verify.gen.ts";
import { exactRange, clampedRange } from "../packages/compiler/src/mir/optimization/opt-rules.gen.ts";
import { hotGeneration, checkHotPatch } from "../packages/compiler/src/driver/hot-reload/hot-admit.gen.ts";
import { planPatchSteps } from "../packages/compiler/src/emit/hot-reload/hot-commit-plan.gen.ts";
import { DECL_FLAG_ASYNC, DECL_STRIDE } from "../packages/compiler/src/hir/tree/segment.ts";

let seed = 0x905eed;
const word = () => seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
const pick = n => (word() >>> 8) % n;
const list = (n, f) => Array.from({length: n}, (_, i) => f(i));
const bounds = [-(2**53), -Number.MAX_SAFE_INTEGER, -(2**31), -1, 0, 1, 2**31-1, Number.MAX_SAFE_INTEGER, 2**53];
const samples = list(384, i => {
  const xs = i < 32 ? [] : list(pick(24), () => pick(4) ? word() : 0);
  return { w: [-(2**31), -1, 0, 1, 2**31-1][Math.floor(i/32)] ?? word(), shift: i%32, xs,
    index: pick(xs.length+3)-1, n: pick(xs.length+6)-2, lo: bounds[i%9], hi: bounds[Math.floor(i/9)%9],
    types: !!(i&1), image: !!(i&2) };
});

function table() {
  const t = new TypeTable();
  const ids = [t.internNumber(), t.internString(), t.internNull(), t.internBoolean()];
  const id = () => ids[pick(ids.length)];
  for (let i = 0; i < 8; i++) ids.push(pick(2) ? t.internArray(id(), !!pick(2)) : t.internUnion([id(), id()]));
  return list(t.size, i => t.getType(i+1));
}
const tables = list(32, table);
tables.push([...tables[0], {tag: TY_ARRAY, elem: 999, readonly: false}, {tag: TY_UNION, members: [0, 999]}]);

function projection(i) {
  const body = new MirBody();
  const b = new MirBuilder(body, MTY_UNDEFINED);
  b.newEntryBlock();
  for (let k = 0, n = 1+pick(8); k < n; k++) {
    const v = b.emit(OP_CONST_I32, MTY_I32, word(), 0);
    body.setValueRep(v, REP_I32);
  }
  b.ret(-1);
  const p = certBody({body, params: [], env: -1});
  // Absent optional tables (undefined in TS) are absent in the JSON too, which Lean reads as `none`.
  const cols = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined).map(([k, v]) => [k, [...v]]));
  const decls = Array(DECL_STRIDE).fill(0);
  const params = [REP_I32];
  switch (i%8) {
    case 1: cols.values[0] = (cols.values[0] & 255) | (REP_F64 << 8); break;
    case 2: cols.order[0] = -1; cols.values.length = 0; break;
    case 3: cols.insts[4*pick(cols.order.length)] = word(); break;
    case 4: decls[4] = DECL_FLAG_ASYNC; break;
    case 5: decls.length = pick(5); break;
    case 6: params[0] = REP_F64; break;
    case 7: cols.useInsts = []; cols.useValues = []; cols.useSlots = []; break;
  }
  return {body: cols, decls, params, generation: i%8 === 3 ? 2147483647 : pick(100)};
}
const bodies = list(160, projection);
const captured = JSON.parse(readFileSync(new URL("fixtures/m4-cert-body.json", import.meta.url)));
assert.ok(captured.some(b => b.liveBlocks.length > 1));
for (const body of captured) bodies.push({...bodies[0], body});

const context = rows => ({getType: id => rows[id-1], ifaceBody: () => undefined,
  ifaceInProgram: () => false, rtBinding: () => "plain"});
function tableResults(rows) {
  const ctx = context(rows);
  return rows.map((e, i) => [typeEntryChildren(e), guardRepOf(ctx,i+1), guardAdmitsNullish(ctx,i+1),
    guardIsArrayLike(ctx,i+1), replaySubtype(ctx,[],i+1,1), replaySubtype(ctx,[],i+1,i+1)]);
}
const words = xs => Int32Array.from(xs);
function certResults(ctx, p) {
  const body = Object.fromEntries(Object.entries(p.body).map(([k,v]) => [k, words(v)]));
  const no = () => false;
  const f = {key: 1, body, returns: [], top: no, callable: no, repFits: no, narrow: no, tier: () => -1, complete: no};
  const prior = {signature: 1, decls: new Int32Array(DECL_STRIDE), row: 0, hasEnv: false,
    params: words([REP_I32]), result: REP_I32, captures: words([])};
  const next = {...prior, decls: words(p.decls), params: words(p.params)};
  const slot = {key: 1, edges: [], prior, next, generation: p.generation, callers: words([2])};
  return [gcVerifyMirInstanceCertWith(body,no,no,no,no,no,f.tier,no),
    list(body.order.length, k => certFailureWith(body,no,no,no,no,no,k)),
    list(body.order.length, k => gcCertFailureWith(body,no,no,no,no,no,f.tier,no,k)), hotGeneration(ctx, slot),
    checkHotPatch({ctx, retained:[f], changed:[f], slots:[slot], fields:[]})];
}
function probe(p, s) {
  const {w, shift, xs, index, n, lo, hi, types, image} = s;
  const ns = xs.map(Math.abs);
  return [p.signedProbe(w,shift), p.byteProbe(w), p.flagProbe(w), p.defaultProbe(xs,index),
    p.countProbe(xs,n), p.anyProbe(xs,n), p.allProbe(xs,n), p.allPositive(ns), p.findFrom(Math.abs(index),ns),
    exactRange(lo,hi), clampedRange(lo,hi), planPatchSteps(types,image,xs)];
}

// BC-1 replay calls a ts_host. Its opaque Lean default always returns false.
// Link an independent reference visitor into a disposable evaluator only.
// These fixtures contain scalar, array and union rows, so only unions create
// descent obligations. The real TS side runs subtypeOrder with its DFS cache.
function referenceEvaluator(dir, tables) {
  const cwd = join(dir, "reference");
  for (const file of ["lean-toolchain", "lakefile.toml", "LithFormal.lean", "LithFormal", ".lake", "Differential.lean"])
    cpSync(file, join(cwd, file), {recursive: true});
  const path = join(cwd, "LithFormal/EngineTypes/SubtypeReplay.lean");
  const source = readFileSync(path, "utf8");
  const hook = 'ts_host subtypeOrder (ctx : Subtype.Ctx) : TypeId → Bool from "hir/types/subtype-driver.ts"';
  assert.equal(source.split(hook).length, 2, "expected one subtypeOrder host declaration");
  const depth = Math.max(...tables.map(rows => rows.length)) + 2;
  writeFileSync(path, source.replace(hook, `def subtypeOrder (ctx : Subtype.Ctx) : TypeId → Bool :=
  let rec visit : Nat → TypeId → Bool
    | 0, _ => false
    | fuel + 1, i =>
      if i == 0 then true else
      match ctx.getType i with
      | none => false
      | some (.union ids) => ids.all (visit fuel)
      | some _ => true
  visit ${depth}
run_cmd LithFormal.EmitTs.register ⟨\`\`subtypeOrder, "subtypeOrder", "hir/types/subtype-driver.ts", .fn⟩`));
  execFileSync("lake", ["build", "--wfail", "LithFormal"], {cwd, stdio:"inherit"});
  return cwd;
}

const dir = mkdtempSync(join(tmpdir(), "translation-"));
try {
  const [input, output, ts] = ["input.json","output.json","probe.mts"].map(f => join(dir,f));
  writeFileSync(input, JSON.stringify({samples, tables, bodies}));
  execFileSync("lake", ["env", "lean", "-DwarningAsError=true", "--run", "Differential.lean", input, output, ts], {cwd:referenceEvaluator(dir, tables), stdio:"inherit"});
  const data = JSON.parse(readFileSync(input));
  const expected = JSON.parse(readFileSync(output));
  const p = await import(pathToFileURL(ts));
  const ctx = context(data.tables[0]);
  for (const [group, run] of [["bodies", b => certResults(ctx,b)], ["tables",tableResults], ["samples",s => probe(p,s)]]) {
    assert.equal(expected[group].length, data[group].length);
    data[group].forEach((s,i) => assert.deepEqual(run(s), expected[group][i], `translation mismatch ${group}[${i}] seed=0x905eed`));
  }
  // Reflexive replay still needs a valid dependency order.
  assert.equal(expected.tables[0][0].at(-1), true);
  assert.equal(expected.tables.at(-1).at(-1).at(-1), false);
  // [gcVerify, certFailureWith rows, gcCertFailureWith rows, hotGeneration, checkHotPatch]
  assert.equal(expected.bodies[0][0], true);
  assert.equal(expected.bodies[0][4], true);
  assert.equal(expected.bodies[1][0], false);
  assert.equal(expected.bodies[4][4], false);
  console.log(`Translation PASS seed=0x905eed samples=${samples.length} tables=${tables.length} bodies=${bodies.length}`);
} finally {
  rmSync(dir, {recursive:true, force:true});
}
