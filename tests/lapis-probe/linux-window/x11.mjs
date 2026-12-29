// A minimal X11 client for the Xvfb window probe: just enough of the core protocol and XTEST to find the
// probe's top-level window, read it back with GetImage and inject pointer input with XTEST FakeInput. Little-endian,
// no authentication (Xvfb runs with -ac), one request in flight at a time.
import { connect } from 'node:net';

const rows = [['1234567890', 10], ['qwertyuiop', 24], ['asdfghjkl', 38], ['zxcvbnm,', 52]];
function keycode(name) {
  if (name === 'Return') return 36;
  const named = { BackSpace: 22, space: 65, Tab: 23, Home: 110, Up: 111, Left: 113, Right: 114, End: 115, Down: 116 }[name];
  if (named) return named;
  for (const [keys, first] of rows) if (keys.includes(name)) return first + keys.indexOf(name);
  throw new Error('no key ' + name);
}
const pad4 = n => (n + 3) & ~3;

export class X11 {
  static async open(display) {
    const n = /^:(\d+)/.exec(display)?.[1];
    if (n === undefined) throw new Error('unsupported DISPLAY ' + display);
    const sock = connect(`/tmp/.X11-unix/X${n}`);
    await new Promise((resolve, reject) => { sock.once('connect', resolve); sock.once('error', reject); });
    const x = new X11(sock);
    const setup = Buffer.alloc(12);
    setup[0] = 0x6c; // 'l': little-endian
    setup.writeUInt16LE(11, 2);
    sock.write(setup);
    const head = await x.read(8);
    if (head[0] !== 1) throw new Error('X11 setup refused');
    const body = await x.read(head.readUInt16LE(6) * 4);
    const vendorLen = body.readUInt16LE(16);
    const formats = body[21];
    const screen = 32 + pad4(vendorLen) + 8 * formats;
    x.root = body.readUInt32LE(screen);
    x.nextId = body.readUInt32LE(4);
    x.formats = [];
    for (let i = 0; i < formats; i++) {
      const f = 32 + pad4(vendorLen) + 8 * i;
      x.formats.push({ depth: body[f], bpp: body[f + 1] });
    }
    return x;
  }

  constructor(sock) {
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.waiters = [];
    this.seq = 0;
    sock.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
    sock.on('error', e => { for (const w of this.waiters.splice(0)) w.reject(e); });
  }

  pump() {
    while (this.waiters.length && this.buf.length >= this.waiters[0].n) {
      const w = this.waiters.shift();
      const out = this.buf.subarray(0, w.n);
      this.buf = this.buf.subarray(w.n);
      w.resolve(Buffer.from(out));
    }
  }

  read(n) {
    return new Promise((resolve, reject) => { this.waiters.push({ n, resolve, reject }); this.pump(); });
  }

  send(opcode, data, words) {
    const req = Buffer.alloc(words * 4);
    req[0] = opcode;
    data(req);
    req.writeUInt16LE(words, 2);
    this.sock.write(req);
    this.seq = (this.seq + 1) & 0xffff;
    return this.seq;
  }

  /** The reply to request `seq`; events in between are skipped, an error is thrown. */
  async reply(seq) {
    for (;;) {
      const head = await this.read(32);
      if (head[0] === 0) throw new Error(`X11 error ${head[1]} (request ${head[10]}.${head.readUInt16LE(8)}, value ${head.readUInt32LE(4)})`);
      if (head[0] !== 1) continue;
      const extra = head.readUInt32LE(4) * 4;
      const tail = extra ? await this.read(extra) : Buffer.alloc(0);
      if (head.readUInt16LE(2) === seq) return Buffer.concat([head, tail]);
    }
  }

  /** Round trip (GetInputFocus): everything sent before has been processed. */
  async sync() {
    await this.reply(this.send(43, () => {}, 1));
  }

  async children(window) {
    const r = await this.reply(this.send(15, b => b.writeUInt32LE(window, 4), 2));
    const n = r.readUInt16LE(16);
    return Array.from({ length: n }, (_, i) => r.readUInt32LE(32 + 4 * i));
  }

  async geometry(window) {
    const r = await this.reply(this.send(14, b => b.writeUInt32LE(window, 4), 2));
    return { depth: r[1], x: r.readInt16LE(12), y: r.readInt16LE(14), width: r.readUInt16LE(16), height: r.readUInt16LE(18) };
  }

  async mapped(window) {
    const r = await this.reply(this.send(3, b => b.writeUInt32LE(window, 4), 2)); // GetWindowAttributes
    return r[26] === 2; // IsViewable
  }

