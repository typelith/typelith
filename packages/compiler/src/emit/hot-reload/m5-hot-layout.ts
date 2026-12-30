import { isUnreachableByName } from "../../mir/ir/object-layout.ts";
import { classLayout } from "../objects/m5-slot-layout.ts";
import { splitF64 } from "../../hir/tree/ops.ts";
import { layoutEntry } from "./m5-hot-entries.ts";
import { missingFieldSeed } from "../../mir/pipeline/hot-layout.gen.ts";
import { fieldNamed, jsName, type FieldView, type ProgramView } from "../../mir/ir/program-view.ts";
import { REP_F64, REP_VALUE } from "../../mir/ir/ops.ts";
import { HF_READ_ONLY, OFF_TYPE_AND_FLAGS, VAL_NULL } from "../ir/m5-abi.gen.ts";
import type { CodeGen } from "../functions/m5-codegen.ts";
import { atomsOf, unboxTo } from "../functions/m5-type-check.ts";
import { NUM_TYID, type UnitBuilder } from "../ir/m5-unit.ts";
import { RAISE_TYPE_ERROR } from "../ir/m5-support.ts";
import { CG_INSTANCEOF, CG_RAISE, CG_TYPE_ERROR, HOT_PATCHED, llGlobal } from "../ir/m5-mangle.ts";

const LAYOUT_ERROR = "lith_cg_layout_error";

// Use the standard error constructor and pending-exception protocol. Set the
// instance name so catch sites can distinguish stale state from a TypeError.
// `written` is the object of a store (null for a read): a frozen one is the TypeError that the direct store raises.
export function emitLayoutError(unit: UnitBuilder): string {
  unit.define(LAYOUT_ERROR, { ret: "void", params: ["ptr %iso", "ptr %msg", "ptr %written"], linkage: "hidden" }, `entry:
  %write = icmp ne ptr %written, null
  br i1 %write, label %flags, label %layout
flags:
  %fp = getelementptr inbounds i8, ptr %written, i64 ${OFF_TYPE_AND_FLAGS}
  %fl = load i32, ptr %fp, align 4
  %ro = and i32 %fl, ${HF_READ_ONLY}
  %frozen = icmp ne i32 %ro, 0
  br i1 %frozen, label %type, label %layout
type:
  call void ${unit.useExternFn(CG_TYPE_ERROR, "void", ["ptr"])}(ptr %iso)
  ret void
layout:
  call void ${llGlobal(CG_RAISE)}(ptr %iso, i32 ${RAISE_TYPE_ERROR}, ptr %msg)
  %error = call ${unit.codec.word} ${unit.useRt("lithrt_isolate_exception")}(ptr %iso)
  %status = call i32 ${unit.useRt("lithrt_object_set")}(ptr %iso, ${unit.codec.word} %error, ptr ${unit.strConst("name")}, ${unit.codec.word} ptrtoint (ptr ${unit.strConst("HotReloadLayoutError")} to ${unit.codec.word}), ptr null)
  ret void
}`);
  return LAYOUT_ERROR;
}

export function instanceTest(cg: CodeGen, result: string, value: string, lo: string, hi: string): void {
  const args = `${cg.codec.word} ${value}, i32 ${lo}, i32 ${hi}`;
  const inline = cg.unit.hot ? cg.tmp() : result;
  cg.line(`${inline} = call i1 ${cg.unit.useExternFn(CG_INSTANCEOF, "i1", [cg.codec.word, "i32", "i32"])}(${args})`);
  if (!cg.unit.hot) return;
  const miss = cg.newLabel("lineage"), done = cg.newLabel("tested"), start = cg.curLabel;
  cg.line(`br i1 ${inline}, label %${done}, label %${miss}`);
  cg.startLabel(miss);
  const slow = cg.assign(`call zeroext i1 ${layoutEntry(cg.unit, "lith_hot_instanceof")}(ptr ${cg.heap()}, ${args})`);
  cg.continueAt(done);
  cg.line(`${result} = phi i1 [ true, %${start} ], [ ${slow}, %${miss} ]`);
}

/** Admission and generated reads must agree on a newly missing field. */
export function missingFieldAction(view: ProgramView, field: FieldView) {
  const atoms = atomsOf(view.types, field.type);
  return missingFieldSeed(atoms.any || atoms.undef, field.literal !== undefined);
}

