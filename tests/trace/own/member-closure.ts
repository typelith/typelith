// invoke-member-closure (mir/invokeclosure.ts): when the member value read by `o.m(x)` can only be closures of known functions, rewrite to "read member + closure call",
// which takes the direct and guarded inlining paths.
// Hits: an object literal as a module (members are closures capturing state, called through an interface in a loop), function-typed class fields, the implementations of two modules (2 targets).
// Edges (results must match Node): the member is reassigned, rewritten after escaping through a structural type / unknown, optional members, function-valued members using `this`,
// a null receiver, a member that reads as a non-function, captured variables with TDZ checks.

interface Grid {
  isDark(r: number, c: number): boolean;
  size(): number;
  name: string;
}

function makeGrid(n: number, seed: number): Grid {
  const cells: boolean[] = [];
  let count = 0;
  const self: Grid = { isDark: m_isDark, size: m_size, name: "g" + seed };
  function m_isDark(r: number, c: number): boolean {
    if (r < 0 || r >= count || c < 0 || c >= count) throw new Error("bad cell " + r + "," + c);
    return cells[r * count + c]!;
  }
  function m_size(): number {
    return count;
  }
  count = n;
  let s = seed;
  for (let i = 0; i < n * n; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    cells.push(s % 7 < 3);
  }
  return self;
}

function score(g: Grid): number {
  const n = g.size();
  let lost = 0;
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      let k = 0;
      if (g.isDark(r, c)) k++;
      if (g.isDark(r + 1, c)) k++;
      if (g.isDark(r, c + 1)) k++;
      if (g.isDark(r + 1, c + 1)) k++;
      if (k === 0 || k === 4) lost += 3;
    }
  }
  return lost;
}

console.log("score", score(makeGrid(20, 7)), score(makeGrid(13, 99)));

// two implementations (two different closure functions) reaching the same call site
interface Shape {
  area(k: number): number;
}

function square(s: number): Shape {
  const side = s;
  return { area: (k: number): number => side * side * k };
}

function circle(r: number): Shape {
  const rad = r;
  return { area: function (k: number): number { return Math.floor(rad * rad * 3 * k); } };
}

let total = 0;
const shapes: Shape[] = [square(3), circle(2), square(5), circle(4)];
for (let i = 0; i < 40; i++) total += (shapes[i % 4] as Shape).area(i);
console.log("areas", total);

// a function-typed class field
class Sorter {
  cmp: (a: number, b: number) => number;
  constructor(desc: boolean) {
    const sign = desc ? -1 : 1;
    this.cmp = (a: number, b: number): number => sign * (a - b);
  }
  sort(xs: number[]): number[] {
    const a = xs.slice();
    for (let i = 1; i < a.length; i++) {
      const v = a[i]!;
      let j = i - 1;
      while (j >= 0 && this.cmp(a[j]!, v) > 0) {
        a[j + 1] = a[j]!;
        j--;
      }
      a[j + 1] = v;
    }
    return a;
  }
}

console.log("sorted", new Sorter(false).sort([5, 3, 9, 1, 7]).join(","), new Sorter(true).sort([5, 3, 9, 1, 7]).join(","));

// the member is reassigned: two functions in the set, the one of the moment is called
interface Op {
  apply(x: number): number;
}

const op: Op = { apply: (x: number): number => x + 1 };
let acc = 0;
for (let i = 0; i < 6; i++) {
  if (i === 3) op.apply = (x: number): number => x * 10;
  acc += op.apply(i);
}
console.log("reassigned", acc);

// rewritten after escaping through a structural type / unknown
interface Hook {
  run(x: number): number;
}

const hook: Hook = { run: (x: number): number => x - 1 };
function patch(u: unknown): void {
  (u as { run: (x: number) => number }).run = (x: number): number => x * x;
}
let h = hook.run(5);
patch(hook);
h += hook.run(5);
console.log("escaped", h);

// an optional member (static type is not a function type): not rewritten
interface Maybe {
  f?: (x: number) => number;
}

const m1: Maybe = { f: (x: number): number => x + 100 };
const m2: Maybe = {};
console.log("optional", m1.f !== undefined ? m1.f(1) : -1, m2.f !== undefined ? m2.f(1) : -1);

// a null receiver: GET throws TypeError first, arguments are not evaluated
let evaluated = 0;
function arg(): number {
  evaluated++;
  return 1;
}
const grids: (Grid | null)[] = [makeGrid(2, 1), null];
for (const g of grids) {
  try {
    console.log("dark", (g as Grid).isDark(0, arg()));
  } catch (e) {
    console.log("caught", e instanceof TypeError, evaluated);
  }
}

// the member was changed through unknown to a non-function value: the call throws TypeError
interface Fn1 {
  go(x: number): number;
}

const fn1: Fn1 = { go: (x: number): number => x * 2 };
function spoil(u: unknown): void {
  (u as { go: unknown }).go = 42;
}
console.log("go", fn1.go(4));
spoil(fn1);
try {
  console.log("go", fn1.go(4));
} catch (e) {
  console.log("not callable", e instanceof TypeError);
}

// control flow in the arguments, the exception thrown inside the callee
try {
  const g = makeGrid(3, 5);
  console.log("cond", g.isDark(1, evaluated > 0 ? 2 : 0), g.isDark(5, 0));
} catch (e) {
  console.log("thrown", (e as Error).message);
}
