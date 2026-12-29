// What is on screen, over AT-SPI: just enough of D-Bus for method calls with string, int and variant(bool) arguments.
import { createConnection } from "node:net";

const align = (n, a) => Math.ceil(n / a) * a;
const ALIGN = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, "(": 8, "{": 8, v: 1, h: 4 };

/** The first complete type of a signature. */
function first(sig) {
  if (sig[0] === "a") return "a" + first(sig.slice(1));
  if (sig[0] !== "(" && sig[0] !== "{") return sig[0];
  for (let i = 0, depth = 0; ; i++) {
    if ("({".includes(sig[i])) depth++;
    if (")}".includes(sig[i]) && --depth === 0) return sig.slice(0, i + 1);
  }
}
const split = sig => {
  const out = [];
  while (sig) { out.push(first(sig)); sig = sig.slice(out.at(-1).length); }
  return out;
};

class Writer {
  bytes = [];
  pad(a) { while (this.bytes.length % a) this.bytes.push(0); }
  u32(v) { this.pad(4); this.bytes.push(v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24 & 255); }
  string(s) { const b = Buffer.from(s); this.u32(b.length); this.bytes.push(...b, 0); }
  signature(s) { this.bytes.push(s.length, ...Buffer.from(s), 0); }
  value(type, v) {
    if (type === "s" || type === "o") this.string(v);
    else if (type === "i" || type === "u" || type === "b") this.u32(+v);
    else if (type === "g") this.signature(v);
    else if (type === "v") { this.signature(v[0]); this.value(v[0], v[1]); }
    else throw new Error("cannot write " + type);
  }
}

class Reader {
  constructor(buf, at = 0) { this.buf = buf; this.at = at; }
  read(type) {
    this.at = align(this.at, ALIGN[type[0]]);
    const b = this.buf, take = (n, f) => { const v = f(this.at); this.at += n; return v; };
    switch (type[0]) {
      case "y": return take(1, at => b[at]);
      case "n": return take(2, at => b.readInt16LE(at));
      case "q": return take(2, at => b.readUInt16LE(at));
      case "i": return take(4, at => b.readInt32LE(at));
      case "u": case "h": return take(4, at => b.readUInt32LE(at));
      case "b": return take(4, at => b.readUInt32LE(at) !== 0);
      case "x": return take(8, at => b.readBigInt64LE(at));
      case "t": return take(8, at => b.readBigUInt64LE(at));
      case "d": return take(8, at => b.readDoubleLE(at));
      case "s": case "o": { const n = this.read("u"); return take(n + 1, at => b.toString("utf8", at, at + n)); }
      case "g": { const n = this.read("y"); return take(n + 1, at => b.toString("latin1", at, at + n)); }
      case "v": return this.read(this.read("g"));
      case "a": {
        const n = this.read("u"), inner = type.slice(1);
        this.at = align(this.at, ALIGN[inner[0]]);
        const end = this.at + n, out = [];
        while (this.at < end) out.push(this.read(inner));
        return out;
      }
      default: return split(type.slice(1, -1)).map(t => this.read(t));
    }
  }
}

