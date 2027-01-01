// String-keyed dispatch on the header hash (mir/lowering/switch-dispatch.ts, the
// `string.hash` intrinsic, literal-union guards in emit/functions/m5-type-check.ts) and frozen constant-array globals (mir/facts/m2-frozen-globals.ts,
// m3-gvn-fold).

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { LIT_STRING, TY_LIT, TY_NUMBER, TY_UNION } from "../src/hir/types/types.ts";
import { REP_VALUE, OP_ARR_GET, OP_REP_UNBOX, F_CHECKED } from "../src/mir/ir/ops.ts";
import { HASH_DISPATCH_MIN_KEYS, stringHash } from "../src/mir/lowering/switch-dispatch.ts";
import { frozenConstArrays } from "../src/mir/facts/m2-frozen-globals.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { emitTypeCheckAndUnbox } from "../src/emit/functions/m5-type-check.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { checkoutRtBindings } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";

describe("switch-dispatch: string hashing", () => {
  it("matches the runtime's FNV-1a over UTF-16 code units (lith-runtime literal_hash_vectors)", () => {
    assert.equal(stringHash(""), 2166136261);
    assert.equal(stringHash("a"), 0xe40c292c);
    assert.equal(stringHash("été"), stringHash(String.fromCharCode(0xe9, 0x74, 0xe9)));
    // a known collision: both keys must still be told apart (collision groups compare in turn)
    assert.equal(stringHash("kpumzf"), stringHash("kjplpp"));
  });
});

