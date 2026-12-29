// A constant index written on a union of an array and an object with numeric names goes through the
// property write table's array rows (number and value arrays, append at length) and the object's slot.
function s(x: number[] | { 0: number }) { x[0] = 9; return x[0]; }
const a = [1, 2];
console.log(s(a), a[0], a.length);
const o = { 0: 5 };
console.log(s(o), o[0]);
function put(x: (string | number)[] | { 1: string | number }, v: string | number) { x[1] = v; return x[1]; }
const mixed: (string | number)[] = [1, 2, 3];
console.log(put(mixed, "two"), mixed);
const nums: number[] = [4];
console.log(put(nums as (string | number)[], 7), nums);
console.log(put({ 1: 0 }, "obj"));
function err(x: number[] | { 0: number }) { try { x[0] = 1; console.log("ok", x[0]); } catch (e) { console.log((e as Error).name); } }
err([]);
