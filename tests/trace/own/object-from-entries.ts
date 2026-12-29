const show = (f: () => unknown): void => {
  try { console.log(f()); } catch (e) { console.log(e instanceof TypeError ? "TypeError" : e instanceof Error ? e.message : "?"); }
};
const ages = Object.fromEntries([["ann", 30], ["bob", 41]]);
console.log(ages, ages["ann"], ages["none"]);
const total: number = Object.values(ages).length + (ages["bob"] ?? 0);
console.log(total);

// integer keys come first, a repeated key keeps its place and takes the last value
console.log(Object.fromEntries([["b", 1], [2, 2], ["a", 3], [1, 4], ["b", 5]]));
console.log(Object.fromEntries([[1, "a"], ["1", "b"], [1, "c"]]));
console.log(Object.fromEntries([["length", 1], ["", 2], ["x y", 3], ["__proto__", 4]]).length);
console.log(Object.fromEntries([]), Object.fromEntries(new Map<string, number>()));

// any iterable: a Map, URLSearchParams, a generator, Object.entries
console.log(Object.fromEntries(new Map([["k", [1, 2]], ["l", []]])));
console.log(Object.fromEntries(new URLSearchParams("a=1&b=2&a=3")));
console.log(Object.fromEntries(Object.entries({ x: 1, y: 2 }).map(([k, v]) => [k + k, v])));
function* pairs(end: () => void): Generator<[string, number]> {
  try { yield ["p", 1]; yield ["q", 2]; } finally { end(); }
}
console.log(Object.fromEntries(pairs(() => console.log("done"))));

// what is not an entry closes the iterator; the value is a plain object that can grow
function* bad(): Generator<[string, number]> {
  try { yield ["p", 1]; yield 7 as unknown as [string, number]; } finally { console.log("closed"); }
}
show(() => Object.fromEntries(bad()));
show(() => Object.fromEntries(null as unknown as [string, number][]));
show(() => Object.fromEntries(5 as unknown as [string, number][]));
const grow = Object.fromEntries([["a", 1]]);
grow["z"] = 26;
delete grow["a"];
console.log(grow, JSON.stringify(grow), Object.keys(grow), "z" in grow);
