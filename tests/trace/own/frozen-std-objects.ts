// Object.freeze closes the properties of an object of the library, not the state that the object keeps for itself.
let settle = (_: number): void => {};
const p = new Promise<number>((r) => { settle = r; });
const url = new URL("http://a/b"), list = [1, 2].values(), map = new Map([[1, 2]]);
const gen = (function* () { yield 1; yield 2; })();
for (const v of [p, url, list, map, gen] as object[]) Object.freeze(v);
settle(4);
url.hash = "x";
list.next();
gen.next();
map.set(3, 4);
console.log(await p, url.href, list.next().value, gen.next().value, map.size);
