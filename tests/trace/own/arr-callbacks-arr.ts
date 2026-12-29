// Array callbacks receive (element, index, array); reduceRight, copyWithin, new Array(n).
const xs = [1, 2, 3, 4, 5];
console.log(xs.map((x, i, arr) => x * i + arr.length));
console.log(xs.filter((x, i, a) => a[i]! > 2), xs.map((x) => x * 2));
console.log(xs.reduceRight((acc, x, i, a) => acc + "" + x + i + a.length, ""));
console.log(xs.reduceRight((acc: number[], x) => { acc.push(x); return acc; }, []));
console.log(xs.reduce((acc, x, i, a) => acc + x * a[a.length - 1 - i]!, 0));
console.log([1, 2, 3, 4, 5].copyWithin(0, 3), [1, 2, 3, 4, 5].copyWithin(1, 0, 3), [1, 2, 3, 4, 5].copyWithin(-2, -4, -1));
console.log([1, 2, 3, 4, 5].copyWithin(2, 0), [1, 2, 3].copyWithin(0, 1, 99));
const a = new Array<number>(3);
console.log(a.length, a[0] === undefined, a[2] === undefined);
const b = Array<string>(2);
b[0] = "x";
console.log(b.length, b[0], new Array<number>().length);
const filled = new Array<number>(4).fill(7);
console.log(filled);
try {
  new Array<number>(-1);
} catch (e) {
  console.log(e instanceof RangeError, (e as RangeError).message);
}
xs.forEach((x, i, arr) => {
  if (i === 0) console.log(arr === xs);
});
console.log(xs.some((x, i, arr) => arr.length === x), xs.every((x, i, arr) => x <= arr.length));
console.log(xs.find((x, i, arr) => x === arr.length), xs.findIndex((x, i, a) => x === a[2]));
const ro: readonly number[] = xs;
console.log(ro.map((x, i, arr) => arr.length - x));
