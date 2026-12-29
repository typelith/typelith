// Fixture: the native side of tests/bindgen/demo.json, written by hand against the wire contract of
// runtime/transport.ts (not generated: it checks the emitter's layouts from the other side). A platform backend (
// and the others) is the same shape over a real thunk table.
import * as B from "./gen/runtime/bincode-le.js";
import type { CallbackMode, Invoke, Reply, Transport } from "./gen/runtime/transport.js";

interface Item { readonly name: string; readonly qty: number; readonly tags: string[]; readonly note: string | undefined }
const readItem = (r: B.Reader): Item =>
  ({ name: B.readStr(r), qty: B.readU32(r), tags: B.readArr(r, 8, B.readStr), note: B.readOpt(r, B.readStr) });
const writeItem = (w: B.Writer, v: Item): void => {
  B.writeStr(w, v.name);
  B.writeU32(w, v.qty);
  B.writeArr(w, v.tags, B.writeStr);
  B.writeOpt(w, v.note, B.writeStr);
};
/** Tree depth, read as the wire has it (label, children, next). */
function treeDepth(r: B.Reader): number {
  B.readStr(r);
  const children = B.readArr(r, 17, treeDepth);
  const next = B.readOpt(r, treeDepth);
  return 1 + Math.max(0, next ?? 0, ...children);
}

class Fail extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

class StoreState {
  readonly path: string;
  readonly items = new Map<bigint, Item>();
  next = 1n;
  readonly listeners: bigint[] = [];
  constructor(path: string) { this.path = path; }
}

export class Loopback implements Transport {
  /** Native transitions (call / callAsync / execBatch), and how many of them hopped to the main thread. */
  transitions = 0;
  mainHops = 0;
  readonly released: bigint[] = [];
  private readonly stores = new Map<bigint, StoreState>();
  private nextHandle = 100n;
  private readonly callbacks = new Map<bigint, { readonly mode: CallbackMode; readonly invoke: Invoke }>();
  private nextCallback = 1n;
  private pending: Array<Promise<void>> = [];
  readonly notes: string[] = [];

  call(method: string, request: Uint8Array, attachments: readonly Uint8Array[]): Reply {
    this.transitions++;
    return this.answer((w) => { this.dispatch(method, new B.Reader(request, attachments), w, undefined, true); });
  }
  callAsync(method: string, request: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    this.transitions++;
    if (main) this.mainHops++;
    return Promise.resolve().then(() => this.answer((w) => { this.dispatch(method, new B.Reader(request, attachments), w, undefined, true); }));
  }
  execBatch(program: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    this.transitions++;
    if (main) this.mainHops++;
    return Promise.resolve().then(() => this.answer((w) => {
      const r = new B.Reader(program, attachments);
      const slots: Array<bigint | undefined> = [];
      while (B.readU8(r) === 1) slots.push(this.dispatch(B.readStr(r), r, w, slots, false));
      r.end();
    }));
  }
  callback(mode: CallbackMode, invoke: Invoke): bigint {
    const id = this.nextCallback++;
    this.callbacks.set(id, { mode, invoke });
    return id;
  }
  release(handle: bigint, main: boolean): Promise<void> {
    this.released.push(handle);
    this.stores.delete(handle);
    if (main) this.mainHops++;
    return Promise.resolve();
  }
  /** Every listener notification delivered so far has been answered. */
  async settle(): Promise<void> {
    while (this.pending.length > 0) {
      const now = this.pending;
      this.pending = [];
      await Promise.all(now);
    }
  }

