// An object allocated in a block and finished with in that block is freed right after its last use (llfree.ts; the runtime lithi_free_local frees only when the heap count is 0).
// Cases that must match Node line by line: results of functions returning new objects are used and dropped; temporaries are sometimes stored into arrays / fields / globals / Maps / closures (count not 0, must not be freed);
// the callee returns the argument as is (alias, used later); the parent is freed after reading a child object that is still in use; the callee stores the object into the heap and another call takes it back;
// temporaries of methods and closures; throwing at the last use; aliases through subclass and interface views; block reuse over many iterations.
// Strings: the result of concatenation / slicing may be the operand itself (concatenating empty, substring / slice of the whole string): then it must not be freed because the operand is used later; it is stored when used as a Map key;
// results of functions that return either the argument or a new string (pick).

class P {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
  plus(o: P): P {
    return new P(this.x + o.x, this.y + o.y);
  }
  len2(): number {
    return this.x * this.x + this.y * this.y;
  }
}

class Q extends P {
  z = 7;
}

class Holder {
  p: P | null = null;
  child: P;
  constructor(c: P) {
    this.child = c;
  }
}

interface HasX {
  x: number;
}

function pair(i: number): [number, number] {
  return [i * 0.5, i + 1];
}

function mk(i: number): P {
  return i % 3 === 0 ? new Q(i, 1) : new P(i, 2);
}

function id(p: P): P {
  return p;
}

const kept: P[] = [];
let stash: P | null = null;
const box = new Holder(new P(0, 0));

function keepSome(p: P, i: number): number {
  if (i % 97 === 0) kept.push(p);
  if (i % 89 === 0) stash = p;
  if (i % 83 === 0) box.p = p;
  return p.x;
}

function takeStash(): P | null {
  const s = stash;
  stash = null;
  return s;
}

function tuples(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = pair(i);
    s += a * b;
  }
  return s;
}

function temps(n: number): number {
  let s = 0;
  const o = new P(1, 1);
  for (let i = 0; i < n; i++) {
    const t = o.plus(new P(i, i));
    s += keepSome(t, i);
    s += t.len2() % 1000;
  }
  return s;
}

function aliases(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = new P(i, 3);
    const b = id(a);
    s += a.x;
    // a's last use is above, but b is a
    b.y = b.y + i;
    s += b.y;
    const c = mk(i);
    const d: HasX = c;
    s += c.y;
    s += d.x;
  }
  return s;
}

function viaHeap(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const t = new P(i, 5);
    stash = t;
    s += t.x;
    // t's last use is above; the callee takes the same object back from the global (the count is 0 again)
    const back = takeStash();
    if (back !== null) s += back.y + back.x;
  }
  return s;
}

function children(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const h = new Holder(new P(i, i + 1));
    const c = h.child;
    s += h.child.x;
    // c is still used after h is freed (child objects only enter the zero count table)
    s += c.y;
    if (i % 50 === 0) kept.push(c);
  }
  return s;
}

function closures(xs: number[]): number {
  let s = 0;
  for (let i = 0; i < 2000; i++) {
    const k = i;
    xs.forEach((x) => {
      s += x * k;
    });
    const f = (y: number): number => y + k;
    s += f(i);
  }
  return s;
}

const fns: ((x: number) => number)[] = [];
function keepClosure(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const f = (y: number): number => y * i;
    if (i % 10 === 0) fns.push(f);
    s += f(2);
  }
  for (const f of fns) s += f(1);
  return s;
}

function arrays(n: number): number {
  let s = 0;
  const m = new Map<number[], number>();
  for (let i = 0; i < n; i++) {
    const a = [i, i + 1, i + 2];
    s += a[0]! + a[2]!;
    const b = [a[1]!, 4];
    if (i % 101 === 0) m.set(b, i);
    s += b.length;
  }
  for (const [k, v] of m) s += k[0]! + v;
  return s;
}

function boom(p: P, i: number): number {
  if (i % 7 === 3) throw new Error("boom " + p.x);
  return p.y;
}

function throwing(n: number): number {
  let s = 0;
  let caught = 0;
  for (let i = 0; i < n; i++) {
    try {
      const t = new P(i, 1);
      s += boom(t, i);
    } catch (e) {
      caught++;
    }
  }
  return s * 1000 + caught;
}

function literals(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const o = { a: i, b: "k" + (i % 3) };
    s += o.a + o.b.length;
  }
  return s;
}

function pick(s: string, k: number): string {
  if (k === 0) return s;
  return s.substring(0, k);
}

function strings(n: number): number {
  const base = "abcdefghij";
  const freq = new Map<string, number>();
  let total = 0;
  for (let i = 0; i < n; i++) {
    const k = i % 4;
    const a = base.substring(i % 7, (i % 7) + k);
    const whole = base.substring(0, 10);
    const e = (i % 3 === 0 ? "" : "x") + a;
    const f = a + "";
    freq.set(e, (freq.get(e) ?? 0) + 1);
    total += whole.length + f.length + e.length;
    const g = pick(base, k);
    total += g.length + base.length;
    const h = base.slice(0) + base.slice(2, 5);
    total += h.charCodeAt(h.length - 1);
  }
  let keys = "";
  for (const [key, v] of freq) keys += key + ":" + v + ",";
  return total * 7 + keys.length + base.length;
}

console.log("strings", strings(200000));
console.log("tuples", tuples(200000));
console.log("temps", temps(200000));
console.log("aliases", aliases(200000));
console.log("viaHeap", viaHeap(200000));
console.log("children", children(200000));
console.log("closures", closures([1, 2, 3]));
console.log("keepClosure", keepClosure(1000));
console.log("arrays", arrays(200000));
console.log("throwing", throwing(10000));
console.log("literals", literals(200000));
let ks = 0;
for (const p of kept) ks += p.x + p.y;
console.log("kept", kept.length, ks, box.p !== null ? box.p.x : -1, box.child.x);