export async function connect(address) {
  const options = Object.fromEntries(address.slice(address.indexOf(":") + 1).split(";")[0].split(",").map(p => p.split("=")));
  const socket = createConnection(options.path ?? "\0" + options.abstract);
  await new Promise((ok, no) => { socket.once("connect", ok); socket.once("error", no); });
  const waiting = new Map();
  let buf = Buffer.alloc(0), authenticated, serial = 0;
  const auth = new Promise(ok => { authenticated = ok; });
  let begun = false;
  socket.on("data", data => {
    buf = Buffer.concat([buf, data]);
    if (!begun) {
      const end = buf.indexOf("\r\n");
      if (end < 0) return;
      begun = true;
      authenticated(buf.toString("latin1", 0, end));
      buf = buf.subarray(end + 2);
    }
    while (buf.length >= 16) {
      const body = buf.readUInt32LE(4), fields = buf.readUInt32LE(12), start = align(16 + fields, 8), size = start + body;
      if (buf.length < size) return;
      const message = buf.subarray(0, size);
      buf = buf.subarray(size);
      const header = new Map(new Reader(message, 12).read("a(yv)"));
      const done = waiting.get(header.get(5));
      if (!done) continue;
      waiting.delete(header.get(5));
      const reader = new Reader(message, start);
      const values = split(header.get(8) ?? "").map(t => reader.read(t));
      if (message[1] === 3) done.no(new Error(header.get(4) + ": " + values[0]));
      else done.ok(values);
    }
  });
  const closed = () => { for (const w of waiting.values()) w.no(new Error("bus closed")); waiting.clear(); };
  socket.on("close", closed);
  socket.on("error", closed);
  socket.write("\0AUTH EXTERNAL " + Buffer.from(String(process.getuid())).toString("hex") + "\r\n");
  const answer = await auth;
  if (!answer.startsWith("OK")) throw new Error("D-Bus authentication: " + answer);
  socket.write("BEGIN\r\n");

  function call(destination, path, iface, member, signature = "", args = []) {
    const id = ++serial, body = new Writer(), header = new Writer();
    split(signature).forEach((t, i) => body.value(t, args[i]));
    header.bytes.push(108, 1, 0, 1);
    header.u32(body.bytes.length);
    header.u32(id);
    const lengthAt = header.bytes.length;
    header.u32(0);
    header.pad(8);
    const from = header.bytes.length;
    for (const [code, type, value] of [[1, "o", path], [6, "s", destination], [2, "s", iface], [3, "s", member], ...(signature ? [[8, "g", signature]] : [])]) {
      header.pad(8);
      header.bytes.push(code);
      header.signature(type);
      header.value(type, value);
    }
    const length = header.bytes.length - from;
    header.bytes.splice(lengthAt, 4, length & 255, length >>> 8 & 255, length >>> 16 & 255, length >>> 24);
    header.pad(8);
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { waiting.delete(id); no(new Error("no answer: " + member)); }, 3000);
      waiting.set(id, { ok: v => { clearTimeout(timer); ok(v); }, no: e => { clearTimeout(timer); no(e); } });
      socket.write(Buffer.from([...header.bytes, ...body.bytes]));
    });
  }
  await call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello");
  return { call, close: () => socket.destroy() };
}

const ACCESSIBLE = "org.a11y.atspi.Accessible";
const SHOWING = 25, ENABLED = 8;

/** The things to act on: what has an action or takes text, showing and enabled, with its box in the window. */
export async function targets(bus, limit = 1500) {
  const out = [];
  let seen = 0;
  async function visit(name, path, depth) {
    if (++seen > limit || depth > 60) return;
    const ask = (iface, member, signature, args) => bus.call(name, path, iface, member, signature, args);
    const [children] = await ask(ACCESSIBLE, "GetChildren");
    const [interfaces] = await ask(ACCESSIBLE, "GetInterfaces");
    if (interfaces.includes("org.a11y.atspi.Action") || interfaces.includes("org.a11y.atspi.EditableText")) {
      const [[[x, y, w, h]], [state], [role], [label]] = await Promise.all([
        ask("org.a11y.atspi.Component", "GetExtents", "u", [1]),
        ask(ACCESSIBLE, "GetState"),
        ask(ACCESSIBLE, "GetRoleName"),
        ask("org.freedesktop.DBus.Properties", "Get", "ss", [ACCESSIBLE, "Name"]),
      ]);
      const has = bit => (state[bit >> 5] >>> (bit & 31)) & 1;
      if (has(SHOWING) && has(ENABLED) && w > 0 && h > 0) out.push({ x, y, w, h, role, name: String(label).slice(0, 60) });
    }
    for (const [childName, childPath] of children) await visit(childName, childPath, depth + 1).catch(() => {});
  }
  const [apps] = await bus.call("org.a11y.atspi.Registry", "/org/a11y/atspi/accessible/root", ACCESSIBLE, "GetChildren");
  for (const [name, path] of apps) await visit(name, path, 0).catch(() => {});
  return out;
}
