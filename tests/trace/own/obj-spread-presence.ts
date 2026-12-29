// fuzz F1 (docs/evidence/fuzz-20261029): object spread copies an optional member only when the source has it as an
// own property, and a nullish source contributes no keys (`in`, Object.keys, JSON). The sources here are written in
// declaration order: the run-time key order of a spread source is still approximated by the static one.
interface Sh { a: number; b: string; c?: number }
interface Opt { c?: number; d?: string }
class P { x: number = 1; y?: string; constructor(y?: string) { if (y !== undefined) this.y = y; } }

function show(label: string, o: object): void {
  console.log(label, JSON.stringify(o), Object.keys(o).join(","), "c" in o, "d" in o);
}

const s1: Sh = { a: 1, b: "x" };
const s2: Sh = { a: 2, b: "y", c: 3 };
interface ShU { a: number; b: string; c?: number | undefined }
const s3: ShU = { a: 4, b: "z", c: undefined };
show("s1", { ...s1 });
show("s2", { ...s2 });
show("s3", { ...s3 });
const o1: Opt = {};
const o2: Opt = { d: "dd" };
const o3: Opt = { c: 7, d: "e" };
// later optional spread: the value comes from the last source that has the key
show("m1", { ...s2, ...o1 });
show("m2", { ...s2, ...o2 });
show("m3", { ...s1, ...o3 });
show("m4", { ...o3, ...s1 });
show("m5", { ...o2, c: 5, ...o1 });
// nullable sources
function nul(x: Sh | undefined, y: Opt | null): void {
  const r = { ...x, ...y, z: 0 };
  show("n", r);
}
nul(undefined, null);
nul(s1, o2);
nul(s2, null);
nul(undefined, o3);
// class instances: fields are own properties
show("p1", { ...new P() });
show("p2", { ...new P("q") });
// side effects in source order
let k = 0;
function f(): number { k++; return k * 10; }
show("e", { a: f(), ...o3, b: f() });
const typed: Sh = { ...s1, a: f() };
console.log(typed.a, typed.b, typed.c, "c" in typed);
const arr: Sh[] = [s1, s2, { a: 4, b: "z" }];
const copies: Sh[] = arr.map((o: Sh): Sh => ({ ...o, b: o.b + "!" }));
for (const o of copies) show("arr", o);
// four optional members (16 shapes)
interface Q { p?: number; q?: number; r?: number; s?: number }
const qs: Q[] = [{}, { p: 1 }, { q: 2, s: 4 }, { p: 1, q: 2, r: 3, s: 4 }, { r: 3 }];
for (const q of qs) {
  const c = { ...q, t: 0 };
  console.log(JSON.stringify(c), Object.keys(c).join(","), "p" in c, "s" in c);
}
// the reduced fuzz program
interface Sh57 { a: number; b: string; c?: number }
function shf58(o: Sh57): string {
  return String(o.a) + o.b + String(o.c ?? "none") + String("c" in o);
}
const shs59: Sh57[] = [{ a: -0, b: "q" }, { a: NaN, b: "" }, { a: 1.5, b: "r", c: -0 }];
const shs592: Sh57 = { ...shs59[1]!, a: 9 };
console.log(shf58(shs592), JSON.stringify(shs592));
