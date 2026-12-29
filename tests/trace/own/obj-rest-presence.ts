// fuzz F2 (docs/evidence/fuzz-20261029): object rest `{ a, ...rest }` copies an optional member only when the source
// has it as an own property (`in`, Object.keys). The sources here are written in declaration order: the run-time key
// order of the source is still approximated by the static one.
interface I { a: number; b?: string; c: string }
function show(label: string, o: object): void {
  console.log(label, JSON.stringify(o), Object.keys(o).join(","), "b" in o, "c" in o);
}
const i1: I = { a: 1, c: "x" };
const i2: I = { a: 2, b: "y", c: "z" };
const { a, ...rest } = i1;
console.log(a);
show("r1", rest);
const { a: a2, ...rest2 } = i2;
console.log(a2);
show("r2", rest2);
// taking the optional member itself
const { b, ...noB } = i1;
console.log(b);
show("r3", noB);
// in a parameter, a loop and an assignment pattern
function params({ c, ...others }: I): string {
  return c + ":" + Object.keys(others).join("+") + ":" + String("b" in others);
}
console.log(params(i1), params(i2));
for (const { a: _, ...r } of [i1, i2, { a: 3, b: "w", c: "v" }]) show("loop", r);
let restA: { b?: string; c: string } = { c: "" };
let aa = 0;
({ a: aa, ...restA } = i1);
console.log(aa);
show("assign", restA);
// several optional members
interface J { k: number; p?: number; q?: string; r?: boolean }
const js: J[] = [{ k: 0 }, { k: 1, q: "q" }, { k: 2, p: 2, r: true }, { k: 3, p: 3, q: "", r: false }];
for (const j of js) {
  const { k, ...jr } = j;
  console.log(k, JSON.stringify(jr), Object.keys(jr).join(","), "p" in jr, "q" in jr, "r" in jr);
}
// class instances: fields are own properties
class Pt { x = 1; y?: number; z = 3; }
const { x, ...yz } = new Pt();
console.log(x, JSON.stringify(yz), Object.keys(yz).join(","), "y" in yz);
// the reduced fuzz program (source in declaration order)
function fzId<T>(v: T): T {
  return v;
}
interface Or5 { a: number; b?: string; c: string }
const orv6: Or5 = fzId<Or5>({ a: (-2.5), c: " pad " });
const { a: orv6a, ...orv6rest } = orv6;
console.log(orv6a, Object.keys(orv6rest).join(","), "b" in orv6rest);
