// TFA proves a closure call's callee can only be one of 1–4 known functions; LLVM calls directly behind a function table slot guard (not through lith_invoke_args).
// The direct call must match the unified entry case by case: method values change this through .call (undefined → null, checked only when this is read); missing arguments are undefined and extra ones are dropped;
// results (number, boolean, string, object, undefined) are passed back as is; exceptions of the target propagate; arrow functions capturing variables (lifted) share the environment;
// with multiple targets the actual one is called; when the value at the same call site is none of them (out-of-range read of a function array gives undefined) it throws TypeError as before.

class Acc {
  k: number;
  constructor(k: number) {
    this.k = k;
  }
  get(x: number): number {
    return this.k + x;
  }
  twice(x: number): number {
    return x * 2 + 1;
  }
  label(a?: string, b?: string): string {
    return "k" + this.k + ":" + String(a) + ":" + String(b);
  }
  boom(x: number): number {
    if (x > 2) throw new Error("boom " + x);
    return x;
  }
}

function methodValues(objs: Acc[], n: number): number {
  let s = 0;
  const fs: ((x: number) => number)[] = [];
  for (let j = 0; j < 4; j++) fs.push(objs[j]!.twice);
  for (let i = 0; i < n; i++) {
    const o = objs[i & 3]!;
    const m = o.get;
    s += m.call(o, i & 15);
    s += fs[i & 3]!(i & 7);
  }
  return s;
}

function arity(o: Acc): void {
  const l = o.label;
  console.log(l.call(o), l.call(o, "a"), l.call(o, "a", "b"));
}

function thisChecks(o: Acc): void {
  const m = o.get;
  try {
    console.log(m.call(undefined, 1));
  } catch (e) {
    console.log("threw", e instanceof TypeError);
  }
}

function throwsThrough(o: Acc): void {
  const m = o.boom;
  let ok = 0;
  for (let i = 0; i < 5; i++) {
    try {
      ok += m.call(o, i);
    } catch (e) {
      console.log("caught", (e as Error).message, ok);
    }
  }
}

function lifted(n: number): string {
  let count = 0;
  const inc = (d: number): number => (count += d);
  const dec = (d: number): number => (count -= d * 2);
  const ops = [inc, dec];
  let last = 0;
  for (let i = 0; i < n; i++) last = ops[i % 2]!(i);
  return count + " " + last;
}

function kinds(flag: number): string {
  const pick = flag > 0 ? (x: number): number | string => x + 1 : (x: number): number | string => "s" + x;
  const objs = [(): { v: number } => ({ v: flag }), (): { v: number } => ({ v: -flag })];
  const bools = [(x: number): boolean => x > 0, (x: number): boolean => x < 0];
  return String(pick(flag)) + " " + objs[flag & 1]!().v + " " + bools[0]!(flag) + bools[1]!(flag);
}

function missing(): void {
  const fs: ((x: number) => number)[] = [(x) => x + 1, (x) => x * 3];
  let s = 0;
  for (let i = 0; i < 3; i++) {
    try {
      s += fs[i]!(i);
    } catch (e) {
      console.log("not a function at", i, e instanceof TypeError, s);
    }
  }
}

const objs: Acc[] = [];
for (let i = 0; i < 4; i++) objs.push(new Acc(i));
console.log(methodValues(objs, 100000));
arity(objs[1]!);
thisChecks(objs[2]!);
throwsThrough(objs[3]!);
console.log(lifted(1001));
console.log(kinds(3), kinds(-2));
missing();
