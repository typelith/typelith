// A small X11 client for passive key grabs (XGrabKey), the global hotkey path of an X11 session. The wire format is
// X11R7 core protocol, little endian: connection setup with MIT-MAGIC-COOKIE-1 from XAUTHORITY, GetKeyboardMapping (accelerator
// key → keycode), GrabKey / UngrabKey for the key with every CapsLock / NumLock combination, and the KeyPress events a grab
// delivers. A grab that another client already holds is BadAccess: found by a GetInputFocus round trip after the grabs.
import { connect, type Socket } from "lith:sockets";
import { readFileSync } from "lith:fs";
import * as process from "lith:process";

export const SHIFT = 0x01;
export const CONTROL = 0x04;
export const MOD1 = 0x08; // Alt
export const MOD4 = 0x40; // Meta / Super
/** CapsLock (Lock) and NumLock (Mod2): the lock states a hotkey must ignore. */
export const LOCKS = [0x00, 0x02, 0x10, 0x12];
export const LOCK_BITS = 0x12;

const OP_GRAB_KEY = 33;
const OP_UNGRAB_KEY = 34;
const OP_GET_INPUT_FOCUS = 43;
const OP_GET_KEYBOARD_MAPPING = 101;
const BAD_ACCESS = 10;
const pad4 = (n: number): number => (n + 3) & ~3;

export class X11Error extends Error {
  /** The X11 error code (BadAccess = 10) or 0 for a failure of the connection or the setup. */
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
  get conflict(): boolean { return this.code === BAD_ACCESS; }
}

/** The socket path of $DISPLAY (":93", ":93.0", "unix:93"); undefined when the display is not a local one. */
export function displaySocket(display: string | undefined): { path: string; number: string } | undefined {
  if (display === undefined || display === "") return undefined;
  const m = /^(?:unix)?:([0-9]+)(?:\.[0-9]+)?$/.exec(display);
  return m === null ? undefined : { path: `/tmp/.X11-unix/X${m[1]}`, number: m[1]! };
}

/** The MIT-MAGIC-COOKIE-1 of display `number` in an Xauthority file's bytes (the first matching entry), if any. */
export function cookieFor(file: Uint8Array, number: string): Uint8Array | undefined {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const text = new TextDecoder();
  let at = 0;
  const take = (): Uint8Array | undefined => {
    if (at + 2 > file.length) return undefined;
    const n = view.getUint16(at, false);
    at += 2;
    if (at + n > file.length) return undefined;
    const part = file.subarray(at, at + n);
    at += n;
    return part;
  };
  while (at + 2 <= file.length) {
    at += 2; // family
    const address = take();
    const num = take();
    const name = take();
    const data = take();
    if (address === undefined || num === undefined || name === undefined || data === undefined) return undefined;
    const n = text.decode(num);
    if (text.decode(name) === "MIT-MAGIC-COOKIE-1" && (n === number || n === "")) return data;
  }
  return undefined;
}

class Wire {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private buffer = new Uint8Array(0);
  constructor(stream: Pick<Socket, "readable">) {
    this.reader = stream.readable.getReader();
  }
  /** Exactly `n` bytes; throws when the stream ends first. */
  async take(n: number): Promise<Uint8Array> {
    while (this.buffer.length < n) {
      const { done, value } = await this.reader.read();
      if (done) throw new X11Error(0, "the X connection closed");
      const joined = new Uint8Array(this.buffer.length + value.length);
      joined.set(this.buffer);
      joined.set(value, this.buffer.length);
      this.buffer = joined;
    }
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.slice(n);
    return out;
  }
  cancel(): void { void this.reader.cancel().catch(() => undefined); }
}

export interface KeyPress { readonly keycode: number; readonly state: number }

export class X11 {
  readonly root: number;
  private readonly wire: Wire;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private readonly minKeycode: number;
  private readonly maxKeycode: number;
  private seq = 0;
  private readonly replies = new Map<number, { resolve: (r: Uint8Array) => void; reject: (e: unknown) => void }>();
  private readonly errors = new Map<number, number>();
  private closed = false;
  onKey: (press: KeyPress) => void = () => {};
  /** The connection ended without close(). */
  onDead: () => void = () => {};
  /** Key and time of the last release: the server repeats a held key as a release and a press of the same time. */
  private released = "";

  private constructor(stream: Pick<Socket, "writable">, wire: Wire, root: number, min: number, max: number) {
    this.wire = wire;
    this.writer = stream.writable.getWriter();
    this.root = root;
    this.minKeycode = min;
    this.maxKeycode = max;
  }

