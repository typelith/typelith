// Run from the repository root with the TS loader, a built Lean library and the native compiler.
// Lean supplies the cases and verdicts. Exercise both the generated rows and
// checked casts in a linked program. MIR-only layouts use compiled M5 IR below.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as T from "../../packages/compiler/src/hir/types/types.ts";
import * as A from "../../packages/compiler/src/emit/ir/m5-abi.gen.ts";
import { REP_I64, REP_VALUE } from "../../packages/compiler/src/mir/ir/ops.ts";
import { guardCtxOf } from "../../packages/compiler/src/mir/ir/type-class.ts";
import { guardStorageAtoms, guardRestriction } from "../../packages/compiler/src/mir/analysis/type-guards.gen.ts";
import { atomsOf, emitTypeCheckAndUnbox } from "../../packages/compiler/src/emit/functions/m5-type-check.ts";
import { CodeGen } from "../../packages/compiler/src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../../packages/compiler/src/emit/ir/m5-unit.ts";
import { checkoutRtBindings } from "../../packages/compiler/test/support/rt-table.mjs";
import { nativeLith } from "../../tools/lib/native-lith.mjs";

const run = (exe, args, cwd) => execFileSync(exe, args, { cwd, encoding: "utf8" }).trim().split("\n");
const cases = run("lake", ["env", "lean", "--run", "canaries/GuardCases.lean"], "formal").map(line => {
  assert.match(line, /^-?\d+ \d+ (true|false) \d+ (true|false)$/);
  const [t, rep, opt, w, ok] = line.split(" ");
  return { t: +t, rep: +rep, optional: opt === "true", w: +w, ok: ok === "true" };
});
assert.equal(cases.length, 60);
const tuple = (...elements) => ({ tag: T.TY_TUPLE, elements, readonly: false });
const req = { kind: T.TUP_REQ, type: 1 };
const entries = [undefined, { tag: T.TY_NUMBER }, { tag: T.TY_STRING },
  tuple(req, { kind: T.TUP_OPT, type: 2 }), tuple(req, { kind: T.TUP_REST, type: 2 }),
  { tag: T.TY_CLASS, def: "m#Base", typeArgs: [] }, { tag: T.TY_CLASS, def: "m#Child", typeArgs: [] },
  { tag: T.TY_INTERSECTION, members: [3, 4] }, { tag: T.TY_IFACE, def: "lib#Number", admits: T.ADMITS_NUMBER },
  { tag: T.TY_MACHINE, machine: T.MACH_I64 }, { tag: T.TY_BOX, inner: 12 }, { tag: T.TY_BOX, inner: 1 },
  { tag: T.TY_UNKNOWN }, tuple({ kind: T.TUP_REQ, type: 13 })];
const pool = { getType: i => entries[i] };
const ctx = guardCtxOf(pool);
const num = Number(A.DOUBLE_OFFSET);
const arrays = [[], [num], [num, 4096], [num, 1], [num, num], [num, 4096, 4096], [4096]];
const headers = new Map([[4096, A.TYPE_ASCII_STRING], [4100, 41], [4101, 42], [4102, 43], [4103, 44],
  [4110, A.TYPE_BOXED_I64], [4111, A.TYPE_CAPTURED_VALUE], ...arrays.map((_, i) => [4120 + i, A.TYPE_VALUE_ARRAY])]);
const classes = new Map([["m#Base", [41, 42]], ["m#Child", [42]]]);
function matches(a, w) {
  const id = headers.get(w), xs = arrays[w - 4120];
  return !!(a.any || (a.str && w === 4096) || (a.num && w === num) || (a.bool && w === 3) ||
    (a.undef && w === 1) || (a.heap && id !== undefined) || a.typeIds.includes(id) ||
    (a.nonPrimitive && id !== undefined && ![A.TYPE_ASCII_STRING, A.TYPE_BIGINT, A.TYPE_BOXED_I64].includes(id)) ||
    a.classes.some(key => classes.get(key).includes(id)) ||
    a.intersections.some(group => group.every(m => matches(m, w))) ||
    (xs && a.tuples.some(q => xs.length >= q.required && (q.rest || xs.length <= q.fixed.length) &&
      xs.every((x, i) => matches(q.fixed[i] ?? q.rest, x)))));
}
const poison = process.argv[2];
for (const { t, rep, optional, w, ok } of cases) {
  const cached = atomsOf(pool, t);
  const atoms = { ...cached, undef: optional || cached.undef };
  const need = guardRestriction(guardStorageAtoms(ctx, [], t), rep, optional);
  if (poison === "any" && t === 1) atoms.any = true;
  if (poison === "tuple" && t === 3) atoms.tuples = [{ ...atoms.tuples[0], required: 0 }, ...atoms.tuples.slice(1)];
  if (poison === "class" && t === 6) atoms.classes = ["m#Base", ...atoms.classes.slice(1)];
  if (poison === "mask" && t === 8) atoms.bool = true;
  if (poison === "i64" && t === 12) need.typeIds.push(A.TYPE_CAPTURED_VALUE);
  if (poison === "capture" && t === 10) atoms.typeIds = [...atoms.typeIds, A.TYPE_CAPTURED_SCALAR];
  const admitted = matches(atoms, w) && (!need || matches({ ...need, ...Object.fromEntries(need.flags.map(f => [f, true])) }, w));
  assert.equal(admitted, ok, `semantic mismatch ${poison ?? "control"} t=${t} w=${w}`);
}
assert.equal(poison, undefined, "mutation survived");
console.log("Lean / generated TS", cases.length);