  private answer(body: (w: B.Writer) => void): Reply {
    const w = new B.Writer();
    B.writeU8(w, 0);
    try {
      body(w);
    } catch (e) {
      const f = new B.Writer();
      B.writeU8(f, 1);
      B.writeStr(f, e instanceof Fail ? e.code : "INTERNAL");
      B.writeStr(f, e instanceof Error ? e.message : String(e));
      return { bytes: f.finish(), attachments: [] };
    }
    return { bytes: w.finish(), attachments: w.attachments };
  }
  private handle(r: B.Reader, slots: ReadonlyArray<bigint | undefined> | undefined): StoreState {
    const tag = B.readU8(r);
    const h = tag === 0 ? B.readU64(r) : tag === 1 && slots !== undefined ? slots[B.readU32(r)] : undefined;
    const s = h === undefined ? undefined : this.stores.get(h);
    if (s === undefined) throw new Fail("INTERNAL", "bad handle");
    return s;
  }
  private open(path: string, w: B.Writer): bigint {
    const h = this.nextHandle++;
    this.stores.set(h, new StoreState(path));
    B.writeU8(w, 0);
    B.writeU64(w, h);
    return h;
  }
  private notify(s: StoreState, change: (w: B.Writer) => void, what: string): void {
    for (const id of s.listeners) {
      const cb = this.callbacks.get(id)!;
      const w = new B.Writer();
      change(w);
      this.pending.push(Promise.resolve(cb.invoke(w.finish(), w.attachments)).then((reply) => {
        const r = new B.Reader(reply.bytes, reply.attachments);
        if (B.readU8(r) !== 0) throw new Error("listener failed");
        const keep = B.readBool(r);
        r.end();
        this.notes.push(`${cb.mode} ${what} -> ${keep}`);
      }));
    }
  }
  /** One call: reads its arguments from `r`, writes its result to `w`; the handle it returns, if any (a batch slot). */
  private dispatch(method: string, r: B.Reader, w: B.Writer, slots: ReadonlyArray<bigint | undefined> | undefined, alone: boolean): bigint | undefined {
    let made: bigint | undefined;
    switch (method) {
      case "demo:version": B.writeStr(w, "loopback 1"); break;
      case "demo:now": B.writeI64(w, -42n); break;
      case "demo:Store.open": made = this.open(B.readStr(r), w); break;
      case "demo:Store.child": { const s = this.handle(r, slots); made = this.open(s.path + "/" + B.readStr(r), w); break; }
      case "demo:Store.add": {
        const s = this.handle(r, slots);
        const item = readItem(r);
        const id = s.next++;
        s.items.set(id, item);
        B.writeU64(w, id);
        this.notify(s, (c) => { B.writeTag(c, 0); B.writeU64(c, id); writeItem(c, item); }, `added ${id}`);
        break;
      }
      case "demo:Store.get": { const s = this.handle(r, slots); B.writeOpt(w, s.items.get(B.readU64(r)), writeItem); break; }
      case "demo:Store.remove": {
        const s = this.handle(r, slots);
        const id = B.readU64(r);
        const had = s.items.delete(id);
        B.writeBool(w, had);
        if (had) this.notify(s, (c) => { B.writeTag(c, 1); B.writeU64(c, id); }, `removed ${id}`);
        break;
      }
      case "demo:Store.byTag": {
        const s = this.handle(r, slots);
        const tags = new Map<string, Array<Item | undefined>>();
        for (const item of s.items.values()) for (const t of item.tags) {
          let list = tags.get(t);
          if (list === undefined) tags.set(t, list = []);
          list.push(item);
        }
        for (const list of tags.values()) list.push(undefined);
        B.writeMap(w, tags, B.writeStr, (w2, v) => B.writeArr(w2, v, (w3, x) => B.writeOpt(w3, x, writeItem)));
        break;
      }
      case "demo:Store.watch": { const s = this.handle(r, slots); s.listeners.push(B.readU64(r)); B.writeU32(w, s.listeners.length); break; }
      case "demo:Store.reverse": { this.handle(r, slots); B.writeAttach(w, B.readAttach(r).slice().reverse()); break; }
      case "demo:Store.depth": { this.handle(r, slots); B.writeI32(w, treeDepth(r)); break; }
      case "demo:Store.lock": {
        this.handle(r, slots);
        const reason = B.readStr(r);
        if (reason === "deny") throw new Fail("PERMISSION_DENIED", "the user said no");
        break;
      }
      case "demo:Store.merge": {
        const s = this.handle(r, slots);
        const other = this.handle(r, slots);
        let moved = 0;
        for (const item of other.items.values()) { s.items.set(s.next++, item); moved++; }
        other.items.clear();
        B.writeU32(w, moved);
        break;
      }
      default: throw new Fail("UNSUPPORTED_OPTION", "no method " + method);
    }
    if (alone) r.end();
    return made;
  }
}
