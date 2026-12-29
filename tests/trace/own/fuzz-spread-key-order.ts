// fuzz2 (follow-up of the spread fix): the key order of `{ c: 3, ...base }` is c, then base's own keys in run-time order (CopyDataProperties); later explicit keys
// go last only when the source lacks them. The member order of the source's static type can differ from run time (structural subtypes: literals or class instances with another field order, extra keys),
// and lith reserves places for "keys that will certainly be written" by the static type, so the key order follows the static type. Not fixed: the slot order of a fixed-shape literal class is
// fixed at construction; getting insertion order needs TYPE_HAS_KEY_ORDER (see the fuzz2 receipt).
const base1 = { b: 1, a: 2, z: 0 };
const base: { a: number; b: number } = base1;
console.log(Object.keys({ c: 3, ...base }).join(","));
console.log(Object.keys({ ...base, c: 3 }).join(","));
class K { b = 1; a = 2; }
const kk: { a: number; b: number } = new K();
console.log(Object.keys({ c: 3, ...kk }).join(","), JSON.stringify({ ...kk, c: 3 }));
