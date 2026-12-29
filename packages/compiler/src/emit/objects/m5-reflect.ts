// @typelith/compiler/emit: reflection trampolines and `@reflect` member rows (`MethodInfo.invoke` is the trampoline
// `Status (iso, receiver: Value, args, argc, out)`, called by lithrt_reflect_call / lithrt_reflect_global).
//   - `statics` of class-value rows: the visible `@reflect` static methods (DECL_FLAG_REFLECT, ProgramView.staticMembers); the trampoline forwards to the static method's
//     closure adapter entry (`@lith_cthunk.<method>.default`, dispatched as `k.m(…)`: this_val and clo are both the class value);
//   - `members` of the Globals row: std `@lib` global classes (ProgramView.stdGlobalClasses) with `@reflect` static members get, by lib name, one
//     `MEMBER_GETTER | MEMBER_STDLIB_GLOBAL | MEMBER_REFLECT` member whose trampoline returns that class value (`@lith_sclo.ctor:<class>`).
//     lith-core uses it to fetch `Error` and call `fromNative` when converting a Rust Error to a JS value (kernel/error.rs `into_value`).
//   - `members` of instance rows and `statics` of class-value rows: fields, accessors and methods with `@reflect` (DECL_FLAG_REFLECT) get MEMBER_REFLECT and
//     MethodInfo. Trampolines only forward to the existing single implementation: instance getters / setters to the accessor's method adapter entry (`@lith_mthunk`), methods to their closure
//     adapter entry (`@lith_cthunk.<method>.default`, this_val is the receiver: instance or class value), field writes, static field / accessor reads and writes and method value reads to the property
//     tables `@lith_pget / pset.<name>` (as `o[k]` / `o[k] = v`: fields are checked by declared type, method values are `.rodata` static closures); instance field reads
//     need no trampoline (lithrt_reflect_get reads the slot). Methods also get a MEMBER_GETTER row (the method value, Reflect.get); the runtime's find looks for the getter row first on reads.
//     A throwing trampoline returns STATUS_EXCEPTION: the exception is set on the isolate (one count) and also written into out (the Trampoline contract, trampolineExc).

import { compareLex, splitModuleKey, type ModuleKey } from "../../hir/ids.ts";
import { DECL_GETTER, DECL_METHOD, DECL_FIELD, DECL_FLAG_READONLY, DECL_FLAG_REFLECT } from "../../hir/tree/segment.ts";
import { type ClassView, type ProgramView } from "../../mir/ir/program-view.ts";
import { LL_METHOD_INFO, MEMBER_GETTER, MEMBER_METHOD, MEMBER_READONLY, MEMBER_REFLECT, MEMBER_SETTER, MEMBER_STDLIB_GLOBAL, STATUS_EXCEPTION } from "../ir/m5-abi.gen.ts";
import { reflectMembers, type ReflectMember, type StaticTypeMember } from "./m5-members.ts";
import { CG_RAISE, llGlobal, sym } from "../ir/m5-mangle.ts";
import type { UnitBuilder } from "../ir/m5-unit.ts";

/** One reflect member row (an item of TypeInfo.members / statics): name, flags and the MethodInfo symbol (`@…`; `null` without a trampoline). */
export interface ReflectRow {
  readonly name: string;
  readonly flags: number;
  readonly methodInfo: string;
}

/** The std global classes that need a Globals member (those with `@reflect` static members), sorted by lib name for determinism. */
export function reflectGlobals(view: ProgramView): readonly { readonly name: string; readonly cls: string }[] {
  const globals = new Map(view.stdGlobalClasses());
  for (const cls of view.allClasses()) {
    if (splitModuleKey(cls.moduleKey as ModuleKey).pkg === "std" && cls.name !== "" && !globals.has(cls.name)
      && view.staticMembers(cls.defKey).some((m) => (m.decl.flags & DECL_FLAG_REFLECT) !== 0)) {
      globals.set(cls.name, cls.defKey);
    }
  }
  return [...globals]
    .filter(([, cls]) => view.staticMembers(cls).some((m) => (m.decl.flags & DECL_FLAG_REFLECT) !== 0))
    .sort((a, b) => compareLex(a[0], b[0]))
    .map(([name, cls]) => ({ name, cls }));
}

/** The classes whose value `x.constructor` can be read as, whether or not the program names them as values: its own, and std's
 *  globals (not the classes std keeps to itself, nor those of object literals). */
