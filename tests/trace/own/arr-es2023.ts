// ES2019-ES2023 array methods: at, with, toReversed/toSorted/toSpliced, findLast, flat,
// flatMap, includes/lastIndexOf fromIndex, Array.of/from, variadic new Array, reduce without
// an initial value, thisArg, predicates returning non-boolean values.
const xs = [3, 1, 4, 1, 5, 9, 2, 6];
console.log(xs.at(-1), xs.at(0), xs.at(100), xs.with(1, 7), xs.with(-1, 0), xs.toReversed(), xs.toSorted(), xs);
console.log(xs.toSorted((a, b) => b - a), xs.toSpliced(1, 2), xs.toSpliced(1), xs.toSpliced(2, 0, 10, 11), xs.toSpliced(-2, 1));
console.log(xs.findLast((x) => x < 4), xs.findLastIndex((x) => x > 100), xs.findLastIndex((x) => x === 1));
console.log([[1, 2], [3, [4, 5]]].flat(), [[1, 2], [3, [4, [6]]]].flat(Infinity), [[[1]]].flat(0), xs.flatMap((x) => [x, x * 2]));
console.log(xs.includes(1, 2), xs.includes(3, 1), xs.includes(6, -1), xs.indexOf(1, 2), xs.lastIndexOf(1, 2), xs.lastIndexOf(1), xs.lastIndexOf(3, -9));
console.log([...xs.keys()], [...xs.values()].length, [...xs.entries()][1]);
console.log(Array.of(1, 2, 3), Array.of<string>(), Array.from("héllo𝒢"), Array.from([1, 2], (x, i) => x * 10 + i));
console.log(Array.from(new Set([1, 1, 2])), Array.from(new Map([["k", 1]])));
console.log(new Array(3).length, new Array("a", "b", "c"), new Array(1, 2), Array(2).length, Array("x", "y"));
console.log(xs.reduce((a, b) => a + b), xs.reduceRight((a, b) => a + "," + b, ""), [5].reduce((a, b) => a * b), ["a", "b"].reduceRight((a, b) => a + b));
try {
  ([] as number[]).reduce((a, b) => a + b);
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
try {
  xs.with(8, 0);
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
console.log(xs.filter((x) => x % 2), xs.some((x) => (x > 8 ? "yes" : "")), xs.every((x) => x), xs.find((x) => x > 4 && x), xs.findIndex((x) => (x === 9 ? 1 : 0)));
const counter = { n: 0 };
xs.forEach((x: number) => {
  counter.n += x;
});
const shifted = xs.map((x: number) => {
  return x + counter.n;
});
console.log(counter.n, shifted, xs.toString(), String(xs), `${[1, [2, 3]]}`);
const words = ["pear", "fig", "apple"];
console.log(words.toSorted(), words, words.toSorted((a, b) => a.length - b.length));
