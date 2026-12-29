// The result of Array.prototype.map starts with Number storage and switches in place to Value storage at the first non-number result; this checks the visible result of each combination:
// all numbers, all strings, number then string, string then number, callback shortening the receiver (the rest is undefined), filter / push / writing other types into the result.

const xs: number[] = [];
for (let i = 0; i < 12; i++) xs.push(i);

const doubled = xs.map((x) => x * 2);
const labels = xs.map((x) => "n" + x);
const mixed: (number | string)[] = xs.map((x): number | string => (x < 5 ? x : "s" + x));
const mixed2: (number | string)[] = xs.map((x): number | string => (x < 5 ? "s" + x : x));
const objs = xs.map((x) => ({ v: x }));

const shrinking: number[] = [1, 2, 3, 4, 5, 6];
const mapped = shrinking.map((x, i) => {
  if (i === 1) shrinking.length = 3;
  return x * 10;
});

const evens = doubled.filter((x) => x % 4 === 0);
const grown: (number | string | undefined)[] = doubled.map((x) => x + 1);
grown.push("tail");
grown[0] = undefined;

console.log(doubled.join(","), doubled.length);
console.log(labels.join(","));
console.log(mixed.join(","), typeof mixed[3], typeof mixed[7]);
console.log(mixed2.join(","), typeof mixed2[3], typeof mixed2[7]);
console.log(objs.map((o) => o.v).reduce((a, b) => a + b, 0));
console.log(mapped.length, mapped.join(","), mapped[4] === undefined);
console.log(evens.join(","), grown.join(","), grown.length);
console.log([].map((x: number) => x).length, [7].map((x) => x / 0)[0], [0].map((x) => -x)[0]);
