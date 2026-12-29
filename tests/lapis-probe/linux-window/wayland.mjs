// A minimal Wayland client for the window probe on a wlroots compositor: a virtual pointer (zwlr_virtual_pointer_v1), as x11.mjs
// has XTEST. Little-endian. Keep it open while the window is used: without it the headless seat has no pointer at all.
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** A floating window can revert to the size of an old buffer. Require the requested geometry before taking a screenshot. */
export async function windowAtSize(screen, { width, height }, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const win = await screen.window();
    if (win.width === width && win.height === height) return win;
    if (Date.now() >= end) throw Error(`expected ${width}x${height}, sway shows ${win.width}x${win.height}`);
    await sleep(50);
  }
}

const u32 = (...values) => { const b = Buffer.alloc(4 * values.length); values.forEach((v, i) => b.writeUInt32LE(v, 4 * i)); return b; };
const text = s => { const b = Buffer.from(s + '\0'); return Buffer.concat([u32(b.length), b, Buffer.alloc(-b.length & 3)]); };

export class VirtualPointer {
  static async open(env, width, height) {
    const sock = connect(join(env.XDG_RUNTIME_DIR, env.WAYLAND_DISPLAY));
    await new Promise((resolve, reject) => { sock.once('connect', resolve); sock.once('error', reject); });
    const p = new VirtualPointer(sock, width, height);
    p.send(1, 1, u32(p.registry)); // wl_display.get_registry
    await p.sync();
    const name = p.globals.get('zwlr_virtual_pointer_manager_v1');
    if (name === undefined) throw new Error('the compositor has no zwlr_virtual_pointer_manager_v1');
    const manager = p.next++;
    p.send(p.registry, 0, u32(name), text('zwlr_virtual_pointer_manager_v1'), u32(1, manager)); // bind
    p.pointer = p.next++;
    p.send(manager, 0, u32(0, p.pointer)); // create_virtual_pointer on the default seat
    await p.sync();
    return p;
  }

  constructor(sock, width, height) {
    Object.assign(this, { sock, width, height, globals: new Map(), registry: 2, next: 3 /* ids are taken in order */, syncs: new Map(), buf: Buffer.alloc(0), error: undefined });
    sock.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
    sock.on('close', () => this.fail(new Error('the compositor closed the connection')));
    sock.on('error', e => this.fail(e));
  }

  fail(error) {
    this.error ??= error;
    for (const s of this.syncs.values()) s.reject(this.error);
    this.syncs.clear();
  }

  pump() {
    while (this.buf.length >= 8) {
      const id = this.buf.readUInt32LE(0), opcode = this.buf.readUInt16LE(4), size = this.buf.readUInt16LE(6);
      if (this.buf.length < size) return;
      const body = this.buf.subarray(8, size);
      this.buf = this.buf.subarray(size);
      if (id === 1 && opcode === 0) this.fail(new Error('Wayland error: ' + body.toString('utf8', 12, 11 + body.readUInt32LE(8))));
      else if (id === this.registry && opcode === 0) this.globals.set(body.toString('utf8', 8, 7 + body.readUInt32LE(4)), body.readUInt32LE(0));
      else if (this.syncs.has(id)) { this.syncs.get(id).resolve(); this.syncs.delete(id); }
    }
  }

  send(id, opcode, ...parts) {
    const body = Buffer.concat(parts), head = Buffer.alloc(8);
    head.writeUInt32LE(id, 0);
    head.writeUInt16LE(opcode, 4);
    head.writeUInt16LE(8 + body.length, 6);
    this.sock.write(Buffer.concat([head, body]));
  }

  /** Round trip: everything sent before has been processed. */
  sync() {
    if (this.error) return Promise.reject(this.error);
    const id = this.next++;
    return new Promise((resolve, reject) => { this.syncs.set(id, { resolve, reject }); this.send(1, 0, u32(id)); });
  }

  /** A left click at a point of the output. */
  async click(x, y) {
    const time = () => Date.now() >>> 0;
    this.send(this.pointer, 1, u32(time(), x, y, this.width, this.height)); // motion_absolute
    this.send(this.pointer, 4); // frame
    await this.sync();
    for (const state of [1, 0]) {
      this.send(this.pointer, 2, u32(time(), 0x110, state)); // button, BTN_LEFT
      this.send(this.pointer, 4);
    }
    await this.sync();
  }

  close() {
    this.sock.destroy();
  }
}
