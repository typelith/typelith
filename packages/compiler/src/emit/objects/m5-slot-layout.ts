// MIR numbers logical fields, including inherited fields. At M5 only, a
// fixed-width scalar can span several consecutive, untraced target words.
import { classSlotReps } from "../../mir/ir/object-layout.ts";
import { classIndexOf, type ClassView, type ProgramView } from "../../mir/ir/program-view.ts";
import { REP_I64, REP_NONE } from "../../mir/ir/ops.ts";
import type { ValueCodec } from "../ir/m5-value-codec.ts";

export function slotWords(codec: ValueCodec, rep: number): number {
  return codec.narrow && rep === REP_I64 ? 2 : 1;
}

export function slotLayout(codec: ValueCodec, reps: readonly number[]) {
  const offsets: number[] = [];
  const words: number[] = [];
  for (const rep of reps) {
    offsets.push(words.length);
    words.push(rep);
    for (let i = 1; i < slotWords(codec, rep); i++) words.push(REP_NONE);
  }
  return { offsets, words };
}

export function classLayout(view: ProgramView, cls: ClassView, codec: ValueCodec) {
  const reps = classSlotReps(view, cls);
  const { offsets, words } = slotLayout(codec, reps);
  if (reps.length === words.length) return { cls, words };
  const fields = cls.fields.map(f => ({ ...f, slot: offsets[f.slot]! }));
  return { cls: { ...cls, fields, index: classIndexOf(fields, cls.methods, cls.accessors) }, words };
}
