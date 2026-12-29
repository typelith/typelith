// Object.groupBy against Node: key order, literal and number keys, iterables, the callback's index, a throwing callback.
interface Item { readonly name: string; readonly n: number }
const items: Item[] = [{ name: "b", n: 1 }, { name: "a", n: 2 }, { name: "b", n: 3 }, { name: "10", n: 4 }, { name: "2", n: 5 }];

const byName = Object.groupBy(items, (x) => x.name);
console.log(JSON.stringify(byName), Object.keys(byName).join());
console.log(byName["b"]?.length, byName["none"] === undefined);

const parity = Object.groupBy([1, 2, 3, 4], (x) => (x % 2 === 0 ? "even" : "odd"));
console.log(parity.even?.join(), parity.odd?.join());
const onlyOdd = Object.groupBy([1, 3], (x): "even" | "odd" => (x % 2 === 0 ? "even" : "odd"));
console.log(onlyOdd.even === undefined, onlyOdd.odd?.length);

const byNumber = Object.groupBy(["x", "yy", "zz"], (s) => s.length);
console.log(JSON.stringify(byNumber), byNumber[2]?.join());

console.log(JSON.stringify(Object.groupBy(new Set(["p", "q", "r"]), (_, i) => (i < 2 ? "first" : "rest"))));
console.log(JSON.stringify(Object.groupBy(new Map([["k", 1], ["l", 2]]), ([k]) => k)));
console.log(JSON.stringify(Object.groupBy([] as string[], (x) => x)));

try {
  Object.groupBy([1, 2], (x) => {
    if (x === 2) throw new Error("stop at " + x);
    return "k";
  });
} catch (e) {
  if (e instanceof Error) console.log(e.message);
}
