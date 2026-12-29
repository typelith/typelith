import { encodeRule, type InputFilter } from '../../text-input/filters.js';
import { readEdit, readSurface, stringAt, type SurfaceBatch } from "./edit-segment.js";
import { EditEventsReader } from "./edit-events.gen.js";
import { UiEventsReader, UiEventFlags } from "./ui-events.gen.js";
import { EditKind, OperationKind, SemanticsKind, UI_COMMIT_HEADER_BYTES, writeUiCommit } from "./ui-commit.gen.js";
import { PRESENTED_PAGE_ROWS, PresentedReader, type PresentedControl, type PresentedNodes } from "./presented.gen.js";
import type { EditBatch } from "../../text-input/index.js";
import type { LapisCompositor } from "lith:native:lapis";

const SLOT_BASE = 16_777_216;
/** Numbers per polled event record: [kind, target, frame, sequence, a, b, pressure, radius, buttons, modifiers, pointer, device]. */
export const EVENT_RECORD = 12;
export function slotOf(h: number): number { return h % SLOT_BASE; }
function generation(h: number): number { return Math.floor(h / SLOT_BASE); }

// Keep all reinterpretation local. Shared words are accessed exclusively by Atomics.
export class Segments {
  private readonly host: LapisCompositor;
  private readonly bits = new Uint32Array(2);
  private readonly double = new Float64Array(this.bits.buffer);
  private ui: SharedArrayBuffer | undefined;
  private events: Uint32Array | undefined;
  private presented: PresentedReader | undefined;
  private readonly row: PresentedNodes = { id: 0, flags: 0, x: 0, y: 0, width: 0, height: 0, scaleX: 0, scaleY: 0, opacity: 0, scrollX: 0, scrollY: 0, reserved: 0 };
  private readonly scene: PresentedControl = { sceneSequenceLow: 0, sceneSequenceHigh: 0 };
  private pages = new Map<number, Uint32Array>();
  private tx = 0;
  private chunk = 0;
  private readonly handleIndices = new Map<number, number>();
  private handles: number[] = [];
  private rows: number[] = [];
  private styles: number[] = [];
  private accessibility: number[] = [];
  private edits: number[] = [];
  private leases: number[] = [];
  private palettes: number[] = [];
  private paletteValues: number[] = [];
  /** Strings of the transaction so far; `offsets` and `bytes` hold this packet's. */
  private strings = 0;
  private offsets = [0];
  /** The parent each insert that is not applied yet gives its child. */
  private readonly parents = new Map<number, number>();
  private readonly bytes = new Uint8Array(65536);
  private byteCount = 0;
  private byte(value: number): void { this.bytes[this.byteCount++] = value; }
  appliedSceneSeq = 0;

  private readonly buffered: () => void;
  /** `buffered` runs on every write this packet buffers (a parked frame loop asks T0 for a frame). */
  constructor(host: LapisCompositor, buffered: () => void) { this.host = host; this.buffered = buffered; }