export function constructorClasses(view: ProgramView, classes: readonly ClassView[]): string[] {
  const globals = new Set([...view.stdGlobalClasses()].map(([, cls]) => view.canonical(cls))); // detour-ok: membership of the std globals
  return classes.filter((c) => c.literalKeys === undefined && (splitModuleKey(c.moduleKey as ModuleKey).pkg !== "std" || globals.has(view.canonical(c.defKey))))
    .map((c) => view.canonical(c.defKey));
}

function methodInfo(defs: string[], key: string, trampoline: string): string {
  const at = llGlobal(`lith_rmeth.${key}`);
  defs.push(`${at} = private constant ${LL_METHOD_INFO} { ptr ${trampoline} }`);
  return at;
}

/**
 * Properties the `@reflect` trampolines read by name (instance and static method values, static fields and getters): the program root merges them into the "read names" first, so static closures of method values
 * and closure type rows are settled before type rows are emitted (SelectorDemands of m5-program-units.ts).
 */
export function reflectReadNames(view: ProgramView, classes: readonly ClassView[]): Set<string> {
  const names = new Set<string>();
  const reflected = (defKey: string | undefined): boolean => defKey !== undefined && ((view.decl(defKey)?.flags ?? 0) & DECL_FLAG_REFLECT) !== 0;
  for (const cls of classes) {
    for (const m of reflectMembers(view, cls)) if ((m.flags & MEMBER_METHOD) !== 0 && reflected(m.defKey)) names.add(m.name);
    for (const m of view.staticMembers(cls.defKey)) {
      if ((m.decl.flags & DECL_FLAG_REFLECT) === 0) continue;
      if (m.decl.kind === DECL_METHOD || m.decl.kind === DECL_FIELD) names.add(m.name);
      else if (m.decl.kind === DECL_GETTER) names.add(m.name);
    }
  }
  return names;
}

/** Name callback of the property tables: the `@lith_pget / pset.<name>` a trampoline needs; the program root emits those tables as usual (m5-program-units.ts). */
export type NeedProp = (kind: "get" | "set", name: string) => void;

/**
 * `@reflect` static member rows of the class-value row of class `cls` (trampolines defined into `unit`, MethodInfo into `defs`): a field is a write row (property write table) plus a
 * MEMBER_GETTER read (property read table), accessors one row each, a method a call row plus a value row.
 */
export function reflectStaticRows(unit: UnitBuilder, view: ProgramView, defs: string[], members: readonly StaticTypeMember[], rowIndex: number, needProp: NeedProp): ReflectRow[] {
  const rows: ReflectRow[] = [];
  const info = (trampoline: string): string => methodInfo(defs, `s${rowIndex}.${rows.length}`, llGlobal(trampoline));
  // Use the same resolved rows as the property table, including inherited members and shadowing.
  const flags = (def: string | undefined): number => def === undefined ? 0 : view.decl(def)?.flags ?? 0;
  for (const m of members) {
    const name = m.name;
    if (m.kind === "accessor") {
      if ((flags(m.getter) & DECL_FLAG_REFLECT) !== 0) rows.push({ name, flags: MEMBER_GETTER | MEMBER_REFLECT, methodInfo: info(propTrampoline(unit, "get", name, needProp)) });
      if ((flags(m.setter) & DECL_FLAG_REFLECT) !== 0) rows.push({ name, flags: MEMBER_SETTER | MEMBER_REFLECT, methodInfo: info(propTrampoline(unit, "set", name, needProp)) });
      continue;
    }
    const def = m.defKey;
    const bits = flags(def);
    if ((bits & DECL_FLAG_REFLECT) === 0) continue;
    if (m.kind === "method") {
      rows.push({ name, flags: MEMBER_METHOD | MEMBER_REFLECT, methodInfo: info(callTrampoline(unit, def)) });
    } else {
      const readonly = (bits & DECL_FLAG_READONLY) !== 0 ? MEMBER_READONLY : 0;
      rows.push({ name, flags: MEMBER_REFLECT | readonly, methodInfo: info(propTrampoline(unit, "set", name, needProp)) });
    }
    rows.push({ name, flags: MEMBER_GETTER | MEMBER_REFLECT, methodInfo: info(propTrampoline(unit, "get", name, needProp)) });
  }
  return rows;
}

