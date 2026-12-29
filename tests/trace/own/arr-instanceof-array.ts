// x instanceof Array behaves like Array.isArray.
const xs: unknown[] = [[1], "s", { length: 1 }, 3, null, new Map<number, number>()];
for (const x of xs) console.log(x instanceof Array, Array.isArray(x));
const v: unknown = [1, 2];
if (v instanceof Array) console.log(v.length);

console.log([] instanceof Array);