  private handle(h: number): number {
    if (h === 0) return 0xffffffff;
    if (!Number.isSafeInteger(h) || h <= SLOT_BASE || slotOf(h) === 0) throw new Error("lapis: invalid handle");
    const existing = this.handleIndices.get(h);
    if (existing !== undefined) return existing;
    const index = this.handles.length / 2;
    this.handleIndices.set(h, index);
    this.handles.push(slotOf(h), generation(h));
    return index;
  }
  /** What the packet has left for string bytes. */
  private free(): number {
    const words = this.handles.length + this.rows.length + this.styles.length + this.accessibility.length +
      this.edits.length + this.leases.length + this.palettes.length + 2 * this.paletteValues.length + this.offsets.length;
    // + 72: up to 7 alignment bytes after each of the nine sections
    return 65536 - (UI_COMMIT_HEADER_BYTES + 72 + words * 4 + this.byteCount);
  }
  private room(extra: number): void {
    this.buffered();
    if (extra > this.free()) this.send(false);
  }
  insert(parent: number, child: number, before: number): void {
    this.room(40);
    this.rows.push(OperationKind.Insert, this.handle(parent), this.handle(child), this.handle(before));
    this.parents.set(child, parent);
  }
  mask(h: number, mask: number): void {
    this.room(24);
    this.rows.push(OperationKind.EventMask, this.handle(h), mask, 0);
  }
  style(h: number, prop: number, mode: number, value: number): void {
    this.room(40);
    this.double[0] = value;
    this.rows.push(OperationKind.Style, this.handle(h), this.styles.length / 4, 0);
    this.styles.push(prop, mode, this.bits[0]!, this.bits[1]!);
  }
  // Encode WTF-8 directly, preserving unpaired UTF-16 code units. Returns the string's index in the transaction. A string
  // that fills the packet continues in the next one (`open`), so take packet-local indices (handle()) after this.
  private string(s: string): number {
    this.room(8);
    const index = this.strings++;
    let limit = this.byteCount + this.free() - 8; // the string's end offset, one more character
    for (let i = 0; i < s.length; i++) {
      if (this.byteCount > limit) {
        this.offsets.push(this.byteCount);
        this.send(false, true);
        limit = this.byteCount + this.free() - 8;
      }
      let c = s.charCodeAt(i);
      if (c >= 55296 && c < 56320 && i + 1 < s.length) {
        const d = s.charCodeAt(i + 1);
        if (d >= 56320 && d < 57344) { c = 65536 + (c - 55296) * 1024 + d - 56320; i++; }
      }
      if (c < 128) this.byte(c);
      else {
        if (c < 2048) this.byte(192 + (c >> 6));
        else {
          if (c < 65536) this.byte(224 + (c >> 12));
          else { this.byte(240 + (c >> 18)); this.byte(128 + ((c >> 12) & 63)); }
          this.byte(128 + ((c >> 6) & 63));
        }
        this.byte(128 + (c & 63));
      }
    }
    this.offsets.push(this.byteCount);
    return index;
  }
  text(h: number, s: string): void {
    const content = this.string(s);
    this.room(24);
    this.rows.push(OperationKind.Text, this.handle(h), content, 0);
  }
  private editRow(kind: EditKind, target: number, flags: number, key: number, value: number,
      base = 0, anchor = 0, head = 0, start = 0, end = 0): void {
    for (const n of [target, base, anchor, head, start, end]) {
      this.double[0] = n;
      this.edits.push(this.bits[0]!, this.bits[1]!);
    }
    this.edits.push(kind, flags, key, value);
  }
  queueEdit(kind: EditKind, target: number, flags = 0, base = 0, anchor = 0, head = 0,
      start = 0, end = 0, key = "", value = ""): void {
    const name = key ? this.string(key) : 0xffffffff, payload = value ? this.string(value) : 0xffffffff;
    this.room(64);
    this.editRow(kind, target, flags, name, payload, base, anchor, head, start, end);
  }
  edit(kind: EditKind, target = 0, flags = 0, base = 0, anchor = 0, head = 0,
      start = 0, end = 0, key = "", value = ""): { values: number[]; text: string } {
    this.events ??= new Uint32Array(this.host.eventBuffer(false));
    this.queueEdit(kind, target, flags, base, anchor, head, start, end, key, value);
    const values: number[] = [];
    let text = "";
    if (this.send(true)) this.readPacket(p => {
      for (let i = 0; i < p.results.length; i++) values.push(p.results[i]!);
      if (p.strings.count) text = stringAt(p, 0);
    });
    return { values, text };
  }
  configure(node: number, multiline: boolean, secure: boolean, readOnly: boolean,
      numeric: boolean, filters: readonly InputFilter[], max: number | undefined): void {
    this.flushMutations();
    const flags = (multiline ? 1 : 0) + (secure ? 2 : 0) + (readOnly ? 4 : 0) + (numeric ? 8 : 0);
    for (const filter of filters) {
      const rule = this.string(encodeRule(filter));
      this.room(72);
      this.editRow(EditKind.Filter, node, 0, rule, 0);
    }
    this.room(72);
    this.editRow(EditKind.FilterRules, node, flags, 0xffffffff, max ?? 0xffffffff);
    this.flushMutations();
  }
  traits(node: number, pairs: string[]): void {
    this.flushMutations();
    this.editRow(EditKind.KeyboardTraits, node, 0, 0, 0);
    for (let i = 0; i < pairs.length; i += 2) {
      const name = this.string(pairs[i]!), value = this.string(pairs[i+1]!);
      this.room(72);
      this.editRow(EditKind.Attribute, node, 0, name, value);
    }
    this.flushMutations();
  }
  beginSemantics(root: number, focus: number, full: boolean, removed: readonly number[]): void {
    this.flushMutations();
    this.semantic(SemanticsKind.Begin, root, full ? 1 : 0);
    if (focus !== 0) this.semantic(SemanticsKind.Focus, focus);
    for (const id of removed) this.semantic(SemanticsKind.Removed, id);
  }
  /** One row of the batch: `value` is a node handle, a number, a code or bits, `auxiliary` a string (SemanticsKind). */
  semantic(kind: SemanticsKind, value: number, auxiliary = 0): void {
    this.room(16);
    this.double[0] = value;
    this.accessibility.push(kind, auxiliary, this.bits[0]!, this.bits[1]!);
  }
  /** Start a record; the rows that follow are its fields. */
  record(id: number, role: string): void {
    this.semantic(SemanticsKind.Record, id, this.string(role));
  }
  semanticText(kind: SemanticsKind, s: string): void { this.semantic(kind, 0, this.string(s)); }
  /** An exiting node's phase ticket (0 revokes it); `pop` captures its layout box. Applied in program order. */
  exitLease(node: number, ticket: number, pop: boolean): void {
    this.flushMutations();
    this.leases.push(this.handle(node), ticket, pop ? 1 : 0, 0);
    this.send(true);
  }
  /** A node's scoped palette rows (empty clears it). Applied in program order. */
  palette(node: number, rows: readonly number[]): void {
    this.flushMutations();
    this.room(16 + rows.length * 8);
    this.palettes.push(this.handle(node), this.paletteValues.length, rows.length, 0);
    for (const v of rows) this.paletteValues.push(v);
    this.send(true);
  }
  flushMutations(): void {
    if (this.rows.length || this.edits.length || this.accessibility.length || this.leases.length || this.palettes.length) this.send(true);
  }
  /** Before a call about `node` alone: what waits for other nodes may go on waiting. */
  flushFor(node: number): void {
    if (this.chunk !== 0 || this.handleIndices.has(node) || this.edits.length || this.accessibility.length || this.leases.length || this.palettes.length) this.flushMutations();
  }
  parentOf(node: number): number { return this.parents.get(node) ?? this.host.parent(node); }
  private send(last: boolean, open = false): boolean {
    const buffer = this.ui ??= this.host.uiCommitBuffer();
    writeUiCommit(buffer, {
      transaction: this.tx, chunk: this.chunk, last: last ? 1 : 0, open: open ? 1 : 0, handles: this.handles, operations: this.rows,
      styles: this.styles, semantics: this.accessibility, editCommands: this.edits,
      strings: { ends: this.offsets, bytes: this.bytes }, exitLeases: this.leases, palettes: this.palettes,
      paletteValues: new Float64Array(this.paletteValues),
    });
    this.handles.length = this.rows.length = this.styles.length = this.accessibility.length = this.edits.length = 0;
    this.leases.length = this.palettes.length = this.paletteValues.length = 0;
    this.handleIndices.clear();
    this.offsets.length = 1;
    this.bytes.fill(0, 0, this.byteCount);
    this.byteCount = 0;
    const id = this.tx, index = this.chunk, strings = this.strings;
    this.tx = (id + 1) % 4294967296;
    this.chunk = this.strings = 0;
    const reply = this.host.flushChunk(id, index, last);
    if (!last) { this.tx = id; this.chunk = index + 1; this.strings = strings; }
    else this.parents.clear();
    return reply;
  }
  private readPacket(read: (packet: EditEventsReader) => void): void {
    const frame = this.events!;
    if (Atomics.compareExchange(frame, 0, 2, 3) !== 2) throw new Error("lapis: missing edit frame");
    try {
      if (!(new UiEventsReader(frame.buffer).flags & UiEventFlags.HasEditEvents)) return;
      const slot = new Uint32Array(this.host.eventBuffer(true));
      if (Atomics.compareExchange(slot, 0, 2, 3) !== 2) throw new Error("lapis: missing edit packet");
      try { read(new EditEventsReader(slot.buffer)); }
      finally {
        const stop = Math.min(slot.length, 16 + Math.ceil(Atomics.load(slot, 23) / 4));
        for (let i = 16; i < stop; i++) Atomics.store(slot, i, 0);
        Atomics.store(slot, 0, 0);
      }
    } finally { Atomics.store(frame, 0, 0); }
  }
  pollEdit(): EditBatch | null {
    this.flushMutations();
    this.events ??= new Uint32Array(this.host.eventBuffer(false));
    let result: EditBatch | null = null;
    if (this.host.pollEventSegment(0)) this.readPacket(p => { result = readEdit(p); });
    return result;
  }
  pollSurface(sid: number): SurfaceBatch | null {
    this.flushMutations();
    this.events ??= new Uint32Array(this.host.eventBuffer(false));
    let result: SurfaceBatch | null = null;
    if (this.host.pollEventSegment(sid)) this.readPacket(p => { result = readSurface(p); });
    return result;
  }
  poll(out: Float64Array): number {
    const u = this.events ??= new Uint32Array(this.host.eventBuffer(false));
    const n = this.host.pollEventSegment(-1);
    if (!n) return 0;
    if (Atomics.compareExchange(u, 0, 2, 3) !== 2) throw new Error("lapis: event segment unavailable");
    try {
      const events = new UiEventsReader(u.buffer).events;
      if (events.length !== n || n * EVENT_RECORD > out.length) throw new Error("lapis: invalid event segment");
      for (let i = 0; i < n; i++) {
        const at = i * EVENT_RECORD;
        out[at] = events.kind(i);
        out[at+1] = events.target(i);
        out[at+2] = events.frame(i);
        out[at+3] = events.sequence(i);
        out[at+4] = events.a(i);
        out[at+5] = events.b(i);
        // The pointer sample of a contact row, the pointer of a gesture row
        out[at+6] = events.pressure(i);
        out[at+7] = events.radius(i);
        out[at+8] = events.buttons(i);
        out[at+9] = events.modifiers(i);
        out[at+10] = events.pointer(i);
        out[at+11] = events.device(i);
      }
    } finally { Atomics.store(u, 0, 0); }
    return n;
  }
  readPresented(id: number, out: Float64Array): boolean {
    const slot = slotOf(id);
    if (slot <= 0 || !this.host.running()) return false;
    const reader = this.presented ??= new PresentedReader(this.host.presentedControl());
    const index = Math.floor(slot / PRESENTED_PAGE_ROWS);
    let page = this.pages.get(index);
    if (!page) {
      page = new Uint32Array(this.host.presentedPage(false, index));
      this.pages.set(index, page);
    }
    const r = this.row, c = this.scene;
    // The compositor thread is writing a frame: the host keeps the frame before it.
    if (!reader.readNodes(page, slot % PRESENTED_PAGE_ROWS, r, c)) return this.host.readPresented(id, out);
    out[0] = r.flags; out[1] = r.x; out[2] = r.y; out[3] = r.width; out[4] = r.height;
    out[5] = r.scaleX; out[6] = r.scaleY; out[7] = r.opacity; out[8] = r.scrollX; out[9] = r.scrollY;
    this.appliedSceneSeq = c.sceneSequenceLow + 4294967296 * c.sceneSequenceHigh;
    return id === r.id + 4294967296 * r.reserved;
  }

}