/** std global members of the Globals row: one getter trampoline each returning the class value. `classValue(cls)` gives the symbol of its static closure (`@lith_sclo.ctor:<class>`). */
export function reflectGlobalRows(unit: UnitBuilder, defs: string[], globals: readonly { readonly name: string; readonly cls: string }[], classValue: (cls: string) => string): ReflectRow[] {
  return globals.map((g, k) => {
    const name = `lith_rglobal.${k}`;
    unit.define(name, { ret: "i32", params: ["ptr %iso", `${unit.codec.word} %recv`, "ptr %args", "i32 %argc", "ptr %out"], linkage: "hidden" }, ["entry:",
      `  store ${unit.codec.word} ptrtoint (ptr ${classValue(g.cls)} to ${unit.codec.word}), ptr %out, align ${unit.codec.align}`,
      "  ret i32 0",
      "}",
    ].join("\n"));
    return { name: g.name, flags: MEMBER_GETTER | MEMBER_STDLIB_GLOBAL | MEMBER_REFLECT, methodInfo: methodInfo(defs, `g${k}`, llGlobal(name)) };
  });
}

/**
 * Code of class values emitted only for reflection (the program never uses the class as a value, so there is no closure entry of an `@new` factory): calling it throws TypeError. lithrt_reflect_* only
 * reads its type row (statics) and never calls it.
 */
export const NO_CTOR_THUNK = "lith_reflect_noctor";
export function emitNoCtorThunk(unit: UnitBuilder): string {
  if (!unit.isDefined(NO_CTOR_THUNK)) {
    const raise = unit.useExternFn(CG_RAISE, "void", ["ptr", "i32", "ptr"]);
    unit.define(NO_CTOR_THUNK, { ret: unit.codec.word, params: ["ptr %iso", "ptr %clo", `${unit.codec.word} %this`, "ptr %argv", "i32 %argc"], linkage: "hidden" }, ["entry:",
      `  call void ${raise}(ptr %iso, i32 0, ptr ${unit.errorText("this class value is only available to reflection")})`,
      `  ret ${unit.codec.word} ${unit.codec.exception}`,
      "}",
    ].join("\n"));
  }
  return llGlobal(NO_CTOR_THUNK);
}

/**
 * The throwing exit of a trampoline: the exception is already set on the isolate (one count); it is also written into out without transferring ownership (`lithrt_isolate_exception` only reads),
 * per the Trampoline contract (lith-runtime reflection/tests.rs): with STATUS_EXCEPTION, out is the exception value, which lithrt_reflect_set passes
 * to `set_exception` (same value, count unchanged); callers of get / call take it from the isolate.
 */
function trampolineExc(unit: UnitBuilder): string[] {
  return ["exc:", `  %e = call ${unit.codec.word} ${unit.useRt("lithrt_isolate_exception")}(ptr %iso)`, `  store ${unit.codec.word} %e, ptr %out, align ${unit.codec.align}`, `  ret i32 ${STATUS_EXCEPTION}`];
}

/** Common tail of trampolines: `%r` is the i64 result (VAL_EXCEPTION means the exception is set on the isolate); on success write out (not when `store` is false). */
function trampolineTail(unit: UnitBuilder, store: boolean): string[] {
  return [
    `  %bad = icmp eq ${unit.codec.word} %r, ${unit.codec.exception}`,
    "  br i1 %bad, label %exc, label %ok",
    "ok:",
    ...(store ? [`  store ${unit.codec.word} %r, ptr %out, align ${unit.codec.align}`] : []),
    "  ret i32 0",
    ...trampolineExc(unit),
  ];
}

/** The single argument `%v` of write trampolines: undefined when argc is 0 (as JS `Reflect.set` with a missing value). */
const firstArg = (unit: UnitBuilder): string[] => [
  "  %has = icmp ugt i32 %argc, 0",
  "  br i1 %has, label %arg, label %noarg",
  "arg:",
  `  %a0 = load ${unit.codec.word}, ptr %args, align ${unit.codec.align}`,
  "  br label %body",
  "noarg:",
  "  br label %body",
  "body:",
  `  %v = phi ${unit.codec.word} [ %a0, %arg ], [ ${unit.codec.undef}, %noarg ]`,
];

function defineTrampoline(unit: UnitBuilder, name: string, body: () => readonly string[]): string {
  if (!unit.isDefined(name)) {
    unit.define(name, { ret: "i32", params: ["ptr %iso", `${unit.codec.word} %recv`, "ptr %args", "i32 %argc", "ptr %out"], linkage: "hidden" }, ["entry:", ...body(), "}"].join("\n"));
  }
  return name;
}

