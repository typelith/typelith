// Soundness probe z02_array_widen_ok. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const a: number[] = [1, 2];
const copy = [...a] as unknown[];
copy.push("x");
const sl: unknown[] = a.slice();
sl.push("y");
const ro: readonly unknown[] = a;
function sum(xs: readonly number[]): number { let s = 0; for (const x of xs) s += x; return s; }
const fresh: unknown[] = [1, 2];
fresh.push("z");
console.log(a.length, copy.length, typeof copy[2], sl.length, ro.length, sum(a), fresh.length);
const same: number[] = a;
same.push(3);
console.log(a.length, a[2]);
