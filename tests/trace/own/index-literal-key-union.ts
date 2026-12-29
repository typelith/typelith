// `o[k]` with a key typed as a finite union of literals (keyof, enum members) on objects without an
// index signature: one branch per key to the named property access, so class fields, accessors, class values'
// statics and shapes behave as with `o.a`.
type K = "a" | "b";
class Acc {
  v = 1;
  get a(): number { console.log("get a"); return this.v; }
  set a(x: number) { console.log("set a", x); this.v = x; }
  b = 20;
}
const acc = new Acc();
function key(b: boolean): K { return b ? "a" : "b"; }
console.log(acc[key(true)], acc[key(false)]);
acc[key(true)] = 5;
acc[key(false)] += 1;
console.log(acc.v, acc.b);
const shape: { a: number; b: string } = { a: 3, b: "x" };
function showShape(ks: (keyof typeof shape)[]): string { return ks.map((k) => String(shape[k])).join(","); }
console.log(showShape(["b", "a"]));
enum E { Lo = 1, Hi = 2 }
const byE: Record<E, string> = { [E.Lo]: "lo", [E.Hi]: "hi" };
function pickE(b: boolean): E { return b ? E.Lo : E.Hi; }
console.log(byE[pickE(true)], byE[pickE(false)]);
class Statics { static a = 7; static b = 8; }
function stat(k: K): number { return Statics[k]; }
console.log(stat("a"), stat("b"));
const counts: { [P in K]: number } = { a: 0, b: 0 };
for (const k of ["a", "b", "a"] as K[]) counts[k]++;
console.log(counts.a, counts.b);
