import type { ParameterInfo } from "../../mir/ir/type-class.ts";
// @typelith/compiler/emit: adapter entries (one of the two files allowed to narrow without checks):
//   - method selector adapter `@lith_mthunk.<implementation DefKeyHash>`: `(iso, self, a0, …)`, one per method / accessor implementation, emitted in the module unit that
//     defines it; after a dispatch table hits a class by type_id it enters the adapter of the implementation that class resolves to, self is inttoptr'ed directly (the proof:
//     the hit class is the implementing class or a subclass), other arguments are checked-unboxed by R1 / R1';
//   - closure adapter `@lith_cthunk.<DefKeyHash>.<RepKey>`: ClosureEntryFn `word (iso, clo, this_val, argv, argc)` (word is cg.codec.word; the closure object's code field stores
//     its address). Missing arguments are undefined, extras ignored; checked unbox by the parameter representations of the direct entry; functions with an environment pass
//     clo as env; the result is boxed, and an exception result of the direct entry becomes VAL_EXCEPTION.
// Both are weak_odr (referenced only by other units or .rodata; linkonce_odr would be dropped by optimization).

import { withLocation } from "../debug/m5-debug.ts";
import { REPKEY_DEFAULT_OPEN, type MirInstance } from "../../mir/optimization/m3-instantiate.ts";
import { calleeSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { REP_REF, REP_VALUE, REP_VOID } from "../../mir/ir/ops.ts";
import { funcSigOf, funcThisTypeOf } from "../../mir/ir/type-class.ts";
import { argumentType, emitAtomsCheck, emitTypeCheckAndUnbox, emptyAtoms, unboxTo } from "./m5-type-check.ts";
import { argvAt, emitPackRest } from "./m5-argv.ts";
import type { ProgramView } from "../../mir/ir/program-view.ts";
import { CodeGen } from "./m5-codegen.ts";
import { directParams } from "./m5-function.ts";
import type { UnitBuilder } from "../ir/m5-unit.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

export function emitMethodThunk(unit: UnitBuilder, view: ProgramView, methodDef: string): string {
  const symbol = unit.sym.mthunk(view.canonical(methodDef));
  const sig = calleeSig(view, methodDef);
  const cg = new CodeGen(unit);
  const decl = cg.codec.directDecl(sig);
  const n = sig.params.length - 1;
  const types = paramTypes(view, methodDef, n);
  const params = [`${cg.codec.word} %self`];
  for (let k = 0; k < n; k++) params.push(`${cg.codec.word} %a${k}`);
  cg.startLabel("body");
  const self = cg.assign(`inttoptr ${cg.codec.word} %self to ptr`);
  const args: string[] = [`ptr ${self}`];
  for (let k = 0; k < n; k++) {
    const rep = sig.params[k + 1]!;
    const text = unboxParam(cg, view, `%a${k}`, rep, types[k]);
    args.push(`${cg.codec.llType(rep)} ${text}`);
  }
  const fnRef = unit.useExternFn(unit.sym.fn(methodDef), decl.ret, decl.params);
  const raw = cg.assign(`call ${decl.ret} ${fnRef}(ptr %iso, ${args.join(", ")})`);
  const out = cg.checkedResult(raw, sig.ret);
  returnBoxed(cg, out, sig.ret);
  wrap(cg, symbol, ["ptr noalias nonnull %iso", ...params]);
  return symbol;
}

export function emitClosureThunk(unit: UnitBuilder, view: ProgramView, defKey: string, repKey = REPKEY_DEFAULT_OPEN, func?: MirInstance["func"]): string {
  const target = view.canonical(defKey);
  const symbol = unit.sym.cthunk(target, repKey);
  const sig = calleeSig(view, defKey, func);
  const hasEnv = func !== undefined && func.env >= 0;
  const cg = new CodeGen(unit);
  cg.startLabel("body");
  const args: string[] = hasEnv ? ["ptr %clo"] : [];
  // `function (this: T)`: this_val is unboxed by the physical representation of T, like an ordinary parameter (R1 / R1'); when T's representation is Value
  // (such as `Counter | null`) its members are still checked by T, only without unboxing
  const self = func?.hasSelf ? 1 : 0;
  if (self === 1) {
    const rep = sig.params[0]!;
    const decl = view.decl(defKey);
    const thisType = decl === undefined ? 0 : funcThisTypeOf(view.types, decl.type);
    args.push(`${cg.codec.llType(rep)} ${unboxParam(cg, view, "%this_val", rep, thisType === 0 ? undefined : { type: thisType, optional: false, rest: false })}`);
  }
  pushAll(args, argvArgs(cg, view, defKey, sig.params.slice(self)));
  const fnSym = unit.sym.fn(defKey);
  const ret = cg.codec.directDecl(sig).ret;
  const fnRef = unit.useExternFn(fnSym, ret, directParams(sig, hasEnv, cg));
  const raw = cg.assign(`call ${ret} ${fnRef}(ptr %iso${args.map((x) => `, ${x}`).join("")})`);
  const out = cg.checkedResult(raw, sig.ret);
  returnBoxed(cg, out, sig.ret);
  wrap(cg, symbol, ["ptr noalias nonnull %iso", "ptr nonnull %clo", `${cg.codec.word} %this_val`, "ptr %argv", "i32 %argc"], unit.debug?.adapterScope(symbol));
  return symbol;
}

/**
 * Closure adapter `@lith_cthunk.<implementation>.default` of a class method value (the code of the `.rodata` static closure `@lith_sclo.<implementation>`):
 * if the body uses `this` / `super`, this_val is checked-unboxed by the implementing class (R1: heap pointer + class preorder interval; a bare call's undefined and a foreign receiver
 * passed through a type lie throw TypeError here) and enters the direct entry as a non-null pointer of this class; methods not using `this` do not check this_val and pass null self (that parameter
 * of the direct entry is not nonnull). Other arguments as in ordinary closure entries.
 * With ownerDef undefined it adapts a std self-first function: this is checked by the first parameter type; a standalone closure entry does not change the calling convention of the ordinary function value.
 */
export function emitMethodClosureThunk(unit: UnitBuilder, view: ProgramView, methodDef: string, ownerDef: string | undefined, usesThis: boolean): string {
  const symbol = unit.sym.cthunk(ownerDef === undefined ? unit.sym.stdMethodKey(methodDef) : view.canonical(methodDef), REPKEY_DEFAULT_OPEN);
  const sig = calleeSig(view, methodDef);
  const cg = new CodeGen(unit);
  cg.startLabel("body");
  const rep = sig.params[0]!;
  const receiver = ownerDef === undefined
    ? unboxParam(cg, view, "%this_val", rep, paramTypes(view, methodDef, sig.params.length)[0])
    : usesThis ? classReceiver(cg, view.canonical(ownerDef)) : "null";
  const args = [`${cg.codec.llType(rep)} ${receiver}`];
  pushAll(args, argvArgs(cg, view, methodDef, sig.params.slice(1)));
  const decl = cg.codec.directDecl(sig);
  const fnRef = unit.useExternFn(unit.sym.fn(methodDef), decl.ret, decl.params);
  const raw = cg.assign(`call ${decl.ret} ${fnRef}(ptr %iso, ${args.join(", ")})`);
  const out = cg.checkedResult(raw, sig.ret);
  returnBoxed(cg, out, sig.ret);
  wrap(cg, symbol, ["ptr noalias nonnull %iso", "ptr nonnull %clo", `${cg.codec.word} %this_val`, "ptr %argv", "i32 %argc"]);
  return symbol;
}

/**
 * Takes arguments from `%argv` / `%argc` (undefined when k ≥ argc), checked-unboxed by the direct entry's parameter representations `reps` (without self). Indirect call arguments are always
 * flat: the callee's declared rest parameter packs argv[k..argc) into an array / tuple here by its own declaration (m5-argv.ts).
 */
function argvArgs(cg: CodeGen, view: ProgramView, defKey: string, reps: readonly number[]): string[] {
  const types = paramTypes(view, defKey, reps.length);
  return reps.map((rep, k) => {
    if (types[k]?.rest) {
      const arr = emitPackRest(cg, view, types[k]!.type, "%argv", "%argc", k);
      return `${cg.codec.llType(rep)} ${rep === REP_REF ? arr : cg.box(arr, REP_REF)}`;
    }
    const a = argvAt(cg, "%argv", "%argc", k);
    const text = unboxParam(cg, view, a, rep, types[k]);
    return `${cg.codec.llType(rep)} ${text}`;
  });
}

/**
 * Declared types of the last `n` parameters of the direct entry (without self; empty for FK_INIT and others without a signature). Adapter entries do the full R1 check by them:
 * preorder interval for concrete classes, tag for string / array / function (values passed in at run time and by external callbacks).
 */
function paramTypes(view: ProgramView, defKey: string, n: number): readonly (ParameterInfo | undefined)[] {
  if (n === 0) return [];
  const ps = funcSigOf(view.types, view.decl(defKey)?.type ?? 0)?.params;
  if (!ps) return [];
  if (ps.length >= n) return ps.length === n ? ps : ps.slice(ps.length - n);
  // Synthetic leading arguments have no source parameter. Avoid a checked
  // out-of-range read of the narrower ParameterInfo array on the native host.
  const missing = n - ps.length;
  return Array.from({ length: n }, (_, k) => k < missing ? undefined : ps[k - missing]);
}

/**
 * Checks a boxed argument of an adapter entry against the declared parameter type and unboxes it into the direct entry's representation (R1 / R1', the single entry for this; REP_VALUE parameters
 * (optional, nullable, union) are checked by the full type too). A tuple is only asked to be an array: the caller asserts nothing (guardsTuple). Without a declared type (synthesized functions) only the representation is checked.
 */
function unboxParam(cg: CodeGen, view: ProgramView, text: string, rep: number, p: ParameterInfo | undefined): string {
  return emitTypeCheckAndUnbox(cg, view.types, text, REP_VALUE, argumentType(view.types, p?.type ?? 0), rep, p?.optional, true);
}

/** this_val of a class method value: an instance of the implementing class (or a subclass) (R1: heap pointer + preorder interval). */
function classReceiver(cg: CodeGen, classDef: string): string {
  const atoms = emptyAtoms();
  atoms.classes.push(classDef);
  emitAtomsCheck(cg, "%this_val", atoms);
  return unboxTo(cg, "%this_val", REP_VALUE, "%this_val", REP_REF);
}

function returnBoxed(cg: CodeGen, out: string, rep: number): void {
  if (rep === REP_VOID) cg.line(`ret ${cg.codec.word} ${cg.codec.undef}`);
  else if (rep === REP_VALUE) cg.line(`ret ${cg.codec.word} ${out}`);
  else cg.line(`ret ${cg.codec.word} ${cg.box(out, rep)}`);
}

function wrap(cg: CodeGen, symbol: string, params: string[], debug?: { readonly scope: number; readonly location: number }): void {
  const placed = (lines: readonly string[]): readonly string[] => debug === undefined ? lines : lines.map(line => withLocation(line, debug.location, false));
  cg.unit.define(symbol, { ret: cg.codec.word, params, linkage: "weak_odr hidden", discardable: true, scope: debug?.scope }, [
    "entry:",
    ...placed(cg.prologueText()),
    "  br label %body",
    ...placed(cg.lines),
    ...(cg.excUsed ? ["exc:", `  ret ${cg.codec.word} ${cg.codec.exception}`] : []),
    "}",
  ].join("\n"));
}
