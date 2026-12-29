import { fieldStorageRep } from "../../mir/ir/object-layout.ts";
import { REP_F64 } from "../../mir/ir/ops.ts";
import { classLayout } from "../objects/m5-slot-layout.ts";
import type { ValueCodec } from "./m5-value-codec.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import { fieldNamed, type ClassView, type ProgramView } from "../../mir/ir/program-view.ts";
import type { ClassRow } from "../objects/m5-members.ts";
import type { NativeClasses } from "../runtime/m5-native-app.ts";
import { TYPE_FIRST_GENERATED } from "./m5-abi.gen.ts";
import { NUM_GOFF, NUM_GOFF_TDZ, NUM_PRE, NUM_PRE_END, NUM_SLOT, NUM_TYID, type NumberSymbolRef } from "./m5-unit.ts";

/** Shared class numbering, prepared before release module emission and reused by the program root. */
export function classNumbering(view: ProgramView, nativeClasses: NativeClasses | undefined, codec: ValueCodec, std?: ReadonlySet<string>) {
  // ---- Type numbers and preorder intervals ----
  const logical = view.allClasses().filter(c => view.reachableDefs === undefined || view.reachableDefs.has(c.defKey));
  // Stable partition of the def-key order. Keep descendants contiguous
  // even when a user class extends a std class (instanceof intervals).
  if (std?.size) logical.sort((a, b) => Number(std.has(b.moduleKey)) - Number(std.has(a.moduleKey)));
  const layouts = logical.map(c => classLayout(view, c, codec));
  const classes = layouts.map(layout => layout.cls);
  const rows = new Map<string, ClassRow>();
  // A class bound to a fixed built-in type number (Opaque of `lith:internal:system` -> TYPE_OPAQUE) emits no generated type row: its type number is the built-in one, the preorder interval is allocated as usual
  // and written into the built-in row's preorder, so type checks / instanceof / dispatch tables hold for real opaque objects
  const builtinOf = (cls: ClassView): number | undefined => nativeClasses?.get(cls.defKey)?.builtinTypeId;
  const generated = layouts.filter(({ cls }) => builtinOf(cls) === undefined);
  generated.forEach(({ cls }, k) => rows.set(cls.defKey, { cls, typeId: std === undefined ? TYPE_FIRST_GENERATED + 1 + k : -1, pre: 0, preEnd: 0 }));
  // Classes bound to the same built-in type number (several native modules each have an `opaque` handle class) share one row: one ClassRow object, one preorder interval
  const builtinRows = new Map<number, ClassRow>();
  const sharedLater = new Set<string>();
  for (const cls of classes) {
    const b = builtinOf(cls);
    if (b === undefined) continue;
    const row = builtinRows.get(b);
    if (row !== undefined) {
      rows.set(cls.defKey, row);
      sharedLater.add(cls.defKey);
      continue;
    }
    const fresh = { cls, typeId: b, pre: 0, preEnd: 0 };
    builtinRows.set(b, fresh);
    rows.set(cls.defKey, fresh);
  }
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const cls of classes) {
    if (sharedLater.has(cls.defKey)) continue;
    if (cls.superDef !== undefined && rows.has(cls.superDef)) {
      const list = children.get(cls.superDef) ?? [];
      list.push(cls.defKey);
      children.set(cls.superDef, list);
    } else roots.push(cls.defKey);
  }
  // Preorder numbers start at 1: the preorder of built-in rows (strings, arrays, buffers, ...) and the global row is 0 and must not fall into any class interval (with the first root class at [0, n),
  // `[] instanceof A` and `"s" instanceof A` would be true; `#x in o` is lowered to instanceof by the front end and would be hit too)
  let counter = 1;
  const visit = (key: string): void => {
    const row = rows.get(key)!;
    row.pre = counter++;
    for (const c of children.get(key) ?? []) visit(c);
    row.preEnd = counter;
  };
  for (const r of roots) visit(r);

  return { classes, rows, generated, counter };
}