// The slot and the expected tid use the same immutable generation suffix.
// Emit the miss first so the ordinary direct load/store stays in one place.
export function fieldGuard(cg: CodeGen, stack: boolean, view: ProgramView, cls: string, name: string, obj: string,
    store: (() => string) | undefined, rep: number): ((direct: string) => string) | undefined {
  if (!cg.unit.dev || !cg.unit.hot || stack) return undefined;
  const owner = view.classInfo(cls);
  const f = owner && fieldNamed(classLayout(view, owner, cg.codec).cls, name);
  if (!f) throw new Error(`missing field descriptor ${cls}.${name}`);
  // Overrides with different declarations share one boxed JS slot. A
  // subclass tid is not a migration here. classChange forbids evolution
  // of mixed layouts, so the ordinary slot and deletion checks apply.
  if (f.mixed) return undefined;
  const expected = cg.number(NUM_TYID, cls, "", cg.unit.sym.tyid(cls));
  const fast = cg.newLabel("layout"), check = cg.newLabel("patched"), slow = cg.newLabel("migrate"), done = cg.newLabel("field");
  // Until a patch is applied the program is the one that was type checked and the unboxes are those of a build without hot reload:
  // the receiver is the class or a subclass, whose fields begin with the same slots, so its type number is not asked. A patch
  // sets the flag before it publishes anything and nothing clears it: from then on every access asks, and one on a subclass
  // looks the field up by name. A patch is applied between two turns of the main isolate, so no frame is between test and access,
  // and beside live Workers it changes nothing they reach
  const patched = cg.assign(`load i32, ptr ${cg.unit.useExternData(HOT_PATCHED, "i32", true)}, align 4`);
  const clean = cg.assign(`icmp eq i32 ${patched}, 0`);
  cg.line(`br i1 ${clean}, label %${fast}, label %${check}`);
  cg.startLabel(check);
  const exact = cg.assign(`icmp eq i32 ${cg.typeId(obj)}, ${expected}`);
  cg.line(`br i1 ${exact}, label %${fast}, label %${slow}`);
  cg.startLabel(slow);
  const seed = () => {
    const d = f.literal;
    switch (missingFieldAction(view, f)) {
      case "undefinedValue": return cg.codec.undef;
      case "seedExt": {
        if (typeof d === "number") {
          const bits = splitF64(d);
          return cg.box(cg.numberHex(bits.lo, bits.hi), REP_F64);
        }
        return d === "" ? `ptrtoint (ptr ${cg.unit.strConst("")} to ${cg.codec.word})` : d === null ? VAL_NULL : d ? cg.codec.yes : cg.codec.no;
      }
      default: return cg.codec.hole;
    }
  };
  const raw = cg.tmp(), ok = cg.tmp();
  const value = store ? store() : seed();
  cg.line(`${raw} = call ${cg.codec.word} ${layoutEntry(cg.unit, "lith_hot_field")}(ptr ${cg.heap()}, ptr ${obj}, i32 ${expected}, ptr ${cg.unit.strConst(name)}, i32 ${isUnreachableByName(f) ? f.slot : 0}, i32 ${store ? 1 : 0}, ${cg.codec.word} ${value})`);
  cg.line(`${ok} = icmp ne ${cg.codec.word} ${raw}, ${cg.codec.exception}`);
  const pass = cg.newLabel("compatible"), fail = cg.newLabel("stale");
  cg.line(`br i1 ${ok}, label %${pass}, label %${fail}`);
  cg.startLabel(fail);
  cg.line(`call void ${cg.unit.useExternFn(LAYOUT_ERROR, "void", ["ptr", "ptr", "ptr"])}(ptr %iso, ptr ${cg.unit.errorText(`incompatible field ${jsName(name, 0)}`)}, ptr ${store ? obj : "null"})`);
  cg.gotoExc();
  cg.startLabel(pass);
  const converted = store ? "" : unboxTo(cg, raw, REP_VALUE, raw, rep);
  const from = cg.curLabel;
  cg.line(`br label %${done}`);
  cg.startLabel(fast);
  return direct => {
    const end = cg.curLabel;
    cg.continueAt(done);
    if (store) return "";
    return cg.assign(`phi ${cg.codec.llType(rep)} [ ${converted}, %${from} ], [ ${direct}, %${end} ]`);
  };
}
