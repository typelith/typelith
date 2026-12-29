// The driver of the fake-platform examples of crates/lith-core (jni_loopback, winrt_loopback): one process over two FIFOs,
// synchronous requests (a native call blocks the calling thread), completion and event lines read in between.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const hex = (b) => (b.length === 0 ? "-" : Buffer.from(b).toString("hex"));
const unhex = (s) => (s === "-" ? new Uint8Array() : new Uint8Array(Buffer.from(s, "hex")));

export class Loopback {
  constructor(name, bin, dir) {
    this.name = name;
    const fin = join(dir, "in"), fout = join(dir, "out");
    assert.equal(spawnSync("mkfifo", [fin, fout]).status, 0, "mkfifo");
    this.child = spawn(bin, [fin, fout], { stdio: ["ignore", "inherit", "inherit"] });
    this.w = openSync(fin, "w");
    this.r = openSync(fout, "r");
    this.buf = "";
    this.pending = new Map();
    this.token = 0;
    this.deliver = null;
    this.listens = 0;
    this.closes = 0;
  }
  line() {
    for (;;) {
      const i = this.buf.indexOf("\n");
      if (i >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); return l; }
      const chunk = Buffer.alloc(65536);
      const n = readSync(this.r, chunk, 0, chunk.length, null);
      if (n === 0) throw new Error(this.name + " exited");
      this.buf += chunk.subarray(0, n).toString("utf8");
    }
  }
  request(line) {
    writeSync(this.w, line + "\n");
    for (;;) {
      const l = this.line();
      if (l === "ret") return "";
      if (l.startsWith("ret ")) return l.slice(4);
      const [kind, a, b] = l.split(" ");
      if (kind === "done") { const p = this.pending.get(a); this.pending.delete(a); p(unhex(b)); }
      else if (kind === "cb") this.deliver?.({ id: BigInt(a), args: unhex(b), dropped: false });
      else if (kind === "drop") this.deliver?.({ id: BigInt(a), args: new Uint8Array(), dropped: true });
      else throw new Error(this.name + ": " + l);
    }
  }
  later(send) {
    const token = String(++this.token);
    const p = new Promise((res) => this.pending.set(token, res));
    send(token);
    return p;
  }
  release(h) { this.request(`release ${h}`); }
  /** The native object the transport is constructed with (each package's index.ts binds the same shape to its lith:native: module). */
  native() {
    return {
      load: (t) => { const r = this.request("load " + hex(new TextEncoder().encode(t))); if (r !== "ok") throw new Error(Buffer.from(r.slice(4), "hex").toString()); },
      call: (m, req) => unhex(this.request(`call ${m} ${hex(req)}`)),
      callAsync: (m, req, main) => this.later((t) => this.request(`async ${t} ${m} ${main ? 1 : 0} ${hex(req)}`)),
      batch: (program, main) => this.later((t) => this.request(`batch ${t} ${main ? 1 : 0} ${hex(program)}`)),
      release: (h, main) => { this.release(h, main); },
      listen: (deliver) => {
        this.deliver = deliver;
        this.listens++;
        this.request("listen 1");
        return { close: () => { this.closes++; this.request("listen 0"); this.deliver = null; } };
      },
    };
  }
  /** The example's `stats` line, its numbers under `names`. */
  stats(...names) {
    const values = this.request("stats").split(" ").map(Number);
    return Object.fromEntries(names.map((name, i) => [name, values[i]]));
  }
  close() {
    writeSync(this.w, "quit\n");
    closeSync(this.w);
    closeSync(this.r);
  }
}

/** Builds lith-core's example `name` with `feature`; the path of the executable. */
export function buildExample(name, feature) {
  const r = spawnSync("cargo", ["build", "-q", "-p", "lith-core", "--no-default-features", "--features", feature, "--example", name,
    "--message-format", "json"], { cwd: LITH, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, r.stderr);
  for (const l of r.stdout.split("\n")) {
    if (!l.startsWith("{")) continue;
    const m = JSON.parse(l);
    if (m.reason === "compiler-artifact" && m.target?.name === name && m.executable) return m.executable;
  }
  throw new Error(`no ${name} executable in cargo's output`);
}
