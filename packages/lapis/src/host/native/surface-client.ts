import { EditKind as K, OpenKind } from "../protocol/ui-commit.gen.js";
import { getNativeSession } from "./native.js";
import type { SessionTransport } from "../../text-input/index.js";
import type { SurfaceSelection } from "../protocol/edit-segment.js";

/** One session handle. A field uses the same commands with a single implicit leaf. */
export class EditSessionClient implements SessionTransport {
  sid = 0;
  readonly field: boolean;
  constructor(readonly root: number, private readonly kind: OpenKind) { this.field = kind === OpenKind.Field; }
  get channel() { return getNativeSession().segments; }
  open(): number {
    if (!this.sid) this.sid = this.channel.edit(K.Open, this.root, this.kind).values[0] ?? 0;
    return this.sid;
  }
  close(): void {
    if (this.sid) this.channel.edit(K.Close, this.field ? this.root : this.sid, +this.field);
    this.sid = 0;
  }
  focus(active: boolean): void { this.channel.edit(K.Focus, this.sid, +active); }
  key(key: string, mods: number, code = ""): boolean {
    return !!this.channel.edit(K.Key, this.sid, +this.field, 0, mods, 0, 0, 0, key, code).values[0];
  }
  ime(op: number, text: string, a: number, b: number, c: number, d: number): void {
    this.channel.edit(K.Ime, this.sid, +this.field, op, a, b, c, d, "", text);
  }
  pointer(kind: number, x: number, y: number, detail: number, extend: boolean, rev = 0): boolean {
    return !!this.channel.edit(K.Pointer, this.root, +this.field + 2 * +extend,
      this.field ? rev : this.sid, x, y, detail, kind).values[0];
  }
  appearance(caret: number, selection: number, width: number, inactive = selection, readOnly = false, hint = false): void {
    this.channel.queueEdit(K.Appearance, this.root, this.field ? (readOnly ? 2 : 1) : hint ? 4 : 0,
      this.sid, caret, selection, inactive, width);
  }
  commit(base: number): boolean {
    return !!this.channel.edit(K.Commit, this.sid, 0, base, this.root).values[0];
  }
  select(base: number, sel: SurfaceSelection): boolean {
    const r = "node" in sel ? this.channel.edit(K.Select, this.sid, 0, base, sel.node)
      : this.channel.edit(K.Select, this.sid, 0, base, sel.anchor.leaf, sel.head.leaf, sel.anchor.offset, sel.head.offset);
    return !!r.values[0];
  }
  rewrite(sid: number, base: number, start: number, end: number, value: string, force: boolean): void {
    this.channel.queueEdit(K.Commit, sid, force ? 2 : 1, base, 0, 0, start, end, "", value);
  }
  setSelection(sid: number, base: number, anchor: number, focus: number, origin: number): void {
    this.channel.queueEdit(K.Select, sid, 1, base, anchor, focus, origin);
  }
  ack(sid: number, rev: number): void { this.channel.queueEdit(K.Acknowledge, sid, 0, rev); }
  bind(key: string, mods: number, local: boolean): void {
    this.channel.queueEdit(K.KeyBindings, this.sid, +local, 0, mods, 0, 0, 0, key);
  }
}
