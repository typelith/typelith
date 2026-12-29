// StructuredClone of the value kinds the runtime has.
const src = { n: 1, s: "x", b: true, u: undefined as number | undefined, nested: { arr: [1, 2, [3]] as unknown[] } };
const c = structuredClone(src);
console.log(c !== src, c.nested !== src.nested, JSON.stringify(c), Object.keys(c).join(","));
c.nested.arr.push(4);
console.log(src.nested.arr.length, c.nested.arr.length);

interface Node { name: string; next: Node | null; peers: Node[] }
const a: Node = { name: "a", next: null, peers: [] };
const b: Node = { name: "b", next: a, peers: [a] };
a.next = b;
const cb = structuredClone(b);
console.log(cb.next!.next === cb, cb.peers[0] === cb.next, cb.next!.name);

const d = new Date(86400000);
const cd = structuredClone(d);
console.log(cd !== d, cd.getTime(), cd instanceof Date);

const m = new Map<string, number[]>([["k", [1]], ["j", [2, 3]]]);
const cm = structuredClone(m);
console.log(cm !== m, [...cm.keys()].join(","), cm.get("j")!.join("+"), cm.get("k") !== m.get("k"));
const st = new Set([1, 2, 3]);
console.log([...structuredClone(st)].join(","));

const buf = new Uint8Array([1, 2, 3, 4]);
const sub = buf.subarray(1, 3);
const pair = structuredClone({ buf, sub });
pair.buf[1] = 99;
console.log(buf[1], pair.sub[0], pair.sub.length, pair.sub.byteOffset, pair.sub.buffer === pair.buf.buffer);
const f64 = structuredClone(new Float64Array([1.5, -2]));
console.log(f64.length, f64[0], f64[1], f64 instanceof Float64Array);
const ab = structuredClone(new ArrayBuffer(8));
console.log(ab.byteLength);
const dv = structuredClone(new DataView(new ArrayBuffer(4), 1, 2));
console.log(dv.byteOffset, dv.byteLength, dv.buffer.byteLength);

const re = /a(b)c/gi;
re.lastIndex = 2;
const cre = structuredClone(re);
console.log(cre !== re, cre.source, cre.flags, cre.lastIndex, cre.test("xABC"));

const e = new RangeError("too far", { cause: { why: 1 } });
const ce = structuredClone(e);
console.log(ce instanceof RangeError, ce.name, ce.message, JSON.stringify(ce.cause), ce !== e);
class MyErr extends Error {
  constructor(m: string) { super(m); this.name = "MyErr"; }
}
const cme = structuredClone(new MyErr("mine") as Error);
console.log(cme.name, cme.message, cme instanceof MyErr);

const dict: Record<string, number> = { z: 1, a: 2 };
const cdict = structuredClone(dict);
console.log(Object.keys(cdict).join(","), cdict["a"]);

for (const bad of [() => 1, Promise.resolve(1), new WeakMap<object, number>()] as unknown[]) {
  try {
    structuredClone(bad);
    console.log("cloned?");
  } catch (err) {
    console.log("throws", (err as Error).name);
  }
}
try {
  structuredClone({ f: () => 1 });
} catch (err) {
  console.log("nested fn", (err as Error).name);
}
console.log(structuredClone(5), structuredClone("s"), structuredClone(null), structuredClone(undefined));
const arr2 = structuredClone([1, "a", null, [true]]);
console.log(JSON.stringify(arr2));