/** Calls a method (instance or static): the closure adapter entry, this_val and clo are both the receiver. */
function callTrampoline(unit: UnitBuilder, def: string): string {
  return defineTrampoline(unit, sym.reflectTrampoline(def), () => {
    const thunk = unit.useExternFn(sym.cthunk(def, "default"), unit.codec.word, ["ptr", "ptr", unit.codec.word, "ptr", "i32"]);
    return [`  %clo = inttoptr ${unit.codec.word} %recv to ptr`, `  %r = call ${unit.codec.word} ${thunk}(ptr %iso, ptr %clo, ${unit.codec.word} %recv, ptr %args, i32 %argc)`, ...trampolineTail(unit, true)];
  });
}

/** Instance accessor: its method adapter entry (getter `(iso, self)`, setter `(iso, self, v)`). */
function accessorTrampoline(unit: UnitBuilder, def: string, setter: boolean): string {
  return defineTrampoline(unit, sym.reflectTrampoline(def), () => {
    if (!setter) return [`  %r = call ${unit.codec.word} ${unit.useExternFn(sym.mthunk(def), unit.codec.word, ["ptr", unit.codec.word])}(ptr %iso, ${unit.codec.word} %recv)`, ...trampolineTail(unit, true)];
    return [...firstArg(unit), `  %r = call ${unit.codec.word} ${unit.useExternFn(sym.mthunk(def), unit.codec.word, ["ptr", unit.codec.word, unit.codec.word])}(ptr %iso, ${unit.codec.word} %recv, ${unit.codec.word} %v)`, ...trampolineTail(unit, false)];
  });
}

/** Read / write by name: the property tables (a read giving VAL_EXCEPTION or a write giving non-zero means the exception is set). */
function propTrampoline(unit: UnitBuilder, kind: "get" | "set", prop: string, needProp: NeedProp): string {
  needProp(kind, prop);
  return defineTrampoline(unit, sym.reflectProp(kind, prop), () => {
    const table = sym.prop(kind, prop);
    if (kind === "get") return [`  %r = call ${unit.codec.word} ${unit.useExternFn(table, unit.codec.word, ["ptr", unit.codec.word])}(ptr %iso, ${unit.codec.word} %recv)`, ...trampolineTail(unit, true)];
    return [
      ...firstArg(unit),
      `  %s = call i32 ${unit.useExternFn(table, "i32", ["ptr", unit.codec.word, unit.codec.word])}(ptr %iso, ${unit.codec.word} %recv, ${unit.codec.word} %v)`,
      "  %bad = icmp ne i32 %s, 0",
      "  br i1 %bad, label %exc, label %ok",
      "ok:",
      "  ret i32 0",
      ...trampolineExc(unit),
    ];
  });
}

/**
 * Reflect members of a class instance row (result of `reflectMembers`): members with `@reflect` get MEMBER_REFLECT and MethodInfo (trampolines defined into `unit`,
 * MethodInfo into `defs`); methods also get a MEMBER_GETTER row (the method value).
 */
export function reflectInstanceMembers(
  unit: UnitBuilder, view: ProgramView, defs: string[], members: readonly ReflectMember[], rowIndex: number, needProp: NeedProp,
): ReflectMember[] {
  const out: ReflectMember[] = [];
  const info = (trampoline: string): string => methodInfo(defs, `m${rowIndex}.${out.length}`, llGlobal(trampoline));
  for (const m of members) {
    const decl = m.defKey === undefined ? undefined : view.decl(m.defKey);
    if (decl === undefined || (decl.flags & DECL_FLAG_REFLECT) === 0) {
      out.push(m);
      continue;
    }
    const def = m.defKey!;
    const flags = m.flags | MEMBER_REFLECT;
    if ((m.flags & MEMBER_GETTER) !== 0) out.push({ ...m, flags, methodInfo: info(accessorTrampoline(unit, def, false)) });
    else if ((m.flags & MEMBER_SETTER) !== 0) out.push({ ...m, flags, methodInfo: info(accessorTrampoline(unit, def, true)) });
    else if ((m.flags & MEMBER_METHOD) !== 0) {
      out.push({ ...m, flags, methodInfo: info(callTrampoline(unit, def)) });
      out.push({ name: m.name, slot: 0, flags: MEMBER_GETTER | MEMBER_REFLECT, methodInfo: info(propTrampoline(unit, "get", m.name, needProp)) });
    } else {
      // The data row owns writability. Reflection adds the write trampoline.
      out.push({ ...m, flags, methodInfo: info(propTrampoline(unit, "set", m.name, needProp)) });
    }
  }
  return out;
}
