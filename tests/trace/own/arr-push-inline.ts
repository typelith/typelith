// arr.push is inlined into generated code (with enough capacity only write the element and increment the length; otherwise call reserve to grow).
// Every storage (number, boolean, optional number, Value, object), every starting point (empty literal, literal with elements, after shrinking, after pop, results of Array.from / fill / map),
// across every growth boundary (0 → 4 → 8 → 16 …), the return value of push, several arguments, push through an alias, push of a freshly built object or string, push of itself.

function show(label: string, xs: readonly unknown[]): void {
  console.log(label, xs.length, JSON.stringify(xs.slice(0, 12)), xs.length > 12 ? JSON.stringify(xs[xs.length - 1]) : "");
}

const nums: number[] = [];
const lens: number[] = [];
for (let i = 0; i < 40; i++) lens.push(nums.push(i * 1.5));
show("nums", nums);
show("lens", lens);

const bools: boolean[] = [true];
for (let i = 0; i < 20; i++) bools.push(i % 3 === 0);
show("bools", bools);

const opt: (number | undefined)[] = [1, undefined];
for (let i = 0; i < 20; i++) opt.push(i % 4 === 0 ? undefined : i);
show("opt", opt);

const mixed: unknown[] = [];
for (let i = 0; i < 20; i++) mixed.push(i % 2 === 0 ? i : "s" + i);
mixed.push(null, undefined, true, { k: 1 }, [1, 2]);
show("mixed", mixed);

class Pt {
  constructor(public x: number, public y: number) {}
}
const pts: Pt[] = [new Pt(0, 0), new Pt(1, 1), new Pt(2, 2)];
for (let i = 3; i < 30; i++) pts.push(new Pt(i, i * i));
let ps = 0;
for (const p of pts) ps += p.x + p.y;
console.log("pts", pts.length, ps);

// push again after shrinking or pop (capacity remains, old values were released)
const strs: string[] = [];
for (let i = 0; i < 17; i++) strs.push("v" + i);
strs.length = 3;
for (let i = 0; i < 5; i++) strs.push("w" + i);
strs.pop();
strs.push("z");
show("strs", strs);

// several arguments, return value, through an alias
const a: number[] = [];
const b = a;
console.log("multi", a.push(1, 2, 3), b.push(4), a.push(), a.length, a.join(","));

// arrays from other sources
const filled = new Array<number>(5).fill(7);
filled.push(8);
const mapped = [1, 2, 3].map((x) => x * 10);
mapped.push(40, 50);
const from = Array.from("abc");
from.push("d");
show("filled", filled);
show("mapped", mapped);
show("from", from);

// arrays inside an array (each inner array grows from empty)
const grid: number[][] = [];
for (let r = 0; r < 12; r++) {
  const row: number[] = [];
  for (let c = 0; c <= r; c++) row.push(r * c);
  grid.push(row);
}
let gs = 0;
for (const row of grid) for (const v of row) gs += v;
console.log("grid", grid.length, grid[11]!.length, gs);

// push itself (a cycle)
const self: unknown[] = [];
self.push(self);
console.log("self", self.length, self[0] === self);

// push many times into one array, then pop everything
const big: number[] = [];
for (let i = 0; i < 100000; i++) big.push(i & 1023);
let bs = 0;
while (big.length > 0) bs += big.pop()!;
console.log("big", bs);
