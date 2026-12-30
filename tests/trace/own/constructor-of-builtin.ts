// `constructor` of a value whose class is known only at run time: arrays and primitives have one too.
interface Named { constructor: { name: string } }
function name(x: Named) { return x.constructor.name; }
class A {}
console.log(name([1]), name(["a"]), name([]), name("s"), name(5), name(true), name(5n));
console.log(name(new Map()), name(new Set()), name(new Date(0)), name(new Uint8Array(1)), name(new Error("e")), name(new A()));
console.log(name({ constructor: { name: "own" } }));
function same(x: { constructor: unknown }, c: unknown) { return x.constructor === c; }
console.log(same([1], Array), same("s", String), same(1, Number), same(false, Boolean), same(1n, BigInt), same([1], String), same(new A(), A));
console.log("constructor" in [1]);
