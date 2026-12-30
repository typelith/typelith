// A tuple whose length, elements and storage change behind its type, read in every way a release build can shorten. A read gives the value of
// JavaScript, or a TypeError where the element is used: never another value.
type Pair = [number, number];
type Text = [string, string];
type Mixed = [number, string, boolean];
class P { constructor(x: number) { this.x = x; } x: number; twice() { return this.x * 2; } }
type Objects = [P, P];
// What Node gives for each case, in order. Here a case gives that value, or a TypeError where the element is used
const node: string[] = [
  "number 7", "number 6", "number 43", "number 7", "number 35", "number 2", "number 4", "number 7", "number 7", "number 6", "string 2,7,4", "number 7", "number 6",
  "number 43", "number 7", "number 35", "number 3", "number 5", "number 14", "number 14", "number 6", "string 2,7,4", "number NaN", "number 6", "number NaN",
  "number NaN", "number NaN", "number 1", "number 3", "number 3", "number 3", "number 6", "string 2,NaN,4", "number NaN", "number NaN", "number NaN", "number NaN",
  "number NaN", "number 0", "number NaN", "number 0", "number 0", "number NaN", "string 2,NaN,4", "number 7", "number 6", "number 43", "number 7", "number 35",
  "number 9", "number 11", "number NaN", "number NaN", "number 6", "string 2,7,4", "string 3s", "number 6", "number NaN", "string 3s", "string 03s3s3s3s3s", "number 2",
  "number 4", "string 3s", "string 3s", "number 6", "string 2,3s,4", "string [object Object]4", "number NaN", "string 40[object Object]", "string [object Object]4",
  "string 0[object Object]4[object Object]4[object Object]4[object Object]4[object Object]4", "number 2", "string [object Object]1", "string 0[object Object]4",
  "string 0[object Object]4", "number NaN", "string 2,[object Object]4,4", "number 4", "number 0", "number 40", "number 4", "number 20", "number 2", "number 1",
  "number 4", "number 4", "number 0", "string 2,4,4", "string 31,2", "number 6", "number NaN", "string 31,2", "string 031,231,231,231,231,2", "number 2", "number 4",
  "string 31,2", "string 31,2", "number 6", "string 2,31,2,4", "number 5", "number 2", "number 41", "number 5", "number 25", "number 2", "number 2", "number 5",
  "number 5", "number 2", "string 2,5,4", "number NaN", "number 6", "number NaN", "number NaN", "number NaN", "number 1", "number 3", "number 3", "number 3", "number 6",
  "string 2,NaN,4", "string 0xxxxxxxxxxxxxxxxxxxx", "string 1xxxxxxxxxxxxxxxxxxx", "string 10xxxxxxxxxx", "string 19x", "number 20", "number NaN", "number NaN",
  "TypeError", "number NaN", "TypeError", "number 7", "TypeError", "TypeError", "TypeError", "number 2", "TypeError", "TypeError", "TypeError", "number NaN", "TypeError",
  "number NaN", "TypeError", "string [object Object]11", "TypeError", "TypeError", "string 11", "TypeError", "TypeError", "string () => 111", "TypeError", "number NaN",
  "TypeError", "TypeError", "TypeError", "number NaN", "TypeError", "number 3", "TypeError", "number NaN", "string [object Object]11", "TypeError", "number 4",
  "number 3", "number 2", "number NaN", "number NaN", "number 2", "number 0", "number NaN", "number NaN", "number 0", "undefined undefined", "number NaN", "number NaN",
  "undefined undefined", "undefined undefined", "number NaN", "number NaN", "undefined undefined", "number 2", "string ab", "string ab", "number 2", "number 0",
  "number NaN", "number NaN", "number 0",
];
let checked = 0, wrong = 0;
function same(name: string, f: () => unknown): void {
  let got: string;
  try { const v = f(); got = typeof v + " " + String(v); } catch (e) { got = e instanceof TypeError ? "TypeError" : "threw " + String(e); }
  if (got !== node[checked] && got !== "TypeError") { wrong++; console.log("wrong", name, "|", got, "| Node:", node[checked]); }
  checked++;
}

const sum = (p: Pair) => p[0] + p[1];
const first = (p: Pair) => p[0] * 2;
const swap = ([a, b]: Pair) => b * 10 + a;
const join = (p: Text) => p[0].length + p[1].length;
const upper = ([a, b]: Text) => a.toUpperCase() + b.toUpperCase();
const mixed = ([n, s, b]: Mixed) => (b ? n + 1 : n - 1) + s.length;
const objects = (o: Objects) => o[0].twice() + o[1].x;
function maybe(p: Pair | undefined) { return p === undefined ? 0 : p[0] + p[1]; }
function loop(p: Pair) { let s = 0; for (let i = 0; i < 5; i++) s += p[0] + p[1]; return s; }
function lengths(p: Pair) { let s = 0; for (let i = 0; i < (p.length as number); i++) s += p[i]!; return s; }
function iterate(p: Pair) { let s = 0; for (const x of p) s += x; return s; }
function rest([a, ...more]: Pair) { return a + more.length; }

