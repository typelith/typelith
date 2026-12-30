import { OBJECT_FIRST_FIELD } from "../../emit/ir/m5-abi.gen.ts";
import { isInternalKey } from "../../hir/ids.ts";
import { REP_BOOL, REP_F64, REP_I32, REP_I64, REP_U32, REP_VALUE } from "./ops.ts";
import type { ClassView, ProgramView } from "./program-view.ts";
import { allowsUndefined } from "../../fe/structure.ts";
import { guardAtomsOf } from "../analysis/type-guards.gen.ts";
import { guardCtxOf, repOfType } from "./type-class.ts";

/** Object ABI: slot zero is the traced extension Value; fields start at AbiSpec.lean's OBJECT_FIRST_FIELD. */
export function objectFieldSlot(ordinal: number): number {
  return ordinal + OBJECT_FIRST_FIELD;
}

/**
 * An overridden field has one storage representation across the hierarchy. A hidden (`#`) integer field
 * keeps its machine representation: only its class's own field.get / field.set reach it (never reflection or a by-name table), so a
 * read is the integer itself instead of a checked unbox.
 */
export function fieldStorageRep(
  view: ProgramView, field: { readonly type: number; readonly mixed: boolean; readonly mayBeUninitialized: boolean; readonly inherited?: unknown; readonly hidden?: boolean },
): number {
  // a field with a built-in Error default is absent while its slot holds VAL_HOLE: a Value slot whatever its declared type
  if (field.mixed || field.mayBeUninitialized || field.inherited !== undefined) return REP_VALUE;
  const rep = repOfType(view.types, field.type);
  if ((rep === REP_I32 || rep === REP_U32 || rep === REP_I64) && field.hidden === true) return rep;
  return rep === REP_F64 || rep === REP_BOOL ? rep : REP_VALUE;
}

/** The storage representation of every slot of an instance of `cls` (TypeInfo.slot_kinds): slot 0 is the ext Value. */
export function classSlotReps(view: ProgramView, cls: ClassView): number[] {
  const reps = new Array<number>(cls.fields.reduce((m, f) => Math.max(m, f.slot + 1), objectFieldSlot(0))).fill(REP_VALUE);
  for (const f of cls.fields) reps[f.slot] = fieldStorageRep(view, f);
  return reps;
}

/**
 * No key of a program finds the field: a `#x`, a capture of a literal class or an internal member of the library. Compiled code reaches it by
 * its slot, `delete` cannot take it away and Object.freeze leaves it writable.
 */
export const isUnreachableByName = (field: { readonly name: string; readonly hidden: boolean }): boolean => field.hidden || isInternalKey(field.name);

/**
 * Whether `delete` may remove the field, so that its slot may hold VAL_HOLE (absent). A visible Value-storage
 * field with a built-in Error default (absent from construction), whose type admits undefined (TS deletes
 * only optional / undefined-admitting properties; after a delete the property reads undefined) or whose slot is shared by
 * an override (`mixed`: any declaration may allow it). A required `T | null` field is not deletable: a read
 * of undefined would leave its declared type. Reads of a deletable field look for VAL_HOLE and then read the object's ext
 * table (the key may have been written again); its writes put a re-added key into ext. Every other field is
 * MEMBER_NON_CONFIGURABLE in TypeInfo.members: the runtime never deletes it (`delete` throws TypeError, as strict mode does
 * for a non-configurable property; Reflect.deleteProperty returns false).
 */
export function fieldDeletable(view: ProgramView, field: Parameters<typeof fieldStorageRep>[1] & { readonly name: string; readonly hidden: boolean }): boolean {
  if (isUnreachableByName(field) || fieldStorageRep(view, field) !== REP_VALUE) return false;
  return field.mixed || field.inherited !== undefined || allowsUndefined(view.types, field.type, true, id => {
    const atoms = guardAtomsOf(guardCtxOf(view.types), [], id);
    return atoms.errors.length > 0 || atoms.flags.includes("undef") || atoms.flags.includes("any");
  });
}

/** Field `name` of class `cls` is a #private or an internal one, which Object.freeze leaves writable. */
export function hiddenField(view: ProgramView, cls: string, name: string): boolean {
  return view.classInfo(cls)?.fields.some((x) => x.name === name && isUnreachableByName(x)) === true;
}

/** The deletable field `name` of class `cls` (fieldDeletable), undefined when it is not one. */
export function deletableField(view: ProgramView, cls: string, name: string): { readonly slot: number } | undefined {
  const f = view.classInfo(cls)?.fields.find((x) => x.name === name && !x.hidden);
  return f !== undefined && fieldDeletable(view, f) ? f : undefined;
}