/** One build owns this numbering; new shape/closure IDs follow deterministic module emission order. */
export class ReleaseNumbering {
  readonly view: ProgramView;
  readonly codec: ValueCodec;
  private readonly classes: ReturnType<typeof classNumbering>;
  private readonly globals = new Map<string, number>(); // detour-ok: single global slot assignment shared by release units and root
  readonly tdz = new Map<string, number>();
  private readonly types = new Map<string, number>();
  // Dense first-use allocation keeps std shapes and closures independent
  // of the number of user classes, and TDZ flags independent of user globals.
  private nextType = TYPE_FIRST_GENERATED + 1;
  private nextSlot = 0;
  readonly numericReads = new Map<string, { slot: number; keys: string[] }>(); // detour-ok: index of equal-offset numeric slots in this frozen layout

  constructor(view: ProgramView, nativeClasses: NativeClasses | undefined, codec: ValueCodec, std: ReadonlySet<string> = new Set<string>()) {
    this.view = view;
    this.codec = codec;
    this.classes = classNumbering(view, nativeClasses, codec, std);
    for (const { cls } of this.classes.generated) {
      // A different optional std helper can change the first use of an
      // error class. Reserve all live std classes before shapes/closures.
      if (std.has(cls.moduleKey)) this.typeId(cls.defKey);
      if (nativeClasses?.has(view.canonical(cls.defKey))) continue;
      for (const field of cls.fields) {
        if (field.hidden || fieldStorageRep(view, field) !== REP_F64) continue;
        const name = field.name;
        if (cls.index.field.get(name) !== field) continue;
        const group = this.numericReads.get(name);
        if (!group) this.numericReads.set(name, { slot: field.slot, keys: [cls.defKey] });
        else if (group.slot === field.slot && group.keys.length < 16) group.keys.push(cls.defKey);
      }
    }
    view.globals().filter(g => view.reachableDefs === undefined || view.reachableDefs.has(g.defKey))
      .forEach(g => this.globals.set(g.defKey, -1));
  }

  typeId(key: string): number {
    const cls = this.classes.rows.get(this.view.canonical(key));
    if (cls !== undefined) {
      if (cls.typeId < 0) cls.typeId = this.nextType++;
      return cls.typeId;
    }
    let id = this.types.get(key);
    if (id === undefined) { id = this.nextType++; this.types.set(key, id); }
    return id;
  }

  private globalSlot(key: string): number | undefined {
    const slot = this.globals.get(key);
    if (slot !== -1) return slot;
    this.globals.set(key, this.nextSlot);
    return this.nextSlot++;
  }

  leafTypeId(key: string): number | undefined {
    const row = this.classes.rows.get(this.view.canonical(key));
    return row !== undefined && row.preEnd === row.pre + 1 ? this.typeId(key) : undefined;
  }

  /** Reflection-only rows still require a slot, after all module references. */
  finishLayout() {
    for (const { cls } of this.classes.generated) this.typeId(cls.defKey);
    for (const key of this.globals.keys()) this.globalSlot(key);
    return { classes: this.classes, globals: this.globals };
  }

  value(ref: NumberSymbolRef): number {
    const key = this.view.canonical(ref.defKey);
    if (ref.kind === NUM_TYID) return this.typeId(ref.defKey);
    if (ref.kind === NUM_GOFF_TDZ) {
      let slot = this.tdz.get(key);
      if (slot === undefined) { slot = this.nextSlot++; this.tdz.set(key, slot); }
      return slot;
    }
    const row = this.classes.rows.get(key);
    const value = ref.kind === NUM_GOFF ? this.globalSlot(key)
      : ref.kind === NUM_PRE ? row?.pre : ref.kind === NUM_PRE_END ? row?.preEnd
      : ref.kind === NUM_SLOT && row !== undefined ? fieldNamed(row.cls, ref.field)?.slot : undefined;
    if (value === undefined) throw new MirIce("numbering", -1, `missing ${ref.kind} for ${ref.defKey}.${ref.field}`);
    return value;
  }
}
