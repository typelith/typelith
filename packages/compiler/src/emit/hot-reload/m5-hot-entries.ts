import type { CodeGen } from "../functions/m5-codegen.ts";
import type { UnitBuilder } from "../ir/m5-unit.ts";

// Dev executor symbols, published by the hot root only.
export const layoutEntries = {
  lith_hot_field: ["Value", "ptr", "ptr", "i32", "ptr", "i32", "i32", "Value"],
  lith_hot_register: ["i32", "ptr", "ptr", "i32", "ptr", "i32", "ptr", "i32"],
  lith_hot_preorder: ["i32", "ptr", "i32"],
  lith_hot_instanceof: ["i1", "ptr", "Value", "i32", "i32"],
} as const;

export function layoutEntry(unit: UnitBuilder, name: keyof typeof layoutEntries): string {
  const [result, ...args] = layoutEntries[name];
  const physical = (type: string) => type === "Value" ? unit.codec.word : type;
  return unit.useExternFn(name, physical(result), args.map(physical));
}

// Only statement and exception polls may service owner-thread requests. Entry, exit and console
// observation must neither trigger a managed collection nor call user code.
export const inspectEntries = {
  lith_inspect_push: ["ptr", "Value", "i32", "Value", "Value", "Value", "Value", "i32", "i32", "i32", "i32"],
  lith_inspect_gate: [],
  lith_inspect_poll: ["ptr", "i32", "i32", "i32", "ptr", "i32"],
  lith_inspect_exception: ["ptr", "i32"],
  lith_inspect_resume: ["ptr", "i32"],
  lith_inspect_pop: ["ptr", "i32"],
  lith_inspect_console: ["ptr", "i32", "Value"],
} as const;

export function inspectEntry(unit: UnitBuilder, name: keyof typeof inspectEntries): string {
  return unit.useExternFn(name, name === "lith_inspect_gate" ? "ptr" : "void", inspectEntries[name].map(type => type === "Value" ? unit.codec.word : type));
}

// Keep the static read on the resident branch. No out-of-image id is
// substituted with a builtin id, even transiently.
export function metadataWord(cg: CodeGen, tid: string, resident: string, lookup: string,
    read: (index: string) => string): string {
  const base = cg.newLabel("resident"), miss = cg.newLabel("dynamic"), done = cg.newLabel("metadata");
  cg.enterIf(resident, base, miss);
  const word = read(tid);
  cg.line(`br label %${done}`);
  cg.startLabel(miss);
  const dynamic = cg.tmp(), merged = cg.tmp();
  cg.line(`${dynamic} = call i32 ${lookup}(ptr ${cg.heap()}, i32 ${tid})`);
  cg.continueAt(done);
  cg.line(`${merged} = phi i32 [ ${word}, %${base} ], [ ${dynamic}, %${miss} ]`);
  return merged;
}
