// cases array-keep-storage must not hit: the copy is an allocation site (explicit copy) and may be used as a wider mutable array.
// Values written into a copy of number[] through unknown[] / (number | undefined)[] views (strings, undefined, empty slots from growing through a wide view) do not fit f64
// storage; when TFA sees such a write the whole program keeps no storage (--mir-stats: keep-storage off, unfit > 0), with the same result as Node.

const nums: number[] = [1, 2, 3];
nums.push(4);

// used as unknown[] after an explicit copy
const w: unknown[] = nums.slice();
w.push("x");
w[0] = true;
console.log(w.length, w.join(","));

const v = nums.slice(1) as unknown[];
v.unshift(null);
console.log(v.length, v.join(","));

const z: unknown[] = [...nums];
z.push({ k: 1 });
console.log(z.length, typeof z[4]);

// the remainder array's sentinel is undefined (the bigjs style)
const r: (number | undefined)[] = nums.slice(0, 2);
r.push(undefined);
console.log(r.length, r[2] === undefined, r.join(","));

// grow through a wide view: new slots are undefined
const g = nums.slice() as unknown[];
g.length = 6;
console.log(g.length, g[5] === undefined);

// in-place sort: sortWith writes back through a reference-storage work area and writes undefined at the end, so it is unprovable (the copy of toSorted is therefore reference storage anyway)
const s = nums.slice().sort((a: number, b: number): number => b - a);
console.log(s.join(","));
console.log(nums.toSorted((a: number, b: number): number => b - a).join(","));

// sorting a copy of (string | undefined)[]: reference storage, undefined goes last
const us: (string | undefined)[] = ["b", undefined, "a", undefined, "c"];
const usc = us.slice();
usc.sort();
console.log("sorted with undefined", usc.length, usc.join(","), usc[4] === undefined, us.join(","));

// the original array is unaffected
console.log(nums.join(","));