  /** ZPixmap GetImage of `window` → { width, height, rgb } (tightly packed R G B). */
  async image(window, x, y, width, height) {
    const seq = this.send(73, b => {
      b[1] = 2; // ZPixmap
      b.writeUInt32LE(window, 4);
      b.writeInt16LE(x, 8);
      b.writeInt16LE(y, 10);
      b.writeUInt16LE(width, 12);
      b.writeUInt16LE(height, 14);
      b.writeUInt32LE(0xffffffff, 16);
    }, 5);
    const r = await this.reply(seq);
    const depth = r[1];
    const bpp = this.formats.find(f => f.depth === depth)?.bpp;
    if (bpp !== 32) throw new Error(`GetImage: depth ${depth} with ${bpp} bits per pixel is not handled`);
    const data = r.subarray(32);
    const rgb = Buffer.alloc(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      rgb[3 * i] = data[4 * i + 2];
      rgb[3 * i + 1] = data[4 * i + 1];
      rgb[3 * i + 2] = data[4 * i];
    }
    return { width, height, rgb };
  }

  async xtest() {
    if (this.xtestOpcode !== undefined) return this.xtestOpcode;
    const name = Buffer.from('XTEST');
    const seq = this.send(98, b => { b.writeUInt16LE(name.length, 4); name.copy(b, 8); }, 2 + pad4(name.length) / 4);
    const r = await this.reply(seq);
    if (!r[8]) throw new Error('the X server has no XTEST');
    return this.xtestOpcode = r[9];
  }

  /** XTEST FakeInput: type 4 ButtonPress, 5 ButtonRelease, 6 MotionNotify (absolute on the root). */
  async fake(type, detail, x = 0, y = 0) {
    const op = await this.xtest();
    this.send(op, b => {
      b[1] = 2; // FakeInput
      b[4] = type;
      b[5] = detail;
      b.writeUInt32LE(this.root, 12);
      b.writeInt16LE(x, 24);
      b.writeInt16LE(y, 26);
    }, 9);
  }

  async click(x, y) {
    await this.fake(6, 0, x, y);
    await this.sync();
    await this.fake(4, 1);
    await this.fake(5, 1);
    await this.sync();
  }

  /** Types keys of a US keyboard: `a`..`z`, digits, `,`, `Return`, `Left`; `C-x` with Control, `S-Left` with Shift. No pause between them. */
  async keys(names) {
    for (const name of names) {
      const held = { 'C-': 37, 'S-': 50 }[name.slice(0, 2)], code = keycode(held ? name.slice(2) : name);
      if (held) await this.fake(2, held);
      await this.fake(2, code);
      await this.fake(3, code);
      if (held) await this.fake(3, held);
    }
    await this.sync();
  }

  /** SetInputFocus: 0 no window, 1 the window under the pointer, or a window. */
  async inputFocus(window) {
    this.send(42, b => { b[1] = 1; b.writeUInt32LE(window, 4); b.writeUInt32LE(0, 8); }, 3);
    await this.sync();
  }

  /** A window over the whole screen that no window manager moves and that takes no focus; destroy() removes it. */
  async cover() {
    const { width, height } = await this.geometry(this.root), id = this.nextId++;
    this.send(1, b => { // CreateWindow
      b.writeUInt32LE(id, 4);
      b.writeUInt32LE(this.root, 8);
      b.writeUInt16LE(width, 16);
      b.writeUInt16LE(height, 18);
      b.writeUInt16LE(1, 22); // InputOutput
      b.writeUInt32LE(0x202, 28); // background pixel, override redirect
      b.writeUInt32LE(0, 32);
      b.writeUInt32LE(1, 36);
    }, 10);
    await this.map(id);
    return id;
  }

  async map(window) {
    this.send(8, b => b.writeUInt32LE(window, 4), 2);
    await this.sync();
  }
  async unmap(window) {
    this.send(10, b => b.writeUInt32LE(window, 4), 2);
    await this.sync();
  }
  async destroy(window) {
    this.send(4, b => b.writeUInt32LE(window, 4), 2);
    await this.sync();
  }

  async atom(name) {
    const text = Buffer.from(name), seq = this.send(16, b => { b.writeUInt16LE(text.length, 4); text.copy(b, 8); }, 2 + pad4(text.length) / 4);
    return (await this.reply(seq)).readUInt32LE(8);
  }

  /** Asks the window to close as a window manager does (WM_DELETE_WINDOW), `times` in one go. */
  async closeWindow(window, times = 1) {
    const [protocols, remove] = [await this.atom('WM_PROTOCOLS'), await this.atom('WM_DELETE_WINDOW')];
    for (let i = 0; i < times; i++) this.send(25, b => { // SendEvent of a ClientMessage
      b.writeUInt32LE(window, 4);
      b[12] = 33;
      b[13] = 32;
      b.writeUInt32LE(window, 16);
      b.writeUInt32LE(protocols, 20);
      b.writeUInt32LE(remove, 24);
    }, 11);
    await this.sync();
  }

  close() {
    this.sock.destroy();
  }
}
