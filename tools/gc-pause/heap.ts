// GC pause harness workload: a large long-lived object graph with back edges (cycles), plus a steady
// stream of short-lived garbage per "frame": a screenshot-sized Uint8Array round-tripped through a base64 string
// (the inspector recorder's allocation pattern), small cyclic pairs and string building. Frames run on the event loop
// (setTimeout 0) so idle checkpoints happen between them, as in the native lith driver.
//
// Prints one machine-readable line `gc-pause: ...` with frame-time statistics (wall clock, no GC hooks) so the
// numbers are comparable between the native runtime (with or without LITH_GC_TRACE) and Node.
class Doc {
  id: number;
  name: string;
  text: string;
  parent: Doc | null;
  children: Doc[];
  attrs: Map<string, string>;
  constructor(id: number, parent: Doc | null) {
    this.id = id;
    this.name = "doc-" + id;
    this.text = "x".repeat(96 + (id % 64)) + id;
    this.parent = parent;
    this.children = [];
    this.attrs = new Map();
    this.attrs.set("kind", id % 3 === 0 ? "node" : "leaf");
    this.attrs.set("path", (parent === null ? "" : parent.name) + "/" + this.name);
  }
}
class Pair {
  a: Pair | null = null;
  value: number;
  label: string;
  constructor(value: number) {
    this.value = value;
    this.label = "p" + value;
  }
}

// run.mjs rewrites this one line from its `-- docs=N ...` arguments (the subset has no process.argv without lith:process,
// and Node must run the same file).
const PARAMS = { docs: 400000, frames: 120, shot: 1048576, pairs: 2000, sync: 0 }; // gc-pause:params
const docs = PARAMS.docs;
const frames = PARAMS.frames;
const shot = PARAMS.shot;
const pairs = PARAMS.pairs;
const sync = PARAMS.sync === 1;

// Long-lived graph: a 4-ary tree with parent back edges and an index Map (every Doc is reachable from two roots).
const t0 = performance.now();
const all: Doc[] = [];
const index = new Map<string, Doc>();
const root = new Doc(0, null);
all.push(root);
index.set(root.name, root);
for (let i = 1; i < docs; i++) {
  const parent = all[(i - 1) >> 2]!;
  const d = new Doc(i, parent);
  parent.children.push(d);
  all.push(d);
  index.set(d.name, d);
}
// Long-lived large leaves (source texts, caches): 32 strings of 256 KiB.
const texts: string[] = [];
for (let i = 0; i < 32; i++) texts.push(String.fromCharCode(97 + (i % 26)).repeat(256 * 1024));
const built = performance.now() - t0;

const pixels = new Uint8Array(shot);
for (let i = 0; i < shot; i++) pixels[i] = (i * 31 + 7) & 255;

const times: number[] = [];
// Event-loop gap between the end of one frame and the start of the next: idle checkpoints (and their Fulls) land here.
const gaps: number[] = [];
let lastEnd = -1;
let checksum = 0;
function frame(n: number): void {
  const start = performance.now();
  if (lastEnd >= 0) gaps.push(start - lastEnd);
  // Screenshot round trip: bytes -> base64 string -> bytes.
  pixels[n % shot] = n & 255;
  const b64 = pixels.toBase64();
  const back = Uint8Array.fromBase64(b64);
  checksum = (checksum + back[n % shot]! + b64.length) % 1000000007;
  // Cyclic short-lived garbage: pairs pointing at each other (only the cycle collector can free them).
  let keep: Pair | null = null;
  for (let i = 0; i < pairs; i++) {
    const x = new Pair(i);
    const y = new Pair(i + 1);
    x.a = y;
    y.a = x;
    if (i === n % pairs) keep = x;
  }
  // String building and Map churn on the live graph (writes into old objects).
  const d = all[(n * 7919) % all.length]!;
  d.attrs.set("frame", "f" + n + ":" + (keep === null ? 0 : keep.value));
  let s = "";
  for (let i = 0; i < 200; i++) s += d.name;
  checksum = (checksum + s.length + index.size) % 1000000007;
  lastEnd = performance.now();
  times.push(lastEnd - start);
}

function stats(xs: number[]): string {
  if (xs.length === 0) return "n=0";
  const sorted = xs.slice().sort((a, b) => a - b);
  const total = xs.reduce((a, b) => a + b, 0);
  const p = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  let slow = 0;
  for (const t of xs) if (t > 50) slow++;
  return "total_ms=" + total.toFixed(1) + " p50_ms=" + p(0.5).toFixed(2) + " p99_ms=" + p(0.99).toFixed(2) +
    " max_ms=" + sorted[sorted.length - 1]!.toFixed(2) + " over50=" + slow;
}
function report(): void {
  console.log(
    "gc-pause: docs=" + docs + " frames=" + frames + " shot=" + shot + " pairs=" + pairs + " sync=" + (sync ? 1 : 0) +
      " build_ms=" + built.toFixed(1) + " live=" + all.length + "/" + texts.length + " checksum=" + checksum,
  );
  console.log("gc-pause: frame " + stats(times));
  console.log("gc-pause: gap " + stats(gaps)
  );
}

if (sync) {
  for (let n = 0; n < frames; n++) frame(n);
  report();
} else {
  let n = 0;
  const tick = (): void => {
    frame(n++);
    if (n < frames) setTimeout(tick, 0);
    else report();
  };
  setTimeout(tick, 0);
}
