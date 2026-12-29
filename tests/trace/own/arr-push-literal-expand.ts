// xs.push(literals) appends one element at a time in the LLVM backend without allocating an argv array: several elements, return value, various storages, push in a loop
const a: (number | null)[] = [];
for (let i = 0; i < 5; i++) a.push(i);
const n = a.push(null, 7, 8);
console.log(a.join(","), n, a.length);
const nums: number[] = [1.5];
console.log(nums.push(2.5, 3.5), nums.join(","));
const strs: string[] = [];
let s = "x";
for (let i = 0; i < 3; i++) {
  s = s + i;
  strs.push(s, s + "!");
}
console.log(strs.join("|"));
class P {
  v: number;
  constructor(v: number) {
    this.v = v;
  }
}
const ps: P[] = [];
for (let i = 0; i < 100000; i++) ps.push(new P(i));
let t = 0;
for (const p of ps) t += p.v;
console.log(t);
const bs: boolean[] = [];
bs.push(true, false);
console.log(bs.join(","), bs.push(true));
function f(xs: number[]): number {
  return xs.push(xs.length * 2);
}
const q: number[] = [];
let z = 0;
for (let i = 0; i < 10; i++) z += f(q);
console.log(z, q.join(","));
