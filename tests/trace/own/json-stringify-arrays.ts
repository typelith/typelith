// JSON.stringify of arrays: nesting, holes of undefined / functions become null.
console.log(JSON.stringify([]));
console.log(JSON.stringify([1, "two", true, null]));
console.log(JSON.stringify([[1, 2], [], [[3]]]));
const xs: (number | undefined)[] = [1, undefined, 3];
console.log(JSON.stringify(xs));
const fs: (() => number)[] = [() => 1];
console.log(JSON.stringify(fs));
const mixed: unknown[] = [1, "a", undefined, null, [undefined], () => 2, NaN];
console.log(JSON.stringify(mixed));
const big: number[] = [];
for (let i = 0; i < 20; i++) big.push(i * i);
console.log(JSON.stringify(big));
