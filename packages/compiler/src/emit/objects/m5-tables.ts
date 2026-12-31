import { instanceTest } from "../hot-reload/m5-hot-layout.ts";
import { guardObjectWrite, objectValueSlot } from "./m5-object-slot.ts";
// @typelith/compiler/emit: dispatch tables in the program root (indexed by whole-program type numbers, rebuilt on every link):
//   - selector dispatch table `@lith_ds.<sel>.<argc>`: `(iso, self, a0, …)`, jumps by ObjectHeader.type_id to the class's method adapter entry,
//     or calls a closure in a shape slot / closure field or returned by a getter through lith_cg_call (this_val = self);
//   - property dispatch tables `@lith_pg.<name>` (read, `(iso, self)`), `@lith_ps.<name>` (write, `i32 (iso, self, v)`; a Value slot retains the new value and releases the old
//     itself, so m4-insert-drc inserts no rc.*), `@lith_ph.<name>` (`in`, result VAL_TRUE / VAL_FALSE).
// Values and results are codec words (`cg.codec.word`). Class fields are boxed / checked-unboxed by slot kind; shape slots are always Value. Dev reads type numbers through symbols of the defining unit; release keeps whole-program immediates.
// Which members each type row shows and how to read them is defined only in m5-members.ts (shared with the program root's TypeInfo.members).

