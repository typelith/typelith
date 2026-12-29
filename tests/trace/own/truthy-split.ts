// truthy-split (mir/truthysplit.ts): when `a && b` / `a || b` is used as a condition, the merged value is only tested for truth: it is not materialized as number | boolean;
// each incoming edge computes truth itself. Covers: the falsy numbers (0, -0, NaN), booleans, a string / object side (generic truthiness), nesting, a side-effecting right side,
// a value with another use (the rule must not apply: print v after `const v = a && b`).

function trim(r: number[]): number {
  let ri = r.length;
  for (; ri && r[--ri] === 0;) r.pop();
  return r.length;
}

function andNum(a: number, b: number): string {
  return a && b ? "T" : "F";
}

function orNum(a: number, b: number): string {
  return a || b ? "T" : "F";
}

function mixed(n: number, f: boolean, s: string): string {
  let out = "";
  if (n && f) out += "a";
  if (n || f) out += "b";
  if (f && n) out += "c";
  if (s && n) out += "d";
  if (n || s) out += "e";
  if ((n && f) || s) out += "f";
  if (n && (f || s)) out += "g";
  return out === "" ? "-" : out;
}

let calls = 0;
function tick(v: number): number {
  calls++;
  return v;
}

// the right side has side effects: evaluated only when the left does not decide, the same number of times
function countdown(k: number, lim: number): number {
  let n = 0;
  while ((k > lim || tick(k)) && k-- > -3) n++;
  return n;
}

// the value has another use: v is number (a itself when a is falsy: 0 / NaN), unchanged
function keep(a: number, b: number): string {
  const v = a && b;
  const w = a || b;
  return (v ? "T" : "F") + String(v) + (w ? "T" : "F") + String(w);
}

function obj(o: { x: number } | undefined, n: number): string {
  return (o && n ? "T" : "F") + (o || n ? "T" : "F") + (n && o ? "T" : "F");
}

console.log("trim", trim([1, 0, 0]), trim([0, 0, 0]), trim([]), trim([0, 1]), trim([0 / 0, 0]));
const vals: number[] = [0, -0, 0 / 0, 1, -2.5, Infinity];
let s = "";
for (const a of vals) for (const b of vals) s += andNum(a, b) + orNum(a, b);
console.log("num", s);
s = "";
for (const n of vals) for (const f of [false, true]) for (const t of ["", "x"]) s += mixed(n, f, t) + " ";
console.log("mixed", s);
console.log("countdown", countdown(5, 2), calls, countdown(0, 9), calls, countdown(2, 0), calls);
s = "";
for (const a of vals) s += keep(a, 7) + " " + keep(a, 0) + " ";
console.log("keep", s);
console.log("obj", obj(undefined, 1), obj({ x: 1 }, 0), obj({ x: 1 }, 3), obj(undefined, 0 / 0));
