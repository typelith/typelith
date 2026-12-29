// Generators: next() results, for...of, spread, Map iteration and Array.from over iterators.
function* count(n: number): Generator<number, string, unknown> {
  for (let i = 0; i < n; i++) {
    yield i;
  }
  return "done";
}
const g = count(3);
console.log(JSON.stringify(g.next()));
console.log(JSON.stringify(g.next()));
console.log(JSON.stringify(g.next()));
console.log(JSON.stringify(g.next()));
console.log(JSON.stringify(g.next()));
for (const x of count(4)) console.log("x", x);
console.log([...count(5)].join(","));
const m = new Map<string, number>([["a", 1], ["b", 2]]);
for (const [k, v] of m) console.log(k, v);
for (const k of m.keys()) console.log("key", k);
console.log(Array.from(m.values(), (v) => v * 10));
