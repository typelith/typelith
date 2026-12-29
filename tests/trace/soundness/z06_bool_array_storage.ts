// boolean[] literals use i32 storage ($ArrayI32): honest reads and writes, push, shortening length, the runtime's array methods
const a: boolean[] = [true, false, true];
console.log(a[0], a[1], a[2], a[3], a.length);
a[1] = true;
a.push(false);
a[a.length] = true;
console.log(a.join(","), a.length, a.indexOf(false), a.includes(true));
let n = 0;
for (let i = 0; i < a.length; i++) if (a[i]!) n++;
console.log(n);
const e: boolean[] = [];
for (let i = 0; i < 40; i++) e.push(i % 3 === 0);
console.log(e.filter((x) => x).length, e.map((x) => !x).slice(0, 4).join("|"), e.reverse()[0]);
const copy = a.slice();
copy.sort();
console.log(copy.join(","), JSON.stringify(a), String(a));
const v: (boolean | undefined)[] = [true, undefined];
console.log(v[0], v[1]);
function count(xs: boolean[]): number { let c = 0; for (const x of xs) if (x) c++; return c; }
console.log(count(a), count(e), count([false, false]));
const ro: readonly boolean[] = a;
console.log(ro[0], ro.length);
a.length = 2;
console.log(a.join(","));
a.fill(false);
console.log(a.join(","));
const nested: boolean[][] = [[true], [false, true]];
console.log(nested[1]![1], nested.length);
class F { flags: boolean[] = [false, false, false]; }
const f = new F();
f.flags[2] = true;
console.log(f.flags.join(","), f.flags[2]! && !f.flags[0]!);