const dir = mkdtempSync(join(tmpdir(), "guard-admission-"));
try {
  const types = ["", "number", "string", "[number, string?]", "[number, ...string[]]", "Base", "Child",
    "[number, string?] & [number, ...string[]]", "Number"];
  types[13] = "Recursive";
  const expr = w => new Map([[num, "0"], [3, "true"], [1, "undefined"], [4096, "'s'"], [4100, "new Base()"],
    [4101, "new Child()"], [4102, "new Other()"], [4103, "new Other()"]]).get(w)
    ?? "[" + arrays[w - 4120].map(expr).join(",") + "]";
  const source = cases.filter(c => types[c.t] && !c.optional);
  const file = join(dir, "guards.ts");
  writeFileSync(file, `class Base { x = 1; } class Child extends Base { y = 2; } class Other { z = 3; }
type Recursive = [Recursive];
${types.map((type, t) => type && `function check${t}(x: unknown): void {
  try { const v = x as ${type}; console.log(v === x); }
  catch (e) { if (!(e instanceof TypeError)) throw e; console.log(false); }
}`).join("\n")}
${source.map(({t, w}) => `check${t}(${expr(w)});`).join("\n")}`);
  for (const mode of ["--dev", "--release"]) {
    const lines = run(nativeLith(), ["run", file, mode, "--jobs", "4"]);
    assert.equal(lines.length, source.length);
    source.forEach(({ t, w, ok }, i) => assert.equal(lines[i], String(ok), `${mode} t=${t} w=${w}`));
    console.log("linked", mode, source.length);
  }

  // Internal boxes cannot be constructed by TS. Feed ABI headers directly to
  // the emitted checks, observing the exception edge and the actual i64 load.
  const internal = cases.filter(c => !types[c.t] || c.optional);
  const unit = new UnitBuilder("admission", checkoutRtBindings());
  const calls = internal.map(({t, rep, optional, w}, i) => {
    const cg = new CodeGen(unit);
    cg.startLabel("body");
    const value = emitTypeCheckAndUnbox(cg, pool, "%v", REP_VALUE, t, rep, optional);
    if (rep === REP_I64) {
      cg.line(`%loaded = icmp eq i64 ${value}, 731`);
      cg.line("ret i1 %loaded");
    } else cg.line("ret i1 true");
    unit.define(`g${i}`, { ret: "i1", params: ["ptr %iso", "i64 %v"], bare: true }, ["entry:", ...cg.prologueText(),
      "  br label %body", ...cg.lines, ...(cg.excUsed ? ["exc:", "  ret i1 false"] : []), "}"].join("\n"));
    return `extern _Bool g${i}(void*, uint64_t); cell.tag = ${headers.get(w) ?? 0};
      puts(g${i}(0, ${headers.has(w) ? "(uintptr_t)&cell" : w}) ? "true" : "false");`;
  });
  writeFileSync(join(dir, "checks.ll"), unit.finish("; admission\n").llText);
  writeFileSync(join(dir, "main.c"), `#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
struct Cell { uint32_t rc, tag; uint64_t payload; };
_Static_assert(offsetof(struct Cell, tag) == ${A.OFF_TYPE_AND_FLAGS}, "header");
_Static_assert(offsetof(struct Cell, payload) == ${A.OFF_BOX_VALUE}, "slot");
void lith_cg_raise(void *iso, int kind, void *msg) {}
// The support unit holds the shared cold path of a failed check. These probes observe only the exception edge.
void lith_cg_type_error(void *iso) {}
int main(void) { struct Cell cell = {1, 0, 731}; ${calls.join("\n")} }`);
  run("clang", ["-O2", "checks.ll", "main.c", "-o", "checks"], dir);
  assert.deepEqual(run("./checks", [], dir), internal.map(c => String(c.ok)));
  console.log("native M5 probes", internal.length);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
