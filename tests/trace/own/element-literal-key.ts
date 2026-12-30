// An element access whose key has a string literal type is the access to that property, on arrays, strings, tuples and typed arrays too.
function len(x: number[], k: "length") { return x[k]; }
console.log(len([1, 2], "length"));
function lenOf(x: string, k: "length") { return x[k]; }
console.log(lenOf("abc", "length"));
function lenOfBytes(x: Uint8Array, k: "length" | "byteLength") { return x[k]; }
console.log(lenOfBytes(new Uint8Array(3), "length"), lenOfBytes(new Uint8Array(4), "byteLength"));
function tuple(x: [string, number], k: "length" | "0" | "1") { return x[k]; }
console.log(tuple(["a", 1], "length"), tuple(["a", 1], "0"), tuple(["a", 1], "1"));
function either(x: number[] | string, k: "length") { return x[k]; }
console.log(either([1], "length"), either("ab", "length"));
function readonlyLen(x: readonly string[], k: "length" | 0) { return x[k]; }
console.log(readonlyLen(["q"], "length"), readonlyLen(["q"], 0), readonlyLen([], 0));

function setLength(x: string[], k: "length") { x[k] = 1; return x; }
console.log(setLength(["a", "b"], "length"));
function grow(x: string[], k: "length") { x[k]--; return x; }
console.log(grow(["a", "b"], "length"));

function method(x: number[], k: "indexOf" | "lastIndexOf") { return x[k](2); }
console.log(method([1, 2, 2], "indexOf"), method([1, 2, 2], "lastIndexOf"));

const key = "length" as const;
console.log([1, 2, 3][key], "four"[key]);
function generic<T extends unknown[]>(x: T, k: "length") { return x[k]; }
console.log(generic([1, 2], "length"));
enum Names { Size = "length" }
function byEnum(x: number[], k: Names.Size) { return x[k]; }
console.log(byEnum([4], Names.Size));
