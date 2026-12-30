// A method of a primitive or an array read as a value is the function; only an accessor is computed by the read.
const s: string = "abc";
const f = s.toUpperCase; // no call
console.log(typeof f, f.name, f.length, f.call(s));
console.log(typeof s.trim, s.length, typeof "x".at, "x".slice.name);
const n = 1234.5;
console.log(typeof n.toFixed, n.toFixed.name, n.toFixed.call(n, 2), typeof true.toString, typeof 5n.toString);
const arr = [3, 1, 2];
console.log(typeof arr.indexOf, arr.indexOf.name, arr.length);

function union(x: number[] | string[]) { return [x.indexOf.length > 0, typeof x.join, x.length].join(); }
console.log(union([1, 2]), union(["a"]));
function mixed(x: string | number[]) { return [typeof x.slice, x.length, typeof x.includes, x.at.name].join(); }
console.log(mixed("abc"), mixed([1]));
function literal(x: "a" | "bc") { return typeof x.padEnd + x.length; }
console.log(literal("bc"));
function generic<T extends string>(x: T) { return typeof x.repeat + x.length; }
console.log(generic("four"));
const { toLowerCase, length } = "ABC";
console.log(toLowerCase.call("QED"), length);
console.log(s.charAt === s.charAt, s.charAt === "z".charAt, s.toUpperCase === (s.toLowerCase as unknown));
function key(x: string, k: "length" | "trim") { const v = x[k]; return typeof v; }
console.log(key(" a", "length"), key(" a", "trim"));
function structural(x: { trim(): string; length: number }) { return typeof x.trim + x.length; }
console.log(structural("abc"), structural({ trim() { return ""; }, length: 9 }));
let calls = 0;
function once() { calls++; return "q"; }
console.log(typeof once().concat, calls);
