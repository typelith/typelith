// STRLEAK-4: `items[i]` with a variable number index on a receiver that is not statically an array or a string
// (ArrayLike<T>, numeric index signatures, unions) reads / writes through the same element access as arrays and
// strings at run time, and the own property ToString(i) on other objects.
function sum(items: ArrayLike<number>): number { let s = 0; for (let i = 0; i < items.length; i++) s += items[i]!; return s; }
console.log(sum([1, 2, 3]));
console.log(sum({ length: 2, 0: 10, 1: 20 }));
function join(items: ArrayLike<string>): string { let s = ""; for (let i = 0; i < items.length; i++) s += items[i] + "|"; return s; }
console.log(join("héllo"), join(["a", "b"]), join({ length: 1, 0: "z" }));
function at(x: string | string[], i: number): string | undefined { return x[i]; }
console.log(at("abc", 1), at(["p", "q"], 1), at("abc", 5), at(["p"], -1), at("abc", 1.5));
function fill<T extends number[]>(xs: T, v: number): T { for (let i = 0; i <= xs.length - 1; i++) xs[i] = v + i; return xs; }
console.log(fill([0, 0, 0], 5), fill<number[]>([], 1));
function grow<T extends (string | number)[]>(xs: T, i: number, v: string): T { xs[i] = v; return xs; }
console.log(grow([1, 2], 2, "end"), grow([1, 2], 0, "start"));
function second<T extends readonly string[] | string>(x: T): string | undefined { return x[1]; }
console.log(second("xy"), second(["p", "q"]), second("x"));
function first<T>(xs: ArrayLike<T>): T | undefined { return xs.length > 0 ? xs[0] : undefined; }
console.log(first([7]), first("q"), first<number>([]));
