// alloc.stack (m3-stack-reuse, release): new C(…) used only as a field read/write object moves into the current frame (the constructor is inlined first).
// Covers: a point object in a loop (the same stack memory reused each iteration), freshly allocated strings / arrays stored in slots and read back under GC pressure (the slots of stack objects are roots through conservative stack scanning, writes into them
// are not counted), overwritten fields, optional fields reading undefined, throwing in the constructor; and the counterexamples that must stay on the heap: stored into a global / array / another object, captured by a closure,
// returned, carried across iterations as a block argument (prev = cur), self-reference, handed to instanceof (inlined method calls still leave only field reads and writes and can go on the stack).

class Vec {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

class Box2 {
  label: string;
  items: number[];
  note?: string;
  constructor(label: string, n: number) {
    this.label = label;
    this.items = [];
    for (let i = 0; i < n; i++) this.items.push(i * n);
  }
}

class Strict {
  v: number;
  constructor(v: number) {
    if (v < 0) throw new RangeError("negative " + v);
    this.v = v;
  }
}

class Link {
  next: Link | null = null;
  id: number;
  constructor(id: number) {
    this.id = id;
  }
  describe(): string { return "link" + this.id; }
}

function dots(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = new Vec(i, i + 1);
    const b = new Vec(a.y, a.x * 2);
    s += a.x * b.x + a.y * b.y;
  }
  return s;
}

function churn(rounds: number): string {
  let out = "";
  for (let r = 0; r < rounds; r++) {
    const box = new Box2("r" + r + ":" + "x".repeat(r % 7), 5 + (r % 3));
    let garbage = 0;
    for (let k = 0; k < 200; k++) garbage += ("g" + k + r).length;
    box.label = box.label + "/" + garbage;
    if (r % 50 === 0) out += box.label + "=" + box.items.join(",") + (box.note === undefined ? "" : "!") + ";";
  }
  return out;
}

function guarded(vs: number[]): string {
  const parts: string[] = [];
  for (const v of vs) {
    try {
      const s = new Strict(v);
      parts.push("ok" + s.v);
    } catch (e) {
      parts.push(e instanceof RangeError ? e.message : "?");
    }
  }
  return parts.join(" ");
}

const kept: Vec[] = [];
let last: Vec | null = null;

function escapes(n: number): number {
  let total = 0;
  let prev = new Link(-1);
  let cur = new Link(0);
  for (let i = 0; i < n; i++) {
    const v = new Vec(i, -i);
    if (i % 3 === 0) kept.push(v);
    last = v;
    prev = cur;
    cur = new Link(i + 1);
    cur.next = prev;
    total += v.x + (cur.next !== null ? cur.next.id : 0);
  }
  const self = new Link(99);
  self.next = self;
  const probe = new Link(7);
  const viaMethod = new Link(8);
  const holder = new Link(9);
  holder.next = new Link(10);
  return total + (self.next === self ? 1 : 0) + (probe instanceof Link ? 1 : 0) + viaMethod.describe().length + holder.next.id;
}

function make(n: number): Vec {
  const v = new Vec(n, n * n);
  return v;
}

function capture(n: number): () => number {
  const v = new Vec(n, 1);
  return () => v.x + v.y;
}

console.log(dots(1000));
console.log(churn(200));
console.log(guarded([3, -2, 0, 7]));
console.log(escapes(40), kept.length, kept[5]!.x, last!.y);
console.log(make(6).y, capture(4)());