describe("m5-type-check: guard of a union of string literals", () => {
  const lits = ["color", "width", "height", "margin", "kpumzf", "kjplpp"];
  const pool = new Map([[1, { tag: TY_NUMBER }]]);
  lits.forEach((value, k) => pool.set(10 + k, { tag: TY_LIT, lit: { kind: LIT_STRING, value } }));
  pool.set(2, { tag: TY_UNION, members: lits.map((_, k) => 10 + k) });
  pool.set(3, { tag: TY_UNION, members: [10, 11, 12] });
  pool.set(4, { tag: TY_UNION, members: [1, ...lits.map((_, k) => 10 + k)] });
  const types = { getType: (id) => pool.get(id) };
  const emit = (unit, ty) => {
    const cg = new CodeGen(unit);
    cg.startLabel("body");
    const out = emitTypeCheckAndUnbox(cg, types, "%v", REP_VALUE, ty, REP_VALUE);
    cg.line(`ret i64 ${out}`);
    return cg;
  };

  it("hashes once and confirms with one equality from four literals on; fewer compare one by one", (t) => {
    const unit = new UnitBuilder("pzc5_tc", checkoutRtBindings());
    const many = emit(unit, 2).lines.join("\n");
    assert.match(many, /lith_cg_string_hash/);
    assert.match(many, /switch i32 %/);
    // 4 single-hash keys share one confirming call; the colliding pair compares both
    assert.equal((many.match(/@"?lithrt_string_equals"?\(/g) ?? []).length, 3);
    assert.doesNotMatch(many, /lithrt_value_strict_equals/);
    const few = emit(unit, 3).lines.join("\n");
    assert.ok(3 < HASH_DISPATCH_MIN_KEYS);
    assert.doesNotMatch(few, /lith_cg_string_hash/);
    assert.equal((few.match(/lithrt_value_strict_equals/g) ?? []).length, 3);
    // number | literals: the number test stays immediate, the literals go through the hash
    const mixed = emit(unit, 4).lines.join("\n");
    assert.match(mixed, /lith_cg_string_hash/);
    assert.match(mixed, /icmp uge i64 %v/);
  });

  it("emits valid LLVM IR", () => {
    const libllvm = findLibLlvm();
    const unit = new UnitBuilder("pzc5_tc", checkoutRtBindings());
    [2, 3, 4].forEach((ty, k) => {
      const cg = emit(unit, ty);
      unit.define(`f${k}`, { ret: "i64", params: ["ptr %iso", "i64 %v"], bare: true }, [ "entry:", ...cg.prologueText(), "  br label %body", ...cg.lines,
        ...(cg.excUsed ? ["exc:", "  ret i64 0"] : []), "}"].join("\n"));
    });
    const text = unit.finish("; pzc5_tc\n").llText;
    const defs = [...text.matchAll(/^(@"lith_[^"]+") = external hidden constant (.*)$/gm)].map((m) => `${m[1]} = hidden constant ${m[2]} zeroinitializer`);
    const full = text.replace(/^@"lith_[^"]+" = external hidden constant .*$/gm, "") + defs.join("\n") + "\n";
    const llvm = openLlvm(libllvm);
    try {
      const m = llvm.parse(new TextEncoder().encode(full), "pzc5_tc.ll");
      try { m.verify(); } finally { m.dispose(); }
    } finally {
      llvm.close();
    }
  });
});

const STYLE = `interface Style { color?: string; width?: number; height?: number; margin?: number; padding?: number; opacity?: number; display?: string; flex?: number }
type Key = keyof Style;`;

async function lower(source, rawFiles = {}) {
  const out = await compileSource(source, { stdClosure: true }, {}, undefined, undefined, undefined, rawFiles);
  const view = programViewOf(out.program, out.std?.index.lang, out.hirModules, out.std?.index.lib);
  const mods = [...out.hirModules.values()].map((seg) => lowerModuleMir1(seg, view));
  return { out, view, mods };
}
const fnText = (mod, suffix) => {
  const fn = mod.funcs.find((f) => mod.def(f.defIdx).endsWith(suffix));
  assert.ok(fn, suffix);
  return printFunc(mod, fn);
};
async function release(source, suffix, extra = {}) {
  const { view, mods } = await lower(source, extra);
  const rel = runReleasePasses(view, mods);
  const m = rel.modules.find((x) => x.mir1.moduleKey === "demo:main.ts");
  const inst = m.instances.find((i) => i.defKey.endsWith(suffix));
  assert.ok(inst, suffix);
  return { text: printFunc(m.mir1, inst.func), inst };
}
const count = (text, re) => (text.match(re) ?? []).length;

describe("union literal keys (real checker)", () => {
  it("dispatches o[k] on the header hash, also inside a loop whose label constants were hoisted", async () => {
    const src = `${STYLE}
export function read(s: Style, k: Key): unknown { return s[k]; }
export function copy(s: Style): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(s)) out[k] = s[k as Key];
  return out;
}
console.log(read({ width: 1 }, "width"), copy({ flex: 2 }));`;
    for (const name of ["#read", "#copy"]) {
      const { text } = await release(src, name);
      assert.equal(count(text, /string\.hash/g), 1, text);
      assert.doesNotMatch(text, /str\.cmp/);
      // one confirming equality for the 8 keys (no linear chain)
      assert.equal(count(text, /strict\.eq === v\d+, v\d+/g), 1, text);
    }
  });

  it("lowers a string switch with four or more cases to the hash in M1; fewer cases compare one by one", async () => {
    const { mods } = await lower(`export function many(w: string): number {
  switch (w) { case "apple": return 1; case "pear": return 2; case "kpumzf": return 3; case "kjplpp": return 4; case "plum": return 5; default: return 0; }
}
export function few(w: string): number { switch (w) { case "a": return 1; case "b": return 2; case "c": return 3; default: return 0; } }
console.log(many("pear"), few("b"));`);
    const main = mods.find((m) => m.moduleKey === "demo:main.ts");
    const many = fnText(main, "#many");
    assert.equal(count(many, /string\.hash/g), 1, many);
    // the colliding pair compares in turn under its hash; the other three share the confirming equality
    assert.equal(count(many, /strict\.eq/g), 3, many);
    const few = fnText(main, "#few");
    assert.doesNotMatch(few, /string\.hash|str\.cmp/);
    assert.equal(count(few, /strict\.eq/g), 3, few);
  });

  it("leaves a key widened to string and a union containing string to the property lookup", async () => {
    const src = `const dict: Record<string, number> = { a: 1, b: 2, c: 3, d: 4, e: 5 };
type Loose = "a" | "b" | "c" | "d" | "e" | string;
export function wide(k: string): number | undefined { return dict[k]; }
export function loose(k: Loose): number | undefined { return dict[k]; }
console.log(wide("a"), loose("q"));`;
    for (const name of ["#wide", "#loose"]) {
      const { text } = await release(src, name);
      assert.doesNotMatch(text, /string\.hash/, text);
    }
  });
});

describe("frozen constant tuples (real checker)", () => {
  const TUPLE = `const names = ["onTap", "onClick", "onFocus", "onBlur"] as const;
type Name = (typeof names)[number];
export function count(r: Partial<Record<Name, number>>): number {
  let n = 0;
  for (const name of names) { const v = r[name]; if (v !== undefined) n += v; }
  return n;
}`;
  const frozen = async (src, extra) => {
    const { view, mods } = await lower(src, extra);
    return [...frozenConstArrays(view, mods)].filter((k) => k.startsWith("demo:"));
  };
  const checkedElementReads = (inst) => {
    const body = inst.func.body;
    let n = 0;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      if (body.op(i) !== OP_ARR_GET) continue;
      const a = body.resolve(body.a(i));
      const d = body.valueDef(a);
      if (d >= 0 && body.op(d) === OP_REP_UNBOX && (body.flags(d) & F_CHECKED) !== 0) n++;
    }
    return n;
  };

  it("records a never-written module tuple; its element reads use the loop's array check", async () => {
    const src = `${TUPLE}\nconsole.log(count({ onTap: 1, onBlur: 4 }), names.length, names[1]);`;
    assert.deepEqual(await frozen(src), ["demo:main.ts#names"]);
    const { inst } = await release(src, "#count");
    assert.equal(checkedElementReads(inst), 0);
  });

  it("passing it to a function that only reads it keeps the fact; an imported read counts too", async () => {
    const src = `import { names, count } from "./tuple.js";
function show(xs: readonly string[]): string { let s = ""; for (const x of xs) s += x + "+"; return s; }
console.log(show(names), count({ onClick: 2 }));`;
    assert.deepEqual(await frozen(src, { "tuple.ts": TUPLE.replace("const names", "export const names") }), ["demo:tuple.ts#names"]);
  });

  for (const [what, tail] of [
    ["written through a cast alias", `(names as unknown as string[]).push("x");`],
    ["passed to a function that writes its parameter", `function grow(xs: string[]): void { xs.push("x"); }\ngrow(names as unknown as string[]);`],
    ["stored in another array", `const kept: (readonly string[])[] = [];\nkept.push(names);`],
    ["captured by a closure", `const get = (): readonly string[] => names;\nconsole.log(get().length);`],
  ]) {
    it(`is not frozen when ${what}; the element reads keep the tuple check`, async () => {
      const src = `${TUPLE}\n${tail}\nconsole.log(count({ onTap: 1 }));`;
      assert.deepEqual(await frozen(src), []);
      const { inst } = await release(src, "#count");
      assert.ok(checkedElementReads(inst) > 0);
    });
  }

  it("does not freeze a tuple whose elements are not constants", async () => {
    const src = `function pick(): "onTap" { return "onTap"; }
const names = [pick(), "onClick"] as const;
export function first(): string { let s = ""; for (const n of names) s += n; return s; }
console.log(first());`;
    assert.deepEqual(await frozen(src), []);
  });
});