  /** Connects to a local display and authenticates (the cookie of XAUTHORITY or ~/.Xauthority when there is one). */
  static async connect(display: { path: string; number: string }): Promise<X11> {
    const stream = connect({ path: display.path });
    await stream.opened;
    const wire = new Wire(stream);
    const writer = stream.writable.getWriter();
    let cookie: Uint8Array | undefined;
    const file = process.env["XAUTHORITY"] ?? (process.env["HOME"] === undefined ? undefined : `${process.env["HOME"]}/.Xauthority`);
    if (file !== undefined) {
      try { cookie = cookieFor(readFileSync(file), display.number); } catch { cookie = undefined; }
    }
    const name = new TextEncoder().encode(cookie === undefined ? "" : "MIT-MAGIC-COOKIE-1");
    const data = cookie ?? new Uint8Array(0);
    const request = new Uint8Array(12 + pad4(name.length) + pad4(data.length));
    const v = new DataView(request.buffer);
    request[0] = 0x6c; // little endian
    v.setUint16(2, 11, true);
    v.setUint16(6, name.length, true);
    v.setUint16(8, data.length, true);
    request.set(name, 12);
    request.set(data, 12 + pad4(name.length));
    await writer.write(request);
    writer.releaseLock();
    const head = await wire.take(8);
    const rest = await wire.take(new DataView(head.buffer).getUint16(6, true) * 4);
    if (head[0] !== 1) {
      throw new X11Error(0, "X setup refused: " + new TextDecoder().decode(rest.subarray(0, head[1])));
    }
    const all = new Uint8Array(8 + rest.length);
    all.set(head);
    all.set(rest, 8);
    const r = new DataView(all.buffer);
    const vendor = r.getUint16(24, true);
    const roots = all[28]!;
    const formats = all[29]!;
    if (roots < 1) throw new X11Error(0, "X setup: no screen");
    const root = r.getUint32(40 + pad4(vendor) + 8 * formats, true);
    const x = new X11(stream, wire, root, all[34]!, all[35]!);
    void x.pump();
    return x;
  }

  private send(bytes: Uint8Array): number {
    this.seq = (this.seq + 1) & 0xffff;
    this.errors.delete(this.seq);
    void this.writer.write(bytes).catch(() => undefined);
    return this.seq;
  }

  private async pump(): Promise<void> {
    try {
      while (!this.closed) {
        const b = await this.wire.take(32);
        const v = new DataView(b.buffer);
        const kind = b[0]! & 0x7f;
        if (kind === 0) {
          const seq = v.getUint16(2, true);
          const code = b[1]!;
          const waiting = this.replies.get(seq);
          if (waiting !== undefined) {
            this.replies.delete(seq);
            waiting.reject(new X11Error(code, `X11 request ${seq} failed with error ${code}`));
          } else {
            this.errors.set(seq, code);
          }
        } else if (kind === 1) {
          const extra = v.getUint32(4, true) * 4;
          const full = new Uint8Array(32 + extra);
          full.set(b);
          if (extra > 0) full.set(await this.wire.take(extra), 32);
          const waiting = this.replies.get(v.getUint16(2, true));
          this.replies.delete(v.getUint16(2, true));
          waiting?.resolve(full);
        } else if (kind === 2) {
          if (this.released !== `${b[1]}:${v.getUint32(4, true)}`) this.onKey({ keycode: b[1]!, state: v.getUint16(28, true) });
        } else if (kind === 3) {
          this.released = `${b[1]}:${v.getUint32(4, true)}`;
        }
      }
    } catch (e) {
      const failed = this.closed ? new X11Error(0, "the X connection was closed") : e;
      for (const w of this.replies.values()) w.reject(failed);
      this.replies.clear();
      this.errors.clear();
      if (!this.closed) {
        this.close();
        this.onDead();
      }
    }
  }

  private request(bytes: Uint8Array): Promise<Uint8Array> {
    if (this.closed) return Promise.reject(new X11Error(0, "the X connection was closed"));
    const seq = this.send(bytes);
    return new Promise((resolve, reject) => { this.replies.set(seq, { resolve, reject }); });
  }

  /** Waits until the server has handled everything sent so far: errors of earlier requests are known afterwards. */
  async sync(): Promise<void> {
    await this.request(Uint8Array.of(OP_GET_INPUT_FOCUS, 0, 1, 0));
  }

  /** The key that has `keysym` unshifted, else the one that has it with Shift, or undefined. */
  async keycodeOf(keysym: number): Promise<{ keycode: number; shifted: boolean } | undefined> {
    const count = this.maxKeycode - this.minKeycode + 1;
    const req = new Uint8Array(8);
    req[0] = OP_GET_KEYBOARD_MAPPING;
    new DataView(req.buffer).setUint16(2, 2, true);
    req[4] = this.minKeycode;
    req[5] = count;
    const reply = await this.request(req);
    const per = reply[1]!;
    const v = new DataView(reply.buffer);
    for (let col = 0; col < Math.min(per, 2); col++) {
      for (let k = 0; k < count; k++) {
        if (v.getUint32(32 + 4 * (k * per + col), true) === keysym) return { keycode: this.minKeycode + k, shifted: col === 1 };
      }
    }
    return undefined;
  }

  /** Passive grab of the key with `modifiers` on the root window; returns the sequence number to find its error by. */
  grab(keycode: number, modifiers: number): number {
    const b = new Uint8Array(16);
    const v = new DataView(b.buffer);
    b[0] = OP_GRAB_KEY;
    b[1] = 0; // owner_events: the grab window gets the event whatever has the focus
    v.setUint16(2, 4, true);
    v.setUint32(4, this.root, true);
    v.setUint16(8, modifiers, true);
    b[10] = keycode;
    b[11] = 1; // pointer mode: asynchronous
    b[12] = 1; // keyboard mode: asynchronous
    return this.send(b);
  }

  ungrab(keycode: number, modifiers: number): void {
    const b = new Uint8Array(12);
    const v = new DataView(b.buffer);
    b[0] = OP_UNGRAB_KEY;
    b[1] = keycode;
    v.setUint16(2, 3, true);
    v.setUint32(4, this.root, true);
    v.setUint16(8, modifiers, true);
    this.send(b);
  }

  /** The X error code of request `seq` seen so far (call `sync()` first), or undefined. */
  errorOf(seq: number): number | undefined {
    const code = this.errors.get(seq);
    if (code !== undefined) this.errors.delete(seq);
    return code;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wire.cancel();
    void this.writer.close().catch(() => undefined);
  }
}
