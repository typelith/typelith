// GC pause harness workload: the object graph of a long document in the editor, without a window.
// `items` blocks hold `boxes` layout boxes each. A box owns a style, two rectangles, a signal and a handler closure, and
// they point back at it, so a dropped block is cyclic garbage. A key replaces `edit` blocks. Keys come every `gap` ms on
// the event loop. The defaults give about 400k live nodes and 560-620k at a Full, 1.7 edges a node, 60 bytes a node:
// the census of the 400-item list.
//
// `key` is the time a handler ran; `late` runs from the moment the key was due to the end of its handler, so it also
// holds a collection that ran between keys and was still running when the key arrived.
// `after` runs from the end of a handler to the next macrotask, where a window would draw the key. With `rest`, typing
// stops for that many ms after every 20 keys. `held` bytes stay in a buffer, as images would: external resources ask for a
// Full after so many jobs, whatever was allocated.
class Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  constructor(x: number, y: number, w: number, h: number) {
    this.x = x;
    this.y = y;
    this.w = w;
    this.h = h;
  }
}
class Style {
  font: string;
  size: number;
  base: Style | null;
  constructor(font: string, size: number, base: Style | null) {
    this.font = font;
    this.size = size;
    this.base = base;
  }
}
class Signal {
  value: number;
  watchers: Box[];
  constructor(value: number, owner: Box) {
    this.value = value;
    this.watchers = [owner];
  }
}
class Box {
  parent: Box | null;
  kids: Box[];
  style: Style;
  frame: Rect;
  ink: Rect;
  signal: Signal;
  press: (n: number) => number;
  constructor(parent: Box | null, seed: number, base: Style) {
    this.parent = parent;
    this.kids = [];
    this.style = new Style(base.font, 10 + (seed % 7), base);
    this.frame = new Rect(seed % 640, seed % 480, 8, 16);
    this.ink = new Rect(seed % 640, seed % 480, 7, 12);
    this.signal = new Signal(seed, this);
    this.press = (n) => this.signal.value + n;
  }
}

const PARAMS = { items: 400, boxes: 100, keys: 400, edit: 4, gap: 16, rest: 0, held: 0 }; // gc-pause:params
const { items, boxes, keys, edit, gap, rest, held } = PARAMS;

const plain = new Style("serif", 12, null);
const page = new Box(null, 0, plain);
function block(seed: number): Box {
  const made: Box[] = [new Box(page, seed, plain)];
  for (let i = 1; i < boxes; i++) {
    const parent = made[(i - 1) >> 2]!;
    const box = new Box(parent, seed + i, plain);
    parent.kids.push(box);
    made.push(box);
  }
  return made[0]!;
}
function weigh(box: Box): number {
  let sum = box.press(1) + box.frame.w + box.style.size;
  for (const kid of box.kids) sum += weigh(kid);
  return sum;
}

const t0 = performance.now();
for (let i = 0; i < items; i++) page.kids.push(block(i * 131));
const built = performance.now() - t0;

const buffer = new Uint8Array(held);
let checksum = 0;
function key(n: number): void {
  for (let i = 0; i < edit; i++) {
    const at = (n * 7 + i * 31) % items;
    page.kids[at] = block(n * 17 + i);
    checksum = (checksum + weigh(page.kids[(at + 1) % items]!)) % 1000000007;
  }
}

function stats(xs: number[]): string {
  if (xs.length === 0) return "n=0"; // the last key has no `after`
  const sorted = xs.slice().sort((a, b) => a - b);
  const p = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  let slow = 0;
  for (const t of xs) if (t > 16) slow++;
  return "total_ms=" + xs.reduce((a, b) => a + b, 0).toFixed(1) + " p50_ms=" + p(0.5).toFixed(2) + " p95_ms=" + p(0.95).toFixed(2) +
    " p99_ms=" + p(0.99).toFixed(2) + " max_ms=" + sorted[sorted.length - 1]!.toFixed(2) + " over16=" + slow;
}

const times: number[] = [];
const lates: number[] = [];
const afters: number[] = [];
let n = 0;
let due = performance.now() + gap;
const tick = (): void => {
  const start = performance.now();
  key(n++);
  const end = performance.now();
  times.push(end - start);
  lates.push(end - due);
  if (n < keys) {
    // A late key does not make the following ones late.
    due = Math.max(due + (n % 20 === 0 ? gap + rest : gap), end);
    setTimeout(() => {
      const now = performance.now();
      afters.push(now - end);
      setTimeout(tick, Math.max(0, due - now));
    }, 0);
  } else {
    console.log("gc-pause: items=" + items + " boxes=" + boxes + " keys=" + keys + " edit=" + edit +
      " gap=" + gap + " rest=" + rest + " held=" + buffer.length + " build_ms=" + built.toFixed(1) + " checksum=" + checksum);
    console.log("gc-pause: key " + stats(times));
    console.log("gc-pause: late " + stats(lates));
    console.log("gc-pause: after " + stats(afters));
  }
};
setTimeout(tick, gap);
