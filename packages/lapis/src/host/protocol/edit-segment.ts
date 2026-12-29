import { INPUT_TYPES, type EditAck, type EditBatch, type EditOp } from "../../text-input/index.js";
import type { EditEventsReader } from "./edit-events.gen.js";

export type LeafId = number;
export type AtomId = number;
export interface Point { leaf: LeafId; offset: number }
export type SurfaceSelection = { anchor: Point; head: Point } | { node: LeafId | AtomId };
export interface TransferItem { mime: string; data: string }
export type Intent = { seq?: number } & (
  | { kind: "beforeinput"; inputType: string; data?: string; range?: [Point, Point] }
  | { kind: "key"; key: string; code: string; mods: number }
  | { kind: "drop" | "paste"; items: TransferItem[] });
export interface SurfaceBatch {
  rev: number;
  mutations: { seq?: number; leaf: LeafId; from: number; to: number; insert: string; composition: number }[];
  selection: SurfaceSelection;
  composing: { leaf: LeafId; from: number; to: number } | null;
  intents: Intent[];
}

// The SAB pool checks offsets. Decode WTF-8 without replacing isolated surrogates.
export function stringAt(packet: EditEventsReader, index: number): string {
  const bytes = packet.strings.item(index);
  let text = "";
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i++]!;
    const n = lead < 128 ? 0 : lead < 224 ? 1 : lead < 240 ? 2 : 3;
    let cp = lead & (127 >> n);
    if (i + n > bytes.length || (lead >= 128 && lead < 194) || lead > 244) throw new Error("lapis: invalid edit text");
    for (let k = 0; k < n; k++) {
      const next = bytes[i++]!;
      if (next < 128 || next >= 192) throw new Error("lapis: invalid continuation");
      cp = cp * 64 + next - 128;
    }
    if (cp < 65536) text += String.fromCharCode(cp);
    else text += String.fromCharCode(55296 + Math.floor((cp-65536)/1024), 56320 + cp%1024);
  }
  return text;
}

function offset(value: number): number { return value === 0xffffffff ? -1 : value; }

export function readEdit(packet: EditEventsReader): EditBatch {
  const b = packet.batches, a = packet.acknowledgments, m = packet.mutations;
  const acks: EditAck[] = [], ops: EditOp[] = [];
  for (let i = 0; i < a.length; i++) acks.push({baseRev: a.baseRev(i), status: a.status(i), rev: a.rev(i)});
  for (let i = 0; i < m.length; i++) ops.push({
    rev: m.rev(i), start: m.start(i), end: m.end(i), origin: m.origin(i), inputType: INPUT_TYPES[m.inputType(i)] ?? "",
    comp: m.composition(i), anchor: m.anchor(i), focus: m.focus(i), markedStart: offset(m.markedStart(i)),
    markedEnd: offset(m.markedEnd(i)), text: stringAt(packet, m.text(i)),
  });
  return {sid: b.sid(0), fromRev: b.fromRev(0), toRev: b.toRev(0), anchor: b.start(0), focus: b.end(0),
    markedStart: offset(b.markedStart(0)), markedEnd: offset(b.markedEnd(0)), ops, acks};
}

export function readSurface(packet: EditEventsReader): SurfaceBatch {
  const b = packet.batches, m = packet.mutations, r = packet.intents, t = packet.transfers;
  const batch: SurfaceBatch = {rev: b.toRev(0), mutations: [], intents: [],
    selection: b.head(0) ? {anchor: {leaf:b.anchor(0), offset:b.start(0)}, head:{leaf:b.head(0), offset:b.end(0)}} : {node:b.anchor(0)},
    composing: b.composing(0) ? {leaf:b.composing(0), from:b.markedStart(0), to:b.markedEnd(0)} : null};
  for (let i = 0; i < m.length; i++) batch.mutations.push({seq:m.seq(i), leaf:m.leaf(i), from:m.start(i),
    to:m.end(i), insert:stringAt(packet,m.text(i)), composition:m.composition(i)});
  let item = 0;
  for (let i = 0; i < r.length; i++) {
    const seq = r.seq(i);
    if (r.kind(i) === 0) {
      batch.intents.push({seq, kind:"key", key:stringAt(packet,r.name(i)), code:stringAt(packet,r.data(i)), mods:r.mods(i)});
    } else if (r.kind(i) === 1) {
      const intent: Intent = {seq, kind:"beforeinput", inputType:stringAt(packet,r.name(i))};
      if (r.data(i) !== 0xffffffff) intent.data = stringAt(packet,r.data(i));
      if (r.anchor(i)) intent.range = [{leaf:r.anchor(i),offset:r.start(i)},{leaf:r.head(i),offset:r.end(i)}];
      batch.intents.push(intent);
    } else {
      const items: TransferItem[] = [];
      for (let j = 0; j < r.items(i); j++, item++) items.push({mime:stringAt(packet,t.mime(item)),data:stringAt(packet,t.data(item))});
      batch.intents.push({seq,kind:r.kind(i) === 2 ? "paste" : "drop",items});
    }
  }
  return batch;
}