// what an alias can make of a tuple
const states: [string, (a: unknown[]) => void][] = [
  ["same", () => {}],
  ["pushed", (a) => { a.push(7); }],
  ["popped", (a) => { a.pop(); }],
  ["emptied", (a) => { a.length = 0; }],
  ["extended", (a) => { a.length = 9; }],
  ["string", (a) => { a[1] = "s"; }],
  ["object", (a) => { a[0] = { x: 1 }; }],
  ["null", (a) => { a[0] = null; }],
  ["array", (a) => { a[1] = [1, 2]; }],
  ["boolean", (a) => { a[0] = true; }],
  ["large", (a) => { for (let i = 0; i < 100; i++) a.push(i); a.length = 1; }],
];
for (const [name, change] of states) {
  const numbers: Pair = [3, 4];
  change(numbers as unknown[]);
  same(name + " sum", () => sum(numbers));
  same(name + " first", () => first(numbers));
  same(name + " swap", () => swap(numbers));
  same(name + " maybe", () => maybe(numbers));
  same(name + " loop", () => loop(numbers));
  same(name + " length", () => ((p: Pair) => p.length as number)(numbers));
  same(name + " rest", () => rest(numbers));
  same(name + " lengths", () => lengths(numbers));
  same(name + " iterate", () => iterate(numbers));
  const list: Pair[] = [[1, 1], numbers, [2, 2]];
  same(name + " element", () => first(list[1]!));
  same(name + " map", () => list.map(sum).join());
}

// strings where numbers are promised, in a loop whose check could be moved out of it
function hot(p: Pair, alias: unknown[], at: number): number {
  let s = 0;
  for (let i = 0; i < 20; i++) { if (i === at) alias[0] = "x"; s += p[0]; }
  return s;
}
for (const at of [0, 1, 10, 19]) { const p: Pair = [1, 2]; same("hot " + at, () => hot(p, p as unknown[], at)); }
{ const p: Pair = [1, 2]; same("hot never", () => hot(p, p as unknown[], 99)); }
function shrink(p: Pair, alias: unknown[]): number { let s = 0; for (let i = 0; i < 4; i++) { if (i === 2) alias.length = 0; s += p[1]; } return s; }
{ const p: Pair = [1, 2]; same("shrink", () => shrink(p, p as unknown[])); }
// two reads of one tuple with a write between them
function between(p: Text, alias: unknown[]) { const x = p[0]; alias[1] = 5; alias.length = 2; return x.length + p[1].length; }
{ const p: Text = ["ab", "c"]; same("between", () => between(p, p as unknown[])); }

for (const bad of [5, null, undefined, {}, [], () => 1, 1n, true, new P(1)] as unknown[]) {
  const text: Text = ["ab", "cd"];
  (text as unknown[])[1] = bad;
  same("text " + String(bad), () => upper(text));
  if (!(Array.isArray(bad) || typeof bad === "function")) same("text length " + typeof bad, () => join(text));
  const pair: Objects = [new P(1), new P(2)];
  (pair as unknown[])[0] = bad;
  if (!(bad instanceof P)) same("object " + String(typeof bad), () => objects(pair));
  const m: Mixed = [1, "a", true];
  (m as unknown[])[0] = bad;
  same("mixed " + String(typeof bad), () => mixed(m));
}
// numbers in unboxed storage seen as a tuple of another type
const unboxed: number[] = [1.5, 2.5];
same("unboxed", () => upper((unboxed as unknown[] as unknown as { t: Text }["t"])));
unboxed.push(3.5);
const seen: [number, number] = [0, 0];
(seen as unknown[]).splice(0, 2, ...unboxed);
same("spliced", () => sum(seen));
same("spliced length", () => ((p: Pair) => p.length as number)(seen));
// a value that is only said to be a tuple
function pretend<T extends object>(x: object): T { return x as T; }
function said(f: () => unknown): Pair { return (f as () => Pair)(); }
for (const [name, bad] of [["object", { length: 2 }], ["function", () => 1], ["class", new P(1)], ["map", new Map()], ["strings", ["a", "b"]], ["none", []]] as [string, object][]) {
  same("pretended length " + name, () => pretend<Pair>(bad).length as number);
  same("pretended element " + name, () => sum(pretend<Pair>(bad)));
  same("said " + name, () => sum(said(() => bad)));
  same("said length " + name, () => said(() => bad).length as number);
}
console.log(checked, "checked,", wrong, "wrong");