import { isUnreachableByName, fieldStorageRep } from "../../mir/ir/object-layout.ts";
import { arrayIndexKey } from "../../mir/lowering/m1-lower-hir.ts";
import { calleeSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { REP_BOOL, REP_F64, REP_REF, REP_VALUE } from "../../mir/ir/ops.ts";
import { STATUS_OK, STATUS_EXCEPTION, OFF_CLOSURE_CODE, TYPE_NATIVE_FUNCTION, TYPE_ASCII_STRING, TYPE_UTF16_STRING, TYPE_UTF8_STRING, TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY } from "../ir/m5-abi.gen.ts";
import { emitStringAt } from "../ir/m5-registry.ts";
import { CodeGen } from "../functions/m5-codegen.ts";
import { boundLibraryRows, callStdDef, classMember, langValue, classWritable, methodValue, emitExtGet, emitExtHas, emitHiddenStatic, emitReadMember, emitSlotPresent, ownRows, checkedReceiver, loadTypeId, prologue, stdMethodRead, readMayThrow, readableRows, shapeFieldsOf, staticMember, staticSlotPtr, staticThunkCall, type MemberRead, type TableInput } from "./m5-members.ts";
import { CG_ARRAY_GET, CG_ARRAY_SET, CG_CALL, CG_RAISE, CG_TYPE_ERROR, INSTANCEOF_VALUE_FN, TYPE_COUNT, llGlobal, sym } from "../ir/m5-mangle.ts";
import { emitTypeCheck, emitTypeCheckAndUnbox } from "../functions/m5-type-check.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import { argvAt, emitFlatArgv, emitPackRest, emitStackRestore } from "../functions/m5-argv.ts";
import { funcSigOf } from "../../mir/ir/type-class.ts";
import { findAccessor, type ProgramView } from "../../mir/ir/program-view.ts";
import { NUM_PRE, NUM_PRE_END, type UnitBuilder, type UnitSymbolTable } from "../ir/m5-unit.ts";

/**
 * The type switch of a table. Rows that read the same way share one label (a `switch` with several
 * values per destination, which LLVM lowers to range tests). Root dispatch and property tables belong to the epoch-0 image
 * (hot patches never re-emit them and MacroWorker is its own epoch-0 program), so every typeId in `cases` is its link-time
 * immediate directly — no redundant anchor load or offset subtraction.
 */
function typeSwitch(cg: CodeGen, cases: readonly { typeId: number; label: string }[]): void {
  cg.line(`switch i32 %tid, label %miss [ ${cases.map(c => `i32 ${c.typeId}, label %${c.label}`).join(" ")} ]`);
}

/**
 * Same-read rows of a property read share their body: the key names everything emitReadMember's code depends on
 * besides the receiver. Native fields are never shared (their layout is per class).
 */
function readKey(view: ProgramView, typeId: number, read: MemberRead): string {
  switch (read.kind) {
    case "field": return `field ${read.field.slot} ${read.rep} ${read.field.name}`;
    case "getter": return `getter ${view.canonical(read.acc.defKey)}`;
    case "method": return `method ${view.canonical(read.method.defKey)} ${read.method.name}`;
    case "std-method": return `std ${read.defKey}`;
    case "std-function": return `function ${read.defKey}`;
    case "constructor": return `ctor ${read.classValue}`;
    case "slot": return `slot ${read.slot} ${read.name}`;
    case "static": return `static ${read.member.kind} ${read.member.defKey} ${read.member.inherited}`;
    case "const": return `const ${read.num ?? ""} ${read.str === undefined ? "-" : `${read.str.length} ${read.str}`}`;
    case "native": return `native ${typeId}`;
  }
}

function typeError(cg: CodeGen, ret: string): void {
  cg.line(`call void ${cg.unit.useExternFn(CG_TYPE_ERROR, "void", ["ptr"])}(ptr %iso)`);
  cg.line(`ret ${ret}`);
}

/** Throws TypeError with a message and returns the failure value. */
function raiseTypeError(cg: CodeGen, message: string, ret: string): void {
  cg.line(`call void ${cg.unit.useExternFn(CG_RAISE, "void", ["ptr", "i32", "ptr"])}(ptr %iso, i32 0, ptr ${cg.unit.errorText(message)})`);
  cg.line(`ret ${ret}`);
}

function finish(cg: CodeGen, symbol: string, ret: string, params: string[]): string {
  return cg.unit.define(symbol, { ret, linkage: "hidden", discardable: true, params: ["ptr %iso", ...params] },
    ["entry:", ...cg.prologueText(), "  br label %start", ...cg.lines, "}"].join("\n"));
}

/** Calls a NaN-boxed callee: anything but a closure (undefined, a primitive, another object) throws TypeError first. */
const BOXED_CALL = `${CG_CALL}_value`;

/** Use the same exact rows as TypeInfo, even when release numbering
 * interleaves shapes and closures. Only dev can see later patch rows. */
export function closureCallFn(unit: UnitBuilder, input: TableInput): string {
  const cg = new CodeGen(unit);
  // M4 requires REP_REF for OP_CALL_CLOSURE. Only values loaded by selector
  // tables still need the boxed-value range check before reading the header.
  const boxed = new CodeGen(unit);
  checkedReceiver(boxed);
  boxed.line(`%r = tail call ${cg.codec.word} ${llGlobal(CG_CALL)}(ptr %iso, ptr %p, ${cg.codec.word} %this, ptr %argv, i32 %argc)`);
  boxed.line(`ret ${cg.codec.word} %r`);
  boxed.startLabel("nonobj");
  raiseTypeError(boxed, "value is not a function", `${cg.codec.word} ${cg.codec.exception}`);
  // hidden, not internal: the hot adapters in the program root call it too (emitHotAdapters).
  unit.define(BOXED_CALL, { ret: cg.codec.word, linkage: "hidden", params: ["ptr %iso", `${cg.codec.word} %self`, `${cg.codec.word} %this`, "ptr %argv", "i32 %argc"] }, [...boxed.lines, "}"].join("\n"));

  cg.startLabel("start");
  loadTypeId(cg);
  const cases = input.closures.map(c => ({ typeId: c.typeId, label: "call" }));
  cases.push({ typeId: TYPE_NATIVE_FUNCTION, label: "call" });
  typeSwitch(cg, cases);
  cg.startLabel("miss");
  if (unit.dev) {
    cg.line(`%self = ptrtoint ptr %p to ${cg.codec.word}`);
    cg.line(`%callable = call zeroext i1 ${unit.useRt("lithrt_value_is_function")}(ptr ${cg.heap()}, ${cg.codec.word} %self)`);
    cg.line("br i1 %callable, label %call, label %nonobj");
  } else cg.line("br label %nonobj");
  cg.startLabel("nonobj");
  raiseTypeError(cg, "value is not a function", `${cg.codec.word} ${cg.codec.exception}`);
  cg.startLabel("call");
  cg.line(`%cp = getelementptr inbounds i8, ptr %p, ${cg.codec.word} ${OFF_CLOSURE_CODE}`);
  cg.line(`%code = load ptr, ptr %cp, align ${cg.codec.align}`);
  cg.line(`%r = call ${cg.codec.word} %code(ptr %iso, ptr %p, ${cg.codec.word} %this, ptr %argv, i32 %argc)`);
  cg.line(`ret ${cg.codec.word} %r`);
  return finish(cg, CG_CALL, cg.codec.word, ["ptr %p", `${cg.codec.word} %this`, "ptr %argv", "i32 %argc"]);
}

// The hot image exports these adapters once. The runtime's typed_of bounds-checks the
// registered tid and looks through TypeInfo.members and ext. Preserve getter/setter exceptions.
// The property read yields a NaN-boxed Value (undefined when missing, maybe a primitive or a non-callable object), so the
// call goes through BOXED_CALL's checked unboxing, never straight into lith_cg_call's ClosureObject*.
const CALL_MEMBER = "lith_cg_call_member";
const SET_PROPERTY = "lith_cg_set_property";
export function emitHotAdapters(unit: UnitBuilder): readonly string[] {
  const call = unit.useExternFn(BOXED_CALL, unit.codec.word, ["ptr", unit.codec.word, unit.codec.word, "ptr", "i32"]);
  unit.define(CALL_MEMBER, { ret: unit.codec.word, params: ["ptr %iso", `${unit.codec.word} %self`, "ptr %key", "ptr %argv", "i32 %argc"], linkage: "hidden" }, `entry:
  %fn = call ${unit.codec.word} ${unit.useRt("lithrt_object_get_property")}(ptr %iso, ${unit.codec.word} %self, ptr %key)
  %bad = icmp eq ${unit.codec.word} %fn, ${unit.codec.exception}
  br i1 %bad, label %exc, label %invoke
exc:
  ret ${unit.codec.word} ${unit.codec.exception}
invoke:
  %r = call ${unit.codec.word} ${call}(ptr %iso, ${unit.codec.word} %fn, ${unit.codec.word} %self, ptr %argv, i32 %argc)
  ret ${unit.codec.word} %r
}`);
  unit.define(SET_PROPERTY, { ret: "i32", params: ["ptr %iso", `${unit.codec.word} %self`, "ptr %key", `${unit.codec.word} %v`], linkage: "hidden" }, `entry:
  %out = alloca i8, align 1
  %status = call i32 ${unit.useRt("lithrt_object_set")}(ptr %iso, ${unit.codec.word} %self, ptr %key, ${unit.codec.word} %v, ptr %out)
  %ok = icmp eq i32 %status, ${STATUS_OK}
  br i1 %ok, label %check, label %done
check:
  %written = load i8, ptr %out, align 1
  %failed = icmp eq i8 %written, 0
  br i1 %failed, label %reject, label %done
reject:
  call void ${unit.useExternFn(CG_TYPE_ERROR, "void", ["ptr"])}(ptr %iso)
  ret i32 ${STATUS_EXCEPTION}
done:
  ret i32 %status
}`);
  return [CALL_MEMBER, SET_PROPERTY];
}

function coldArgs(cg: CodeGen, argc: number, argv: string): string {
  cg.line(`${argv} = alloca [${Math.max(1, argc)} x ${cg.codec.word}], align ${cg.codec.align}`);
  for (let k = 0; k < argc; k++) {
    const p = cg.assign(`getelementptr inbounds [${Math.max(1, argc)} x ${cg.codec.word}], ptr ${argv}, ${cg.codec.word} 0, ${cg.codec.word} ${k}`);
    cg.line(`store ${cg.codec.word} %a${k}, ptr ${p}, align ${cg.codec.align}`);
  }
  return argv;
}

// Only the switch default reaches
// this guard. In particular %nonobj cannot use the non-dominating %tid.
function hotFallback(cg: CodeGen, name: string, fresh: boolean, write: boolean, argc = 0, spread = false): void {
  const unit = cg.unit;
  if (!fresh) {
    cg.line(`%base = load i32, ptr ${unit.useExternData(TYPE_COUNT, "i32")}, align 4`);
    cg.line("%patched = icmp uge i32 %tid, %base");
    cg.line("br i1 %patched, label %dynamic, label %original");
    cg.startLabel("dynamic");
  }
  const key = unit.strConst(name);
  if (!write) {
    const call = unit.useExternFn(CALL_MEMBER, cg.codec.word, ["ptr", cg.codec.word, "ptr", "ptr", "i32"]);
    const args = spread ? emitFlatArgv(cg, Array.from({ length: argc - 1 }, (_, k) => `%a${k}`), `%a${argc - 1}`)
      : { argv: argc ? coldArgs(cg, argc, cg.tmp()) : "null", argc: String(argc) };
    cg.line(`%dynamic.result = call ${cg.codec.word} ${call}(ptr %iso, ${cg.codec.word} %self, ptr ${key}, ptr ${args.argv}, i32 ${args.argc})`);
    cg.line(`ret ${cg.codec.word} %dynamic.result`);
  } else {
    const set = unit.useExternFn(SET_PROPERTY, "i32", ["ptr", cg.codec.word, "ptr", cg.codec.word]);
    cg.line(`%dynamic.result = call i32 ${set}(ptr %iso, ${cg.codec.word} %self, ptr ${key}, ${cg.codec.word} %v)`);
    cg.line("ret i32 %dynamic.result");
  }
  if (!fresh) cg.startLabel("original");
}

export function emitPatchSelectors(unit: UnitBuilder, symbols: UnitSymbolTable, known: (s: string) => boolean, added: string[]): void {
  for (const d of [...symbols.dispatchTables, ...symbols.propTables]) {
    if (known(d.symbol)) continue;
    const cg = new CodeGen(unit);
    const write = "kind" in d && d.kind === "set";
    const params = ["ptr %iso", `${cg.codec.word} %self`];
    if ("selector" in d) {
      for (let i = 0; i < d.argc; i++) params.push(`${cg.codec.word} %a${i}`);
      hotFallback(cg, d.selector, true, false, d.argc, d.spread);
      if (cg.excUsed) {
        cg.startLabel("exc");
        cg.line(`ret ${cg.codec.word} ${cg.codec.exception}`);
      }
    } else if (write) {
      params.push(`${cg.codec.word} %v`);
      hotFallback(cg, d.name, true, true);
    } else if (d.kind === "get") {
      cg.line(`%v = call ${cg.codec.word} ${unit.useRt("lithrt_object_get_property")}(ptr %iso, ${cg.codec.word} %self, ptr ${unit.strConst(d.name)})`);
      cg.line(`ret ${cg.codec.word} %v`);
    } else {
      cg.line(`%ok = call zeroext i1 ${unit.useRt("lithrt_object_has_property")}(ptr ${cg.heap()}, ${cg.codec.word} %self, ptr ${unit.strConst(d.name)})`);
      cg.line(`%r = select i1 %ok, ${cg.codec.word} ${cg.codec.yes}, ${cg.codec.word} ${cg.codec.no}`);
      cg.line(`ret ${cg.codec.word} %r`);
    }
    unit.define(d.symbol, { ret: write ? "i32" : cg.codec.word, params, linkage: "hidden" }, ["entry:", ...cg.prologueText(), ...cg.lines, "}"].join("\n"));
    added.push(d.symbol);
  }
}

/**
 * Selector dispatch table. When the argument count differs from the method's parameter count, missing ones are undefined and extras dropped (as the closure convention). Members are resolved by m5-members.ts.
 * Arguments are always flat: with `spread` (SEND_SPREAD) the last one is an array to spread. When the method implementation hit has a rest parameter,
 * the dispatch adapter entry packs argv[r..) once by the implementation (emitPackRest); rows called as closures (closure fields, getters, static methods, ...) hand flat argv
 * to the closure entry, which packs by its own declaration.
 */
export function dispatchFn(unit: UnitBuilder, input: TableInput, symbol: string, selector: string, argc: number, spread = false): string {
  const { view } = input;
  const cg = new CodeGen(unit);
  const params = [`${cg.codec.word} %self`];
  for (let k = 0; k < argc; k++) params.push(`${cg.codec.word} %a${k}`);
  prologue(cg);
  const cases: { typeId: number; label: string }[] = [];
  const bodies: (() => void)[] = [];
  let argvUsed = false;
  const callFn = llGlobal(BOXED_CALL);
  const cgCall = (f: string): string => {
    const r = cg.tmp();
    if (spread) {
      const flat = emitFlatArgv(cg, Array.from({ length: argc - 1 }, (_, k) => `%a${k}`), `%a${argc - 1}`);
      cg.line(`${r} = call ${cg.codec.word} ${callFn}(ptr %iso, ${cg.codec.word} ${f}, ${cg.codec.word} %self, ptr ${flat.argv}, i32 ${flat.argc})`);
      emitStackRestore(cg, flat.stack);
      return r;
    }
    cg.line(`${r} = call ${cg.codec.word} ${callFn}(ptr %iso, ${cg.codec.word} ${f}, ${cg.codec.word} %self, ptr %argv, i32 ${argc})`);
    return r;
  };
  // Subclasses inheriting one method (or one static method) share the first row's block: the body depends on the
  // implementation, the arity and the call shape only, all fixed per table.
  const sharedLabel = new Map<string, string>();
  for (const { typeId, read } of readableRows(input, selector)) {
    const key = read.kind === "method" ? `method ${view.canonical(read.method.defKey)}`
      : read.kind === "static" && read.member.kind === "method" ? `static ${read.member.defKey}` : undefined;
    const known = key === undefined ? undefined : sharedLabel.get(key);
    if (known !== undefined) {
      cases.push({ typeId, label: known });
      continue;
    }
    const label = `d${typeId}`;
    if (key !== undefined) sharedLabel.set(key, label);
    if (read.kind === "method") {
      // Class method: call the method adapter entry of the most derived implementation directly
      const arity = calleeSig(view, read.method.defKey).params.length - 1;
      const rest = restParamOfMethod(view, read.method.defKey, arity);
      const asIs = rest === undefined && !spread;
      if (!asIs && !spread) argvUsed = true;
      cases.push({ typeId, label });
      bodies.push(() => {
        cg.startLabel(label);
        const thunk = unit.useExternFn(sym.mthunk(view.canonical(read.method.defKey)), cg.codec.word, ["ptr", cg.codec.word, ...new Array<string>(arity).fill(cg.codec.word)]);
        const args: string[] = [`${cg.codec.word} %self`];
        let stack: string | undefined;
        if (asIs) {
          for (let k = 0; k < arity; k++) args.push(k < argc ? `${cg.codec.word} %a${k}` : `${cg.codec.word} ${cg.codec.undef}`);
        } else {
          // Flat view of arguments (%argv; flattened first on spread), then taken by the implementation's parameters: packing at the rest parameter
          let argv = "%argv";
          let count = `${argc}`;
          if (spread) {
            const flat = emitFlatArgv(cg, Array.from({ length: argc - 1 }, (_, k) => `%a${k}`), `%a${argc - 1}`);
            ({ argv, stack } = flat);
            count = flat.argc;
          }
          for (let k = 0; k < arity; k++) {
            if (rest !== undefined && k === rest.index) {
              args.push(`${cg.codec.word} ${cg.box(emitPackRest(cg, view, rest.type, argv, count, k), REP_REF)}`);
              continue;
            }
            args.push(`${cg.codec.word} ${argvAt(cg, argv, count, k)}`);
          }
        }
        const r = cg.assign(`call ${cg.codec.word} ${thunk}(ptr %iso, ${args.join(", ")})`);
        if (stack !== undefined) emitStackRestore(cg, stack);
        cg.line(`ret ${cg.codec.word} ${r}`);
      });
      continue;
    }
    if (read.kind === "static" && read.member.kind === "method") {
      // Static method call `k.m(…)` on a class value: through the static method's closure entry, this_val is the class value.
      // Once a class value of the heap has a property of its own that can hide the method, the value is read first.
      if (!spread) argvUsed = true;
      cases.push({ typeId, label });
      bodies.push(() => {
        cg.startLabel(label);
        const found = emitHiddenStatic(cg, selector, `${label}h`, `${label}p`);
        cg.line(`ret ${cg.codec.word} ${cgCall(found)}`);
        cg.startLabel(`${label}p`);
        if (!spread) {
          cg.line(`ret ${cg.codec.word} ${staticThunkCall(cg, read.member.defKey, "%argv", argc)}`);
          return;
        }
        const flat = emitFlatArgv(cg, Array.from({ length: argc - 1 }, (_, k) => `%a${k}`), `%a${argc - 1}`);
        const r = staticThunkCall(cg, read.member.defKey, flat.argv, flat.argc);
        emitStackRestore(cg, flat.stack);
        cg.line(`ret ${cg.codec.word} ${r}`);
      });
      continue;
    }
    // `o.constructor(…)` and `f.name(…)` are not dispatch targets; a field in a non-Value slot cannot be a function
    // Native class fields are bool / number (manifest scalars), so not either
    if (read.kind === "constructor" || read.kind === "const" || read.kind === "native" || (read.kind === "field" && read.rep !== REP_VALUE)) continue;
    // Closure fields (methods of literal classes not using this, function fields of plain classes), getters returning functions, static fields / getters, shape slots:
    // read the value and call it as a closure, passing the receiver to the closure entry as this_val
    if (!spread) argvUsed = true;
    cases.push({ typeId, label });
    bodies.push(() => {
      cg.startLabel(label);
      const f = emitReadMember(cg, input, read);
      if (readMayThrow(read)) {
        const bad = cg.assign(`icmp eq ${cg.codec.word} ${f}, ${cg.codec.exception}`);
        cg.enterIf(bad, `${label}x`, `${label}c`);
        cg.line(`ret ${cg.codec.word} ${cg.codec.exception}`);
        cg.startLabel(`${label}c`);
      }
      cg.line(`ret ${cg.codec.word} ${cgCall(f)}`);
    });
  }
  if (argvUsed) {
    cg.prologue.push(`  %argv = alloca [${Math.max(1, argc)} x ${cg.codec.word}], align ${cg.codec.align}`);
    for (let k = 0; k < argc; k++) {
      cg.prologue.push(`  %argp${k} = getelementptr inbounds [${Math.max(1, argc)} x ${cg.codec.word}], ptr %argv, ${cg.codec.word} 0, ${cg.codec.word} ${k}`);
      cg.prologue.push(`  store ${cg.codec.word} %a${k}, ptr %argp${k}, align ${cg.codec.align}`);
    }
  }
  typeSwitch(cg, cases);
  for (const b of bodies) b();
  cg.startLabel("nonobj");
  cg.line(unit.hot ? "br label %original" : "br label %miss");
  cg.startLabel("miss");
  if (unit.hot) hotFallback(cg, selector, false, false, argc, spread);
  // Beyond static rows: the same key in the ext table of a unified object (spread or dynamically added properties; closure members of `{ getType: f, ...(c ? { … } : {}) }`): read and call
  // as a closure (receiver as this_val), like the closure-field rows above; TypeError if not a function (or no such key). Only this cold path loads the heap and spreads arguments,
  // so hit rows pay no extra instruction (measured on the dispatch tables of awfy/bounce).
  const [missHeap, extFn, extIsFn] = [cg.tmp(), cg.tmp(), cg.tmp()];
  cg.line(`${missHeap} = ${cg.codec.heapAddress}`);
  if (unit.dev) {
    cg.line(`${extFn} = call ${cg.codec.word} ${unit.useRt("lithrt_object_get_property")}(ptr %iso, ${cg.codec.word} %self, ptr ${unit.strConst(selector)})`);
    cg.line(`%miss.threw = icmp eq ${cg.codec.word} ${extFn}, ${cg.codec.exception}`);
    cg.line("br i1 %miss.threw, label %miss.error, label %miss.callable");
    cg.startLabel("miss.error");
    cg.line(`ret ${cg.codec.word} ${cg.codec.exception}`);
    cg.startLabel("miss.callable");
  } else cg.line(`${extFn} = call ${cg.codec.word} ${unit.useRt("lithrt_object_ext_get")}(ptr ${missHeap}, ${cg.codec.word} %self, ptr ${unit.strConst(selector)})`);
  cg.line(`${extIsFn} = call zeroext i1 ${unit.useRt("lithrt_value_is_function")}(ptr ${missHeap}, ${cg.codec.word} ${extFn})`);
  cg.enterIf(extIsFn, "ext.call", "notfound");
  if (spread) {
    cg.line(`ret ${cg.codec.word} ${cgCall(extFn)}`);
  } else {
    const [mArgv, r] = [cg.tmp(), cg.tmp()];
    coldArgs(cg, argc, mArgv);
    cg.line(`${r} = call ${cg.codec.word} ${callFn}(ptr %iso, ${cg.codec.word} ${extFn}, ${cg.codec.word} %self, ptr ${mArgv}, i32 ${argc})`);
    cg.line(`ret ${cg.codec.word} ${r}`);
  }
  cg.startLabel("notfound");
  typeError(cg, `${cg.codec.word} ${cg.codec.exception}`);
  if (cg.excUsed) {
    // Failed checks while packing / flattening rest arguments (m5-argv.ts)
    cg.startLabel("exc");
    cg.line(`ret ${cg.codec.word} ${cg.codec.exception}`);
  }
  return finish(cg, symbol, cg.codec.word, params);
}

/** The rest parameter of a method implementation (position excluding self, and type); undefined if none. */
function restParamOfMethod(view: ProgramView, defKey: string, arity: number): { readonly index: number; readonly type: number } | undefined {
  const decl = view.decl(defKey);
  const fsig = decl === undefined ? undefined : funcSigOf(view.types, decl.type);
  if (fsig === undefined || fsig.params.length === 0 || !fsig.params[fsig.params.length - 1]!.rest || arity === 0) return undefined;
  return { index: arity - 1, type: fsig.params[fsig.params.length - 1]!.type };
}

/** Property dispatch table (read / write / in). Member sets of read and in come from m5-members.ts (as TypeInfo.members). */
export function propFn(unit: UnitBuilder, input: TableInput, symbol: string, kind: "get" | "set" | "has", name: string): string {
  const { view } = input;
  const cg = new CodeGen(unit);
  prologue(cg);
  const cases: { typeId: number; label: string }[] = [];
  const bodies: (() => void)[] = [];
  const ret = kind === "set" ? "i32" : cg.codec.word;
  const fail = kind === "set" ? "i32 1" : `${cg.codec.word} ${cg.codec.exception}`;
  // Rows whose body depends on nothing but the `key` share one block: the key names everything the body reads
  // besides the receiver and the table's own member name.
  const shared = new Map<string, string>();
  const add = (typeId: number, fn: () => void, key?: string): void => {
    const known = key === undefined ? undefined : shared.get(key);
    if (known !== undefined) {
      cases.push({ typeId, label: known });
      return;
    }
    const label = `ty${typeId}`;
    if (key !== undefined) shared.set(key, label);
    cases.push({ typeId, label });
    bodies.push(() => { cg.startLabel(label); fn(); });
  };
  if (kind === "get") {
    const index = arrayIndexKey(name);
    if (index >= 0) {
      for (const typeId of [TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY]) add(typeId, () => {
        const value = cg.tmp();
        const get = unit.useExternFn(CG_ARRAY_GET, cg.codec.word, ["ptr", "ptr", "double"]);
        cg.line(`${value} = call ${cg.codec.word} ${get}(ptr ${cg.heap()}, ptr %p, double ${index}.0)`);
        cg.line(`ret ${cg.codec.word} ${value}`);
      });
      // Reading a canonical index on a string is like the array row: the element read of `s[i]` (emitStringAt)
      for (const typeId of [TYPE_ASCII_STRING, TYPE_UTF16_STRING, TYPE_UTF8_STRING]) add(typeId, () => {
        const value = cg.tmp();
        emitStringAt(cg, "%p", `${index}.0`, value);
        cg.line(`ret ${cg.codec.word} ${value}`);
      });
    }
    for (const { typeId, read } of readableRows(input, name)) {
      add(typeId, () => cg.line(`ret ${cg.codec.word} ${emitReadMember(cg, input, read)}`), readKey(view, typeId, read));
    }
    const computed = view.stdStaticAccessor?.(name), holder = computed && input.closures.find((c) => c.defKey === computed.holder);
    if (computed !== undefined && holder !== undefined) add(holder.typeId, () => cg.line(`ret ${cg.codec.word} ${langValue(cg, callStdDef(cg, view, computed.def, name, []))}`));
    // A class that programs cannot name is no plain object: it has only what was written to it.
    if (name === "constructor") for (const { typeId, cls } of input.classes) {
      if (cls.literalKeys === undefined && classMember(input, cls, name) === undefined) add(typeId, () => cg.line(`ret ${cg.codec.word} ${emitExtGet(cg, name)}`), "unnamed");
    }
  } else if (kind === "has") {
    const index = arrayIndexKey(name);
    // Named array properties use the same ext lookup on miss as other objects.
    if (index >= 0 || name === "length") for (const id of [TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY]) add(id, () => {
      if (name === "length") {
        cg.line(`ret ${cg.codec.word} ${cg.codec.yes}`);
        return;
      }
      const length = cg.assign(`call i32 ${unit.useRt("lithrt_array_length")}(ptr ${cg.heap()}, ptr %p)`);
      const present = cg.assign(`icmp ult i32 ${index}, ${length}`);
      const result = cg.assign(`select i1 ${present}, ${cg.codec.word} ${cg.codec.yes}, ${cg.codec.word} ${cg.codec.no}`);
      cg.line(`ret ${cg.codec.word} ${result}`);
    });
    for (const typeId of cg.codec.primitiveHeaders) cases.push({ typeId, label: "nonobj" });
    for (const { typeId, slot } of ownRows(input, name)) {
      add(typeId, () => {
        if (slot !== undefined) {
          // Value data slot: VAL_HOLE means deleted, then check the ext table (keys written again after deletion are there)
          const r = cg.assign(`select i1 ${emitSlotPresent(cg, cg.objectSlot("%p", slot), name)}, ${cg.codec.word} ${cg.codec.yes}, ${cg.codec.word} ${cg.codec.no}`);
          cg.line(`ret ${cg.codec.word} ${r}`);
          return;
        }
        cg.line(`ret ${cg.codec.word} ${cg.codec.yes}`);
      }, `has ${slot ?? "-"}`);
    }
  } else {
    // Writing a canonical array index: array rows like reads, through the array write path (including widening a NUMBER array to a VALUE array in place)
    const index = arrayIndexKey(name);
    if (index >= 0) {
      for (const typeId of [TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY]) add(typeId, () => {
        const st = cg.tmp();
        const set = unit.useExternFn(CG_ARRAY_SET, "i32", ["ptr", "ptr", "double", cg.codec.word]);
        cg.line(`${st} = call i32 ${set}(ptr %iso, ptr %p, double ${index}.0, ${cg.codec.word} %v)`);
        cg.line(`ret i32 ${st}`);
      });
    }
    const bound = boundLibraryRows(input, name);
    for (const typeId of bound) add(typeId, () => raiseTypeError(cg, `cannot replace '${name}' of the standard library`, fail), "bound");
    for (const row of input.classes) {
      if (bound.has(row.typeId)) continue;
      // Hidden fields and accessors without a setter are not writable (writing throws TypeError)
      const w = classWritable(input, row.cls, name);
      if (w === undefined) {
        // A getter without setter: writing throws TypeError in strict mode (not a new own key; ext only takes names that are not members)
        if (findAccessor(row.cls, "getter", name) !== undefined || methodValue(row.cls, name) !== undefined) add(row.typeId, () => typeError(cg, fail), "readonly");
        continue;
      }
      if (w.kind === "setter") {
        add(row.typeId, () => {
          const r = cg.assign(`call ${cg.codec.word} ${unit.useExternFn(sym.mthunk(view.canonical(w.acc.defKey)), cg.codec.word, ["ptr", cg.codec.word, cg.codec.word])}(ptr %iso, ${cg.codec.word} %self, ${cg.codec.word} %v)`);
          const bad = cg.assign(`icmp eq ${cg.codec.word} ${r}, ${cg.codec.exception}`);
          const st = cg.assign(`zext i1 ${bad} to i32`);
          cg.line(`ret i32 ${st}`);
        }, `setter ${view.canonical(w.acc.defKey)}`);
        continue;
      }
      const rep = fieldStorageRep(view, w.field);
      add(row.typeId, () => {
        if (!isUnreachableByName(w.field)) guardObjectWrite(cg, "%p");
        const p = cg.objectSlot("%p", w.field.slot);
        if (rep === REP_F64 || rep === REP_BOOL) {
          const u = emitTypeCheckAndUnbox(cg, view.types, "%v", REP_VALUE, w.field.type, rep);
          if (rep === REP_F64) cg.line(`store ${cg.codec.numberType} ${u}, ptr ${p}, align ${cg.codec.align}`);
          else {
            const x = cg.assign(`zext i1 ${u} to i32`);
            cg.line(`store i32 ${x}, ptr ${p}, align 4`);
          }
        } else {
          emitTypeCheckAndUnbox(cg, view.types, "%v", REP_VALUE, w.field.type, REP_VALUE, false, true);
          objectValueSlot(cg, p, "%self", name, "%v");
        }
        cg.line("ret i32 0");
      }, `field ${w.field.slot} ${rep} ${w.field.type}`);
    }
    for (const c of input.classValueClosures) {
      if (bound.has(c.typeId)) continue;
      const cv = input.classValues.get(c.defKey);
      const m = cv === undefined ? undefined : staticMember(view, cv.cls, name, "set");
      if (m === undefined) continue;
      add(c.typeId, () => {
        if (m.kind === "field") {
          // Global slots of static fields are always Value: checked by the field's declared type too
          const decl = view.decl(m.defKey);
          if (decl === undefined) throw new MirIce("prog_root", -1, `static field ${m.defKey} has no declaration`);
          emitTypeCheck(cg, view.types, "%v", REP_VALUE, decl.type, REP_VALUE, false, true);
          if (m.inherited) {
            cg.line("br label %miss"); // a new property of this class value, in its ext table
            return;
          }
          storeValue(cg, staticSlotPtr(cg, input, m.defKey));
          cg.line("ret i32 0");
          return;
        }
        const argv = cg.assign(`alloca ${cg.codec.word}, align ${cg.codec.align}`);
        cg.line(`store ${cg.codec.word} %v, ptr ${argv}, align ${cg.codec.align}`);
        const r = staticThunkCall(cg, m.defKey, argv, 1);
        const bad = cg.assign(`icmp eq ${cg.codec.word} ${r}, ${cg.codec.exception}`);
        const st = cg.assign(`zext i1 ${bad} to i32`);
        cg.line(`ret i32 ${st}`);
      }, `static ${m.defKey} ${m.inherited}`);
    }
    for (const hit of shapeFieldsOf(input, name)) {
      add(hit.typeId, () => {
        guardObjectWrite(cg, "%p");
        objectValueSlot(cg, cg.objectSlot("%p", hit.slot), "%self", name, "%v");
        cg.line("ret i32 0");
      }, `shape ${hit.slot}`);
    }
  }
  typeSwitch(cg, cases);
  for (const b of bodies) b();
  cg.startLabel("miss");
  if (kind === "get" && name === "length") {
    // `.length` on a union / interface receiver (`string | number[] | { length: number }`): strings and arrays are built-in rows, not in the class / shape tables
    const [isStr, isArr, n, m] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
    cg.line(`${isStr} = call zeroext i1 ${unit.useRt("lithrt_value_is_string")}(${cg.codec.word} %self)`);
    cg.enterIf(isStr, "len.str", "len.notstr");
    cg.line(`${n} = call i32 ${unit.useRt("lithrt_string_length")}(ptr ${cg.heap()}, ptr %p)`);
    const nd = cg.assign(`uitofp i32 ${n} to ${cg.codec.numberType}`);
    cg.line(`ret ${cg.codec.word} ${cg.box(nd, REP_F64)}`);
    cg.startLabel("len.notstr");
    cg.line(`${isArr} = call zeroext i1 ${unit.useRt("lithrt_value_is_array")}(${cg.codec.word} %self)`);
    cg.enterIf(isArr, "len.arr", "len.none");
    cg.line(`${m} = call i32 ${unit.useRt("lithrt_array_length")}(ptr ${cg.heap()}, ptr %p)`);
    const md = cg.assign(`uitofp i32 ${m} to ${cg.codec.numberType}`);
    cg.line(`ret ${cg.codec.word} ${cg.box(md, REP_F64)}`);
    cg.startLabel("len.none");
  }
  if (kind === "get") {
    // Keys outside the static slots of a unified object: the object's ext table; undefined if absent or not unified
    const value = unit.dev ? cg.assign(`call ${cg.codec.word} ${unit.useRt("lithrt_object_get_property")}(ptr %iso, ${cg.codec.word} %self, ptr ${unit.strConst(name)})`)
      : emitExtGet(cg, name);
    const object = name === "constructor" ? view.stdPrototypeMethod("Object", name) : undefined;
    if (object !== undefined) {
      const given = cg.assign(`icmp ne ${cg.codec.word} ${value}, ${cg.codec.undef}`), own = emitExtHas(cg, name);
      const isFn = cg.assign(`call zeroext i1 ${unit.useRt("lithrt_value_is_function")}(ptr ${cg.heap()}, ${cg.codec.word} %self)`);
      cg.enterIf(cg.assign(`or i1 ${cg.assign(`or i1 ${given}, ${own}`)}, ${isFn}`), "given", "plain");
      cg.line(`ret ${cg.codec.word} ${value}`);
      cg.startLabel("plain");
      cg.line(`ret ${cg.codec.word} ${emitReadMember(cg, input, { kind: "std-function", defKey: object.defKey })}`);
    } else cg.line(`ret ${cg.codec.word} ${value}`);
  }
  if (kind === "has") {
    if (unit.dev) {
      // Rows of the epoch-0 table keep release semantics (own data members, then the ext table; no prototype
      // chain); only a row a hot patch registered later (TypeId past the image's count) asks the runtime's metadata.
      const count = cg.tmp(), resident = cg.tmp(), patched = cg.tmp();
      cg.line(`${count} = load i32, ptr ${unit.useExternData(TYPE_COUNT, "i32")}, align 4`);
      cg.line(`${resident} = icmp ult i32 %tid, ${count}`);
      cg.line(`br i1 ${resident}, label %has.resident, label %has.patched`);
      cg.startLabel("has.patched");
      cg.line(`${patched} = call zeroext i1 ${unit.useRt("lithrt_object_has_property")}(ptr ${cg.heap()}, ${cg.codec.word} %self, ptr ${unit.strConst(name)})`);
      cg.line(`br i1 ${patched}, label %has.ext, label %has.noext`);
      cg.startLabel("has.resident");
    }
    const present = emitExtHas(cg, name);
    cg.enterIf(present, "has.ext", "has.noext");
    cg.line(`ret ${cg.codec.word} ${cg.codec.yes}`);
    cg.startLabel("has.noext");
  }
  // in: false; write: new keys of a unified object go into the ext table (read-only objects cannot gain properties)
  if (kind === "has") cg.line(`ret ${cg.codec.word} ${cg.codec.no}`);
  else if (kind === "set") {
    if (unit.hot) hotFallback(cg, name, false, true);
    const ok = cg.tmp();
    if (unit.dev) {
      cg.line("%set.out = alloca i8, align 1");
      cg.line(`%set.status = call i32 ${unit.useRt("lithrt_object_set")}(ptr %iso, ${cg.codec.word} %self, ptr ${unit.strConst(name)}, ${cg.codec.word} %v, ptr %set.out)`);
      cg.line("%set.threw = icmp ne i32 %set.status, 0");
      cg.line("br i1 %set.threw, label %set.error, label %set.result");
      cg.startLabel("set.error");
      cg.line("ret i32 %set.status");
      cg.startLabel("set.result");
      cg.line(`${ok} = load i1, ptr %set.out, align 1`);
    } else cg.line(`${ok} = call zeroext i1 ${unit.useRt("lithrt_object_ext_set")}(ptr ${cg.heap()}, ${cg.codec.word} %self, ptr ${unit.strConst(name)}, ${cg.codec.word} %v)`);
    cg.enterIf(ok, "set.ext", "set.fail");
    cg.line("ret i32 0");
    cg.startLabel("set.fail");
    typeError(cg, fail);
  }
  cg.startLabel("nonobj");
  if (kind === "get") {
    // Reading a property on null / undefined is a TypeError; other primitives (number, boolean) do not have the property
    cg.line(`%nullish = ${cg.codec.nullish(cg, "%self")}`);
    cg.line("br i1 %nullish, label %nullerr, label %prim");
    cg.startLabel("prim");
    const immediate = (owner: "Number" | "Boolean"): string => {
      const read = stdMethodRead(input, owner, name);
      return read === undefined ? cg.codec.undef : emitReadMember(cg, input, read);
    };
    const onNumber = immediate("Number"), onBoolean = immediate("Boolean");
    if (onNumber === onBoolean) cg.line(`ret ${cg.codec.word} ${onNumber}`);
    else {
      const isTrue = cg.assign(`icmp eq ${cg.codec.word} %self, ${cg.codec.yes}`), isFalse = cg.assign(`icmp eq ${cg.codec.word} %self, ${cg.codec.no}`);
      const isBoolean = cg.assign(`or i1 ${isTrue}, ${isFalse}`);
      cg.line(`ret ${cg.codec.word} ${cg.assign(`select i1 ${isBoolean}, ${cg.codec.word} ${onBoolean}, ${cg.codec.word} ${onNumber}`)}`);
    }
    cg.startLabel("nullerr");
  }
  typeError(cg, fail);
  if (cg.excUsed) {
    cg.startLabel("exc");
    cg.line(`ret ${fail}`);
  }
  const params = [`${cg.codec.word} %self`];
  if (kind === "set") params.push(`${cg.codec.word} %v`);
  return finish(cg, symbol, ret, params);
}

/** Value slot write: retain the new value first, then release the old (safe for self-assignment). */
function storeValue(cg: CodeGen, p: string): void {
  const old = cg.tmp();
  cg.retain("%v");
  cg.line(`${old} = load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
  cg.line(`store ${cg.codec.word} %v, ptr ${p}, align ${cg.codec.align}`);
  cg.release(old);
}

/**
 * `x instanceof k` with a runtime class value k (`(iso, x, k)`, result VAL_TRUE / VAL_FALSE, exception VAL_EXCEPTION): find which class's static closure k is
 * by its type number, then check whether the preorder number of x is in that class's interval (as monomorphic instanceof). Another function k gives false (lith functions have no
 * prototype); a non-callable k throws TypeError per ES §13.10.2 (message as V8: primitives, including strings and BigInt, "is not an object", other objects
 * "is not callable"). The static type of k is a class, so only type lies or null / undefined of nullable types get here.
 */
export function instanceofValueFn(unit: UnitBuilder, input: TableInput): string {
  const cg = new CodeGen(unit);
  prologue(cg);
  const cases: { typeId: number; label: string }[] = [];
  const bodies: (() => void)[] = [];
  const rows = new Map(input.classes.map((r) => [input.view.canonical(r.cls.defKey), r]));
  for (const c of input.closures) {
    const cv = input.classValues.get(c.defKey);
    const row = cv === undefined ? undefined : rows.get(cv.cls);
    if (row === undefined) continue;
    cases.push({ typeId: c.typeId, label: `k${c.typeId}` });
    bodies.push(() => {
      cg.startLabel(`k${c.typeId}`);
      const r = cg.tmp();
      const out = cg.tmp();
      let pre = String(row.pre), end = String(row.preEnd);
      if (unit.dev) {
        pre = cg.tmp(); end = cg.tmp();
        cg.line(`${pre} = load i32, ptr ${unit.useNumber(NUM_PRE, row.cls.defKey, "", sym.pre(row.cls.defKey))}, align 4`);
        cg.line(`${end} = load i32, ptr ${unit.useNumber(NUM_PRE_END, row.cls.defKey, "", sym.preEnd(row.cls.defKey))}, align 4`);
      }
      instanceTest(cg, r, "%x", pre, end);
      cg.line(`${out} = select i1 ${r}, ${cg.codec.word} ${cg.codec.yes}, ${cg.codec.word} ${cg.codec.no}`);
      cg.line(`ret ${cg.codec.word} ${out}`);
    });
  }
  typeSwitch(cg, cases);
  for (const b of bodies) b();
  cg.startLabel("miss");
  const [isFn, isStr, isBig, prim] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
  cg.line(`${isFn} = call zeroext i1 ${unit.useRt("lithrt_value_is_function")}(ptr ${cg.heap()}, ${cg.codec.word} %self)`);
  cg.enterIf(isFn, "fn", "notfn");
  cg.line(`ret ${cg.codec.word} ${cg.codec.no}`);
  cg.startLabel("notfn");
  cg.line(`${isStr} = call zeroext i1 ${unit.useRt("lithrt_value_is_string")}(${cg.codec.word} %self)`);
  cg.line(`${isBig} = call zeroext i1 ${unit.useRt("lithrt_value_is_bigint")}(${cg.codec.word} %self)`);
  cg.line(`${prim} = or i1 ${isStr}, ${isBig}`);
  cg.line(`br i1 ${prim}, label %nonobj, label %notcallable`);
  cg.startLabel("notcallable");
  raiseTypeError(cg, "Right-hand side of 'instanceof' is not callable", `${cg.codec.word} ${cg.codec.exception}`);
  cg.startLabel("nonobj");
  raiseTypeError(cg, "Right-hand side of 'instanceof' is not an object", `${cg.codec.word} ${cg.codec.exception}`);
  return finish(cg, INSTANCEOF_VALUE_FN, cg.codec.word, [`${cg.codec.word} %x`, `${cg.codec.word} %self`]);
}
